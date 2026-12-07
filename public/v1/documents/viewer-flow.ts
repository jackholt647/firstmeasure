// The agentic document viewer (GP-577, config `flow_template/document_view`, docs/architecture/flows.md "Agentic flows"):
// a document opened from the Docs tab to look at is a workspace like Generate Proposal's, the conversation about it on the
// left and the document screen on the right (documents/project.js attachAgenticViewer). The agent answers questions about
// the document and changes it with the shared assistant's document tools (editing-assistant.ts, which take the
// conversation's document); a signed or closed one only answers. Here: what the agent is told about the document on every
// turn, its opening line and the answers offered to tap, by what the document is and where it stands. The viewer only looks:
// it is not remembered on the document as the flow working on it (registerAgenticDocumentViewer), so a draft still opens in
// the flow that made it.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readDocument } from "../platform/storage.js";
import { registerAgenticContext, registerAgenticDocumentViewer, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
import { moneyDisplay, proposalScopeTotalCents } from "../proposals/scope.js";
import { documentLines } from "./editing-assistant.js";
import { requireDocumentDepartmentAccess } from "./service.js";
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

/** The answers to tap under the opening line: what people ask of a document in that state. */
export function viewerReplies(document: JsonObject) {
  const status = statusOf(document), kind = kindOf(document), priced = !!totalOf(document);
  if (LOCKED.includes(status)) return ["Summarize it", ...(priced ? ["What's included in the price?"] : []), ...(AMENDABLE.includes(status) ? ["How do I make a change order?"] : [])];
  if (status === "draft") return ["Summarize it", "Check it for mistakes", `Send it to the customer`].filter((reply) => kind !== "receipt" || reply !== "Send it to the customer");
  return ["Summarize it", "Check it for mistakes", ...(priced ? ["What's included in the price?"] : [])];
}
/** The opening line: which document it is and where it stands, then what the agent can do with it. */
export function viewerOpening(document: JsonObject) {
  const status = statusOf(document), kind = kindOf(document), total = totalOf(document);
  const where = STATUS_WORDS[status] ? `, ${STATUS_WORDS[status]}` : "";
  const what = `${titleOf(document)} is ${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}${total ? ` for ${total}` : ""}${where}.`;
  const offer = LOCKED.includes(status) ? "It is locked, so ask me anything about it." : "Ask me anything about it, or tell me what to change and I'll change it here.";
  return { content: `${what} ${offer}`, suggested_replies: viewerReplies(document), composer_placeholder: LOCKED.includes(status) ? "Ask about this document..." : "Ask about it, or say what to change..." };
}

/** What the agent knows about the document on every turn: enough to answer most questions without reading it. */
export async function viewerContext(ctx: PlatformAuthContext, documentId: string) {
  const document = await readViewed(ctx, documentId);
  if (!document) return "";
  const status = statusOf(document), total = totalOf(document);
  const projectId = cleanText(document.project_id);
  const project = projectId ? asObject(asObject(await readDocument(ctx.orgId, "projects", projectId).catch(() => null)).data) : {};
  const lines = documentLines(asObject(document.params)).slice(0, 40).map((line) => `${"  ".repeat(Number(line.depth) || 0)}- ${cleanText(line.name) || "(unnamed line)"}: ${line.quantity} ${cleanText(line.unit)} ${cleanText(line.amount)}${line.pick ? ` (${line.selected ? "chosen" : "not chosen"} option)` : ""}`.replace(/\s+$/, ""));
  const facts = [
    `The open document: "${titleOf(document)}", a ${kindOf(document)} (document_id ${cleanText(document.id)}), ${STATUS_WORDS[status] || status}.`,
    total ? `Its total: ${total}.` : "",
    cleanText(project.title || project.customer_name) ? `Project: ${cleanText(project.title || project.customer_name)}${cleanText(project.address || project.project_address) ? `, ${cleanText(project.address || project.project_address)}` : ""}.` : "",
    cleanText(document.updated_at) ? `Last changed ${cleanText(document.updated_at).slice(0, 10)}.` : "",
    lines.length ? `Its lines:\n${lines.join("\n")}` : ""
  ].filter(Boolean).join("\n");
  const rules = LOCKED.includes(status)
    ? `It is ${status} and locked: nothing on it can change. Answer questions about it; when they want something different, say a change order does that${AMENDABLE.includes(status) ? " (the Amend button at the top of the document starts one)" : ""}.`
    : "Change it when they ask, with the document tools (they work on this document without a document_id), then say in one line what changed: the document beside you shows it.";
  return `${facts}\n\nYou are beside this document in its viewer: the person is looking at it. Answer from what it says (document_read for its text and values, document_view to look at its pages) and keep answers short and plain. ${rules} To send it, run document_check silently, then show the send widget (agentic_flow_show "send"), where the person presses Send; show "preview" to go back to the document. Never say it was sent.`;
}

registerAgenticDocumentViewer(DOCUMENT_VIEW_FLOW_ID);
registerAgenticOpening(DOCUMENT_VIEW_FLOW_ID, async (ctx, subject, lines) => {
  const document = await readViewed(ctx, cleanText(subject.document_id)).catch(() => null);
  return document ? [viewerOpening(document)] : lines;
});
registerAgenticContext(DOCUMENT_VIEW_FLOW_ID, (ctx, about) => viewerContext(ctx, cleanText(about.document_id)));
/** Opened again: where the document stands now, with the same answers to tap. */
registerAgenticReopen(DOCUMENT_VIEW_FLOW_ID, async (ctx, { record }) => {
  const document = await readViewed(ctx, record).catch(() => null);
  if (!document) return null;
  return { content: LOCKED.includes(statusOf(document)) ? "What would you like to know about this document?" : "What would you like to know or change on this document?", suggested_replies: viewerReplies(document), composer_placeholder: viewerOpening(document).composer_placeholder };
});
/** Looking at a document is never work left unfinished. */
registerAgenticDone(DOCUMENT_VIEW_FLOW_ID, () => true);
