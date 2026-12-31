// A presentation where no proposal is behind it, and what is drawn on one (docs/architecture/presentation-visuals.md,
// "Showing it elsewhere" and "Drawing on a slide"):
//  - a showroom screen: a link to a published presentation that plays by itself, whatever is published now;
//  - one presentation played from another (the action `presentation`);
//  - a slide with what the rep drew on it, saved as a photo of the project.
// Nobody's estimate is in the first two: slides that need one stay out, and so do lines that name a customer.

import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden, notFound } from "../../platform/errors.js";
import { updateProjectData } from "../../platform/project_document_mutation.js";
import { jsonClone } from "../../platform/publication/validation.js";
import { storeMediaUpload } from "../../platform/storage.js";
import { createPublicLink, listPublicLinks, revokePublicLink } from "../../public-links/service.js";
import { FMDocModel } from "../schemas.js";
import { loadPresentation, requirePresentationEditor } from "./presentation-editing.js";
import { presentationCompany } from "./presentation-picture.js";
import { isPopupPage, keptBackSlides, layoutWithoutSlides, slideConditionContext } from "./presentation-visibility.js";

export const SHOWROOM_LINK = "presentation_showroom";
const SHOWROOM_PATH = "/customer_portal/presentation.html#{token}", SHOWROOM_YEARS = 2;
const ABOUT_SOMEBODY = /\{\{\s*(?:customer|project|measurements|pricing|offered|params|outputs|computed)\b/;

const walk = (nodes: unknown, visit: (node: JsonObject) => void): void => { for (const node of asArray(nodes).map(asObject)) { visit(node); walk(node.children, visit); } };
/** Lines that name a customer or an amount are taken out, not shown empty. */
function withoutPeople(nodes: unknown): JsonObject[] {
  return asArray(nodes).map(asObject).flatMap((node) => {
    if (node.type === "text" && ABOUT_SOMEBODY.test(JSON.stringify(asObject(node.props).blocks ?? ""))) return [];
    return [Array.isArray(node.children) ? { ...node, children: withoutPeople(node.children) } : node];
  });
}
/** Choices, prices and signing are about an estimate; without one the slide has nothing to say. */
const needsEstimate = (page: JsonObject) => { let live = false; walk(page.children, (node) => { const props = asObject(node.props); if (Object.keys(asObject(props.part)).length || /^doc\.(choice_selection|price_display|selection_review)\b/.test(cleanText(props.widget))) live = true; }); return live; };

/** A published presentation filled in with the company alone. */
export async function companyPresentation(orgId: string, moduleId: string) {
  const { module, published } = await loadPresentation(orgId, moduleId);
  if (cleanText(module.status) === "archived") throw notFound("presentation_not_found", "That presentation was not found.");
  const layout = jsonClone(asObject(published.renderer)), pages = asArray(layout.pages).map(asObject);
  const general = pages.filter((page) => isPopupPage(page) || !needsEstimate(page)), some = general.some((page) => !isPopupPage(page));
  layout.pages = (some ? general : pages).map((page) => ({ ...page, children: withoutPeople(page.children) }));
  const shown = layoutWithoutSlides(layout, keptBackSlides(layout, [], slideConditionContext({ inputs: {}, outputs: {} })))!;
  const { org, theme, theme_vars } = await presentationCompany(orgId, "interactive");
  const resolved = FMDocModel.resolveBindings(shown, { org, params: { org }, outputs: {}, computed: {}, customer: {}, project: {} }) as JsonObject;
  const { slideWidgetData } = await import("./presentation-service.js");
  return {
    id: cleanText(module.id), kind: "presentation" as const, name: cleanText(published.name), revision: Number(module.revision || 0), access: "view" as const, frozen: true, status: "open",
    layout: resolved, widgetData: await slideWidgetData(orgId, resolved), org, theme, theme_vars, pricing: null, offered: null, customer: null, project: null
  };
}

/** The presentations a layout can play, straight from it. */
const playedFrom = (layout: unknown) => { const found = new Set<string>(); const look = (value: unknown): void => { if (Array.isArray(value)) value.forEach(look); else if (value && typeof value === "object") { const entry = value as JsonObject; if (entry.type === "presentation" && cleanText(entry.module)) found.add(cleanText(entry.module)); Object.values(entry).forEach(look); } }; look(asObject(layout).pages); return found; };
/** One of the presentations this one plays, or one of those plays. Anything else is not this link's to show. */
export async function linkedPresentation(orgId: string, layout: unknown, moduleId: string) {
  const seen = new Set<string>();
  for (let next = [...playedFrom(layout)]; next.length && seen.size < 12;) {
    if (next.includes(moduleId)) return companyPresentation(orgId, moduleId);
    const deeper: string[] = [];
    for (const id of next.filter((entry) => !seen.has(entry)).slice(0, 12 - seen.size)) { seen.add(id); const found = await loadPresentation(orgId, id).catch(() => null); if (found) deeper.push(...playedFrom(found.published.renderer)); }
    next = deeper.filter((id) => !seen.has(id));
  }
  throw notFound("presentation_not_found", "That presentation was not found.");
}

// ---- A showroom screen ----------------------------------------------------------------------------------------------

export async function createShowroomLink(auth: PlatformAuthContext, moduleId: string, input: { idle_s?: number; slide_s?: number; expires_at?: string } = {}) {
  await requirePresentationEditor(auth);
  await companyPresentation(auth.orgId, moduleId);
  const expires_at = input.expires_at || new Date(Date.now() + SHOWROOM_YEARS * 365 * 86_400_000).toISOString();
  const link = await createPublicLink(auth.orgId, { kind: SHOWROOM_LINK, resource_type: "document_module", resource_id: moduleId, destination_path: SHOWROOM_PATH, allowed_actions: ["view"], expires_at, created_by: auth.userId, metadata: { idle_s: input.idle_s ?? 60, slide_s: input.slide_s ?? 9 } });
  return { link: { id: link.document.id, created_at: new Date().toISOString(), expires_at }, url: link.url };
}
const isShowroomOf = (moduleId: string) => (document: { data?: unknown }) => { const data = asObject(document.data); return data.kind === SHOWROOM_LINK && data.resource_id === moduleId && data.status === "active" && (!cleanText(data.expires_at) || Date.parse(cleanText(data.expires_at)) > Date.now()); };
export async function listShowroomLinks(auth: PlatformAuthContext, moduleId: string) {
  await requirePresentationEditor(auth);
  return (await listPublicLinks(auth.orgId)).filter(isShowroomOf(moduleId)).map((document) => { const data = asObject(document.data); return { id: document.id, created_at: cleanText(data.created_at), expires_at: cleanText(data.expires_at) }; });
}
export async function revokeShowroomLinks(auth: PlatformAuthContext, moduleId: string, linkId = "") {
  const links = (await listShowroomLinks(auth, moduleId)).filter((link) => !linkId || link.id === linkId);
  if (linkId && !links.length) throw notFound("public_link_not_found", "That link was not found.");
  for (const link of links) await revokePublicLink(auth.orgId, link.id, auth.userId);
  return { revoked: links.length };
}
export async function showroomPresentation(orgId: string, moduleId: string, settings: JsonObject) {
  const { isCapabilityEnabled } = await import("../../platform/capabilities.js");
  if (!(await isCapabilityEnabled(orgId, "platform.documents"))) throw forbidden("document_feature_disabled", "Documents are not available for this organization.");
  return { ...await companyPresentation(orgId, moduleId), kiosk: { idle_s: Number(settings.idle_s) || 60, slide_s: Number(settings.slide_s) || 9 } };
}

// ---- What was drawn on a slide --------------------------------------------------------------------------------------

export type SlideStroke = { tool: "pen" | "marker"; color: string; width: number; points: [number, number][] };
export type SlideDrawing = { page_id: string; layout: "slide" | "column"; width: number; height: number; strokes: SlideStroke[] };
const n = (value: number) => Number(value.toFixed(1));
/** The strokes as they are on the screen (libraries/doc-present/firstmate-present-tools.js, `line`). */
function inkSvg(drawing: SlideDrawing) {
  const path = (points: [number, number][]) => {
    const [first, ...rest] = points;
    if (rest.length < 2) { const [x, y] = rest[0] || [first![0] + 0.1, first![1]]; return `M${n(first![0])} ${n(first![1])}L${n(x)} ${n(y)}`; }
    let d = `M${n(first![0])} ${n(first![1])}`;
    for (let at = 1; at < points.length - 1; at += 1) { const [x, y] = points[at]!, [nx, ny] = points[at + 1]!; d += `Q${n(x)} ${n(y)} ${n((x + nx) / 2)} ${n((y + ny) / 2)}`; }
    const last = points.at(-1)!;
    return `${d}L${n(last[0])} ${n(last[1])}`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(drawing.width)} ${n(drawing.height)}" style="position:absolute;left:0;top:0;width:100%;height:100%;z-index:99" fill="none" stroke-linecap="round" stroke-linejoin="round">${drawing.strokes.map((stroke) =>
    `<path d="${path(stroke.points)}" stroke="${stroke.color}" stroke-width="${n(stroke.width)}"${stroke.tool === "marker" ? ' style="mix-blend-mode:multiply" opacity=".45"' : ""}/>`).join("")}</svg>`;
}
/** The slide as it was shown, with the strokes over it, as a photo of the project. The presentation does not change. */
export async function saveSlideDrawing(auth: PlatformAuthContext, presentation: { id: string; projectId: string; name: string; layout: JsonObject; widgetData: JsonObject }, drawing: SlideDrawing) {
  const page = asArray(presentation.layout.pages).map(asObject).find((entry) => cleanText(entry.id) === drawing.page_id);
  if (!page) throw badRequest("presentation_slide_missing", "That slide is not in this presentation any more.");
  const [{ attachImageMediaUrls, marketingTheme }, { drawDocumentPages }, { publicCompany }] = await Promise.all([import("../service.js"), import("../editing-assistant.js"), import("../marketing/public-data.js")]);
  // Everything is on the slide by the time somebody draws on it.
  const { steps: _steps, ...still } = page, layout = jsonClone({ ...presentation.layout, pages: [still] });
  await attachImageMediaUrls(auth.orgId, layout, true);
  const { branding } = await publicCompany(auth.orgId, "static"), { theme, theme_vars } = await marketingTheme(auth.orgId, branding);
  const pictures = await drawDocumentPages({
    resolved_definition: layout, theme, themeContext: { overrides: theme_vars } as JsonObject, widgetData: presentation.widgetData, scope: { params: {}, outputs: {} } as JsonObject,
    slide: { over: inkSvg(drawing), ...(drawing.layout === "column" ? { column: { width: drawing.width, minHeight: drawing.height, zoom: 1 } } : {}) }
  }, FMDocModel.paperDimensions(layout) as Parameters<typeof drawDocumentPages>[1], presentation.name, { scale: 2 });
  const image = /^data:(image\/[a-z]+);base64,(.+)$/.exec(pictures.images[0]?.image || "");
  if (!image) throw badRequest("presentation_drawing_failed", "The slide could not be drawn.");
  const contentType = image[1]!, bytes = Buffer.from(image[2]!, "base64");
  const title = [cleanText(page.name) || presentation.name, "with notes"].join(", "), now = new Date().toISOString();
  const media = asObject(await storeMediaUpload(auth.orgId, {
    bytes, fileName: "slide.jpg", contentType, ownerType: "project", ownerId: presentation.projectId, slot: "photos", collection: "projects", scope: "projects", thumbnails: { large_only: false },
    metadata: { source: "presentation_drawing", field: "photos", document_collection: "projects", document_id: presentation.projectId, project_id: presentation.projectId, presentation_id: presentation.id, page_id: drawing.page_id, title, uploaded_by_user_id: auth.userId, uploaded_at: now }
  }));
  const id = cleanText(media.id);
  await updateProjectData(auth.orgId, presentation.projectId, (data) => {
    const photos = asArray(data.photos);
    if (photos.some((photo) => cleanText(asObject(photo).media_id) === id)) return null;
    return { ...data, photos: [...photos, { id, photo_id: id, media_id: id, kind: "media_reference", variant: "original", file_name: cleanText(media.file_name) || "slide.jpg", content_type: contentType, mime_type: contentType, media_type: "image", size_bytes: Number(media.size_bytes || 0), variants: Object.keys(asObject(media.variants)), owner: { collection: "projects", id: presentation.projectId, field: "photos" }, field: "photos", label: title, title, source: "presentation_drawing", uploaded_by_user_id: auth.userId, uploaded_at: now, updated_at: now, metadata: asObject(media.metadata) }], updated_at: now };
  });
  return { media_id: id, title };
}
