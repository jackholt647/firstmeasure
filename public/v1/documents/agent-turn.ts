// The assistant's turn on a document (GP-373): every save the assistant makes to a document during one turn is one
// operation of document history (`withDocumentChange`, operation id = the turn, attribute `agent_turn`), so the turn
// folds into one revision and the state before it is the revision just before. Each save is told to the person's open
// pages as it lands (platform event `documents.agent.changed`, `documents.agent.working` when the assistant starts
// on a document; the browser side is libraries/doc-agent-live). The reply that changed a document offers "Undo", and
// undoing puts the version from before the turn back as a new revision (history is never edited); "Redo" undoes that.
// See docs/architecture/document-history.md, "The assistant's turns".

import type { AgentRun } from "../agents/types.js";
import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { patchDocumentInstance } from "./service.js";
import { withDocumentChange } from "./versions/context.js";
import { listRevisions } from "./versions/history.js";
import { DOCUMENT_SUBJECT, readDocumentRevision, restoreDocumentRevision } from "./versions/service.js";
import { stableStringify } from "./versions/patch.js";
import { randomUUID } from "node:crypto";

export const DOCUMENT_AGENT_TOPIC = "documents.agent";
export const UNDO_REPLY = "Undo";
export const REDO_REPLY = "Redo";
/** The render that marks a reply as having changed a document: what its Undo undoes. Browsers ignore it. */
export const DOCUMENT_TURN_RENDER = "document_turn";

type Turn = { id: string; working: string[]; changed: string[] };

function turnOf(run: AgentRun): Turn {
  const existing = asObject(run.scratch.documentTurn) as unknown as Turn;
  if (cleanText(existing.id)) return existing;
  const turn: Turn = { id: randomUUID(), working: [], changed: [] };
  run.scratch.documentTurn = turn as unknown as JsonObject;
  return turn;
}

function publish(run: AgentRun, phase: "working" | "changed" | "done", payload: JsonObject) {
  const ctx = run.ctx;
  if (!ctx?.orgId || !ctx.userId) return;
  // Only the person the assistant works for: it is their conversation and their open preview.
  void publishRealtimeEvent({ organization_id: ctx.orgId, topic: `${DOCUMENT_AGENT_TOPIC}.${phase}`, user_ids: [ctx.userId], payload: { ...payload, turn: turnOf(run).id } }).catch(() => null);
}

/** The assistant started on a document this turn (any of its document tools): the open preview shows it is working. */
export function announceDocumentWork(run: AgentRun, documentId: string) {
  const id = cleanText(documentId);
  if (!id) return;
  const turn = turnOf(run);
  if (turn.working.includes(id)) return;
  turn.working.push(id);
  publish(run, "working", { document_id: id });
}

/** The turn's reply is written: the previews it worked on stop showing it is working. */
export function finishDocumentTurn(run: AgentRun) {
  const turn = asObject(run.scratch.documentTurn) as unknown as Turn;
  for (const id of asArray(turn.working).map(cleanText).filter(Boolean)) publish(run, "done", { document_id: id });
}

/**
 * Replies kept under this reply whatever else it suggests (the reply_options render, flows/agentic.ts replyOptions):
 * the document's Undo, or Redo after an undo. Adds them to a reply_options render already pushed, or pushes one.
 */
function offerReply(run: AgentRun, label: string) {
  const extra = asArray(run.scratch.extraReplies).map(cleanText).filter((entry) => entry && entry !== UNDO_REPLY && entry !== REDO_REPLY);
  run.scratch.extraReplies = [...extra, label];
  const options = run.renders.find((render) => render.type === "reply_options");
  if (!options) { run.renders.push({ type: "reply_options", suggested_replies: [label] }); return; }
  if (cleanText(options.display) === "widget") return;
  const replies = asArray(options.suggested_replies).map(cleanText).filter((entry) => entry && entry !== UNDO_REPLY && entry !== REDO_REPLY);
  options.suggested_replies = [...replies.slice(0, 3), label];
}

/**
 * One save of a document by the assistant, as part of its turn. Every save of the turn is one operation (one revision),
 * the open preview is told it landed, and the reply offers Undo (Redo for an undo). `nodes`: the nodes it changed, when
 * known (the browser also finds them itself).
 */
export async function agentDocumentWrite<T>(run: AgentRun, documentId: string, write: () => Promise<T>, options: { nodes?: string[]; cut?: string; offer?: "undo" | "redo" } = {}): Promise<T> {
  const turn = turnOf(run);
  const id = cleanText(documentId);
  announceDocumentWork(run, id);
  const saved = await withDocumentChange({ cut: options.cut || "manual_edit", documentId: id, userId: run.ctx?.userId, operationId: turn.id, attributes: { agent_turn: turn.id } }, write);
  // A save returns the document, or (editing as sent) a result that carries it.
  const result = asObject(saved), document = cleanText(result.id) ? result : asObject(result.document);
  publish(run, "changed", { document_id: id, revision: Number(document.revision || 0), ...(options.nodes?.length ? { nodes: options.nodes.map(cleanText).filter(Boolean).slice(0, 60) } : {}) });
  if (!turn.changed.includes(id)) {
    turn.changed.push(id);
    run.renders.push({ type: DOCUMENT_TURN_RENDER, document_id: id, turn: turn.id });
  }
  offerReply(run, options.offer === "redo" ? REDO_REPLY : UNDO_REPLY);
  return saved;
}

type UndoResult = { ok: true; document: JsonObject; restored: number; redo: boolean } | { ok: false; message: string };

/**
 * Undo the assistant's newest turn on a document: the version from before it, put back as a new revision. `turn`: only
 * that turn (the Undo under its reply); nothing is undone when the document changed since. An undo is a turn too, so
 * undoing again brings the change back (Redo).
 */
export async function undoAgentTurn(run: AgentRun, documentId: string, turn = ""): Promise<UndoResult> {
  const ctx = run.ctx;
  if (!ctx) return { ok: false, message: "A signed-in user is required to change a document." };
  const revisions = await listRevisions(ctx.orgId, DOCUMENT_SUBJECT, documentId);
  const newest = revisions[0];
  const last = cleanText(asObject(newest?.attributes).agent_turn);
  if (!newest || !last) return { ok: false, message: "The newest change to this document isn't mine, so there is nothing of mine to undo. Its History has every earlier version." };
  if (turn && last !== turn) return { ok: false, message: "The document changed since then, so I didn't undo it. Its History has every earlier version." };
  // The turn's revisions are the newest ones; the state before it is the revision before the first of them.
  let first = newest.seq;
  for (const revision of revisions) {
    if (cleanText(asObject(revision.attributes).agent_turn) !== last) break;
    first = revision.seq;
  }
  const before = first - 1;
  if (before < 1) return { ok: false, message: "There is no earlier version of this document to go back to." };
  const redo = cleanText(newest.cut) === "restore";
  const { state } = await readDocumentRevision(ctx.orgId, documentId, String(before));
  const restored = await agentDocumentWrite(run, documentId, async () => {
    const result = await restoreDocumentRevision(ctx.orgId, documentId, String(before), ctx);
    let document = asObject(result.document);
    // A restore keeps the template (History's restore); undoing a template change puts it back too.
    if (stableStringify(asObject(state.template_ref)) !== stableStringify(asObject(document.template_ref)) && Object.keys(asObject(state.template_ref)).length) {
      document = await patchDocumentInstance(ctx.orgId, documentId, { template_ref: asObject(state.template_ref) }, ctx);
    }
    return document;
  }, { cut: "restore", offer: redo ? "undo" : "redo" });
  return { ok: true, document: restored, restored: before, redo };
}

/**
 * "Undo" or "Redo" tapped under a reply that changed a document (its `document_turn` render): answered without the
 * model. Null for anything else.
 */
export async function documentUndoPresetReply(run: AgentRun, message: string, previous: JsonObject | null): Promise<{ content: string } | null> {
  const said = cleanText(message).replace(/[.!]+$/, "").toLowerCase();
  if (![UNDO_REPLY.toLowerCase(), REDO_REPLY.toLowerCase(), "undo that"].includes(said) || !previous || cleanText(previous.role) !== "assistant") return null;
  const turns = asArray(asObject(previous.data).renders).map(asObject).filter((render) => render.type === DOCUMENT_TURN_RENDER && cleanText(render.document_id));
  if (!turns.length) return null;
  const notes: string[] = [];
  let redo = false, undone = 0;
  for (const entry of turns.slice(0, 4)) {
    const result = await undoAgentTurn(run, cleanText(entry.document_id), cleanText(entry.turn)).catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : "That didn't work." }));
    if (!result.ok) { notes.push(result.message); continue; }
    undone += 1;
    redo = result.redo;
  }
  if (!undone) return { content: notes[0] || "I couldn't undo that." };
  run.changeLog.push(redo ? "Put the change back." : "Put the document back as it was before.");
  return { content: redo ? "Done: the change is back." : "Done: the document is back to how it was before that." };
}
