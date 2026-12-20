/**
 * Fills in a marketing design (docs/architecture/marketing-suite.md, "Public data only"). It answers what
 * resolveDocumentInstance answers, so the editor, pictures and PDFs draw it the same way, but from public-data.ts alone:
 * no project, customer, price, published source or job document is in reach of a marketing design, whatever it asks for.
 */
import type { JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";
import { inlinePhotos, isStock, photosIn } from "./images.js";
import { valuesWithDefaults } from "./declaration.js";
import { list, obj, publicCompany, sampleSubject, subjectParams, text, type Subject } from "./public-data.js";

/** Widgets that print nothing but what a design gives them. Any other is left out: each reads a job in some way. */
const PUBLIC_WIDGETS = new Set(["doc.qr"]);
const clone = <T>(value: T): T => structuredClone(value);

/** Drops widgets a public piece may not have, and turns library photo names into addresses a page can load. */
function publicOnly(definition: JsonObject) {
  const keep = (value: unknown): boolean => {
    const node = obj(value);
    if (Array.isArray(node.children)) node.children = node.children.filter(keep);
    return node.type !== "widget" || PUBLIC_WIDGETS.has(text(obj(node.props).widget).split("@")[0]!);
  };
  for (const page of list(definition.pages).map(obj)) page.children = list(page.children).filter(keep);
  return definition;
}

export type MarketingOptions = { target?: "static" | "interactive"; subject?: Subject; dpi?: number };

/** The values a design is filled in with: the company's, its subject's and what was chosen for its options. */
export async function marketingData(orgId: string, definition: JsonObject, subject: Subject, target: "static" | "interactive") {
  const company = await publicCompany(orgId, target);
  return { branding: company.branding, org: company.org, params: { ...company.params, ...subjectParams(orgId, definition, subject), ...valuesWithDefaults(definition, subject.values || {}) } as JsonObject };
}

export async function resolveMarketing(orgId: string, source: JsonObject, options: MarketingOptions = {}) {
  const definition = clone(source), target = options.target || "interactive", subject = options.subject || sampleSubject(definition);
  const data = await marketingData(orgId, definition, subject, target);
  // Nothing outside these roots exists for the expressions in it.
  const scope: JsonObject = { org: data.org, params: data.params, project: {}, customer: {}, outputs: {}, doc: {}, components: FMDocModel.mergedComponents(definition, {}) };
  const resolved = publicOnly(FMDocModel.resolveBindings(definition, scope) as JsonObject);
  const photos = target === "static" ? await inlinePhotos(orgId, resolved, options.dpi || 150) : photosIn(resolved).map((photo) => ({ ...photo, dpi: 0 }));
  if (target === "interactive") for (const photo of photos) if (isStock(photo.media.url)) photo.media.url = (await import("./images.js")).stockUrl(text(photo.media.url));
  const widget_data: JsonObject = {};
  FMDocModel.walkNodes(resolved, (node: JsonObject) => { if (node.type === "widget") widget_data[text(node.id)] = { url: text(obj(obj(node.props).config).url) }; });
  const { marketingTheme } = await import("../service.js");
  const theme = await marketingTheme(orgId, data.branding);
  return { resolved_definition: resolved, widget_data, widget_problems: {} as JsonObject, ...theme, scope, sources: {} as Record<string, unknown>, skipped_overrides: [] as unknown[], photos };
}

/** What a picture or a PDF of it is drawn from. */
export async function marketingPagesInput(orgId: string, definition: JsonObject, options: MarketingOptions = {}) {
  const resolved = await resolveMarketing(orgId, definition, { ...options, target: "static" });
  return {
    input: { resolved_definition: resolved.resolved_definition, theme: resolved.theme, themeContext: { overrides: resolved.theme_vars } as JsonObject, widgetData: resolved.widget_data, scope: { params: obj(resolved.scope.params), outputs: {} } as JsonObject },
    paper: FMDocModel.paperDimensions(resolved.resolved_definition) as { w_pt: number; h_pt: number }, photos: resolved.photos
  };
}
