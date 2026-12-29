// The assistant beside every visual editor (GP-758, docs/architecture/visual-editors.md "The assistant in every editor").
//
// Each editor's conversation is an agentic flow about one record (a template, a theme, a page, a form, a workflow, a
// call script, a folder document, a presentation, a marketing piece, a message). What is the same for all of them is
// here, so they read alike and none of them carries its own copy:
//
//   - the opening line, and the replies offered to tap: data in the flow's entry (`agent.editor`), each with the
//     condition it fits (work/conditions.ts) over what is in the record now, so a proposal without a warranty is offered
//     one and a page that has a contact form is not. Worked out again after every change;
//   - the rules every editor's agent follows: the smallest change that does what was asked, "this" is what is selected,
//     one line about what changed;
//   - Undo: what a reply changed is put back by its Undo, without the model.
//
// An editor's domain registers how its record is read (registerEditorFlow) and saved again (registerEditorRestore).

import type { AgentRun } from "../agents/types.js";
import { replyOptions } from "../agents/reply-options.js";
import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readDocument, upsertDocument } from "../platform/storage.js";
import { evaluateConditions } from "../work/conditions.js";
import type { FlowDefinition } from "./contracts.js";
import { agenticFlow, parseAgenticSubject, registerAgenticContext, registerAgenticDone, registerAgenticFinish, registerAgenticFollowUps, registerAgenticOpening, registerAgenticReopen } from "./agentic.js";

type Agent = NonNullable<FlowDefinition["agent"]>;
type OpeningLine = Agent["opening"][number];

/** A record as its editor's agent knows it. `facts` are what the entry's conditions ask about: plain values, lists of
 * them, and `text`, everything it says in lower case ("text does not contain warranty"). */
export type EditorRecord = {
  name: string;
  facts: Record<string, unknown>;
  /** What the agent is told about it on every turn, and how to change it. */
  context: string;
  /** Not started yet (a new, unnamed call script): the entry's own opening is said as it is. */
  isNew?: boolean;
  /** Nothing on it can change (a signed document): the agent answers, without the rules for changing things. */
  locked?: boolean;
};
/** `run` is there only once a turn is done: a message's words come with the turn, not from a store. */
type ReadRecord = (ctx: PlatformAuthContext, record: string, run?: AgentRun) => Promise<EditorRecord | null>;
const READERS = new Map<string, ReadRecord>();

const fits = (when: unknown, facts: Record<string, unknown>) => when === undefined || when === null || evaluateConditions(when, facts, { payloadFallback: false });
const filled = (text: string, record: EditorRecord) => text.replace(/\{name\}/g, record.name).replace(/\{([a-z_]+)\}/g, (whole, key: string) => ["string", "number"].includes(typeof record.facts[key]) ? String(record.facts[key]) : whole);
const plain = (value: string) => cleanText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** What to offer for this record now: the entry's ideas that fit it, in the entry's order, but never one just said. */
export function editorIdeas(agent: Agent, record: EditorRecord, said: string[] = [], limit = 3) {
  const before = new Set(said.map(plain));
  const ideas = (agent.editor?.suggestions || []).filter((idea) => fits(idea.when, record.facts)).map((idea) => filled(idea.say, record));
  const all = ideas.length ? ideas : agent.opening[0]?.suggested_replies || [];
  return [...new Set(all)].filter((idea) => !before.has(plain(idea))).slice(0, limit);
}
/** The opening line for this record: the first of the entry's that fits it. */
export function editorOpening(agent: Agent, record: EditorRecord): OpeningLine {
  // An entry without lines for its editor still opens saying which one this is.
  const line = (agent.editor?.opening || []).find((entry) => fits(entry.when, record.facts)) || { ...agent.opening[0], content: "This is {name}. What should change?" };
  const replies = line.suggested_replies?.length && agent.editor?.opening?.length ? line.suggested_replies : editorIdeas(agent, record);
  return { ...(agent.opening[0]?.widgets ? { widgets: agent.opening[0].widgets } : {}), content: filled(line.content, record), ...(replies.length ? { suggested_replies: replies } : {}), composer_placeholder: line.composer_placeholder || agent.opening[0]?.composer_placeholder || "Say what to change..." };
}

/** The rules every editor's agent follows, whatever it edits. */
export const EDITOR_RULES = `## Working in an open editor
- Do the smallest thing that does what they asked. Change only that, in place, and leave everything else exactly as it is: its wording, order, look and settings. Never rewrite, restyle, tidy or replace what they did not mention, and never rebuild a whole record to change a part of it.
- Do it, then say it. When you know what they mean, make the change right away instead of describing it or asking whether to. It is theirs: when you would do it another way, still do it their way. Ask one short question only when two readings would give really different results.
- Never make up what only they know (how long they guarantee their work, a price, a phone or license number). Look it up once (get_workspace_context has the company's phone, email, address and website); when it is not there, ask for just that in one short question with likely answers to tap ("How long do you guarantee your work?": 2 years, 5 years, 10 years), then do it and ask nothing else.
- Look for what they ask for before adding it. When it is there already and does what they want, change nothing and say so, with the one thing about it they may have meant ("There is already a QR code to your website at the bottom right. Should it be bigger?"). Never swap it for the same thing and call it added.
- New words keep the shape of the old ones: a list stays a list, checkboxes stay checkboxes, a heading stays its own line, and boxes, lines and values around them still fit. "Friendlier" or "shorter" changes the wording, not what is there.
- "This", "it", "here", "that one", "bigger", "move it up" mean what is selected in the editor: ui_context.selected_id, selected_kind and selected_name (several ids are separated by commas); selected_words are the words marked inside it, and selected_cell the table cell. Pass that id to the tools. With nothing selected and no single thing it could be, ask which one, naming two or three they could mean.
- A change has to be seen: "bigger" is about a fifth bigger or more, not a point, against the size it has now (style with scale 1.25, not a size you guess). When there is no room for it, make room next to it (let it wrap, move what is under it down) or say what is in the way. Something new lines up with an edge of what is already there and keeps the same margin from the page's edge, near what it belongs to.
- After a change, look at it where a tool shows a picture, and put right what your change broke before you answer: words too close to the color behind them, something cut off, covered or pushed off the page. Do not mention looking, and do not ask whether to put it right.
- Then say what is different in one short sentence, naming the thing as they would ("The headline is larger now." or "Added a 10-year workmanship warranty after the price."). That sentence is the whole reply: not the new words again (they are on the screen), not that it is a draft, saved or not published yet or what publishing would do (the editor shows that), not that something is open, not what else you could do. Never a list of steps, never the same thing twice, never what you did not do unless they asked for it. When something they asked for could not be done, say that instead, plainly, with the closest thing you can do.
- Then stop. Offer up to 3 next things with agentic_flow_reply_options, each something to do to this one that it does not have yet, in the words they would use, never one that is done. When you have none better, leave the tool out: the ideas under "Ideas that fit it now" are offered by themselves.
- Publishing, sending, charging and deleting happen only when they ask for exactly that.
- Two languages are never mixed up: what is on the page, and what you say to them. Your reply is in the language of their own latest message, whatever the page is in. They write "Say it in Spanish": the page turns Spanish, your reply is English ("The message is in Spanish now."). They write "Add our phone number" on a Spanish page: Spanish on the page, English to them.
- Plain words: never ids, field names, JSON, formulas or {{values}}, and never say "AI".`;

const LOCKED_RULES = `Keep replies to one to three short sentences in plain words: never ids, field names or JSON, and never say "AI". Offer up to 3 next questions with agentic_flow_reply_options only when you have better ones than the ideas below.`;

/** What an editor's agent is told on every turn: the record, the rules, and the ideas that fit it now. */
export function editorContext(agent: Agent, record: EditorRecord) {
  const ideas = editorIdeas(agent, record, [], 6);
  return `${record.context}

${record.locked ? LOCKED_RULES : EDITOR_RULES}${ideas.length ? `\nIdeas that fit it now: ${ideas.map((idea) => `"${idea}"`).join(", ")}.` : ""}`;
}

/** An editor's flow: its record read one way, for its opening, its prompt, its ideas and its reopening. */
export function registerEditorFlow(flowId: string, idKey: string, read: ReadRecord) {
  READERS.set(flowId, read);
  const recordOf = (ctx: PlatformAuthContext, id: string) => id ? read(ctx, id).catch(() => null) : Promise.resolve(null);
  const agentOf = async (ctx: PlatformAuthContext, lines: OpeningLine[] = []) => (await agenticFlow(ctx.orgId, flowId).catch(() => null))?.definition.agent || { opening: lines.length ? lines : [{ content: "What would you like to change on {name}?" }] } as Agent;
  registerAgenticOpening(flowId, async (ctx, subject, lines) => {
    const record = await recordOf(ctx, cleanText(asObject(subject)[idKey]));
    return record && !record.isNew ? [editorOpening(await agentOf(ctx, lines), record)] : lines;
  });
  registerAgenticContext(flowId, async (ctx, about) => {
    const record = await recordOf(ctx, cleanText(asObject(about)[idKey]));
    return record ? editorContext(await agentOf(ctx), record) : "";
  });
  // Opened again: a record is never finished, so it asks what to change, with what fits it now.
  registerAgenticReopen(flowId, async (ctx, { record: id }) => {
    const record = await recordOf(ctx, id);
    if (!record || record.isNew) return null;
    const agent = await agentOf(ctx), opening = editorOpening(agent, record), reopen = agent.editor?.reopen;
    return reopen ? { ...opening, content: filled(reopen, record), suggested_replies: editorIdeas(agent, record) } : opening;
  });
  registerAgenticDone(flowId, () => true);
  registerAgenticFinish(flowId, (run) => finishEditorTurn(run, flowId));
  registerAgenticFollowUps(flowId, (run, message, { previous }) => editorUndoReply(run, message, previous));
}

/** An editor whose record is only on the page (a message being written): it comes with the turn, so its opening is the
 * entry's own, and the ideas after a reply come from what the turn made of it. */
export function registerTurnEditorFlow(flowId: string, read: (run: AgentRun) => EditorRecord | null) {
  READERS.set(flowId, async (_ctx, _record, run) => run ? read(run) : null);
  registerAgenticDone(flowId, () => true);
  registerAgenticFinish(flowId, (run) => finishEditorTurn(run, flowId));
  registerAgenticFollowUps(flowId, (run, message, { previous }) => editorUndoReply(run, message, previous));
}

/** The record a conversation is about, when it is an editor's. */
export function openEditorRecord(run: AgentRun): { flowId: string; record: string } | null {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  return parsed && READERS.has(parsed.flowId) && parsed.record ? { flowId: parsed.flowId, record: parsed.record.split("@")[0]! } : null;
}

/**
 * What a tool changed, once: the short sentence the model gave for it, else `otherwise`. Beside an open editor the reply
 * itself says it, so finishEditorTurn leaves this list empty there; anywhere else it is under "What changed".
 */
export function noteChange(run: AgentRun, otherwise: string) {
  const own = cleanText(run.scratch.changeSummary).replace(/\s+/g, " ").slice(0, 120), note = own ? own.charAt(0).toUpperCase() + own.slice(1) : otherwise;
  if (!note || run.changeLog.some((entry) => plain(entry) === plain(note))) return;
  // One general line per turn is enough, and none where a sentence already says it.
  const general = asArray(run.scratch.generalChangeNotes).map(cleanText);
  if (!own && run.changeLog.length) return;
  if (own && general.length) run.changeLog = run.changeLog.filter((entry) => !general.includes(entry));
  if (!own) run.scratch.generalChangeNotes = [...general, note];
  run.changeLog.push(note);
}
/** Something that happened in its own right (made, published, renamed): always said, beside whatever else changed. */
export function noteDone(run: AgentRun, sentence: string) {
  if (sentence && !run.changeLog.some((entry) => plain(entry) === plain(sentence))) run.changeLog.push(sentence);
}
/** The argument every editing tool takes for it (withChangeSummary puts it on the run). */
const changeSummaryProp: JsonObject = { type: "string", description: "What is different now, in a few plain words as the person would say it (\"Added a 10-year warranty\"). At most 80 characters." };

/** An editing tool's arguments with `summary`, and the arguments without it once it is on the run for noteChange. */
export const summarized = (properties: JsonObject): JsonObject => ({ ...properties, summary: changeSummaryProp });
export function takeSummary(run: AgentRun, args: JsonObject): JsonObject {
  const { summary, ...rest } = args;
  run.scratch.changeSummary = cleanText(summary);
  return rest;
}

/** After the reply is written: the ideas that fit the record as it is now, unless the reply asked something of its own. */
async function finishEditorTurn(run: AgentRun, flowId: string) {
  const open = openEditorRecord(run);
  if (!open || !run.ctx) return;
  const offered = run.renders.find((render) => render.type === "reply_options"), extra = asArray(run.scratch.extraReplies).map(cleanText).filter(Boolean);
  const own = asArray(offered?.suggested_replies).map(cleanText).filter((reply) => reply && !extra.includes(reply));
  if (!own.length && cleanText(offered?.display) !== "widget") {
    const record = await READERS.get(flowId)!(run.ctx, open.record, run).catch(() => null);
    if (record) {
      const agent = (await agenticFlow(run.ctx.orgId, flowId)).definition.agent!;
      const said = [cleanText(run.scratch.userMessage), ...await saidBefore(run)];
      replyOptions(run, editorIdeas(agent, record, said), cleanText(offered?.composer_placeholder) || "Say what to change...");
    }
  }
  // The reply says what changed: a second list of it under the reply would say it twice.
  run.scratch.changed = run.changeLog;
  run.changeLog = [];
}
async function saidBefore(run: AgentRun) {
  const thread = cleanText(run.scratch.threadId);
  if (!thread) return [];
  const { listAgentMessages } = await import("../agents/storage.js");
  return (await listAgentMessages(run.agentId, run.orgId, thread, { limit: 12 }).catch(() => [])).map(asObject).filter((message) => cleanText(message.role) === "user").map((message) => cleanText(message.content));
}

// ---- Undo --------------------------------------------------------------------------------------------------------------

const UNDO_COLLECTION = "assistant_editor_undo";
export const EDITOR_UNDO_REPLY = "Undo";
const EDITOR_REDO_REPLY = "Redo";
const EDITOR_TURN_RENDER = "editor_turn";
/** Saves a record's earlier definition again, through the same writer the editor uses, and answers its new revision. */
type Restore = (run: AgentRun, id: string, definition: JsonObject) => Promise<{ revision: number }>;
const RESTORES = new Map<string, Restore>();
export function registerEditorRestore(kind: string, restore: Restore) { RESTORES.set(kind, restore); }
const undoId = (kind: string, id: string) => `${kind}.${id}`.slice(0, 160);

/**
 * One save by the assistant: the definition as it was before the turn's first one is kept, with the revision the last one
 * made, so the reply's Undo puts it back while nobody changed it since. One is kept per record, the newest.
 * `wholeTurn`: `before` already says what the whole turn did.
 */
export async function rememberEdit(run: AgentRun, kind: string, id: string, before: JsonObject, revision: number, offer = EDITOR_UNDO_REPLY, wholeTurn = false) {
  const turns = asObject(run.scratch.editorTurns), key = undoId(kind, id), turn = cleanText(asObject(turns[key]).turn) || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const first = asObject(asObject(turns[key]).before), was = Object.keys(first).length && !wholeTurn ? first : before;
  run.scratch.editorTurns = { ...turns, [key]: { turn, before: was } };
  const kept = await upsertDocument(run.orgId, UNDO_COLLECTION, { id: key, data: { id: key, kind, record_id: id, turn, before: was, revision, offer, user_id: run.ctx?.userId || "", saved_at: new Date().toISOString() } }, { replace: true }).then(() => true, (error) => { console.error("[editor-assistant] what Undo needs could not be kept", error); return false; });
  // Without it there is nothing to go back to, so no Undo is offered.
  if (!kept) return;
  if (!run.renders.some((render) => render.type === EDITOR_TURN_RENDER && render.record_id === id)) run.renders.push({ type: EDITOR_TURN_RENDER, kind, record_id: id, turn });
  run.scratch.extraReplies = [...asArray(run.scratch.extraReplies).map(cleanText).filter((entry) => entry !== EDITOR_UNDO_REPLY && entry !== EDITOR_REDO_REPLY), offer];
  const options = run.renders.find((render) => render.type === "reply_options");
  if (options && cleanText(options.display) !== "widget") options.suggested_replies = [...asArray(options.suggested_replies).map(cleanText).filter((entry) => entry !== EDITOR_UNDO_REPLY && entry !== EDITOR_REDO_REPLY).slice(0, 3), offer];
  else if (!options) run.renders.push({ type: "reply_options", suggested_replies: [offer] });
}

/** "Undo" or "Redo" under a reply that changed the open record: answered without the model. Null for anything else. */
export async function editorUndoReply(run: AgentRun, message: string, previous: JsonObject | null): Promise<{ content: string } | null> {
  if (!/^(undo|redo|undo (that|it|this)|put it back|change it back)[.!]*$/i.test(cleanText(message)) || !previous) return null;
  const turns = asArray(asObject(previous.data).renders).map(asObject).filter((render) => render.type === EDITOR_TURN_RENDER);
  if (!turns.length) return null;
  let undone = 0, redo = false, problem = "";
  for (const entry of turns.slice(0, 4)) {
    const kind = cleanText(entry.kind), id = cleanText(entry.record_id), kept = asObject(asObject(await readDocument(run.orgId, UNDO_COLLECTION, undoId(kind, id)).catch(() => null)).data), restore = RESTORES.get(kind);
    if (!restore || cleanText(kept.turn) !== cleanText(entry.turn)) { problem = "It changed since then, so I left it as it is. Undo in the editor goes back step by step."; continue; }
    try {
      redo = cleanText(kept.offer) === EDITOR_REDO_REPLY;
      run.scratch.editorUndo = { key: undoId(kind, id), expected: Number(kept.revision || 0), offer: redo ? EDITOR_UNDO_REPLY : EDITOR_REDO_REPLY };
      await restore(run, id, asObject(kept.before));
      undone += 1;
    } catch (error) {
      problem = asObject(error).code === "editor_changed_since" ? "It changed since then, so I left it as it is. Undo in the editor goes back step by step." : "I couldn't undo that.";
    } finally { delete run.scratch.editorUndo; }
  }
  return { content: undone ? redo ? "Done: the change is back." : "Done: it's back to how it was." : problem || "I couldn't undo that." };
}
/** In a save: an Undo may only go over the revision its turn made, and its own save offers Redo. */
export function undoing(run: AgentRun, kind: string, id: string, revision: number) {
  const undo = asObject(run.scratch.editorUndo);
  if (cleanText(undo.key) !== undoId(kind, id)) return EDITOR_UNDO_REPLY;
  if (Number(undo.expected || 0) && Number(undo.expected) !== revision) throw Object.assign(new Error("It changed since then."), { code: "editor_changed_since" });
  return cleanText(undo.offer) || EDITOR_UNDO_REPLY;
}
