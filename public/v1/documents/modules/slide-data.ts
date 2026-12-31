// What the company has that a slide shows whoever it is shown to: what customers said about it and its finished jobs near a
// house (the server halves of `doc.reviews` and `doc.nearby_jobs`, libraries/doc-widgets/slide-widgets.js) and its
// visualizations. The answers are the customer portal's own (platform/portal_widgets.ts): only the company's ratings from
// its review threshold up, no words where it keeps feedback private, first name and initial; only jobs marked to show,
// roughly placed, with a picture that is already shared.
import { projectPoint, publicReviews, showcaseJobsNear } from "../../platform/portal_widgets.js";
import { listDocuments, readDocument, readMediaFile, readMediaMetadata, type JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";
import { VISUAL_WIDGET } from "../../visuals/widget.js";
import { sharedLibrary } from "../../visuals/shared.js";
import { documentWidgetResolver, registerDocumentWidgetResolver, type DocumentWidgetServices, type WidgetResolveContext } from "../widgets/registry.js";

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

export const REVIEWS_WIDGET = "doc.reviews", NEARBY_WIDGET = "doc.nearby_jobs";
/** Widgets filled from the company, not from an estimate's choices. */
export const COMPANY_WIDGETS: readonly string[] = [VISUAL_WIDGET, REVIEWS_WIDGET, NEARBY_WIDGET];
// What they are called, take and can be found by, for whatever lists widgets in this process.
sharedLibrary("doc-widgets/slide-widgets.js");
const services = { media: { readMediaFile, readMediaMetadata }, platform: { listDocuments, readDocument } } as unknown as DocumentWidgetServices;

let registered = false;
export function registerSlideData() {
  if (registered) return;
  registered = true;
  const projectOf = async (ctx: WidgetResolveContext): Promise<JsonObject> => {
    if (text(ctx.project?.id)) return ctx.project!;
    const id = text(ctx.document.project_id), row = id ? await readDocument(ctx.organizationId, "projects", id).catch(() => null) : null;
    return row ? { ...object(object(row).data), id } : {};
  };
  registerDocumentWidgetResolver(REVIEWS_WIDGET, async (ctx, config) => {
    // Typed in: the words are in the widget itself.
    if (config.source === "typed") return null;
    const { destinations: _destinations, ...said } = await publicReviews(ctx.organizationId, text((await projectOf(ctx)).branch_id) || "default", config.limit);
    return said;
  }, { title: "Reviews", category: "proof" });
  registerDocumentWidgetResolver(NEARBY_WIDGET, async (ctx, config) => {
    const project = await projectOf(ctx), projectId = text(project.id);
    const near = await showcaseJobsNear(ctx.organizationId, { projectId, center: projectId ? projectPoint(project) : null, anywhere: !projectId }, config, services);
    // Other customers' project ids stay here.
    return { center: near.center, jobs: near.jobs.map(({ id: _id, status: _status, ...job }, index) => ({ id: `job_${index + 1}`, ...job })) };
  }, { title: "Jobs nearby", category: "proof" });
}
registerSlideData();

/** The company's data for one of these widgets, as its editor shows it before there is a customer. */
export const companyWidgetData = async (organizationId: string, widget: string, config: JsonObject, projectId = "") =>
  COMPANY_WIDGETS.includes(widget) ? await documentWidgetResolver(widget)!({ organizationId, document: { project_id: projectId }, project: null, target: "interactive", services, params: {} } as unknown as WidgetResolveContext, config).catch(() => null) ?? null : null;

/** The same for every such widget on some pages, by element id. */
export async function companyWidgets(organizationId: string, layout: JsonObject, projectId = "") {
  const found: Array<{ id: string; widget: string; config: JsonObject }> = [], data: Record<string, unknown> = {};
  FMDocModel.walkNodes(layout, (node: JsonObject) => {
    const props = object(node.props), widget = text(props.widget).split("@")[0]!;
    if (node.type === "widget" && COMPANY_WIDGETS.includes(widget)) found.push({ id: text(node.id), widget, config: object(props.config) });
    return true;
  });
  await Promise.all(found.map(async (entry) => { const value = await companyWidgetData(organizationId, entry.widget, entry.config, projectId); if (value) data[entry.id] = value; }));
  return data;
}
