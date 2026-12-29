// The agentic document viewer (GP-577, config `flow_template/document_view`, docs/architecture/flows.md "Agentic flows"):
// a document opened from the Docs tab to look at is a workspace like Generate Proposal's, the conversation about it on the
// left and the document screen on the right (documents/project.js attachAgenticViewer). The agent answers questions about
// the document and changes it with the shared assistant's document tools (editing-assistant.ts, which take the
// conversation's document); a signed or closed one only answers. Here: what the agent is told about the document on every
// turn and what is on it now; its opening line and the answers offered to tap are the entry's, by those facts. The viewer only looks:
// it is not remembered on the document as the flow working on it (registerAgenticDocumentViewer), so a draft still opens in
// the flow that made it.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readDocument } from "../platform/storage.js";
import { registerAgenticDocumentViewer } from "../flows/agentic.js";
import { registerEditorFlow, type EditorRecord } from "../flows/editor-assistant.js";
import { moneyDisplay, proposalScopeTotalCents } from "../proposals/scope.js";
import { pageFacts } from "./document-facts.js";
import { documentLines } from "./editing-assistant.js";
import { requireDocumentDepartmentAccess, resolveDocumentInstance } from "./service.js";
import { readDocumentInstance } from "./storage.js";

export const DOCUMENT_VIEW_FLOW_ID = "document_view";
/** Signed or closed: nothing on it changes (the editing tools refuse); a change goes on a change order. */
const LOCKED = ["signed", "completed", "declined", "expired", "void"];
const AMENDABLE = ["signed", "completed"];
const STATUS_WORDS: Record<string, string> = { draft: "a draft, not sent yet", issued: "issued", sent: "sent to the customer, not signed yet", viewed: "opened by the customer, not signed yet",
  in_progress: "being signed", signed: "signed by the customer", paid: "paid", completed: "completed", declined: "declined by the customer", expired: "expired", void: "void", needs_review: "waiting for a review" };
const KIND_WORDS: Record<string, string> = { proposal: "proposal", estimate: "estimate", invoice: "invoice", change_order: "change order", completion_certificate: "completion certificate", contract: "contract", receipt: "receipt" };

const kindOf = (document: JsonObject) => KIND_WORDS[cleanText(document.document_type)] || cleanText(document.document_type).replace(/_/g, " ") || "document";
const statusOf = (document: JsonObject) => cleanText(document.status).toLowerCase() || "draft";
const titleOf = (document: JsonObject) => cleanText(document.title) || `This ${kindOf(document)}`;
/** The document in a sentence, its kind said once: "This invoice", "Roof proposal", "Ellis Residence, an invoice,". */
function calledOf(document: JsonObject) {
  const kind = kindOf(document), title = cleanText(document.title);
  if (!title || title.toLowerCase() === kind) return `This ${kind}`;
  return title.toLowerCase().includes(kind) ? title : `${title}, ${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}`;
}
/** Its total as the document prints it, when it has lines. */
function totalOf(document: JsonObject) {
  const params = asObject(document.params), items = asArray(params.scope_items);
  if (!items.length) return "";
  try { return moneyDisplay(proposalScopeTotalCents({ root_items: items })); } catch { return ""; }
}

async function readViewed(ctx: PlatformAuthContext, documentId: string) {
  if (!documentId) return null;
  const document = asObject(await readDocumentInstance(ctx.orgId, documentId).catch(() => null));
  if (!cleanText(document.id)) return null;
  requireDocumentDepartmentAccess(ctx, document, "view_projects");
  return document;
}

/**
 * The document as its conversation knows it: enough to answer most questions without reading it, and the facts its
 * opening line and suggested replies are chosen by (the flow's entry, flows/editor-assistant.ts). `about` is the sentence
 * it opens with: which document it is and where it stands.
 */
export async function documentRecord(ctx: PlatformAuthContext, documentId: string): Promise<EditorRecord | null> {
  const document = await readViewed(ctx, documentId);
  if (!document) return null;
  const status = statusOf(document), kind = kindOf(document), total = totalOf(document), locked = LOCKED.includes(status);
  const projectId = cleanText(document.project_id);
  const [project, resolved] = await Promise.all([
    projectId ? readDocument(ctx.orgId, "projects", projectId).then((row) => asObject(asObject(row).data), () => ({} as JsonObject)) : Promise.resolve({} as JsonObject),
    resolveDocumentInstance(ctx.orgId, document).then((answer) => asObject(answer.resolved_definition), () => ({} as JsonObject))
  ]);
  const all = documentLines(asObject(document.params));
  const lines = all.slice(0, 40).map((line) => `${"  ".repeat(Number(line.depth) || 0)}- ${cleanText(line.name) || "(unnamed line)"}: ${line.quantity} ${cleanText(line.unit)} ${cleanText(line.amount)}${line.pick ? ` (${line.selected ? "chosen" : "not chosen"} option)` : ""}`.replace(/\s+$/, ""));
  const facts = [
    `The open document: "${titleOf(document)}", a ${kind} (document_id ${cleanText(document.id)}), ${STATUS_WORDS[status] || status}.`,
    total ? `Its total: ${total}.` : "",
    cleanText(project.title || project.customer_name) ? `Project: ${cleanText(project.title || project.customer_name)}${cleanText(project.address || project.project_address) ? `, ${cleanText(project.address || project.project_address)}` : ""}.` : "",
    cleanText(document.updated_at) ? `Last changed ${cleanText(document.updated_at).slice(0, 10)}.` : "",
    lines.length ? `Its lines:\n${lines.join("\n")}` : ""
  ].filter(Boolean).join("\n");
  const rules = locked
    ? `It is ${status} and locked: nothing on it can change. Answer questions about it; when they want something different, say a change order does that${AMENDABLE.includes(status) ? " (the Amend button at the top of the document starts one)" : ""}.`
    : "Change it when they ask, with the document tools (they work on this document without a document_id); the document beside you shows it.";
  return {
    name: titleOf(document), locked,
    facts: {
      ...(Object.keys(resolved).length ? pageFacts(resolved) : { text: "", widgets: [] }), type: cleanText(document.document_type), kind, status, locked, amendable: AMENDABLE.includes(status), draft: status === "draft",
      priced: !!total, total, lines: all.length, options: all.filter((line) => line.pick).length,
      about: `${calledOf(document)}${total ? ` for ${total}` : ""} is ${STATUS_WORDS[status] || status.replace(/_/g, " ")}.`
    },
    context: `${facts}\n\nYou are beside this document: the person is looking at it, and can change its words and values on the page. Answer from what it says (document_read for its text and values, document_view to look at its pages) and keep answers short and plain. ${rules} To send it, run document_check silently, then show the send widget (agentic_flow_show "send"), where the person presses Send; show "preview" to go back to the document. Never say it was sent.`
  };
}

registerAgenticDocumentViewer(DOCUMENT_VIEW_FLOW_ID);
registerEditorFlow(DOCUMENT_VIEW_FLOW_ID, "document_id", documentRecord);
