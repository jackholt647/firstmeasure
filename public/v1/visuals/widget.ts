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
