// The documents agent's theme tools ("docs" agent, mode "theme"): what the Template Studio theme editor's assistant
// uses to change a theme. A theme is its tokens (colors, fonts, spacing), its text styles, and its page designs
// (page_masters): one default design (match.role "*") and optional variants for cover, pricing and signature pages,
// each with its own margins (content_inset), orientation, artwork (chrome) and artwork clearance (layout). Documents
// are laid out with the theme when they render (FMDocModel.applyThemeLayout), so these settings move every document.
//
// Like the agent's other tools nothing is saved here: the editor sends the theme open in it with every message, a tool
// stages a complete replacement (action theme.set_definition) and the person saves or publishes it.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asObject, cleanText, parseJsonArg, toolError, type JsonObject } from "../../agents/util.js";
import { renderDocumentPageImages } from "../pdf.js";
import { buildRenderHarnessHtml, renderHarnessPayload } from "../render.js";
import { FMDocModel } from "../schemas.js";
import { organizationBranding } from "../service.js";

const STUDIO_PERMISSION = "manage_documents";
const SIDES = ["top", "right", "bottom", "left"] as const;
const VARIANT_ROLES = ["cover", "pricing", "signature"];
const COLOR_KEYS = /^[a-z][a-z0-9_]*$/;

const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const roleOf = (master: JsonObject) => cleanText(asObject(master.match).role) || "*";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

function currentTheme(run: AgentRun): JsonObject {
  return asObject(asObject(run.input).definition);
}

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
function layoutSummary(definition: JsonObject) {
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

function stage(run: AgentRun, definition: JsonObject, note: string) {
  run.actions.push({ type: "theme.set_definition", definition });
  run.changeLog.push(note);
  return { ok: true, page_designs: layoutSummary(definition) };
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
  if (args.colors !== undefined) tokens.colors = { ...asObject(tokens.colors), ...asObject(args.colors) };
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

export const THEME_TOOLS: AgentTool[] = [
  {
    name: "get_theme",
    description: "Read the theme open in the editor (the source of truth, with unsaved changes) and the layout each page design gives documents: orientation, paper, margins after artwork clearance.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    gate: (run) => cleanText(asObject(run.input).mode) === "theme" ? true : "No theme is open in the editor.",
    execute(run) {
      const definition = currentTheme(run);
      if (!Object.keys(definition).length) return toolError("The editor did not send the theme with this message.");
      return { definition, page_designs: layoutSummary(definition) };
    }
  },
  {
    name: "set_theme_settings",
    description: "Change theme settings and stage the result in the editor (the person saves or publishes). Give only what changes. colors/fonts/spacing merge into the tokens; text_styles merge per style (h1, h2, body, caption, legal: { family, size_pt, weight, color }); pages changes page designs: design \"default\" (every page) or a variant (\"cover\", \"pricing\", \"signature\"; changing one turns it on, made from the default design the first time; enabled:false turns it off so those pages use the default), with orientation, margins_pt (any of top/right/bottom/left, points, 72 = 1 inch), clear_artwork (artwork along a page edge widens that margin so content stays clear), artwork_gap_pt, name, artwork (the design's complete artwork: a list of document nodes, frames in points on a portrait letter page 612x792; it is re-placed for landscape pages). Returns each design's resulting layout.",
    parameters: {
      type: "object",
      properties: {
        colors: { type: "object", description: "Color tokens, e.g. { \"primary\": \"#0b4aa2\", \"accent\": \"#9ca3af\", \"text\": \"#111827\", \"muted\": \"#667085\" }. A literal color stops following the company brand color.", additionalProperties: { type: "string" } },
        fonts: { type: "object", description: "Font tokens: { \"display\": CSS font-family for headings, \"body\": CSS font-family for text }.", additionalProperties: { type: "string" } },
        spacing: { type: "object", description: "Spacing tokens in points, e.g. { \"gap_pt\": 12 }.", additionalProperties: { type: "number" } },
        text_styles: { type: "object", description: "Per style: { family (var(--fm-display-font) | var(--fm-body-font) | a font), size_pt, weight (100-900), color (var(--fm-text) | var(--fm-primary) | var(--fm-accent) | var(--fm-color-muted) | a color) }.", additionalProperties: { type: "object" } },
        pages: {
          type: "array",
          description: "Page design changes.",
          items: {
            type: "object",
            properties: {
              design: { type: "string", description: "\"default\", \"cover\", \"pricing\" or \"signature\"." },
              enabled: { type: "boolean" },
              orientation: { type: "string", enum: ["portrait", "landscape"] },
              margins_pt: { type: "object", properties: { top: { type: "number" }, right: { type: "number" }, bottom: { type: "number" }, left: { type: "number" } }, additionalProperties: false },
              clear_artwork: { type: "boolean" },
              artwork_gap_pt: { type: "number" },
              name: { type: "string" },
              artwork: { type: "array", items: { type: "object" } }
            },
            required: ["design"],
            additionalProperties: false
          }
        },
        change_note: { type: "string", description: "One plain sentence describing the change." }
      },
      additionalProperties: false
    },
    permission: STUDIO_PERMISSION,
    gate: (run) => cleanText(asObject(run.input).mode) === "theme" ? true : "No theme is open in the editor.",
    execute(run, args) {
      const theme = currentTheme(run);
      if (!Object.keys(theme).length) return toolError("The editor did not send the theme with this message.");
      const { definition, errors } = applyThemeSettings(theme, args);
      if (errors.length) return { ok: false, errors };
      // The next tool in this turn builds on this one.
      (run.input as JsonObject).definition = definition;
      return stage(run, definition, cleanText(args.change_note) || "Changed the theme.");
    }
  },
  {
    name: "update_theme",
    description: "Stage a COMPLETE replacement theme definition (tokens, type_styles, page_masters, widget_skins), for changes set_theme_settings cannot express. Start from get_theme and keep everything you were not asked to change. Returns {ok:false, errors} to fix and retry.",
    parameters: {
      type: "object",
      properties: {
        definition: { type: "string", description: "The full theme definition as a JSON string." },
        change_note: { type: "string", description: "One plain sentence describing the change." }
      },
      required: ["definition"],
      additionalProperties: false
    },
    permission: STUDIO_PERMISSION,
    gate: (run) => cleanText(asObject(run.input).mode) === "theme" ? true : "No theme is open in the editor.",
    execute(run, args) {
      const definition = parseJsonArg(args.definition, "definition");
      const errors = themeDefinitionProblems(definition);
      if (errors.length) return { ok: false, errors };
      (run.input as JsonObject).definition = definition;
      return stage(run, definition, cleanText(args.change_note) || "Updated the theme.");
    }
  },
  {
    name: "view_theme_pages",
    description: "Look at the theme on the editor's sample proposal (cover, scope with a table, pricing, signature) as pictures, drawn exactly as a PDF is, with your staged changes. Look after every layout change: content must sit clear of the artwork and inside the margins.",
    parameters: { type: "object", properties: { pages: { type: "array", items: { type: "integer" }, description: "Page numbers (1-based). Default: all." } }, additionalProperties: false },
    gate: (run) => cleanText(asObject(run.input).mode) === "theme" ? true : "No theme is open in the editor.",
    async execute(run, args) {
      const theme = currentTheme(run);
      const sample = asObject(asObject(run.input).sample);
      if (!Array.isArray(sample.pages) || !sample.pages.length) return toolError("The editor did not send its sample pages.");
      const input = {
        resolved_definition: sample,
        theme,
        themeContext: { branding: await organizationBranding(run.orgId).catch(() => ({})) },
        widgetData: {},
        scope: { params: {}, outputs: {} }
      };
      const html = await buildRenderHarnessHtml({ ...input, title: "Theme sample", deferPayload: true });
      const wanted = (Array.isArray(args.pages) ? args.pages : []).map(Number).filter((page) => page >= 1).slice(0, 4);
      const rendered = await renderDocumentPageImages({ html, payload: renderHarnessPayload(input), paper: FMDocModel.documentPaper(sample, theme), pages: wanted, scale: 0.9 });
      if (!rendered.images.length) return toolError(rendered.error || "Nothing was drawn.");
      return { pages: rendered.pageCount, shown: rendered.images.map((entry) => entry.page), model_images: rendered.images.map((entry) => entry.image) };
    }
  }
];

export const THEME_GUIDE = `## Themes
A theme decides how every document looks AND how its pages are laid out. Documents are laid out with their theme when they render (editor, preview and PDF alike), so a theme change reflows every template.
- tokens.colors (primary, accent, text, muted, ...), tokens.fonts (display = headings, body), tokens.spacing (gap_pt), type_styles (h1, h2, body, caption, legal).
- page_masters are page designs: exactly one default design (match.role "*") used by every page, and optional variants for cover, pricing and signature pages (enabled:false = switched off, those pages use the default).
- Each design has: content_inset (the page margins in points; 72 = 1 inch), orientation ("portrait" | "landscape"; none = the template's paper), chrome (artwork: shapes/images in points on a portrait letter page 612x792, re-placed for landscape: pieces flush with an edge stay on it), layout.clear_artwork (default on: artwork along a page edge widens that margin so content never sits on it) and layout.artwork_gap_pt (default 18).
- Prefer set_theme_settings; use update_theme only for what it cannot express. Never drop a page design, color or style you were not asked to change.
- After a layout or artwork change, call view_theme_pages and check that text is clear of the artwork, inside the margins, and nothing is cramped.`;
