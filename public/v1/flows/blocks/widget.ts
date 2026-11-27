import { z } from "zod";
import { badRequest } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { widgetDefinition, widgetSelection } from "../../platform/widgets/catalog.js";
import { registerBlockView } from "../effects.js";
import { envelope, id, registerBlockKind, type AnyBlock } from "./registry.js";

/**
 * The `widget` block (docs/architecture/flows.md, mapping table; decision 1): a platform catalog widget
 * (`libraries/platform-widgets/catalog.json`, such as `work.completion` or `project.photos.review`) with its
 * configuration. Its selection is the block's answer, checked against the widget's own selection schema. It reads the
 * organization's data through the widget's published sources, so it is staff only, and the browser mounts it with
 * `FirstMateWidgets.mount`, which authorizes those sources as the person, exactly as anywhere else a widget is shown.
 * `each` (envelope) repeats it per row of a published read; closeout's work orders use it (phase 1).
 * Renderer: `libraries/flows/blocks/widget.js`.
 */
const text = (value: unknown) => String(value ?? "").trim();
export const widgetBlock = z.object({ ...envelope, kind: z.literal("widget"),
  widget: z.string().trim().min(1).max(120).regex(/^[a-z0-9_.-]+$/i),
  version: z.string().trim().max(20).default("1"),
  config: z.record(z.unknown()).default({}),
  /** The answer key for the widget's selection; without one the widget is shown and collects nothing. */
  key: id.optional(),
  required: z.boolean().default(false),
  /** A selection may cover part of what is shown (closeout's partial payout). */
  partial: z.boolean().optional()
}).strict();
export type WidgetBlock = z.infer<typeof widgetBlock>;

function definitionOf(block: AnyBlock) {
  try { return widgetDefinition(text(block.widget), text(block.version) || "1"); } catch { return null; }
}

registerBlockKind({ kind: "widget", family: "widget", title: "Widget", description: "A platform widget (work completion, photo review, ...) with its settings; what the person selects in it is the answer.",
  schema: widgetBlock, collects: true,
  value: (block) => block.key ? (definitionOf(block)?.selection?.schema as JsonObject | undefined) || null : null,
  audiences: ["staff"], needs: { width: 320, record: "project" }, effects: "authored",
  validate(block) {
    const definition = definitionOf(block);
    if (!definition) return [{ path: ["widget"], message: `There is no widget "${text(block.widget)}" (version ${text(block.version) || "1"}).` }];
    const issues = [];
    if (block.key && !definition.selection) issues.push({ path: ["key"], message: `"${definition.title}" has nothing to select, so it cannot have an answer.` });
    return issues;
  },
  answer(block, raw) {
    const empty = raw === undefined || raw === null || (typeof raw === "object" && !Array.isArray(raw) && !Object.keys(raw as object).length);
    const name = text(block.label) || text(block.key);
    if (empty) { if (block.required) throw badRequest("flow_answer_required", `${name} needs an answer.`); return undefined; }
    const selection = widgetSelection(text(block.widget), text(block.version) || "1", raw, (block.config || {}) as JsonObject);
    if (!selection) throw badRequest("flow_answer_invalid", `${name}: that selection does not fit this widget.`);
    return selection;
  } });

// What the player gets: the widget's reference and how it sizes, so the renderer mounts it without a second lookup.
registerBlockView("widget", async (block) => {
  const definition = definitionOf(block);
  return { widget_ref: { id: text(block.widget), version: text(block.version) || "1", config: block.config || {} }, title: definition?.title || "", sizing: definition?.sizing || {} };
});
