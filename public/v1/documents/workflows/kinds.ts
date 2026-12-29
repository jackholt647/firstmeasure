import { z } from "zod";
import { DOCUMENT_ITEM_WRITES, DOCUMENT_WRITE_PATH, validateDocumentWrite } from "../../flows/blocks/documents.js";

/**
 * Workflow item kind registry (contract §8). Kinds are code registered under
 * stable ids and referenced from workflow definitions — exactly like widget
 * resolvers and document types. Each kind supplies:
 *  - `schema`: a zod schema validating the ITEM object (kind-specific config
 *    fields live directly on the item, matching the contract examples);
 *  - `validate_write(path)`: whether a `writes` path is acceptable for the
 *    kind (signature/payment/choice_group write outputs, review writes
 *    nothing, everything else may write params or outputs).
 *
 * The client runtime (doc-workflow library) registers one renderer per kind;
 * the server side here only validates and normalizes definitions at publish.
 */

export type WorkflowWriteTarget = "params" | "outputs" | "any" | "none";

export type WorkflowItemKindDefinition = {
  id: string;
  /** Zod schema for the item object (config fields included). */
  schema: z.ZodTypeAny;
  /** Which contract side the kind is allowed to write. */
  writes: WorkflowWriteTarget;
  /**
   * Which authoring surface offers the kind. Every kind validates in any
   * workflow definition; only "documents" kinds appear in the workflow editor.
   */
  surface: string;
  validate_write: (path: string) => { ok: boolean; reason?: string };
};

export type WorkflowItemKindInput = {
  schema?: z.ZodTypeAny;
  writes?: WorkflowWriteTarget;
  surface?: string;
  validate_write?: (path: string) => { ok: boolean; reason?: string };
};

/** `writes` paths address the document contract: params.* or outputs.* (the rule lives with the flow block kinds). */
export const WORKFLOW_WRITE_PATH_PATTERN = DOCUMENT_WRITE_PATH;

const registry = new Map<string, WorkflowItemKindDefinition>();

/**
 * Which side of the contract a kind may write is decided by the document block kinds (flows phase 4,
 * `flows/blocks/documents.ts`), so a published workflow's `writes` and a decoded flow block's `fills` follow one rule.
 */
function defaultValidateWrite(id: string, target: WorkflowWriteTarget) {
  return (path: string): { ok: boolean; reason?: string } => validateDocumentWrite(id, path, target);
}

export function registerWorkflowItemKind(id: string, input: WorkflowItemKindInput = {}) {
  const cleaned = String(id || "").trim().toLowerCase();
  if (!cleaned) throw new Error("registerWorkflowItemKind requires an id.");
  const writes = input.writes || DOCUMENT_ITEM_WRITES[cleaned] || "any";
  registry.set(cleaned, {
    id: cleaned,
    schema: input.schema || baseItemSchema,
    writes,
    surface: input.surface || "documents",
    validate_write: input.validate_write || defaultValidateWrite(cleaned, writes)
  });
}

export function workflowItemKind(id: string): WorkflowItemKindDefinition | null {
  return registry.get(String(id || "").trim().toLowerCase()) || null;
}

export function listWorkflowItemKinds(surface = "documents"): Array<{ id: string; writes: WorkflowWriteTarget }> {
  return [...registry.values()].filter((kind) => kind.surface === surface).map((kind) => ({ id: kind.id, writes: kind.writes }));
}

// ---------------------------------------------------------------------------
// Built-in kinds (contract §8 list)
// ---------------------------------------------------------------------------

const jsonObject = z.object({}).passthrough();

/** Shared item envelope; kind-specific schemas extend this. */
const baseItemSchema = z.object({
  kind: z.string().trim().min(1),
  writes: z.string().trim().optional(),
  label: z.string().trim().max(300).optional(),
  description: z.string().trim().max(1200).optional(),
  when: z.string().trim().optional(),
  source: z.string().trim().optional(),
  options_from: z.union([z.string(), z.array(jsonObject)]).optional(),
  prefill: z.string().trim().optional(),
  required: z.boolean().optional(),
  presentation: jsonObject.optional(),
  config: jsonObject.optional()
}).passthrough();

const selectItemSchema = baseItemSchema.extend({
  options: z.array(z.union([z.string(), jsonObject])).optional()
}).passthrough();

const measurementsItemSchema = baseItemSchema.extend({
  fields_from: z.string().trim().optional(),
  fields: z.array(jsonObject).optional()
}).passthrough();

const reviewItemSchema = baseItemSchema.extend({
  preview: jsonObject.optional()
}).passthrough();

registerWorkflowItemKind("text", { schema: baseItemSchema });
registerWorkflowItemKind("currency", { schema: baseItemSchema });
registerWorkflowItemKind("number", { schema: baseItemSchema });
// A percentage, 0 to 100 (the invoice's sales tax, GP-104).
registerWorkflowItemKind("percent", { schema: baseItemSchema });
registerWorkflowItemKind("select", { schema: selectItemSchema });
registerWorkflowItemKind("multi_select", { schema: selectItemSchema });
registerWorkflowItemKind("boolean", { schema: baseItemSchema });
registerWorkflowItemKind("date", { schema: baseItemSchema });
registerWorkflowItemKind("measurements", { schema: measurementsItemSchema });
registerWorkflowItemKind("media_picker", { schema: baseItemSchema });
// The piece picker wraps the legacy scope configurator bridge on the client;
// server-side it is plain data that writes a params list.
registerWorkflowItemKind("piece_picker", { schema: baseItemSchema });
// Native piece-type selection (scope-template vocabulary cards). Client-side
// the renderer sources cards from services.pieceCatalog(); server-side it is
// plain data writing the selected pieces list (params.scope_pieces).
registerWorkflowItemKind("piece_select", { schema: baseItemSchema });
// Native generated-line-items review list (selection + measurements →
// pricebook-driven root_items). Writes params.scope_items.
registerWorkflowItemKind("line_items_review", { schema: baseItemSchema });
registerWorkflowItemKind("choice_group", { schema: selectItemSchema });
// Content-blocks editor (spec 10.1): add/remove/reorder rows of text + media/
// video with layout + display toggles. Params-only (writes a params list such
// as params.content_blocks); the permissive base schema carries the per-row
// config so wave-2 seeds can publish workflows containing it.
registerWorkflowItemKind("content_blocks", { schema: baseItemSchema });
registerWorkflowItemKind("line_item_editor", { schema: baseItemSchema });
// Payment terms as milestones (percent of the total or a fixed amount, with a
// due rule). Writes the payment_schedule param receivables are minted from.
registerWorkflowItemKind("payment_schedule", { schema: baseItemSchema });
registerWorkflowItemKind("review", { schema: reviewItemSchema });
// Server-executed on step completion: mints a document from config
// ({template_id?/document_type?, title?, copy_params?, workflow_id?})
// and records {document_id, title, ...} at the item's outputs.* path.
registerWorkflowItemKind("generate_document", { schema: baseItemSchema });
registerWorkflowItemKind("signature", { schema: baseItemSchema });
registerWorkflowItemKind("payment", { schema: baseItemSchema });

// What is on a page to read or look at (GP-746, libraries/doc-workflow/workflow-lines.js): it writes nothing. Lengths are
// the flow blocks' they play as; a line still being written may be empty.
const wordsSchema = baseItemSchema.extend({ text: z.string().max(4000).optional(), heading: z.string().max(300).optional(), image: z.string().trim().max(2000).optional() }).passthrough();
registerWorkflowItemKind("say", { schema: wordsSchema });
// For whoever plays the page, never the customer (schemas.ts keeps it off a page the customer fills in).
registerWorkflowItemKind("note", { schema: wordsSchema });
registerWorkflowItemKind("heading", { schema: wordsSchema });
registerWorkflowItemKind("image", { schema: baseItemSchema.extend({ url: z.string().trim().max(2000).optional(), media_id: z.string().trim().max(200).optional(), alt: z.string().trim().max(300).optional() }).passthrough() });
registerWorkflowItemKind("divider", { schema: baseItemSchema });
// A platform widget with its settings (flows/blocks/widget.ts); it writes only when what is picked in it is kept.
registerWorkflowItemKind("widget", { schema: baseItemSchema.extend({
  widget: z.string().trim().min(1).max(120).regex(/^[a-z0-9_.-]+$/i, "A widget is named by its id, such as project.summary."), version: z.string().trim().max(20).default("1"), config: z.record(z.unknown()).default({})
}).passthrough() });
// A call script's own: any block of a flow as it is, such as an action that sends a text. No document plays one.
registerWorkflowItemKind("block", { surface: "call_script", schema: baseItemSchema.extend({ block: z.object({ kind: z.string().trim().min(1).max(60) }).passthrough() }).passthrough() });

/** Importing this module registers every built-in kind. */
export function registerBuiltinWorkflowItemKinds() {
  // Registration happens at module load; the export makes the dependency
  // explicit for callers instead of relying on import side effects.
}
