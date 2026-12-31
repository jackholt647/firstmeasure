import { registerDocumentWidgetResolver } from "../documents/widgets/registry.js";
import { projectHouse } from "./house.js";
import { readVisuals, visualBundle } from "./library.js";

/**
 * `doc.visual` (libraries/visuals/firstmate-visuals.js): one visualization set on a page. The same answer serves the
 * editor, a rep presenting, a customer's link and a document, so it holds only what may be seen by all of them.
 * config: { set, start?, links?, taps?, show? } (docs/architecture/presentation-visuals.md, "The widget").
 */
export const VISUAL_WIDGET = "doc.visual";
let registered = false;
export function registerVisualWidget() {
  if (registered) return;
  registered = true;
  registerDocumentWidgetResolver(VISUAL_WIDGET, async (ctx, config) => {
    const { organizationMediaUrl } = await import("./pictures.js");
    const bundle = visualBundle(await readVisuals(ctx.organizationId), String(config.set || ""), { media: (id) => organizationMediaUrl(ctx.organizationId, id) });
    if (!bundle) return null;
    const projectId = String(ctx.document.project_id || ctx.project?.id || "");
    const house = bundle.set.source === "property" && projectId ? await projectHouse(ctx.organizationId, projectId).catch(() => null) : null;
    return { ...bundle, ...(house ? { house } : {}) };
  }, { title: "Visualization", category: "media" });
}

/** The visualizations on a page nobody's home is on yet (a presentation as it is edited, listed or looked at): by node, on their own scenes. */
export async function visualsOnPages(organizationId: string, definition: unknown): Promise<Record<string, unknown>> {
  const sets = new Map<string, string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object") return;
    const entry = node as { id?: unknown; props?: { widget?: unknown; config?: { set?: unknown } } };
    if (String(entry.props?.widget || "").split("@")[0] === VISUAL_WIDGET) sets.set(String(entry.id), String(entry.props?.config?.set || ""));
    Object.values(node).forEach(visit);
  };
  visit(definition);
  if (!sets.size) return {};
  const { organizationMediaUrl } = await import("./pictures.js"), visuals = await readVisuals(organizationId);
  return Object.fromEntries([...sets].flatMap(([node, set]) => { const bundle = visualBundle(visuals, set, { media: (id) => organizationMediaUrl(organizationId, id) }); return bundle ? [[node, bundle]] : []; }));
}
