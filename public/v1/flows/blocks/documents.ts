import { z } from "zod";
import { envelope, id, registerBlockKind, type AnyBlock, type Audience, type BlockIssue } from "./registry.js";

/**
 * Document block kinds (docs/architecture/flows.md, mapping table; flows-build-plan.md, phase 4): what a document
 * workflow step holds, as flow blocks. Ten kinds are their own (`measurements`, `media`, `piece_select`,
 * `line_items_review`, `line_item_editor`, `content_blocks`, `payment_schedule`, `review`, `signature`, `payment`);
 * the other eleven stored item kinds decode onto core kinds (`text`, `number`, `currency`, `percent`, `select`,
 * `multi_select`, `boolean`, `date` → `ask`; `choice_group` → `choice`; `generate_document` → `action`;
 * `piece_picker` → `piece_select`). Renderers: `libraries/flows/blocks/documents.js`, which draws each from the stored
 * item it was decoded from (`doc`) exactly as the document stepper always has.
 *
 * Which side of a document's contract each stored kind may write (`params.*`, `outputs.*`) is decided here, once:
 * `documents/workflows/kinds.ts` validates a published workflow's `writes` through `validateDocumentWrite`, and a
 * flow block's `fills` is checked by the same rule (`fillsIssues`).
 */
export type DocumentWriteTarget = "params" | "outputs" | "any" | "none";

/** The stored workflow item kinds and the contract side each may write. The last line is what is only shown (GP-746). */
export const DOCUMENT_ITEM_WRITES: Record<string, DocumentWriteTarget> = {
  text: "any", currency: "any", number: "any", percent: "any", select: "any", multi_select: "any", boolean: "any", date: "any",
  measurements: "params", media_picker: "any", piece_picker: "params", piece_select: "params", line_items_review: "params",
  choice_group: "outputs", content_blocks: "params", line_item_editor: "params", payment_schedule: "params",
  review: "none", generate_document: "outputs", signature: "outputs", payment: "outputs",
  say: "none", note: "none", heading: "none", image: "none", divider: "none", widget: "any", block: "none"
};
/** Kinds that may write and need not: a widget is shown whether or not somebody picks something in it. */
const WRITES_IF_ASKED = new Set(["widget"]);

/** `writes` paths address the document contract: params.* or outputs.* */
export const DOCUMENT_WRITE_PATH = /^(params|outputs)\.[A-Za-z0-9_]+(?:[.[][^\s]*)?$/;

/** Whether a stored item of `kind` may write `path` (moved from documents/workflows/kinds.ts, unchanged). */
export function validateDocumentWrite(kind: string, path: string, target: DocumentWriteTarget = DOCUMENT_ITEM_WRITES[kind] || "any"): { ok: boolean; reason?: string } {
  const cleaned = String(path || "").trim();
  if (target === "none") return cleaned ? { ok: false, reason: `'${kind}' items do not write the contract; remove writes.` } : { ok: true };
  if (!cleaned) return WRITES_IF_ASKED.has(kind) ? { ok: true } : { ok: false, reason: `'${kind}' items require a writes path.` };
  if (!DOCUMENT_WRITE_PATH.test(cleaned)) return { ok: false, reason: `writes must be a params.* or outputs.* path (got '${cleaned}').` };
  if (target === "params" && !cleaned.startsWith("params.")) return { ok: false, reason: `'${kind}' items may only write params.* paths.` };
  if (target === "outputs" && !cleaned.startsWith("outputs.")) return { ok: false, reason: `'${kind}' items may only write outputs.* paths.` };
  return { ok: true };
}

/** A block that fills a document (a decoded document flow): its `fills` checked by the rule of the stored kind it came from. */
export function fillsIssues(block: AnyBlock): BlockIssue[] {
  const fills = String(block.fills || "").trim();
  if (!fills) return [];
  const stored = String((block.doc as { kind?: unknown } | undefined)?.kind || "").trim().toLowerCase();
  const kind = stored || (block.kind === "media" ? "media_picker" : block.kind);
  if (!DOCUMENT_ITEM_WRITES[kind]) return [];
  const check = validateDocumentWrite(kind, fills);
  return check.ok ? [] : [{ path: ["fills"], message: check.reason || "This block cannot fill that path." }];
}

const STAFF_AND_CUSTOMER: readonly Audience[] = ["staff", "customer"];
const documentBlock = <K extends string>(kind: K, collects: boolean) => z.object({ ...envelope, kind: z.literal(kind),
  ...(collects ? { key: id.optional(), required: z.boolean().optional() } : {}) }).strict();

type DocumentKind = { kind: string; stored: string; title: string; description: string; collects: boolean; needs?: { width?: number; deliverable?: boolean };
  effects?: "none" | "declared"; rollback?: "keep" | "never" };
const KINDS: DocumentKind[] = [
  { kind: "measurements", stored: "measurements", title: "Measurements", description: "The job's measurements, from the measurement dictionary, per structure.", collects: true },
  { kind: "media", stored: "media_picker", title: "Photos and files", description: "Pick photos and files from the project for the document.", collects: true },
  { kind: "piece_select", stored: "piece_select", title: "Pieces", description: "Pick the pieces of work the document prices (scope template vocabulary).", collects: true },
  { kind: "line_items_review", stored: "line_items_review", title: "Line items", description: "The generated line items to review and adjust.", collects: true, needs: { deliverable: true } },
  { kind: "line_item_editor", stored: "line_item_editor", title: "Line item editor", description: "Add and edit line items from the price book.", collects: true, needs: { width: 640, deliverable: true } },
  { kind: "content_blocks", stored: "content_blocks", title: "Content blocks", description: "Rows of text, photos and video the document shows.", collects: true },
  { kind: "payment_schedule", stored: "payment_schedule", title: "Payment terms", description: "Milestones of the total and when each is due.", collects: true },
  { kind: "review", stored: "review", title: "Review", description: "The document as it will be sent, full width.", collects: false, needs: { deliverable: true } },
  { kind: "signature", stored: "signature", title: "Signature", description: "The customer's (or staff's) signature; e-sign records it.", collects: true, effects: "declared", rollback: "never" },
  { kind: "payment", stored: "payment", title: "Payment", description: "Pay online through the prepared checkout.", collects: true, effects: "declared", rollback: "never" }
];
export const DOCUMENT_BLOCK_KINDS = KINDS.map((entry) => entry.kind);
/** The flow block kind a stored item kind decodes to. */
export const DOCUMENT_KIND_TO_BLOCK: Record<string, string> = {
  text: "ask", currency: "ask", number: "ask", percent: "ask", select: "ask", multi_select: "ask", boolean: "ask", date: "ask",
  choice_group: "choice", generate_document: "action", piece_picker: "piece_select", media_picker: "media",
  // What is only shown. A line across the page says nothing, and neither does a call script's block, which no document plays.
  say: "say", heading: "say", image: "say", divider: "say", block: "say", note: "note", widget: "widget",
  ...Object.fromEntries(KINDS.filter((entry) => entry.stored === entry.kind).map((entry) => [entry.kind, entry.kind]))
};
/** The `ask` input a stored primitive kind is. */
export const DOCUMENT_ASK_INPUT: Record<string, string> = { text: "text", currency: "money", number: "number", percent: "percent", select: "select", multi_select: "multi", boolean: "yes_no", date: "date" };

for (const entry of KINDS) {
  registerBlockKind({
    kind: entry.kind, family: "documents", title: entry.title, description: entry.description, schema: documentBlock(entry.kind, entry.collects),
    collects: entry.collects, value: () => (entry.collects ? {} : null), audiences: STAFF_AND_CUSTOMER, needs: entry.needs || {}, effects: entry.effects || "none", documentOnly: true,
    ...(entry.rollback ? { rollback: entry.rollback } : {}),
    validate: (block) => fillsIssues(block)
  });
}
