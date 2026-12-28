// What a document theme is and how it is changed: the checks, the settings changes and the layout summary the
// assistant's document_theme_* tools (documents/theme-assistant.ts) use, and the sample pages they look at. A theme is
// its tokens (colors, fonts, spacing), its text styles, and its page designs (page_masters): one default design
// (match.role "*") and optional variants for cover, pricing and signature pages, each with its own margins
// (content_inset), orientation, artwork (chrome) and artwork clearance (layout). Documents are laid out with the theme
// when they render (FMDocModel.applyThemeLayout), so these settings move every document.

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { renderDocumentPageImages } from "../pdf.js";
import { buildRenderHarnessHtml, renderHarnessPayload } from "../render.js";
import { FMDocModel } from "../schemas.js";
import { organizationBranding } from "../service.js";

const SIDES = ["top", "right", "bottom", "left"] as const;
const VARIANT_ROLES = ["cover", "pricing", "signature"];
const COLOR_KEYS = /^[a-z][a-z0-9_]*$/;

const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const roleOf = (master: JsonObject) => cleanText(asObject(master.match).role) || "*";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

/** Problems with a theme definition, as "path: message" lines (none = valid). */
export function themeDefinitionProblems(definition: JsonObject): string[] {
  const errors: string[] = [];
  const tokens = asObject(definition.tokens);
  for (const [key, value] of Object.entries(asObject(tokens.colors))) {
    if (!COLOR_KEYS.test(key)) errors.push(`tokens.colors.${key}: color names are lowercase words.`);
    if (typeof value !== "string" && !(value && typeof value === "object" && cleanText(asObject(value).from))) errors.push(`tokens.colors.${key}: a color is a CSS color string or { from, fallback }.`);
  }
  for (const [key, value] of Object.entries(asObject(tokens.fonts))) {
    if (typeof value !== "string" || !cleanText(value)) errors.push(`tokens.fonts.${key}: a font is a CSS font-family string.`);
  }
  for (const [key, value] of Object.entries(asObject(tokens.spacing))) {
    if (!Number.isFinite(Number(value)) || Number(value) < 0) errors.push(`tokens.spacing.${key}: spacing is a number of points.`);
  }
  const masters = asList(definition.page_masters);
  if (!masters.length) errors.push("page_masters: a theme needs a default page design (match.role \"*\").");
  const ids = new Set<string>();
  const roles = new Set<string>();
  masters.forEach((raw, index) => {
    const master = asObject(raw);
    const at = `page_masters[${index}]`;
    const id = cleanText(master.id);
    if (!id) errors.push(`${at}.id: every page design has an id.`);
    else if (ids.has(id)) errors.push(`${at}.id: ${id} is used twice.`);
    ids.add(id);
    const role = roleOf(master);
    if (role !== "*" && !FMDocModel.PAGE_ROLES.includes(role)) errors.push(`${at}.match.role: no page role ${role}.`);
    if (roles.has(role)) errors.push(`${at}.match.role: two page designs for ${role} pages.`);
    roles.add(role);
    if (role === "*" && master.enabled === false) errors.push(`${at}.enabled: the default page design cannot be switched off.`);
    if (master.orientation !== undefined && !["portrait", "landscape"].includes(String(master.orientation))) errors.push(`${at}.orientation: portrait or landscape.`);
    const inset = asObject(master.content_inset);
    for (const side of SIDES) {
      const value = Number(inset[side]);
      if (inset[side] !== undefined && (!Number.isFinite(value) || value < 0 || value > 400)) errors.push(`${at}.content_inset.${side}: a margin is 0-400 points.`);
    }
    if (master.chrome !== undefined && !Array.isArray(master.chrome)) errors.push(`${at}.chrome: a list of document nodes.`);
    asList(master.chrome).forEach((node, n) => {
      const type = cleanText(asObject(node).type);
      if (!FMDocModel.NODE_TYPES.includes(type)) errors.push(`${at}.chrome[${n}]: no node type ${type || "(none)"}.`);
    });
  });
  if (masters.length && !roles.has("*")) errors.push("page_masters: one page design must be the default (match.role \"*\").");
  return errors.slice(0, 16);
}

/** What each page design lays out: the answer FMDocModel.themePageLayout gives documents. */
export function layoutSummary(definition: JsonObject) {
  return asList(definition.page_masters).map((raw) => {
    const master = asObject(raw);
    const role = roleOf(master);
    const layout = FMDocModel.themePageLayout(definition, { role: role === "*" ? "body" : role }, null);
    return {
      id: cleanText(master.id), role, name: cleanText(master.name) || null, enabled: master.enabled !== false,
      orientation: layout.orientation, paper: layout.paper, margins_pt: layout.margins,
      widened_by_artwork: Object.fromEntries(SIDES.filter((side) => layout.claims[side] > Number(asObject(master.content_inset)[side] ?? 0)).map((side) => [side, layout.claims[side]])),
      artwork_pieces: asList(master.chrome).length
    };
  });
}

/** A variant page design, made from the default design when there is none (its artwork, margins and orientation). */
function variantFor(definition: JsonObject, role: string): JsonObject {
  const masters = asList(definition.page_masters).map(asObject);
  const found = masters.find((master) => roleOf(master) === role);
  if (found) return found;
  const base = clone(masters.find((master) => roleOf(master) === "*") || { chrome: [], content_inset: { top: 72, right: 72, bottom: 72, left: 72 } });
  const made: JsonObject = { ...base, id: `m_${role}_${Math.random().toString(36).slice(2, 7)}`, name: role.charAt(0).toUpperCase() + role.slice(1), match: { role }, enabled: true };
  definition.page_masters = [...masters, made];
  return made;
}

/** Apply set_theme_settings' changes to a copy of the theme. */
export function applyThemeSettings(theme: JsonObject, args: JsonObject): { definition: JsonObject; errors: string[] } {
  const definition = clone(theme);
  const errors: string[] = [];
  const tokens = definition.tokens = asObject(definition.tokens);
  if (args.colors !== undefined) {
    const colors = tokens.colors = { ...asObject(tokens.colors) };
    for (const [key, value] of Object.entries(asObject(args.colors))) {
      // "brand.primary" / "brand.secondary": the color follows the company's brand.
      const brand = /^brand\.(primary|secondary)$/.exec(cleanText(value));
      if (brand) colors[key] = { from: `org.branding.colors.${brand[1]}`, fallback: typeof colors[key] === "string" && !String(colors[key]).startsWith("var(") ? colors[key] : cleanText(asObject(colors[key]).fallback) || (brand[1] === "primary" ? "#d93025" : "#202124") };
      // No table header color (or words): tables look as each template drew them.
      else if (!cleanText(value) && typeof value !== "object" && /^table_/.test(key)) delete colors[key];
      else colors[key] = value;
    }
  }
  if (args.fonts !== undefined) tokens.fonts = { ...asObject(tokens.fonts), ...asObject(args.fonts) };
  if (args.spacing !== undefined) tokens.spacing = { ...asObject(tokens.spacing), ...asObject(args.spacing) };
  if (args.text_styles !== undefined) {
    const styles = definition.type_styles = asObject(definition.type_styles);
    for (const [key, value] of Object.entries(asObject(args.text_styles))) {
      if (!/^[a-z][a-z0-9_]*$/.test(key)) { errors.push(`text_styles.${key}: style names are lowercase words.`); continue; }
      const current = asObject(styles[key]);
      const target = Object.keys(asObject(current.font)).length ? "font" : "";
      styles[key] = target ? { ...current, font: { ...asObject(current.font), ...asObject(value) } } : { ...current, ...asObject(value) };
    }
  }
  for (const raw of asList(args.pages)) {
    const change = asObject(raw);
    const design = cleanText(change.design) || "default";
    const role = design === "default" ? "*" : design;
    if (role !== "*" && !VARIANT_ROLES.includes(role) && !FMDocModel.PAGE_ROLES.includes(role)) { errors.push(`pages: no page design ${design}.`); continue; }
    if (role === "*" && change.enabled === false) { errors.push("pages: the default page design cannot be switched off; every page without its own design uses it."); continue; }
    let master: JsonObject;
    if (role === "*") {
      const masters = asList(definition.page_masters).map(asObject);
      master = masters.find((item) => roleOf(item) === "*") || {};
      if (!Object.keys(master).length) {
        master = { id: "m_default", name: "Default page", match: { role: "*" }, chrome: [], content_inset: { top: 72, right: 72, bottom: 72, left: 72 } };
        definition.page_masters = [...masters, master];
      } else definition.page_masters = masters;
    } else if (change.enabled === false) {
      const existing = asList(definition.page_masters).map(asObject).find((item) => roleOf(item) === role);
      if (existing) existing.enabled = false;
      continue;
    } else {
      master = variantFor(definition, role);
      master.enabled = true;
    }
    if (change.orientation !== undefined) master.orientation = change.orientation === "landscape" ? "landscape" : "portrait";
    if (change.margins_pt !== undefined) {
      const margins = asObject(change.margins_pt);
      const inset = master.content_inset = { ...asObject(master.content_inset) };
      for (const side of SIDES) if (margins[side] !== undefined) inset[side] = Math.max(0, Math.min(400, Number(margins[side]) || 0));
    }
    if (change.clear_artwork !== undefined || change.artwork_gap_pt !== undefined) {
      master.layout = { ...asObject(master.layout) };
      if (change.clear_artwork !== undefined) (master.layout as JsonObject).clear_artwork = change.clear_artwork !== false;
      if (change.artwork_gap_pt !== undefined) (master.layout as JsonObject).artwork_gap_pt = Math.max(0, Math.min(200, Number(change.artwork_gap_pt) || 0));
    }
    if (change.name !== undefined) master.name = cleanText(change.name);
    if (change.artwork !== undefined) {
      if (!Array.isArray(change.artwork)) errors.push(`pages(${design}).artwork: a list of document nodes.`);
      else master.chrome = change.artwork;
    }
  }
  return { definition, errors: [...errors, ...themeDefinitionProblems(definition)] };
}

type ThemeSampleModule = { document: () => JsonObject; pageFor: (design: string) => string };
let sampleCache: ThemeSampleModule | null = null;
/** libraries/doc-model/theme-sample.js, found as schemas.ts finds the doc model (source and built layouts). */
function sampleModule(): ThemeSampleModule {
  if (sampleCache) return sampleCache;
  const require = createRequire(import.meta.url);
  const candidates = [
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../libraries/doc-model/theme-sample.js"),
    path.resolve(process.cwd(), "../libraries/doc-model/theme-sample.js"),
    path.resolve(process.cwd(), "public/libraries/doc-model/theme-sample.js"),
    path.resolve(process.cwd(), "libraries/doc-model/theme-sample.js")
  ];
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try { return (sampleCache = require(candidate) as ThemeSampleModule); } catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error("The theme sample could not be loaded.");
}
/** The sample proposal the theme widgets show (libraries/doc-model/theme-sample.js). */
export const themeSampleDocument = () => sampleModule().document();
export const DESIGN_NAMES = ["default", "cover", "pricing", "signature"] as const;

/**
 * Pictures of the sample proposal drawn with a theme exactly as a PDF is: one page per design asked for (the default
 * design draws the scope page). Content must sit clear of the artwork and inside the margins.
 */
export async function themePagePictures(orgId: string, theme: JsonObject, designs: string[] = []) {
  const sample = themeSampleDocument();
  const roles = (designs.length ? designs : [...DESIGN_NAMES]).map((design) => sampleModule().pageFor(design));
  const pages = (sample.pages as JsonObject[]);
  const wanted = [...new Set(roles)].map((role) => pages.findIndex((page) => page.role === role) + 1).filter((page) => page > 0).slice(0, 4);
  const input = { resolved_definition: sample, theme, themeContext: { branding: await organizationBranding(orgId).catch(() => ({})) }, widgetData: {}, scope: { params: {}, outputs: {} } };
  const html = await buildRenderHarnessHtml({ ...input, title: "Theme sample", deferPayload: true });
  return await renderDocumentPageImages({ html, payload: renderHarnessPayload(input), paper: FMDocModel.documentPaper(sample, theme), pages: wanted, scale: 0.9 });
}

export const THEME_GUIDE = `## Themes
A theme decides how every document looks AND how its pages are laid out. Documents are laid out with their theme when they render (editor, preview and PDF alike), so a theme change reflows every template.
- tokens.colors (primary, accent, text, muted, ...), tokens.fonts (display = headings, body), tokens.spacing (gap_pt), type_styles (h1, h2, body, caption, legal, total = the total under a table). colors.table_header fills the header row of every table, colors.table_header_text its words (left out: readable on the fill); without table_header each template's own tables stay as drawn.
- page_masters are page designs: exactly one default design (match.role "*") used by every page, and optional variants for cover, pricing and signature pages (enabled:false = switched off, those pages use the default).
- Each design has: content_inset (the page margins in points; 72 = 1 inch), orientation ("portrait" | "landscape"; none = the template's paper), chrome (artwork: shapes/images in points on a portrait letter page 612x792, re-placed for landscape: pieces flush with an edge stay on it), layout.clear_artwork (default on: artwork along a page edge widens that margin so content never sits on it) and layout.artwork_gap_pt (default 18).
- Prefer document_theme_change; use document_theme_replace only for what it cannot express. Never drop a page design, color or style you were not asked to change.
- After a layout or artwork change, call document_theme_view_pages and check that text is clear of the artwork, inside the margins, and nothing is cramped.`;
