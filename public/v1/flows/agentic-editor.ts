// The agentic flow editor's conversation (GP-363; docs/architecture/flows.md, "Dev mode", "Talking to the editor").
//
// Development only, for the development tools audience (the dev console's audience, guidedDevAccess). The editor's chat
// column is the shared assistant (there is no flows agent) in a private conversation per person and flow, subject
// `agentic-editor:<flow id>`. While that conversation is open the prompt carries the flow's whole definition, where it
// lives (this organization's copy, or the library's `flow_template` entry) and its beginning conditions, so a question
// is answered without a tool round and a change is one: `agentic_editor_change` applies dotted-path changes to the
// stored definition, checks it with the contract and saves it at once where it lives. Every save is marked as an in-app
// tweak (`metadata.in_app_tweaks`, and the config library revision's note), and the editor hears of it immediately over
// the platform event stream (`flows.agentic-editor.<flow id>`, to that person), as it hears of every tool the agent
// runs, so the person sees what it is doing while it works.
//
// The beginning conditions (`agenticBeginning`) are what a conversation of the flow starts from: its subject, the
// opening lines (as a domain writes them for the record), the widget it opens on, the setup steps it ensures and
// whether they are answered, the flow it chains into, and the flow's part of the agent's prompt. Restarting a
// workspace's conversation (`restartAgenticConversation`) retires the conversation (kept, under another subject) so
// the next open starts again from the opening; answers already saved (setup steps, a run's step answers) are the
// organization's data and stay. Rolling it back to a message (`rollbackAgenticConversation`, GP-466) makes that message
// the last one: the later messages are deleted and the conversation's flow run goes back to where it was then.

import { appendAgentMessage, createAgentThread, getAgentsDatabase, listAgentMessages } from "../agents/storage.js";
import type { AgentProgressEvent, AgentRun, AgentTool } from "../agents/types.js";
import { cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { publishRealtimeEvent } from "../platform/realtime.js";
import { libraryEntry } from "../config-library/library.js";
import { libraryDevEnvironment } from "../config-library/access.js";
import { guidedDevAccess } from "../guided-experiences/dev.js";
import { findSharedThread, sharedThreadLock } from "../assistant/shared-conversations.js";
import { agenticFlowConversationContext, agenticOpeningLines, agenticRunId, agenticSetupSteps, agenticSubject, parseAgenticSubject, personalParts } from "./agentic.js";
import { flowDefinitionSchema } from "./contracts.js";
import { FLOW_TEMPLATE_KIND, readFlow, rollbackRun, saveFlow } from "./service.js";
import { listRunEvents, readHead, readRun } from "./storage.js";

export const EDITOR_SUBJECT = "agentic-editor:";
const ID = /^[A-Za-z0-9_.-]{1,80}$/;
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null));
const TWEAKS_KEPT = 30;

/** Development, and the development tools audience: everyone else gets 404 (not development) or 403. */
export async function requireAgenticEditor(ctx: PlatformAuthContext | null) {
  if (!libraryDevEnvironment()) throw notFound("not_found", "Not found.");
  if (!ctx || !(await guidedDevAccess(ctx)).editor) throw forbidden("agentic_editor_denied", "The agentic flow editor is for the development tools audience, in development.");
}
export const editorFlowOf = (subject: string) => subject.startsWith(EDITOR_SUBJECT) ? subject.slice(EDITOR_SUBJECT.length) : "";

/**
 * The definition the editor edits: this organization's copy (its newest version) when it has one, else the library's
 * `flow_template` entry (which may not play by itself yet).
 */
export async function editedFlow(orgId: string, flowId: string) {
  if (!ID.test(flowId)) throw badRequest("flow_id_invalid", "That flow id is not valid.");
  if (await readHead(orgId, flowId)) {
    const flow = await readFlow(orgId, flowId, { latest: true });
    return { where: "organization" as const, version: flow.version, revision: 0, definition: clone(flow.definition) as unknown as JsonObject, library: !!libraryEntry(FLOW_TEMPLATE_KIND, flowId) };
  }
  const entry = libraryEntry<JsonObject>(FLOW_TEMPLATE_KIND, flowId);
  if (!entry || !entry.data.definition) throw notFound("flow_not_found", "This flow does not exist.");
  return { where: "library" as const, version: 0, revision: entry.revision, definition: clone(object(entry.data.definition)), library: true };
}

// ── Changing a definition by path ────────────────────────────────────────────

export type EditorChange = { op?: "set" | "remove" | "insert"; path: string; value?: unknown };
const keysOf = (path: string) => cleanText(path).replace(/^definition\./, "").split(".").filter((key) => key !== "");
/**
 * Applies changes to a copy of the definition: `set` writes a value (objects and lists on the way are made), `remove`
 * takes a key out (an index out of a list), `insert` puts a value into a list before the index (`-` or the length: at
 * the end). Answers the new definition, or throws with the change that could not be applied.
 */
export function applyEditorChanges(definition: JsonObject, changes: EditorChange[]) {
  const next = clone(definition);
  for (const [index, change] of changes.entries()) {
    const keys = keysOf(change.path), op = change.op || "set";
    if (!keys.length) throw badRequest("agentic_editor_path", `Change ${index + 1} names no path.`);
    let at: unknown = next;
    for (const [depth, key] of keys.slice(0, -1).entries()) {
      const holder = at as Record<string, unknown>;
      if (holder[key] == null || typeof holder[key] !== "object") {
        if (op !== "set" && op !== "insert") throw badRequest("agentic_editor_path", `Change ${index + 1}: ${keys.slice(0, depth + 1).join(".")} does not exist.`);
        holder[key] = /^\d+$/.test(keys[depth + 1]!) || (op === "insert" && depth === keys.length - 2) ? [] : {};
      }
      at = holder[key];
    }
    const last = keys.at(-1)!;
    if (op === "insert") {
      const list = at as unknown[];
      if (!Array.isArray(list)) throw badRequest("agentic_editor_path", `Change ${index + 1}: ${keys.slice(0, -1).join(".")} is not a list.`);
      const position = last === "-" ? list.length : Number(last);
      if (!Number.isInteger(position) || position < 0 || position > list.length) throw badRequest("agentic_editor_path", `Change ${index + 1}: ${last} is not a place in that list.`);
      list.splice(position, 0, change.value);
    } else if (op === "remove") {
      if (Array.isArray(at)) { const position = Number(last); if (!Number.isInteger(position) || position < 0 || position >= at.length) throw badRequest("agentic_editor_path", `Change ${index + 1}: ${change.path} does not exist.`); at.splice(position, 1); }
      else if (at && typeof at === "object") delete (at as Record<string, unknown>)[last];
    } else {
      if (change.value === undefined) throw badRequest("agentic_editor_value", `Change ${index + 1} (${change.path}) has no value.`);
      (at as Record<string, unknown>)[last] = change.value;
    }
  }
  return next;
}

/** Marks a save as a tweak made in the app (Jack, GP-363): the newest last, the last 30 kept. */
export function markTweak(definition: JsonObject, tweak: { via: "agent" | "editor"; by: string; note: string; saved_to: string; at?: string }) {
  const metadata = object(definition.metadata);
  const list = Array.isArray(metadata.in_app_tweaks) ? metadata.in_app_tweaks.filter((entry) => entry && typeof entry === "object") : [];
  const entry = { at: tweak.at || new Date().toISOString(), via: tweak.via, by: cleanText(tweak.by).slice(0, 200), saved_to: tweak.saved_to, note: cleanText(tweak.note).slice(0, 500) || "Changed in the app." };
  return { ...definition, metadata: { ...metadata, in_app_tweaks: [...list, entry].slice(-TWEAKS_KEPT) } };
}

function issuesOf(definition: unknown) {
  const parsed = flowDefinitionSchema.safeParse(definition);
  return parsed.success ? [] : parsed.error.issues.slice(0, 14).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}

/**
 * Saves the agent's (or anyone's) changed definition where the editor's flow lives, marked as an in-app tweak:
 * `organization` (this organization's copy, a new published version; over a library default it makes the copy) or
 * `library` (the `flow_template` entry, every organization without a copy).
 */
export async function saveEditedFlow(ctx: PlatformAuthContext, flowId: string, input: { definition: JsonObject; note: string; saveTo?: "auto" | "organization" | "library"; via: "agent" | "editor" }) {
  await requireAgenticEditor(ctx);
  const current = await editedFlow(ctx.orgId, flowId);
  const target = !input.saveTo || input.saveTo === "auto" ? current.where : input.saveTo;
  const by = cleanText(ctx.identity?.email) || ctx.userId;
  const definition = markTweak(input.definition, { via: input.via, by, note: input.note, saved_to: target });
  const issues = issuesOf(definition);
  if (issues.length) return { ok: false as const, errors: issues };
  const note = `In-app ${input.via === "agent" ? "agent " : ""}tweak: ${cleanText(input.note).slice(0, 400) || "changed in the app"}`;
  if (target === "organization") {
    const saved = await saveFlow(ctx, { id: flowId, definition, publish: true, expected_version: current.where === "organization" ? current.version : 0 });
    return { ok: true as const, saved_to: "organization" as const, version: saved.version, revision: 0, definition: saved.definition as unknown as JsonObject, note, ...(saved.warnings ? { warnings: saved.warnings } : {}) };
  }
  const entry = libraryEntry<JsonObject>(FLOW_TEMPLATE_KIND, flowId);
  if (!entry) return { ok: false as const, errors: ["This flow has no library entry: save it for this organization."] };
  const { saveEntry } = await import("../config-library/writes.js");
  const result = await saveEntry({ kind: FLOW_TEMPLATE_KIND, id: flowId, data: { ...clone(entry.data), definition }, expected_revision: entry.revision, note },
    { kind: input.via === "agent" ? "agent" : "person", id: `${input.via === "agent" ? "in-app agent for " : ""}${by}`.slice(0, 200) });
  return { ok: true as const, saved_to: "library" as const, version: 0, revision: result.entry.revision, definition: object(result.entry.data.definition), note,
    ...(current.where === "organization" ? { warnings: ["This organization plays its own copy: the library change does not reach it."] } : {}) };
}

// ── The beginning conditions ─────────────────────────────────────────────────

type Subject = { document_id?: string; project_id?: string; contact_id?: string; form_id?: string; theme_id?: string; template_id?: string; call_script_id?: string; workflow_id?: string; page_id?: string };
/** What a conversation of the flow starts from, for this person and record (the open workspace's, if any). */
export async function agenticBeginning(ctx: PlatformAuthContext, flowId: string, subject: Subject) {
  await requireAgenticEditor(ctx);
  const edited = await editedFlow(ctx.orgId, flowId);
  const parsed = flowDefinitionSchema.safeParse(edited.definition);
  if (!parsed.success || parsed.data.kind !== "agentic" || !parsed.data.agent) throw badRequest("agentic_flow_not_agentic", "This flow is not an agentic flow.");
  const definition = parsed.data, agent = definition.agent!;
  const opening = await agenticOpeningLines(ctx, flowId, subject, agent.opening);
  const setupSteps = await agenticSetupSteps(ctx, { id: flowId, definition } as Parameters<typeof agenticSetupSteps>[1]).catch(() => []);
  let conversation = "", prompt = "", promptNote = "";
  try {
    conversation = agenticSubject(definition, flowId, subject, ctx.userId);
    // The prompt is the flow as it plays here (a library entry that does not play yet has none).
    prompt = await agenticFlowConversationContext(ctx, conversation);
    if (!prompt) promptNote = "This flow does not play here yet (a library entry without plays, or not agentic).";
  } catch (error) { promptNote = errorMessage(error); }
  return {
    flow_id: flowId, where: edited.where, version: edited.version, revision: edited.revision,
    subject: agent.subject || "none", conversation, record: { ...subject },
    open: agent.open || "", ensure: agent.ensure || [], next: agent.next || null,
    opening, written: JSON.stringify(opening) !== JSON.stringify(agent.opening),
    setup_steps: setupSteps.map((step) => ({ id: step.id, title: step.title.text, widget: step.widget, answered: step.answered, ensured: step.ensured })),
    prompt, ...(promptNote ? { prompt_note: promptNote } : {})
  };
}

/**
 * Restart (GP-363): the conversation of the flow and record is set aside, so the next open plays the opening again. A
 * chained conversation with a subject of its own (`continue_thread`, GP-377) is set aside for a new, empty one with that
 * subject, whose id is returned for the open to continue in.
 */
export async function restartAgenticConversation(ctx: PlatformAuthContext, flowId: string, subject: Subject & { continue_thread?: string }) {
  await requireAgenticEditor(ctx);
  const flow = await readFlow(ctx.orgId, flowId);
  if (flow.definition.kind !== "agentic") throw badRequest("agentic_flow_not_agentic", "This flow is not an agentic flow.");
  const subjectId = agenticSubject(flow.definition, flow.id, subject, ctx.userId);
  return getAgentsDatabase().transaction(async (database) => {
    const carried = cleanText(subject.continue_thread);
    const own = carried ? await database.prepare("SELECT * FROM agent_threads WHERE id=? AND agent_id=? AND organization_id=? AND (created_by_user_id=? OR COALESCE(created_by_user_id,'')='')").get(carried, "assistant", ctx.orgId, ctx.userId) as JsonObject | undefined : undefined;
    const chained = cleanText(own?.subject_id).startsWith(`${subjectId}@`) ? cleanText(own!.subject_id) : "";
    const existing = chained ? own! : await findSharedThread(database, ctx.orgId, ctx.userId, subjectId);
    if (existing) await database.prepare("UPDATE agent_threads SET subject_id=? WHERE id=?").run(`restarted:${new Date().toISOString()}:${cleanText(existing.subject_id) || subjectId}`.slice(0, 400), cleanText(existing.id));
    if (!chained) return "";
    return cleanText((await createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: chained, title: cleanText(existing!.title) }) as JsonObject).id);
  }, sharedThreadLock(ctx.orgId, subjectId));
}

/**
 * Roll back to a message (GP-466, flows.md "Dev mode"): the message becomes the conversation's last one. The messages
 * after it are deleted, and the conversation's flow run (agenticRunId: its position and step answers) goes back to its
 * last event at or before the message, through `rollbackRun` (effects that declare `undo` are undone, the rest listed
 * as kept; it refuses past a signature, a payment or an outcome, and then nothing is deleted). Setup steps answered
 * through their published actions are the organization's data and stay, as with Restart. A hand-off to another flow or
 * project among the later messages moved the conversation to that one's subject: that is refused (Restart instead).
 */
export async function rollbackAgenticConversation(ctx: PlatformAuthContext, flowId: string, input: { thread_id: string; message_id: string }) {
  await requireAgenticEditor(ctx);
  const database = getAgentsDatabase();
  const thread = object(await database.prepare("SELECT * FROM agent_threads WHERE id=? AND agent_id=? AND organization_id=? AND (created_by_user_id=? OR COALESCE(created_by_user_id,'')='')")
    .get(cleanText(input.thread_id), "assistant", ctx.orgId, ctx.userId));
  const conversation = cleanText(thread.subject_id), about = parseAgenticSubject(conversation);
  const owner = about ? personalParts(about.record) : null;
  if (!cleanText(thread.id) || !about || about.flowId !== flowId || (owner && owner.userId !== ctx.userId)) throw notFound("agentic_conversation_not_found", "This conversation was not found.");
  if (cleanText(thread.status) === "working") throw conflict("agent_thread_busy", "The agent is still answering; roll back once it has.");
  const messages = await listAgentMessages("assistant", ctx.orgId, cleanText(thread.id), { limit: 500 }) as JsonObject[];
  const at = messages.findIndex((message) => cleanText(message.id) === cleanText(input.message_id));
  if (at < 0) throw notFound("agentic_message_not_found", "This message is not in the conversation.");
  const target = messages[at]!, later = messages.slice(at + 1);
  if (!later.length) return { thread_id: cleanText(thread.id), dropped: 0, run: null };
  const handOff = later.some((message) => (Array.isArray(object(message.data).renders) ? object(message.data).renders as unknown[] : []).map(object)
    .some((render) => render.type === "agentic_flow_next" || render.type === "agentic_flow_project"));
  if (handOff) throw conflict("agentic_rollback_handoff", "After this message the conversation went on into another flow or project, so it cannot go back there. Roll back to a later message, or Restart.");
  // The run first: it may refuse, and then the conversation stays as it is.
  let run: JsonObject | null = null;
  const stored = await readRun(ctx.orgId, agenticRunId(ctx.orgId, ctx.userId, conversation));
  if (stored) {
    const all = await listRunEvents(ctx.orgId, stored.id), events = all.filter((event) => cleanText(object(event.state).step_id));
    const cutoff = cleanText(target.created_at);
    // The run starts just after the opening lines are written: a message before it goes back to its start.
    const point = events.filter((event) => event.at <= cutoff).at(-1) || events[0];
    const latest = all.at(-1);
    if (point && latest && point.seq !== latest.seq) {
      if (stored.status !== "open") throw conflict("flow_rollback_finished", "This conversation's flow has ended; its outcome is not rolled back. Restart instead.");
      const result = object(await rollbackRun(ctx, stored.id, { to_event: point.seq, reason: `Rolled back to message ${cleanText(target.id)} (dev)` }));
      run = { id: stored.id, to_event: point.seq, step_id: cleanText(object(result.run).step_id), ...object(result.rollback) };
    }
  }
  await database.transaction(async (tx) => {
    for (const message of later) await tx.prepare("DELETE FROM agent_messages WHERE id=? AND thread_id=? AND organization_id=?").run(cleanText(message.id), cleanText(thread.id), ctx.orgId);
    await tx.prepare("UPDATE agent_threads SET updated_at=? WHERE id=?").run(new Date().toISOString(), cleanText(thread.id));
  }, sharedThreadLock(ctx.orgId, conversation));
  return { thread_id: cleanText(thread.id), dropped: later.length, run };
}

// ── The editor's conversation ────────────────────────────────────────────────

/** The person's own conversation with the editor about a flow; `fresh` sets the last one aside and starts a new one. */
export async function ensureEditorConversation(ctx: PlatformAuthContext, flowId: string, options: { fresh?: boolean } = {}) {
  await requireAgenticEditor(ctx);
  await requireCapability(ctx, "apps.assistant");
  const edited = await editedFlow(ctx.orgId, flowId);
  const subject = `${EDITOR_SUBJECT}${flowId}`;
  const name = cleanText(object(edited.definition.agent).title) || cleanText(edited.definition.name) || flowId;
  const database = getAgentsDatabase();
  const thread = object(await database.transaction(async (tx) => {
    const existing = object(await tx.prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at DESC LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subject));
    if (cleanText(existing.id) && !options.fresh) return existing;
    if (cleanText(existing.id)) await tx.prepare("UPDATE agent_threads SET subject_id=? WHERE id=?").run(`agentic-editor-old:${new Date().toISOString()}:${flowId}`, cleanText(existing.id));
    return createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: subject, title: `Editing: ${name}`.slice(0, 80), created_by_user_id: ctx.userId });
  }, `agentic-editor-thread:${ctx.orgId}:${ctx.userId}:${flowId}`));
  let messages = await listAgentMessages("assistant", ctx.orgId, cleanText(thread.id), { limit: 80 });
  if (!messages.length) {
    await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", content: `Ask me anything about ${name}, or tell me what to change: its instructions, opening, steps, widgets or anything else. I save each change ${edited.where === "library" ? "to the library entry" : "to this organization's copy"} straight away, and Restart plays it from the beginning.`,
      data: { source: "agentic_editor_intro", suggested_replies: ["What does it do first?", "What are its beginning conditions?", "Shorten the opening line"] } });
    messages = await listAgentMessages("assistant", ctx.orgId, cleanText(thread.id), { limit: 80 });
  }
  return { thread, messages, where: edited.where };
}

const DEFINITION_INLINE = 40_000;
/** The editor's part of the prompt (and the access check for its thread, on every turn). */
export async function agenticEditorContext(ctx: PlatformAuthContext | null, subject: string) {
  const flowId = editorFlowOf(subject);
  if (!flowId) return "";
  await requireAgenticEditor(ctx);
  const edited = await editedFlow(ctx!.orgId, flowId);
  const json = JSON.stringify(edited.definition);
  const where = edited.where === "organization"
    ? `this organization's own copy (version ${edited.version}), which it plays instead of ${edited.library ? "the library entry" : "any default"}`
    : `the config library entry flow_template/${flowId} (revision ${edited.revision}): the platform default every organization without its own copy plays`;
  return `## Agentic flow editor (development)
You are the chat column of the development editor for the agentic flow "${cleanText(object(edited.definition.agent).title) || cleanText(edited.definition.name)}" (flow_id ${flowId}). You are talking with a FirstMate developer who is tuning this flow, not a customer: be direct and brief, use field names and ids when they help, and skip the usual customer-facing rules about plain language. Requests here are about this flow unless they say otherwise. In this conversation a plain reply is your answer: you do not need report_result.
Its definition lives in ${where}.
- Questions (what it does, what it says first, why the agent would do something): answer from the definition below and the beginning conditions; call agentic_editor_read only for the live beginning conditions (which setup steps this organization has answered, the opening as a domain writes it, the flow's part of the agent's prompt) or after the person says they edited it by hand.
- Changes: only when asked. Make the smallest change with ONE agentic_editor_change call (dotted paths from the definition root, e.g. agent.opening.0.content, steps.2.agent.say, agent.widgets.1.description; values are JSON). It checks the change with the flow contract and saves it at once where the flow lives, marked as an in-app tweak; the editor beside you reloads. If it returns errors, fix them and call it again. Say in one or two lines what you changed; they press Restart to replay the flow from its beginning.
- Keep ids, step ids, widget ids and answer keys stable unless asked; renaming a widget means renaming it everywhere it is named (agent.open, opening lines' widgets, steps' agent.widgets).
- Code (widgets' modules, domain tools, the player) is not changed here: say which file it is in (metadata.code_files names some) and that it needs a checkout.
Beginning conditions are what a conversation of this flow starts from: agent.subject (one conversation per document, project or the organization), agent.opening (the lines played in when the conversation is new, with their suggested_replies, composer_placeholder and inline widgets; a domain may write them from the record), agent.open (the widget shown first), agent.ensure (setup steps asked first while unanswered; "project": find the project first) and agent.next (the flow it chains into).
The agentic part of a flow: agent { title?, icon?, instructions (the agent's prompt in its conversation), open?, opening[], widgets[{ id, label, icon?, source, widget?, version?, config?, step?, setup_step?, description?, ask? }], ensure[], next?, subject }; each step has title and agent { say[], instructions?, widgets?, replies?[{ label, say?, open?, next? }], composer_placeholder?, done?[] }. Every widget named must be declared in agent.widgets.
${json.length <= DEFINITION_INLINE ? `The definition now (JSON; the editor shows the same):\n${json}` : `The definition is long (${json.length} characters): read it with agentic_editor_read.`}`;
}

function editorTool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name, description, parameters: { type: "object", properties, required, additionalProperties: false }, publication: { effect },
    async execute(run, args, key) {
      try {
        const flowId = editorFlowOf(cleanText(run.scratch.threadSubjectId || run.subjectId));
        if (!flowId) return toolError("This tool works only in the agentic flow editor's conversation.");
        await requireAgenticEditor(run.ctx);
        return await execute(run, { ...args, flow_id: flowId }, key);
      } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}

export const agenticEditorTools: AgentTool[] = [
  editorTool("agentic_editor_read", "The agentic flow editor (development): the flow's current definition, where it lives, and its live beginning conditions here (subject, opening lines as written for the record, the widget it opens on, the setup steps it ensures and whether this organization answered them, the flow's part of the agent's prompt).", {}, [], "read", async (run, args) => {
    const flowId = cleanText(args.flow_id);
    const edited = await editedFlow(run.ctx!.orgId, flowId);
    const beginning = await agenticBeginning(run.ctx!, flowId, {}).catch((error) => ({ error: errorMessage(error) }));
    return { flow_id: flowId, where: edited.where, version: edited.version, revision: edited.revision, definition: edited.definition, beginning: beginning as unknown as JsonObject };
  }),
  editorTool("agentic_editor_change", "The agentic flow editor (development): change the flow and save it at once where it lives (checked by the flow contract; marked as an in-app tweak). Give `changes` (preferred: small dotted-path edits from the definition root) or a complete replacement `definition`. Returns the new version or revision, or errors to fix.", {
    changes: { type: "array", description: "Edits applied in order.", items: { type: "object", properties: {
      op: { type: "string", enum: ["set", "remove", "insert"], description: "set (default): write the value; remove: take the key or list item out; insert: put the value into the list before the index (- for the end)." },
      path: { type: "string", description: "Dotted path, e.g. agent.opening.0.content, steps.1.agent.say, agent.widgets.-" },
      value: { type: "string", description: "The value as JSON (a string is \"quoted\"). Not for remove." } }, required: ["path"], additionalProperties: false } },
    definition: { type: "string", description: "Instead of changes: the complete definition as a JSON string." },
    note: { type: "string", description: "One line saying what changed and why (kept with the save)." },
    save_to: { type: "string", enum: ["auto", "organization", "library"], description: "auto (default): where it lives now. organization: this organization's copy (over a library default it makes one). library: the platform default." }
  }, ["note"], "write", async (run, args) => {
    const flowId = cleanText(args.flow_id);
    const current = await editedFlow(run.ctx!.orgId, flowId);
    let definition: JsonObject;
    if (cleanText(args.definition)) definition = object(parseJsonArg(args.definition, "definition"));
    else {
      const changes = (Array.isArray(args.changes) ? args.changes : []).map((change) => {
        const entry = object(change);
        const op = (["set", "remove", "insert"].includes(cleanText(entry.op)) ? cleanText(entry.op) : "set") as EditorChange["op"];
        let value: unknown = undefined;
        if (op !== "remove") { const raw = entry.value; try { value = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { value = raw; } }
        return { op, path: cleanText(entry.path), value } as EditorChange;
      });
      if (!changes.length) return toolError("Give changes or a definition.");
      definition = applyEditorChanges(current.definition, changes);
    }
    const saveTo = (["auto", "organization", "library"].includes(cleanText(args.save_to)) ? cleanText(args.save_to) : "auto") as "auto" | "organization" | "library";
    progress(run, { kind: "saving", label: "Saving the change" });
    const saved = await saveEditedFlow(run.ctx!, flowId, { definition, note: cleanText(args.note), saveTo, via: "agent" });
    if (!saved.ok) { progress(run, { kind: "refused", label: "The flow contract refused it", detail: saved.errors.slice(0, 3).join("; ") }); return { ok: false, errors: saved.errors }; }
    const render = { type: "agentic_editor_saved", flow_id: flowId, saved_to: saved.saved_to, version: saved.version, revision: saved.revision, note: cleanText(args.note).slice(0, 500) };
    run.renders.push(render);
    run.changeLog.push(`${cleanText(args.note) || "Changed the flow"} (${saved.saved_to === "library" ? `library r${saved.revision}` : `v${saved.version}`})`);
    // The editor reloads now, not when the turn ends.
    progress(run, { kind: "saved", label: saved.saved_to === "library" ? `Saved to the library (r${saved.revision})` : `Saved this organization's copy (v${saved.version})`, render });
    return { ok: true, saved_to: saved.saved_to, version: saved.version, revision: saved.revision, ...(saved.warnings ? { warnings: saved.warnings } : {}) };
  })
];
export const AGENTIC_EDITOR_TOOL_NAMES = new Set(agenticEditorTools.map((tool) => tool.name));

// ── What the person sees while the agent works ───────────────────────────────

const topicOf = (flowId: string) => `flows.agentic-editor.${flowId}`;
function progress(run: AgentRun, payload: JsonObject) {
  const flowId = editorFlowOf(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!flowId || !run.userId) return;
  void publishRealtimeEvent({ organization_id: run.orgId, topic: topicOf(flowId), user_ids: [run.userId], payload: { flow_id: flowId, at: Date.now(), ...payload } }).catch(() => null);
}
const LABELS: Record<string, string> = {
  agentic_editor_read: "Reading the flow and its beginning conditions", agentic_editor_change: "Changing the flow", flows_guide: "Reading the flow format",
  flows_get: "Reading a flow", flows_list: "Listing the flows", search_platform: "Searching", platform_search: "Searching the platform", platform_describe: "Reading how something works"
};
/** The shared assistant's progress (agents/runtime.ts onProgress), told to the editor while its conversation runs. */
export function agenticEditorProgress(run: AgentRun, event: AgentProgressEvent) {
  if (!editorFlowOf(cleanText(run.scratch.threadSubjectId || run.subjectId))) return;
  if (event.kind === "text") return progress(run, { kind: "text", label: event.text.slice(0, 600) });
  if (event.name === "report_result") return;
  if (event.kind === "tool_start") return progress(run, { kind: "tool_start", name: event.name, label: LABELS[event.name] || event.name.replace(/_/g, " ") });
  progress(run, { kind: "tool_end", name: event.name, ok: event.ok, label: LABELS[event.name] || event.name.replace(/_/g, " "), ...(event.error ? { detail: event.error.slice(0, 300) } : {}) });
}
