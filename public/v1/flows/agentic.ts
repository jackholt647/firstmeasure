// Agentic flows (GP-317, docs/architecture/flows.md, "Agentic flows"): a flow of kind `agentic` is played by the shared
// assistant in a workspace (libraries/flows/agentic.js) instead of step by step. This file is its server half: the
// conversation for a flow (kept with the record it is about, or the organization's, GP-331), its opening lines, the flow in the assistant's prompt
// while that conversation is open, and the two tools every agentic flow uses: showing one of its widgets and offering
// replies. The agent has every other assistant tool as anywhere; a domain (the proposal builder) adds its own tools and
// may answer an opening reply itself (registerAgenticPresets).
//
// Steps as widgets (GP-321): a widget can be one of the flow's own steps (`source: step`), its answers kept on the
// conversation's flow run (one per person and conversation, started here) and checked by runs.ts as in any flow, or a
// setup step (`source: setup_step`), answered through its published action. `agent.ensure` names setup steps the flow
// needs: while one is unanswered the prompt says so and the agent asks it as a widget, never by leaving the flow.
//
// Chaining (flows.md, "Chaining"): a flow names the agentic flow that follows it (`agent.next`); when its work is done the
// agent calls `agentic_flow_next`, whose render the workspace hands to its host and then opens the next flow in place.
//
// Ensuring a project (GP-342): a flow about a project that names `"project"` in `agent.ensure` (the report order) also
// opens without one, from the global assistant or a contact. Until it has one its conversation is the person's own
// (`agentic-flow:<flow>:~<user id>`), the prompt says to find the project first (the project picker widget, a search, or
// a new project), and agentic_flow_set_project / agentic_flow_new_project carry the conversation to the project's. The
// global assistant starts any agentic flow over the page with agentic_flow_start.
// A document flow may ensure a project too (GP-512, Documents' New): opened with no document, it is the person's own
// conversation, its opening asks which project (agenticProjectFirstOpening), and once one is picked the host makes the
// draft on that project and opens the flow on it, carrying the conversation (continue_thread) as a chain does.
//
// Switching (GP-390): the document flows (a proposal, an invoice, a change order, a completion certificate) are one family
// (registerAgenticSwitch). Started as one, the person can say they meant another ("actually it's an invoice"): the agent
// calls agentic_flow_switch, the workspace opens that flow in place, and the conversation goes on with everything said
// in it, renamed for the new flow. The flow a conversation was started from only sets the first premises.

import { createHash } from "node:crypto";
import { appendAgentMessage, listAgentMessages, getAgentsDatabase } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { replyOptions } from "../agents/reply-options.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { collectingBlocks, type FlowDefinition } from "./contracts.js";
import { readFlow } from "./service.js";
import { readRun, type FlowRun } from "./storage.js";
import { createSharedThread, findSharedThread, sharedThreadLock } from "../assistant/shared-conversations.js";

export const AGENTIC_SUBJECT = "agentic-flow:";
/** Who may open a blast's conversation: the send permission of the email run and the SMS broadcast (comms/blast.ts). */
export const AUTOMATION_CONVERSATION_PERMISSION = "manage_company_settings|view_projects|manage_projects";
const BLAST_SEND_PERMISSION = "send_comms|send_communications|manage_communications|manage_company_settings";
const ID = /^[a-z0-9][a-z0-9_.:-]{0,159}$/i;

type Subject = { document_id?: string; project_id?: string; contact_id?: string; form_id?: string; theme_id?: string; template_id?: string; call_script_id?: string; workflow_id?: string; page_id?: string; item_id?: string; piece_id?: string; presentation_id?: string; automation_key?: string; blast_key?: string; connection_key?: string; message_key?: string };
/**
 * The flow needs a project before its work (GP-342): `agent.ensure` names `"project"`, on a flow about a project, or about
 * a document (GP-512: its draft is made on the project once it is picked).
 */
export const ENSURE_PROJECT = "project";
export const ensuresProject = (flow: FlowDefinition) => (flow.agent?.subject === "project" || flow.agent?.subject === "document") && (flow.agent?.ensure || []).includes(ENSURE_PROJECT);
/** A document flow before it has its document (GP-512): the person's own conversation, about finding the project. */
const documentBeforeProject = (flow: FlowDefinition, record: string) => flow.agent?.subject === "document" && isPersonalRecord(record) && ensuresProject(flow);
/**
 * The record of a project flow's conversation before it has a project: the person's own, and about the contact it was
 * opened from, if any: `~<user id>[~<contact id>]` (GP-342).
 */
const PERSONAL = "~";
export const isPersonalRecord = (record: string) => record.startsWith(PERSONAL);
const personalRecord = (userId: string, contactId = "") => `${PERSONAL}${userId}${contactId && ID.test(contactId) ? `${PERSONAL}${contactId}` : ""}`;
export function personalParts(record: string) {
  if (!isPersonalRecord(record)) return null;
  const [userId = "", contactId = ""] = record.slice(PERSONAL.length).split(PERSONAL);
  return { userId, contactId };
}
/**
 * `agentic-flow:<flow id>[:<document or project id>]`: one conversation per flow and record (per organization without one,
 * GP-331). A flow that ensures a project and has none yet keeps the person's own, `:~<user id>` (GP-342).
 */
export function agenticSubject(flow: FlowDefinition & { id?: string }, flowId: string, subject: Subject, userId = "") {
  const kind = flow.agent?.subject || "none";
  let record = kind === "document" ? cleanText(subject.document_id) : kind === "project" ? cleanText(subject.project_id) : kind === "form" ? cleanText(subject.form_id) : kind === "theme" ? cleanText(subject.theme_id) : kind === "template" ? cleanText(subject.template_id) : kind === "call_script" ? cleanText(subject.call_script_id) : kind === "workflow" ? cleanText(subject.workflow_id) : kind === "web_page" ? cleanText(subject.page_id) : kind === "folder_document" ? cleanText(subject.item_id) : kind === "marketing_piece" ? cleanText(subject.piece_id) : kind === "presentation" ? cleanText(subject.presentation_id) : "";
  if (record && !ID.test(record)) throw badRequest("agentic_flow_subject_invalid", "That record id is not valid.");
  if (kind === "none" && flow.agent?.widgets.some(w=>w.source==="social_post") && cleanText(userId)) record = personalRecord(cleanText(userId));
  // The automation editor (docs/architecture/automation-editor.md): the person's own conversation about one automation,
  // `<user id>.<key>` (an inventory ref, or a new automation's key), never shared.
  // A blast (docs/architecture/blasts.md) is the same: the person's own conversation, `<user id>.<channel>.<key>`.
  // A custom connection (external-connections.md, "Custom connections"): the person's own conversation about one
  // connection, `<user id>.<key>` (the connection's id, or a new one's key until it has a draft).
  if (kind === "automation" || kind === "blast" || kind === "connection") {
    const key = cleanText(kind === "blast" ? subject.blast_key : kind === "connection" ? subject.connection_key : subject.automation_key);
    if (key && (!ID.test(key) || !cleanText(userId))) throw badRequest("agentic_flow_subject_invalid", `That ${kind} key is not valid.`);
    record = key ? `${cleanText(userId)}.${key}` : "";
  }
  if (!record && ensuresProject(flow) && cleanText(userId)) record = personalRecord(cleanText(userId), cleanText(subject.contact_id));
  // `person` (GP-680, notification settings): each person has one conversation of their own, never shared.
  // With a `message_key` (GP-746, the message editor), one per message: what was asked of one never reaches another.
  if (kind === "person" && cleanText(userId)) {
    const key = cleanText(subject.message_key);
    if (key && !ID.test(key)) throw badRequest("agentic_flow_subject_invalid", "That message key is not valid.");
    record = personalRecord(cleanText(userId), key);
  }
  if (kind !== "none" && !record) throw badRequest("agentic_flow_subject_required", `This flow works on a ${kind}: say which.`);
  return `${AGENTIC_SUBJECT}${flowId}${record ? `:${record}` : ""}`;
}
/**
 * A conversation carried into a flow and record whose own conversation is someone else's chat (GP-377: a second proposal
 * ordering its report on the same project) keeps its own: the subject is qualified with the carried thread's id,
 * `agentic-flow:<flow id>:<record>@<thread id>`, so it never meets the other one. The record stays the record.
 */
const CHAINED = "@";
/** The flow id and record of an agentic conversation's subject (and its chain qualifier, GP-377); null for any other conversation. */
export function parseAgenticSubject(subject: string) {
  if (!subject.startsWith(AGENTIC_SUBJECT)) return null;
  const [plain = "", chain = ""] = subject.slice(AGENTIC_SUBJECT.length).split(CHAINED);
  const [flowId = "", ...rest] = plain.split(":");
  return flowId ? { flowId, record: rest.join(":"), ...(chain ? { chain } : {}) } : null;
}

export async function agenticFlow(orgId: string, flowId: string) {
  const flow = await readFlow(orgId, flowId);
  if (flow.definition.kind !== "agentic" || !flow.definition.agent) throw badRequest("agentic_flow_not_agentic", "This flow is not an agentic flow.");
  return flow;
}
type AgenticFlow = Awaited<ReturnType<typeof agenticFlow>>;
/** The flow this one chains into (`agent.next`) and its header title; null when it names none or that flow is not agentic here. */
async function nextFlow(orgId: string, flow: AgenticFlow) {
  const next = flow.definition.agent!.next;
  if (!next || next.flow === flow.id) return null;
  const found = await agenticFlow(orgId, next.flow).catch(() => null);
  return found ? { id: found.id, title: next.label || found.definition.agent!.title || found.definition.name, label: next.label || "" } : null;
}
type WidgetRef = NonNullable<FlowDefinition["agent"]>["widgets"][number];
const PROJECT_PICKER = "project_picker";
/** The project picker's widget id in a flow that ensures a project (its own, else the one widgetsOf adds). */
const projectPickerOf = (flow: FlowDefinition) => flow.agent?.widgets.find((widget) => widget.source === "project_picker")?.id || PROJECT_PICKER;
/** What the workspace draws: the flow's agent (with a widget for each setup step it ensures) and its steps (titles, the agent's part). */
export function agenticFlowView(flow: AgenticFlow, setupSteps: AgenticSetupStep[] = []) {
  const definition = flow.definition;
  const agent = { ...definition.agent!, widgets: widgetsOf(flow, setupSteps) };
  return { id: flow.id, version: flow.version, name: definition.name, icon: definition.icon, color: definition.color, style: definition.style || { id: "agentic_workspace", params: {} }, agent,
    steps: definition.steps.map((step) => ({ id: step.id, title: step.title, ...(step.subtitle ? { subtitle: step.subtitle } : {}), ...(step.agent ? { agent: step.agent } : {}) })) };
}

/**
 * The flow's widgets for this person, and one for each setup step it ensures (or needs first) that no widget of its own
 * asks. A setup step widget the person may not answer is left out: they are never asked it.
 */
function widgetsOf(flow: AgenticFlow, setupSteps: AgenticSetupStep[]): WidgetRef[] {
  const answers = new Set(setupSteps.map((step) => step.id));
  const declared = flow.definition.agent!.widgets.filter((widget) => widget.source !== "setup_step" || answers.has(widget.setup_step || ""));
  const asked = new Set(declared.filter((widget) => widget.source === "setup_step").map((widget) => widget.setup_step));
  const added = setupSteps.filter((step) => !asked.has(step.id)).map((step): WidgetRef => ({
    id: step.widget, label: step.title.text.slice(0, 80), icon: "fa-circle-question", source: "setup_step", setup_step: step.id, show_title: false,
    description: `Asks the setup step "${step.title.text}".` }));
  // A flow that ensures a project finds it with the project picker (GP-512: a document flow need not declare it).
  const picker: WidgetRef[] = ensuresProject(flow.definition) && !declared.some((widget) => widget.source === "project_picker")
    ? [{ id: PROJECT_PICKER, label: "Project", icon: "fa-folder-open", source: "project_picker" }] : [];
  return [...declared, ...added, ...picker];
}

/**
 * The setup steps an agentic flow asks (its `setup_step` widgets) and ensures (`agent.ensure`), with the steps each needs
 * first, in the order to ask them; each says whether it is answered (a published read as the person, as a setup reads
 * it). A step the person may not answer is left out: they are never asked it, as in a setup.
 */
export type AgenticSetupStep = { id: string; version: number; widget: string; title: { key: string; text: string }; subtitle?: { key: string; text: string };
  ui: { widget: string; module?: string }; options: Record<string, unknown>; writes: { action: string; target: string }; answered: boolean; ensured: boolean };
export async function agenticSetupSteps(ctx: PlatformAuthContext, flow: AgenticFlow): Promise<AgenticSetupStep[]> {
  const agent = flow.definition.agent!;
  const widgetOf = new Map(agent.widgets.filter((widget) => widget.source === "setup_step" && widget.setup_step).map((widget) => [widget.setup_step!, widget.id]));
  // `"project"` is not a setup step (GP-342): the flow's project, ensured by the prompt and the project tools.
  const ensure = agent.ensure.filter((entry) => entry !== ENSURE_PROJECT);
  const wanted = [...new Set([...ensure, ...widgetOf.keys()])];
  if (!wanted.length) return [];
  const [{ missingSetupSteps }, { allowed, ensureGuidedDefinitions }] = await Promise.all([import("../guided-experiences/setup-steps.js"), import("../guided-experiences/service.js")]);
  ensureGuidedDefinitions();
  const may = (rules: Parameters<typeof allowed>[1]) => allowed(ctx, rules), cache = new Map<string, Promise<boolean>>(), answered = new Set<string>();
  // What ensure needs (and what that needs first), then the rest the widgets ask.
  const ensured = new Set((await missingSetupSteps(ctx, ensure, may, new Set(), cache, { includeAnswered: true, answered })).map((step) => step.id));
  const steps = await missingSetupSteps(ctx, wanted, may, new Set(), cache, { includeAnswered: true, answered });
  return steps.map((step) => ({ id: step.id, version: step.version, widget: widgetOf.get(step.id) || `setup_step.${step.id}`, title: step.title, ...(step.subtitle ? { subtitle: step.subtitle } : {}),
    ui: { widget: step.ui.widget, ...(step.ui.module ? { module: step.ui.module } : {}) }, options: { ...step.options }, writes: { action: step.writes.action, target: step.writes.target },
    answered: answered.has(step.id), ensured: ensured.has(step.id) }));
}

/**
 * The conversation's flow run (flows.md, "Steps as widgets"): one per person and conversation, started the first time a
 * flow with `step` widgets opens, with an id made from the conversation so every request finds the same one. Its answers
 * are checked and saved by runs.ts as in any flow; an agentic run goes to any step and ends only with an outcome. Someone
 * who may not play flows gets none (the flow's step widgets say they are unavailable).
 */
export const agenticRunId = (orgId: string, userId: string, subjectId: string) => `flowrun_${createHash("sha256").update(`agentic:${orgId}:${userId}:${subjectId}`).digest("hex").slice(0, 32)}`;
const hasStepWidgets = (flow: AgenticFlow) => flow.definition.agent!.widgets.some((widget) => widget.source === "step");
async function ensureAgenticRun(ctx: PlatformAuthContext, flow: AgenticFlow, subjectId: string, threadId: string, subject: Subject) {
  if (!hasStepWidgets(flow)) return null;
  const { canPlayFlows, startRun } = await import("./runs.js");
  if (!canPlayFlows(ctx)) return null;
  const id = agenticRunId(ctx.orgId, ctx.userId, subjectId);
  const existing = await readRun(ctx.orgId, id);
  if (existing) return existing;
  const projectId = cleanText(subject.project_id), documentId = cleanText(subject.document_id);
  try {
    await startRun(ctx, { flow_id: flow.id, source: { kind: "agentic", ...(projectId ? { project_id: projectId } : {}) } },
      { id, subject: { thread_id: threadId, conversation: subjectId, ...(documentId ? { document_id: documentId } : {}) } });
  } catch (error) {
    // Two windows opening it at once: the other one started it.
    if (!(await readRun(ctx.orgId, id))) throw error;
  }
  return readRun(ctx.orgId, id);
}
/** What the workspace and the agent are told of the run: where it is and the answers, by step. */
function runSummary(flow: AgenticFlow, run: FlowRun | null) {
  if (!run) return null;
  const answered: Record<string, Record<string, unknown>> = {};
  for (const step of flow.definition.steps) {
    const given = Object.fromEntries(collectingBlocks(step).filter((block) => run.answers[block.key] !== undefined).map((block) => [block.key, run.answers[block.key]]));
    if (Object.keys(given).length) answered[step.id] = given;
  }
  return { id: run.id, revision: run.revision, status: run.status, step_id: run.step_id, flow_version: run.flow_version, answered };
}

/**
 * The conversation for an agentic flow and its record, made with the opening lines the first time (or again, while
 * nobody has written in it, when the flow's opening changed). Returns the thread and the flow's view.
 *
 * Its scope is the scope of what the flow sets (GP-331, global-assistant.md "Conversation scope"): a flow about a document
 * keeps one conversation with that document, a flow about a project one with that project, and a flow about neither
 * (an organization's setup) one for the organization; everyone who opens it opens the same thread. The flow's run (its
 * step answers) stays each person's own (agenticRunId).
 *
 * Opened again (`reopen`, the workspace's first read; never its refreshes) after someone has written in it, the agent asks
 * how it can help, once: a reopen line nobody answered is taken out and said again, never stacked.
 */
type OpeningLine = NonNullable<FlowDefinition["agent"]>["opening"][number];
/** A flow's opening written from its record (the data's lines are the default, passed in). */
const OPENINGS = new Map<string, (ctx: PlatformAuthContext, subject: Subject, lines: OpeningLine[]) => Promise<OpeningLine[]>>();
export function registerAgenticOpening(flowId: string, opening: (ctx: PlatformAuthContext, subject: Subject, lines: OpeningLine[]) => Promise<OpeningLine[]>) { OPENINGS.set(flowId, opening); }
/** The opening lines for a record: the domain's (registerAgenticOpening), else the data's. */
export function agenticOpeningLines(ctx: PlatformAuthContext, flowId: string, subject: Subject, lines: OpeningLine[]) {
  return (OPENINGS.get(flowId)?.(ctx, subject, lines) ?? Promise.resolve(lines)).catch(() => lines);
}
/**
 * What a domain adds to the flow's prompt on every turn (GP-342: the report order's project, its address and report, and
 * what the company may order). `record` is the conversation's record ("" or a personal one before a project is picked).
 */
type About = { project_id?: string; contact_id?: string; document_id?: string; form_id?: string; theme_id?: string; template_id?: string; call_script_id?: string; workflow_id?: string; page_id?: string; item_id?: string; piece_id?: string; presentation_id?: string; automation_key?: string; blast_key?: string; connection_key?: string; message_key?: string };
const CONTEXTS = new Map<string, (ctx: PlatformAuthContext, about: About) => Promise<string>>();
export function registerAgenticContext(flowId: string, context: (ctx: PlatformAuthContext, about: About) => Promise<string>) { CONTEXTS.set(flowId, context); }
/**
 * What a conversation's record is about: its project, or (before it has one) the contact it was opened from (GP-342); a
 * flow about a document, the document (GP-395: a change order's or a completion certificate's draft).
 */
export function agenticAbout(flow: FlowDefinition, record: string): About {
  const personal = personalParts(record);
  if (personal && flow.agent?.subject === "person") return personal.contactId ? { message_key: personal.contactId } : {};
  if (personal) return personal.contactId ? { contact_id: personal.contactId } : {};
  if (flow.agent?.subject === "document" && record) return { document_id: record };
  // GP-584: the form builder's conversation is about one website form.
  if (flow.agent?.subject === "form" && record) return { form_id: record };
  // The theme workspace's conversation is about one document theme (documents/theme-flow.ts).
  if (flow.agent?.subject === "theme" && record) return { theme_id: record };
  // The template workspace's conversation is about one document template (documents/template-flow.ts).
  if (flow.agent?.subject === "template" && record) return { template_id: record };
  // The call script workspace's is about one call script (comms/calls/script-agent.ts, GP-706).
  if (flow.agent?.subject === "call_script" && record) return { call_script_id: record };
  // The workflow workspace's is about one document workflow (documents/workflows/workflow-flow.ts, GP-709).
  if (flow.agent?.subject === "workflow" && record) return { workflow_id: record };
  // The page workspace's conversation is about one website or portal page (websites/page-flow.ts).
  if (flow.agent?.subject === "web_page" && record) return { page_id: record };
  // A marketing piece's (documents/marketing/piece-flow.ts) and a presentation's (documents/modules/presentation-flow.ts), GP-755.
  if (flow.agent?.subject === "folder_document" && record) return { item_id: record };
  if (flow.agent?.subject === "marketing_piece" && record) return { piece_id: record };
  if (flow.agent?.subject === "presentation" && record) return { presentation_id: record };
  if (flow.agent?.subject === "automation" && record) return { automation_key: record.slice(record.indexOf(".") + 1) };
  if (flow.agent?.subject === "blast" && record) return { blast_key: record.slice(record.indexOf(".") + 1) };
  if (flow.agent?.subject === "connection" && record) return { connection_key: record.slice(record.indexOf(".") + 1) };
  return flow.agent?.subject === "project" && record ? { project_id: record } : {};
}
export const AGENTIC_REOPEN_SOURCE = "agentic_flow_reopen";
const reopenLine = (kind: string) => kind === "document" ? "How can I help you edit this?" : "How can I help you with this?";
/**
 * Whether a flow's work is done (GP-370), for the line said when its conversation is opened again: a domain answers
 * from its record and the last message's data (a proposal generated, a report ordered); null leaves it to the message.
 */
type AgenticDone = (ctx: PlatformAuthContext, about: { flowId: string; record: string }, data: JsonObject) => Promise<boolean | null> | boolean | null;
const DONES = new Map<string, AgenticDone>();
export function registerAgenticDone(flowId: string, done: AgenticDone) { DONES.set(flowId, done); }
/**
 * The agentic flow working on a document (`metadata.agentic_flow_id`, GP-331) and whether its work is done (GP-372: the
 * Docs tab shows "In progress" on the document until it is). Done is the flow's own rule (registerAgenticDone, asked with
 * no message); a flow without one is done once the document leaves draft, as a sent or signed one always is.
 */
export async function documentAgenticFlow(ctx: PlatformAuthContext, document: JsonObject) {
  const flowId = cleanText(asObject(document.metadata).agentic_flow_id), record = cleanText(document.id);
  if (!flowId || !record) return null;
  if (cleanText(document.status || "draft") !== "draft") return { flow_id: flowId, done: true };
  const done = await Promise.resolve(DONES.get(flowId)?.(ctx, { flowId, record }, {}) ?? null).catch(() => null);
  return { flow_id: flowId, done: done === true };
}
/** What opening a flow's conversation again says when its work is done (GP-390), instead of "How can I help ..."; null leaves that. */
const REOPENS = new Map<string, (ctx: PlatformAuthContext, about: { flowId: string; record: string }) => Promise<OpeningLine | null>>();
export function registerAgenticReopen(flowId: string, reopen: (ctx: PlatformAuthContext, about: { flowId: string; record: string }) => Promise<OpeningLine | null>) { REOPENS.set(flowId, reopen); }
/** What a message asks with, as its renders leave it: the widgets still open (a later close takes one away), its replies and upload. */
export function agenticAskedWith(data: JsonObject) {
  const renders = (Array.isArray(data.renders) ? data.renders : []).map(asObject);
  const open = new Map<string, JsonObject>();
  for (const render of renders) if (render.type === "agentic_widget") {
    open.delete(cleanText(render.widget));
    if (!render.close) open.set(cleanText(render.widget), render);
  }
  return [...open.values(), ...renders.filter((render) => render.type === "reply_options" || render.type === "upload_offer")];
}
/**
 * Opened again in the middle of something (GP-370): the last question is asked again, with its replies, placeholder and
 * widgets, so the widget comes back; after the work is done (or a message that asks nothing, or a handoff to the next
 * flow) it is "How can I help ...". Either line is marked AGENTIC_REOPEN_SOURCE, so the next opening replaces it.
 */
async function reopenMessage(ctx: PlatformAuthContext, flow: AgenticFlow, record: string, question: JsonObject | null) {
  const data = asObject(question?.data), asked = agenticAskedWith(data);
  const asks = !!question && (asked.length > 0 || (Array.isArray(data.suggested_replies) && data.suggested_replies.length > 0) || !!data.upload)
    && !(Array.isArray(data.renders) ? data.renders : []).map(asObject).some((render) => render.type === "agentic_flow_next");
  const done = asks && await Promise.resolve(DONES.get(flow.id)?.(ctx, { flowId: flow.id, record }, data) ?? null).catch(() => null) === true;
  const marked = { source: AGENTIC_REOPEN_SOURCE, flow_id: flow.id, flow_version: flow.version };
  // A domain may say what opening it again starts (GP-390: Generate Invoice after an invoice was made starts the next one).
  const own = !asks || done ? await Promise.resolve(REOPENS.get(flow.id)?.(ctx, { flowId: flow.id, record }) ?? null).catch(() => null) : null;
  if (own) return { content: own.content, data: { ...marked, ...(own.suggested_replies?.length ? { suggested_replies: own.suggested_replies } : {}), ...(own.composer_placeholder ? { composer_placeholder: own.composer_placeholder } : {}),
    ...(own.widgets?.length ? { renders: own.widgets.map((widget) => ({ type: "agentic_widget", widget, inline: true })) } : {}) } };
  if (!asks || done) return { content: reopenLine(flow.definition.agent!.subject || "none"), data: { ...marked, composer_placeholder: "Say what to change" } };
  return { content: String(question!.content), data: { ...marked, ...(cleanText(data.source) ? { repeats: cleanText(data.source) } : {}),
    ...(Array.isArray(data.suggested_replies) && data.suggested_replies.length ? { suggested_replies: data.suggested_replies } : {}),
    ...(cleanText(data.composer_placeholder) ? { composer_placeholder: cleanText(data.composer_placeholder) } : {}),
    ...(data.upload ? { upload: data.upload } : {}),
    ...(asked.length ? { renders: asked } : {}) } };
}

export async function ensureAgenticFlowConversation(ctx: PlatformAuthContext, flowId: string, subject: Subject & { continue_thread?: string; reopen?: boolean; switch?: boolean } = {}) {
  await requireCapability(ctx, "apps.assistant");
  const flow = await agenticFlow(ctx.orgId, flowId);
  const agent = flow.definition.agent!;
  const subjectId = agenticSubject(flow.definition, flow.id, subject, ctx.userId);
  const title = (agent.title || flow.definition.name).slice(0, 80);
  // A domain may write the opening from what it knows (GP-317: the proposal asks about the roof the measurements show).
  // A document flow with no document yet asks which project first (GP-512): its own opening is about the document.
  const beforeProject = documentBeforeProject(flow.definition, parseAgenticSubject(subjectId)?.record || "");
  const lines = beforeProject ? agenticProjectFirstOpening(flow) : await agenticOpeningLines(ctx, flow.id, subject, agent.opening);
  const opening = lines.map((line) => ({ content: line.content, data: {
    source: "agentic_flow_opening", flow_id: flow.id, flow_version: flow.version,
    ...(line.suggested_replies?.length ? { suggested_replies: line.suggested_replies } : {}),
    ...(line.composer_placeholder ? { composer_placeholder: line.composer_placeholder } : {}),
    ...(line.upload ? { upload: line.upload } : {}),
    ...(line.widgets?.length ? { renders: line.widgets.map((widget) => ({ type: "agentic_widget", widget, inline: true })) } : {})
  } }));
  const signature = JSON.stringify(opening.map((line) => [line.content, line.data.suggested_replies || [], line.data.composer_placeholder || "", line.data.renders || []]));
  let fresh = false, reopened = false, question: JsonObject | null = null, conversationId = subjectId, carriedFrom = "";
  const thread = asObject(await getAgentsDatabase().transaction(async (database) => {
    // The conversation the person is in (`continue_thread`): an agentic flow conversation they may open (theirs, or one
    // kept with what its flow set). Someone's own before it has a project (GP-342) is carried only by that person.
    const carried = cleanText(subject.continue_thread);
    const before = carried ? asObject(await database.prepare("SELECT * FROM agent_threads WHERE id=? AND agent_id=? AND organization_id=? AND (created_by_user_id=? OR COALESCE(created_by_user_id,'')='')").get(carried, "assistant", ctx.orgId, ctx.userId)) : {};
    const from = parseAgenticSubject(cleanText(before.subject_id));
    const own = cleanText(before.id) && from && (!isPersonalRecord(from.record) || personalParts(from.record)?.userId === ctx.userId) ? before : null;
    // Already this flow's and record's (GP-377: a chained conversation with its own subject, read again): it is the one.
    const here = parseAgenticSubject(subjectId);
    let existing = own && from!.flowId === here?.flowId && from!.record === here.record ? own : await findSharedThread(database, ctx.orgId, ctx.userId, subjectId);
    // Carried here (a project just picked, GP-342; a chain) while this record's own conversation is another one: the
    // conversation the person is in goes on, never that one (GP-377: we never jump from one chat to another). Only its
    // opening, it goes; someone wrote in it, it stays as it is and the carried one takes a subject of its own.
    if (existing && own && cleanText(own.id) !== cleanText(existing.id)) {
      const roles = (await database.prepare("SELECT role, data_json FROM agent_messages WHERE thread_id=?").all(cleanText(existing.id))).map(asObject);
      if (roles.every((message) => cleanText(message.role) === "assistant" && cleanText(asObject(safeJson(message.data_json)).source) === "agentic_flow_opening")) {
        await database.prepare("DELETE FROM agent_messages WHERE thread_id=?").run(cleanText(existing.id));
        await database.prepare("DELETE FROM agent_threads WHERE id=?").run(cleanText(existing.id));
      } else conversationId = `${subjectId}${CHAINED}${cleanText(own.id)}`;
      existing = null;
    }
    // Something new is a new conversation (`starts_over`): one already written in is kept under a subject of its own.
    if (existing && !own && agent.starts_over && subject.reopen && cleanText(existing.status) !== "working") {
      const id = cleanText(existing.id);
      if (await database.prepare("SELECT id FROM agent_messages WHERE thread_id=? AND role='user' LIMIT 1").get(id)) {
        await database.prepare("UPDATE agent_threads SET subject_id=? WHERE id=?").run(`${subjectId}${CHAINED}${id}`, id);
        existing = null;
      }
    }
    if (existing) {
      const id = cleanText(existing.id);
      const messages = (await database.prepare("SELECT id, role, content, data_json FROM agent_messages WHERE thread_id=? ORDER BY created_at, id").all(id)).map(asObject);
      const sourceOf = (message: JsonObject | undefined) => cleanText(asObject(safeJson(message?.data_json)).source);
      const untouched = messages.every((message) => cleanText(message.role) === "assistant" && sourceOf(message) === "agentic_flow_opening");
      const stored = JSON.stringify(messages.map((message) => { const data = asObject(safeJson(message.data_json)); return [String(message.content), data.suggested_replies || [], cleanText(data.composer_placeholder), data.renders || []]; }));
      if (untouched && stored !== signature) {
        await database.prepare("DELETE FROM agent_messages WHERE thread_id=?").run(id);
        fresh = true;
        return existing;
      }
      // Reopened after someone wrote in it, while the agent is not mid-answer and has the last word.
      const last = messages.at(-1);
      if (subject.reopen && !untouched && cleanText(existing.status) !== "working" && cleanText(last?.role) === "assistant") {
        // Every one of them at the end: opened in two places at once, it was said twice.
        for (let at = messages.length - 1; at >= 0 && sourceOf(messages[at]) === AGENTIC_REOPEN_SOURCE; at -= 1) await database.prepare("DELETE FROM agent_messages WHERE id=?").run(cleanText(messages[at]!.id));
        // The question asked again is the last one the flow said itself (a repeat of a repeat repeats the original).
        const said = messages.filter((message) => sourceOf(message) !== AGENTIC_REOPEN_SOURCE).at(-1);
        question = cleanText(said?.role) === "assistant" ? { content: said!.content, data: asObject(safeJson(said!.data_json)) } : null;
        reopened = true;
      }
      return existing;
    }
    fresh = true;
    // Chained (GP-317): the flow before this one hands its conversation on (`own`); it takes this flow's subject, so the
    // prompt is this flow's from now on, and the chat goes on. It keeps its title (Jack, GP-366: a proposal that orders a
    // report is still the proposal; the workspace's header is the conversation's title).
    // Switched to another document flow (GP-390): it is that flow's work now, so it takes that flow's title too.
    if (own) {
      carriedFrom = from!.flowId;
      const named = subject.switch === true ? title : cleanText(own.title);
      await database.prepare("UPDATE agent_threads SET subject_id=?, created_by_user_id=NULL, title=? WHERE id=?").run(conversationId, named, cleanText(own.id));
      return { ...own, subject_id: conversationId, created_by_user_id: null, title: named };
    }
    return createSharedThread({ orgId: ctx.orgId, branchId: ctx.branchId, subjectId, title });
  }, sharedThreadLock(ctx.orgId, subjectId)));
  // The conversation's own subject (GP-377: a carried one may have its own); its run is kept with it.
  conversationId = cleanText(thread.subject_id) || subjectId;
  // Carried from New, where the person said what to make (`starts_over`): that goes on here, so nobody asks again.
  if (fresh && carriedFrom && (await agenticFlow(ctx.orgId, carriedFrom).catch(() => null))?.definition.agent?.starts_over
    && (await listAgentMessages("assistant", ctx.orgId, cleanText(thread.id))).some((message) => cleanText(asObject(message).role) === "user")) fresh = false;
  if (fresh) {
    // One millisecond apart, so the lines keep their order.
    const at = Date.now();
    for (const [index, line] of opening.entries()) await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", content: line.content, created_at: new Date(at + index).toISOString(), data: line.data });
  }
  if (reopened) {
    const line = await reopenMessage(ctx, flow, parseAgenticSubject(conversationId)?.record || "", question);
    await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", ...line });
  }
  if (agent.subject === "document" && !VIEWERS.has(flow.id)) await rememberDocumentFlow(ctx, cleanText(subject.document_id), flow.id);
  const setupSteps = await agenticSetupSteps(ctx, flow);
  const run = await ensureAgenticRun(ctx, flow, conversationId, cleanText(thread.id), subject);
  return { thread, flow: agenticFlowView(flow, setupSteps), run: runSummary(flow, run), setup_steps: setupSteps };
}
/** The opening of a document flow started with no document (GP-512): which project it is for, with the project picker. */
export function agenticProjectFirstOpening(flow: AgenticFlow): OpeningLine[] {
  const label = SWITCHES.get(flow.id)?.label;
  return [{ content: `${label ? `Let's make a new ${label}. ` : ""}Which project is it for? Pick it from the list, or tell me and I'll find it.`,
    widgets: [projectPickerOf(flow.definition)], suggested_replies: ["It's a new one"], composer_placeholder: "Or tell me which project..." }];
}
/** Flows that only look at a document (GP-577, the agentic document viewer): never remembered on it as its flow. */
const VIEWERS = new Set<string>();
export function registerAgenticDocumentViewer(flowId: string) { VIEWERS.add(flowId); }
/**
 * The document remembers the agentic flow working on it (`metadata.agentic_flow_id`, GP-331), so opening it again opens
 * that flow and its conversation (documents/project.js). The last flow to open it wins; a sent or signed document keeps
 * the one it had.
 */
async function rememberDocumentFlow(ctx: PlatformAuthContext, documentId: string, flowId: string) {
  if (!documentId) return;
  try {
    const { readDocumentInstance } = await import("../documents/storage.js");
    const document = await readDocumentInstance(ctx.orgId, documentId);
    if (cleanText(document.status || "draft") !== "draft" || cleanText(asObject(document.metadata).agentic_flow_id) === flowId) return;
    const { patchDocumentInstance } = await import("../documents/service.js");
    await patchDocumentInstance(ctx.orgId, documentId, { metadata: { agentic_flow_id: flowId } }, ctx);
  } catch (error) {
    if ((error as { code?: string })?.code !== "document_not_found") console.warn("[agentic-flow] could not record the flow on the document", documentId, error);
  }
}
const safeJson = (value: unknown) => { try { return JSON.parse(String(value || "{}")); } catch { return {}; } };

/** A conversation kept with a document is everyone's who may see it (GP-331): checked again on every turn. */
async function requireConversationAccess(ctx: PlatformAuthContext, flow: AgenticFlow, record: string) {
  if (flow.definition.agent?.widgets.some(w=>w.source==="social_post") && flow.definition.agent.subject==="none" &&
      personalParts(record)?.userId!==ctx.userId) throw forbidden("private_post_thread");
  // A person's own conversation (GP-680): theirs alone.
  if (flow.definition.agent!.subject === "person") {
    if (personalParts(record)?.userId !== ctx.userId) throw forbidden("permission_denied", "This conversation is someone else's.");
    return;
  }
  // The automation editor's conversation: the person's own, for those who may change automations or see leads (read only:
  // the fill tool needs manage_company_settings, automations/editor.ts).
  if (flow.definition.agent!.subject === "automation") {
    if (!hasPermission(ctx, AUTOMATION_CONVERSATION_PERMISSION)) throw forbidden("permission_denied", "Project access is required.");
    if (record && !record.startsWith(`${ctx.userId}.`)) throw forbidden("permission_denied", "This conversation is someone else's.");
    return;
  }
  // A custom connection's: the person's own, and only for those who may change company settings (every connection tool
  // needs it, integrations/service.ts `manage`).
  if (flow.definition.agent!.subject === "connection") {
    if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required.");
    if (record && !record.startsWith(`${ctx.userId}.`)) throw forbidden("permission_denied", "This conversation is someone else's.");
    return;
  }
  // A blast's: the person's own, and only for those who may send messages to customers.
  if (flow.definition.agent!.subject === "blast") {
    if (!hasPermission(ctx, BLAST_SEND_PERMISSION)) throw forbidden("permission_denied", "Permission to send messages to customers is required.");
    if (record && !record.startsWith(`${ctx.userId}.`)) throw forbidden("permission_denied", "This conversation is someone else's.");
    return;
  }
  // A form's conversation (GP-584) is for those who may change the company's forms, about a form of this organization.
  if (flow.definition.agent!.subject === "form" && record) {
    if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required.");
    await (await import("../forms/service.js")).getForm(ctx, record);
    return;
  }
  // A theme's conversation is for those who may change the company's themes, about a theme of this organization.
  if (flow.definition.agent!.subject === "theme" && record) {
    const { readThemeForEditing, requireThemeEditing } = await import("../documents/theme-drafts.js");
    await requireThemeEditing(ctx);
    await readThemeForEditing(ctx.orgId, record);
    return;
  }
  // A template's is for those who may change the company's document templates, about a template of this organization.
  if (flow.definition.agent!.subject === "template" && record) {
    const { readTemplateForEditing, requireTemplateEditing } = await import("../documents/template-drafts.js");
    await requireTemplateEditing(ctx);
    await readTemplateForEditing(ctx.orgId, record);
    return;
  }
  // A call script's is for those who may edit call scripts, about one of this organization's (GP-706).
  if (flow.definition.agent!.subject === "call_script" && record) {
    await (await import("../comms/calls/script-agent.js")).requireCallScriptEditing(ctx, record);
    return;
  }
  // A document workflow's is for those who may author workflows, about one of this organization's (GP-709).
  if (flow.definition.agent!.subject === "workflow" && record) {
    await (await import("../documents/workflows/workflow-flow.js")).requireWorkflowEditing(ctx, record);
    return;
  }
  // A web page's is for those who may change the company's websites, about a page of this organization.
  if (flow.definition.agent!.subject === "web_page" && record) {
    await (await import("../websites/page-flow.js")).requireWebPageEditing(ctx, record);
    return;
  }
  // A marketing piece's and a presentation's are for those who may change them, about one of this organization's (GP-755).
  if (flow.definition.agent!.subject === "marketing_piece" && record) {
    await (await import("../documents/marketing/piece-flow.js")).requirePieceEditing(ctx, record);
    return;
  }
  if (flow.definition.agent!.subject === "presentation" && record) {
    await (await import("../documents/modules/presentation-editing.js")).requirePresentationEditing(ctx, record);
    return;
  }
  if (flow.definition.agent!.subject !== "document" || !record || isPersonalRecord(record)) return;
  const [{ readDocumentInstance }, { requireDocumentDepartmentAccess }] = await Promise.all([import("../documents/storage.js"), import("../documents/service.js")]);
  const document = await readDocumentInstance(ctx.orgId, record).catch(() => null);
  if (document) requireDocumentDepartmentAccess(ctx, document, "view_projects");
}
/**
 * An agentic flow's conversation tries its canned answers before the assistant prepares the prompt (GP-356: a tap or a
 * finished question never waits for the model's context); the same access checks as the prompt's come first.
 */
export async function agenticFlowPresetFirst(run: AgentRun) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed) return false;
  if (!run.ctx) throw forbidden("agentic_flow_user", "Sign in to use this.");
  const flow = await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
  if (!flow) return false;
  await requireConversationAccess(run.ctx, flow, parsed.record);
  return true;
}

/** The flow in the assistant's prompt while its conversation is open: instructions, steps, widgets and the record. */
export async function agenticFlowConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  const parsed = parseAgenticSubject(subject);
  if (!parsed) return "";
  if (!ctx) throw forbidden("agentic_flow_user", "Sign in to use this.");
  let flow;
  try { flow = await agenticFlow(ctx.orgId, parsed.flowId); } catch { return ""; }
  const agent = flow.definition.agent!;
  await requireConversationAccess(ctx, flow, parsed.record);
  const personal = isPersonalRecord(parsed.record);
  const [noun, idKey] = agent.subject === "document" ? ["the document", "document_id"] : agent.subject === "form" ? ["the website form", "form_id"] : agent.subject === "theme" ? ["the document theme", "theme_id"] : agent.subject === "template" ? ["the document template", "template_id"] : agent.subject === "call_script" ? ["the call script", "call_script_id"] : agent.subject === "workflow" ? ["the document workflow", "workflow_id"] : agent.subject === "web_page" ? ["the website page", "page"] : agent.subject === "folder_document" ? ["the document", "item_id"] : agent.subject === "marketing_piece" ? ["the marketing piece", "piece"] : agent.subject === "presentation" ? ["the presentation", "presentation_id"] : ["the project", "project_id"];
  const record = agent.subject === "automation" || agent.subject === "blast" || agent.subject === "connection" ? "" : parsed.record && !personal ? `\nThis conversation is about ${noun} ${parsed.record}: pass that id (${idKey}) to tools that need it.` : "";
  // Ensuring a project (GP-342): before it has one, finding it is the first thing to do.
  const projectFirst = ensuresProject(flow.definition) && (personal || !parsed.record) ? `

This flow works on a project and does not have one yet. Before anything else, find out which project it is for, and say they can pick it on the right or just tell you:
- If the conversation names a contact (their projects are listed above, or ask), and they have one project, ask whether it is that one; with several, ask which, or whether it is a new project.
- Otherwise ask whether it is for an existing project or a new one, and show the project picker (agentic_flow_show widget "${projectPickerOf(flow.definition)}") with suggested replies such as "It's a new one".
- When they name it in words ("the Smith job", an address), find it yourself with search_platform or list_projects, and confirm when more than one matches.
- When you know it, call agentic_flow_set_project with its id; for a new project, ask its address (and name, if they want one) and call agentic_flow_new_project. The workspace then goes on about that project${agent.subject === "document" ? " (it makes the document on it)" : ""} and asks the next question itself: in that reply say only one short line ("Got it: <project>."), and do not ask anything else or show any other widget.${agent.subject === "document" ? "\n- There is no document yet: do nothing else of this flow (no other widget, no tool about the document) until the project is set." : ""}` : "";
  const domain = await (CONTEXTS.get(flow.id)?.(ctx, agenticAbout(flow.definition, parsed.record)) ?? Promise.resolve("")).catch(() => "");
  const setupSteps = await agenticSetupSteps(ctx, flow).catch(() => [] as AgenticSetupStep[]);
  const run = hasStepWidgets(flow) ? runSummary(flow, await readRun(ctx.orgId, agenticRunId(ctx.orgId, ctx.userId, subject)).catch(() => null)) : null;
  const asks = (widget: WidgetRef) => widget.source === "step" ? ` (asks the step "${flow.definition.steps.find((step) => step.id === widget.step)?.title || widget.step}"${run?.answered[widget.step || ""] ? ", answered" : ""})`
    : widget.source === "setup_step" ? ` (asks the setup step ${widget.setup_step}${setupSteps.find((step) => step.id === widget.setup_step)?.answered ? ", answered" : ""})`
    : widget.source === "guided_step" ? ` (a page of the setup ${String(widget.config?.experience)}${widget.config?.complete === true ? "; its Done finishes the setup" : ""})`
    : widget.source === "social_post" ? ` (social post ${String(widget.config?.section||"all")}. Use social-post.inspect with {} for format limits and account guidance, social-post.draft.read with slot "${flow.id}" for their saved copy. Unsaved edits may differ. agentic_flow_show set.social_caption and set.social_title write straight into the post the person sees, replacing it, so send the whole caption every time and make the change they ask for without asking them to accept it. Never send or schedule via set. A check with delivery "connected" is a network the organization connected in Settings › Connections: FirstMate posts there when the person posts or schedules. Every other network is a calendar reminder or the person's manual share. Only the person posts or schedules.)`
    : widget.source === "automations" ? " (their automations as CRM settings › Automations shows them: what happens to new leads, in every stage of each pipeline and to contacts, each in plain words with its on/off switch; they open one to change it or add a new one in it themselves; its Done says they are set)"
    : widget.source === "project_picker" ? " (the project picker: search, recent projects and New project; a pick goes on about that project by itself, New project tells you it is a new one)"
    : widget.source === "report_order" ? ` (the report order's ${String(widget.config?.section || "order")}: what the person picks there comes back as their message; when they answer in words instead, show it again with set)`
    : widget.source === "report_status" ? " (the project's measurement report: pending with expedite and cancel, or the 3D model once it is ready)"
    : widget.source === "payments_setup" ? " (Forward's payment application, full width: the person fills it in and links their bank account there; when they submit it they tell you \"I submitted the payments application\")" : "";
  // A document flow that has its document (GP-512) is past finding a project: its picker is not offered.
  const found = !!parsed.record && !personal;
  const widgets = widgetsOf(flow, setupSteps).filter((widget) => !(found && agent.subject === "document" && widget.source === "project_picker")).map((widget) => `- ${widget.id}: ${widget.label}${widget.description ? `: ${widget.description}` : ""}${asks(widget)}`).join("\n");
  const steps = flow.definition.steps.map((step, index) => `${index + 1}. ${step.title}${step.agent?.instructions ? `: ${step.agent.instructions}` : ""}${step.agent?.widgets?.length ? ` (widgets: ${step.agent.widgets.join(", ")})` : ""}`).join("\n");
  const value = (answer: unknown) => { const json = JSON.stringify(answer); return json.length > 160 ? `${json.slice(0, 157)}...` : json; };
  const answeredSteps = run ? Object.entries(run.answered).map(([stepId, answers]) => `- ${flow.definition.steps.find((step) => step.id === stepId)?.title || stepId}: ${Object.entries(answers).map(([key, answer]) => `${key} = ${value(answer)}`).join("; ")}`) : [];
  // Before a document flow has its project (GP-512) the project is the only question: its setup steps come after.
  const ensured = projectFirst && agent.subject === "document" ? [] : setupSteps.filter((step) => step.ensured);
  const next = await nextFlow(ctx.orgId, flow);
  // Only the document flows this organization has (an agentic flow here).
  const switches = (await Promise.all(switchesFrom(flow.id).map(async (entry) => (await agenticFlow(ctx.orgId, entry.flow).catch(() => null)) ? entry : null))).filter((entry): entry is AgenticSwitch => !!entry);
  const questions = setupSteps.length || run ? `

Questions as widgets: a step or setup step widget draws the question's own form on the right. Ask the question in your own words in your reply and show its widget with agentic_flow_show in the same reply; the person answers in the widget and their answer comes to you as their next message. Never ask them to type what a widget asks, and do not repeat a question that is answered unless they want to change it (show its widget again).${ensured.length ? `
This flow must know these before the work that needs them (ask each unanswered one by its widget, in this order, before anything else; never send the person to another setup):
${ensured.map((step) => `- ${step.title.text} (${step.id}): ${step.answered ? "answered" : `NOT ANSWERED: ask it now with agentic_flow_show widget "${step.widget}"`}`).join("\n")}` : ""}${answeredSteps.length ? `
Answered so far in this flow:
${answeredSteps.join("\n")}` : run ? "\nNo step of this flow is answered yet." : ""}` : "";
  return `## ${agent.title || flow.definition.name} (an agentic flow)
You are the left side of the "${agent.title || flow.definition.name}" workspace (flow ${flow.id}, version ${flow.version}). The right side shows one widget at a time; its header lists the widgets opened so far. There are no step numbers: never mention steps, say what you are doing. On a phone (the navigation metadata says layout: phone) there is no right side: every widget is drawn in the conversation under your message and the document opens full screen, so never say where a widget is on the screen ("on the right", "on the left"): name it ("pick one from the list", "the measurements").${record}${domain ? `\n${domain}` : ""}${projectFirst}
${agent.subject === "blast" ? `This conversation is this person's own, about this one blast: a "How can I help you ..." line means it was opened again, so pick up from what was done.` : agent.subject === "connection" ? `This conversation is this person's own, about this one connection: a "How can I help you ..." line means it was opened again, so pick up from what was done.` : agent.subject === "automation" ? `This conversation is this person's own, about this one automation: a "How can I help you ..." line, or your last question said again right after itself, means it was opened again, so pick up from what was done.` : personal ? "This conversation is personal to the person using this flow." : `This conversation is kept with what the flow sets and shared by everyone in the company who opens it: earlier messages may be someone else's, and a "How can I help you ..." line, or your last question said again right after itself, means it was opened again, so pick up from what was done.`}
${agent.instructions}

Steps to work through with the person, in order (skip what they do not need, go back when they ask):
${steps}

${editorStands(flow.definition) ? "The editor is beside this conversation all the time and shows every change by itself." : `Widgets (show one on the right with agentic_flow_show; it can also be a small card in your reply):
${widgets || "- none"}`}
Ask each question with agentic_flow_reply_options: up to 4 short answers to tap and a placeholder saying what else they can type.
Never use em dashes or en dashes in anything you write; use a comma, a colon or a new sentence.${questions}${next ? `

When this flow's work is done, call agentic_flow_next to go on to ${next.title}: the same workspace opens it and its own opening takes over, so say in one line what you did and that you are going on to it. Do not call it before the work is done or when the person wants to stay.` : ""}${switches.length ? `

Other documents (one conversation for all of them): how this conversation started only set where it began. When the person says they meant another kind of document ("actually I need an invoice", "this is a change order"), or the work they describe is plainly one, do not send them anywhere or ask them to start over: say "No worries, let's do the <kind> instead." in one line and call agentic_flow_switch with its flow. The workspace switches in place, keeps this conversation, and that flow's opening asks on; carry what they already told you (amounts, dates, notes, the customer) into it. Ask first only when it is unclear which they mean. The kinds:
${switches.map((entry) => `- ${entry.flow}: ${entry.label}: ${entry.about}`).join("\n")}` : ""}`;
}

/*
 * The document flows one conversation switches between (GP-390): each with its plain name and what it is for. `host`:
 * the flow works on a draft its host makes (a document flow: the documents app makes a draft of its type), so it is
 * offered only where the workspace says it can open it (ui_context `switch_to`); a flow about the project opens anywhere.
 */
export type AgenticSwitch = { flow: string; label: string; about: string; document_type?: string; host?: boolean };
const SWITCHES = new Map<string, AgenticSwitch>();
export function registerAgenticSwitch(entry: AgenticSwitch) { SWITCHES.set(entry.flow, entry); }
/** The flows a flow of the family may switch to (none for a flow outside it). */
export function switchesFrom(flowId: string) {
  return SWITCHES.has(flowId) ? [...SWITCHES.values()].filter((entry) => entry.flow !== flowId) : [];
}
/** The flows the open workspace can make a draft for (its ui_context `switch_to`, untrusted: it only narrows). */
const hostSwitches = (run: AgentRun) => new Set(cleanText(asObject(asObject(run.input).ui_context).switch_to).split(",").map((entry) => entry.trim()).filter(Boolean));

const isAgentic = (run: AgentRun) => !!parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
/** An em or en dash the model still writes becomes a comma (GP-371); a number range keeps a hyphen. */
export const withoutDashes = (text: string) => text.replace(/(\d)[ \t]*[\u2013\u2014][ \t]*(?=\d)/g, "$1-").replace(/^([ \t]*)[\u2013\u2014]+[ \t]*/gm, "$1")
  .replace(/[ \t]*[\u2013\u2014]+[ \t]*(?=[.,;:!?)]|$)/gm, "").replace(/[ \t]*[\u2013\u2014]+[ \t]*/g, ", ");
/** An agentic flow's reply carries no em or en dashes (GP-371). */
export const agenticFlowFinishReply = (run: AgentRun, text: string): string | Promise<string> => {
  if (!isAgentic(run)) return text;
  const finish = FINISHES.get(parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId || "");
  return finish ? finish(run).catch((error) => { console.warn("[agentic-flow] finishing the reply failed", error); }).then(() => withoutDashes(text)) : withoutDashes(text);
};
/** What a domain does once the reply is written (flows/editor-assistant.ts: the ideas that fit the record now). */
const FINISHES = new Map<string, (run: AgentRun) => Promise<void>>();
export function registerAgenticFinish(flowId: string, finish: (run: AgentRun) => Promise<void>) { FINISHES.set(flowId, finish); }
/** The conversation's flow when it ensures a project (GP-342), else null. */
async function projectFlowOf(run: AgentRun) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed || !run.ctx) return null;
  const flow = await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
  return flow && ensuresProject(flow.definition) ? { flow, record: isPersonalRecord(parsed.record) ? "" : parsed.record, contactId: personalParts(parsed.record)?.contactId || "" } : null;
}
/** A project the person may see, as the agent names it (title and address), or null. */
async function visibleProject(ctx: PlatformAuthContext, projectId: string) {
  const id = cleanText(projectId);
  if (!id || !ID.test(id) || !hasPermission(ctx, "view_projects|manage_projects")) return null;
  const { readDocument } = await import("../platform/storage.js");
  const document = asObject(await readDocument(ctx.orgId, "projects", id).catch(() => null));
  if (!cleanText(document.id)) return null;
  const data = asObject(document.data);
  return { id: cleanText(document.id), title: cleanText(data.title || data.project_title || data.customer_name || data.address) || "Untitled project", address: cleanText(data.address || data.project_address) };
}
/** The project a switch carries on (GP-390): the conversation's project, or the project of the document it is about. */
async function switchProject(ctx: PlatformAuthContext, parsed: { flowId: string; record: string }) {
  if (!parsed.record || isPersonalRecord(parsed.record)) return "";
  const flow = await agenticFlow(ctx.orgId, parsed.flowId).catch(() => null);
  if (flow?.definition.agent?.subject === "project") return parsed.record;
  if (flow?.definition.agent?.subject !== "document") return "";
  const { readDocumentInstance } = await import("../documents/storage.js");
  return cleanText(asObject(await readDocumentInstance(ctx.orgId, parsed.record).catch(() => null)).project_id);
}
/** The render that carries the workspace on to a project (GP-342), once per reply; a domain's canned answer may push it too. */
export function projectRender(run: AgentRun, project: { id: string; title: string }) {
  run.renders = run.renders.filter((render) => render.type !== "agentic_flow_project");
  run.renders.push({ type: "agentic_flow_project", project_id: project.id, title: project.title.slice(0, 120) });
}
/** A visual editor's flow with nothing else to show: its editor is always there, so there is no widget to open (GP-758). */
const editorStands = (definition: FlowDefinition) => !!definition.agent?.editor && definition.agent.widgets.length <= 1;
export async function editorStandsOpen(run: AgentRun) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  const flow = parsed && run.ctx ? await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null) : null;
  return !!flow && editorStands(flow.definition);
}
export const agenticFlowTools: AgentTool[] = [
  {
    name: "agentic_flow_show",
    description: "In an agentic flow's workspace: show one of its widgets on the right (open: true) and/or as a small card in your reply (inline: true), e.g. the proposal preview once it is generated, or the send widget when the person wants to send it. A step or setup step widget asks its question: ask it in your reply and show the widget; the answer comes back as the person's next message.",
    parameters: { type: "object", properties: {
      widget: { type: "string", description: "The widget id, from the flow's widgets." },
      open: { type: "boolean", description: "Show it on the right. Default true." },
      inline: { type: "boolean", description: "Also show a small card of it in your reply. Default false." },
      title: { type: "string", description: "Optional: the card's title." },
      rows: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "string" } }, required: ["label", "value"], additionalProperties: false }, description: "Optional: up to 6 label/value rows for the card." },
      set: { type: "object", description: "Optional: values the widget takes, when the person answered in words what it asks. The report order: property_type (residential, commercial, multifamily), scope (roof, exterior), expedite (an option key), addons (the add-ons wanted, comma separated, or none), notes (the note for the technician), confirm_location (true), place (true: place the order that waited for credit). Templates' New (flow studio_new): make (what to make, an option of the picker by its name), name (its name, when the person gave one), build (what they said it should be or have, as something to do to the one that is then open: \"Make the colors dark blue and gold\", never \"create a theme\"; its editor opens with it and it is built there). A form's editor (flow form_build): show (the part to go to).",
        properties: { make: { type: "string" }, name: { type: "string" }, build: { type: "string", maxLength: 2000 }, show: { type: "string" }, social_caption: {type:"string",maxLength:5000}, social_title: {type:"string",maxLength:100}, property_type: { type: "string", enum: ["residential", "commercial", "multifamily"] }, scope: { type: "string", enum: ["roof", "exterior"] }, expedite: { type: "string" }, addons: { type: "string" }, notes: { type: "string" }, confirm_location: { type: "boolean" }, place: { type: "boolean" } }, additionalProperties: false }
    }, required: ["widget"], additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
      if (!parsed || !run.ctx) return toolError("This is only for an agentic flow's workspace.");
      const flow = await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
      if (!flow) return toolError("This flow is not available.");
      const widget = cleanText(args.widget);
      const setupSteps = await agenticSetupSteps(run.ctx, flow).catch(() => [] as AgenticSetupStep[]);
      const ref = widgetsOf(flow, setupSteps).find((entry) => entry.id === widget);
      const declared = flow.definition.agent!.widgets.find((entry) => entry.id === widget);
      if (!ref && declared?.source === "setup_step") return toolError(`The person does not answer "${declared.setup_step}" (or it does not exist): do not ask it.`);
      if (!ref) return toolError(`"${widget}" is not one of this flow's widgets: ${widgetsOf(flow, setupSteps).map((entry) => entry.id).join(", ")}.`);
      // A question as a widget: the run must be there to keep a step's answers; a setup step must be one this person answers.
      let said: JsonObject = {};
      if (ref.source === "step") {
        const subjectId = cleanText(run.scratch.threadSubjectId || run.subjectId);
        if (!(await readRun(run.ctx.orgId, agenticRunId(run.ctx.orgId, run.ctx.userId, subjectId)).catch(() => null))) return toolError("This step cannot be asked here: the person may not play flows. Ask it in words instead.");
        said = { asks_step: ref.step };
      } else if (ref.source === "setup_step") {
        const step = setupSteps.find((entry) => entry.id === ref.setup_step);
        if (!step) return toolError(`The person does not answer "${ref.setup_step}" (or it does not exist): do not ask it.`);
        said = { asks_setup_step: step.id, answered: step.answered };
      }
      // A part of the report order's left column (GP-364) lives in the conversation: always its card, never the right side.
      const part = ref.source === "report_order" && !["", "map", "location"].includes(cleanText(asObject(ref.config).section));
      pushWidgetRender(run, { widget, open: part ? false : args.open !== false, inline: part || (args.inline === true && !editorStands(flow.definition)), title: cleanText(args.title), rows: Array.isArray(args.rows) ? args.rows as JsonObject[] : [], set: asObject(args.set) });
      return { ok: true, shown: widget, ...said };
    }
  },
  {
    name: "agentic_flow_next",
    description: "In an agentic flow's workspace whose flow names a next flow: when this flow's work is done, go on to the next flow. The same workspace opens it in place and its opening plays; say in your reply what you did and that you are going on. `flow` goes on to another agentic flow instead, when the person wants that work now (from a proposal with no measurements: measurement_order, to order the report; after ordering one from a proposal: proposal_generate, back to it).",
    parameters: { type: "object", properties: { flow: { type: "string", description: "Optional: the agentic flow to go on to, when it is not this flow's next one." } }, additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      const next = await pushNextRender(run, cleanText(args?.flow));
      if (!next) return toolError("This flow does not go on to another flow: finish here.");
      return { ok: true, next_flow: next.id, title: next.title };
    }
  },
  {
    name: "agentic_flow_switch",
    description: "In a document flow's workspace (a proposal, an invoice, a change order, a completion certificate): switch this conversation to another kind of document when the person says they meant that one. The workspace opens that flow in place and keeps the conversation; its own opening asks on. Say one short line (\"No worries, let's do the invoice instead.\").",
    parameters: { type: "object", properties: { flow: { type: "string", description: "The flow to switch to, from the prompt's list of other documents (e.g. invoice_generate)." } }, required: ["flow"], additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
      if (!parsed || !run.ctx) return toolError("This is only for an agentic flow's workspace.");
      const options = switchesFrom(parsed.flowId), target = options.find((entry) => entry.flow === cleanText(args.flow));
      if (!target) return toolError(options.length ? `Switch to one of: ${options.map((entry) => entry.flow).join(", ")}.` : "This flow does not switch to other documents.");
      if (target.host && !hostSwitches(run).has(target.flow)) return toolError(`A ${target.label} cannot be started from this screen: say they can start one from Documents, New, on the project.`);
      const flow = await agenticFlow(run.ctx.orgId, target.flow).catch(() => null);
      if (!flow) return toolError(`The ${target.label} flow is not available here.`);
      const projectId = await switchProject(run.ctx, parsed);
      run.renders = run.renders.filter((render) => render.type !== "agentic_flow_next");
      run.renders.push({ type: "agentic_flow_next", flow: target.flow, switch: true, ...(target.document_type ? { document_type: target.document_type } : {}), ...(projectId ? { project_id: projectId } : {}) });
      return { ok: true, switching_to: target.label, next: `The workspace opens the ${target.label} in place and its opening asks on: say only one short line now.` };
    }
  },
  {
    name: "agentic_flow_set_project",
    description: "In an agentic flow that needs a project and has none yet (the report order, a document started from Documents): the project it is for, once you know it (the person named it, you found it with search_platform or list_projects, or they confirmed a contact's project). The workspace goes on about that project and asks the next question itself: say one short line.",
    parameters: { type: "object", properties: { project_id: { type: "string", description: "The project's id." } }, required: ["project_id"], additionalProperties: false },
    permission: "view_projects|manage_projects",
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      const found = await projectFlowOf(run);
      if (!found || !run.ctx) return toolError("This flow does not need a project picked.");
      // A document flow's document is on its project already (GP-512): only one started with no document picks one.
      if (found.record && found.flow.definition.agent?.subject === "document") return toolError("This document already has its project.");
      const project = await visibleProject(run.ctx, cleanText(args.project_id));
      if (!project) return toolError("That project was not found, or you may not see it. Search again with search_platform.");
      if (found.record === project.id) return { ok: true, already: true, project };
      projectRender(run, project);
      return { ok: true, project, next: "The workspace goes on about this project and asks its next question itself: reply with one short line, ask nothing else and show no widget." };
    }
  },
  {
    name: "agentic_flow_new_project",
    description: "In an agentic flow that needs a project and has none yet (the report order, a document started from Documents): make a new project when the person says it is a new one, with its address (ask for it first) and, if they gave one, its name. It is linked to the contact when the conversation is about one. The workspace then goes on about it: say one short line.",
    parameters: { type: "object", properties: {
      address: { type: "string", description: "The property's full street address." },
      title: { type: "string", description: "Optional: the project's name (default: the address)." },
      contact_id: { type: "string", description: "Optional: the contact the project is for (default: the one this conversation was opened from)." }
    }, required: ["address"], additionalProperties: false },
    permission: "manage_projects",
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      const found = await projectFlowOf(run);
      if (!found || !run.ctx) return toolError("This flow does not need a new project.");
      if (found.record) return toolError("This conversation already has its project.");
      const address = cleanText(args.address).slice(0, 300), title = cleanText(args.title).slice(0, 160) || address;
      if (address.length < 5) return toolError("Ask for the property's address first.");
      const ctx = run.ctx, contactId = cleanText(args.contact_id) || found.contactId;
      const { createProject } = await import("../projects/create.js");
      const document = asObject(await createProject(ctx.orgId, { data: { branch_id: ctx.branchId || "default", title, address } }));
      const id = cleanText(document.id);
      if (contactId && hasPermission(ctx, "view_contacts|manage_contacts")) {
        const { readContact, setProjectContactLinks, refreshProjections } = await import("../contacts/records.js");
        if (await readContact(ctx.orgId, contactId).catch(() => null)) {
          await setProjectContactLinks(ctx.orgId, id, [{ contact_id: contactId, role: "", primary: true }]);
          await refreshProjections(ctx.orgId, [id]);
        }
      }
      run.changeLog.push(`Made the project ${title}.`);
      projectRender(run, { id, title });
      return { ok: true, project: { id, title, address }, next: "The workspace goes on about this project and asks its next question itself: reply with one short line, ask nothing else and show no widget." };
    }
  },
  {
    name: "agentic_flow_start",
    description: "Open an agentic flow's workspace over the page: e.g. measurement_order when the person wants to order a FirstMeasure measurement report (\"order a report\"). Give project_id when you know the project (the one open, or one you found), or contact_id when it is about a contact; with neither, the flow asks which project itself. Say one short line that you are opening it.",
    parameters: { type: "object", properties: {
      flow: { type: "string", description: "The agentic flow's id, e.g. measurement_order." },
      project_id: { type: "string", description: "Optional: the project it is for." },
      contact_id: { type: "string", description: "Optional: the contact it is for, when there is no project yet." }
    }, required: ["flow"], additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => !run.ctx ? "This needs a signed-in person." : isAgentic(run) ? "In an agentic flow's workspace, go on with agentic_flow_next instead." : true,
    async execute(run, args) {
      if (!run.ctx) return toolError("This needs a signed-in person.");
      const flow = await agenticFlow(run.ctx.orgId, cleanText(args.flow)).catch(() => null);
      if (!flow) return toolError(`"${cleanText(args.flow)}" is not an agentic flow here.`);
      const kind = flow.definition.agent!.subject || "none";
      if (kind === "document") return toolError("This flow works on a document: open it from that document.");
      if (kind === "form") return toolError("This flow works on a website form: it opens from Templates › Forms.");
      if (kind === "theme") return toolError("This flow works on a document theme: show the theme's widgets with document_theme_show instead.");
      if (kind === "template") return toolError("This flow works on a document template: show the template's widgets with document_template_show instead.");
      if (kind === "folder_document") return toolError("This flow works on a document kept in a folder: it opens from Templates › Documents. Use the folder_document_* tools here.");
      if (kind === "marketing_piece") return toolError("This flow works on a marketing piece: it opens from Templates › Marketing. Use the marketing_* tools here.");
      if (kind === "presentation") return toolError("This flow works on a presentation: it opens from that presentation's editor.");
      if (kind === "web_page") return toolError("This flow works on a website page: it opens from Templates › Websites or Portal.");
      if (kind === "automation") return toolError("This flow edits one automation: it opens from that automation (the CRM pipeline, or Automations).");
      if (kind === "blast") return toolError("A blast opens from the people it goes to: pick them in the CRM and choose Text or Email.");
      const project = kind === "project" && cleanText(args.project_id) ? await visibleProject(run.ctx, cleanText(args.project_id)) : null;
      if (cleanText(args.project_id) && kind === "project" && !project) return toolError("That project was not found, or you may not see it.");
      if (kind === "project" && !project && !ensuresProject(flow.definition)) return toolError("This flow needs a project: find it first (search_platform) and pass project_id.");
      const contactId = !project && kind === "project" && hasPermission(run.ctx, "view_contacts|manage_contacts") ? cleanText(args.contact_id) : "";
      const title = flow.definition.agent!.title || flow.definition.name;
      run.renders = run.renders.filter((render) => render.type !== "agentic_flow_open");
      run.renders.push({ type: "agentic_flow_open", flow: flow.id, title: title.slice(0, 80), ...(project ? { project_id: project.id } : {}), ...(contactId && ID.test(contactId) ? { contact_id: contactId } : {}) });
      return { ok: true, opening: title, ...(project ? { project } : {}) };
    }
  },
  {
    name: "agentic_flow_reply_options",
    description: "In an agentic flow's workspace: with a question, offer short answers to tap (just above the message box) and set the message box's placeholder to say they can type their own.",
    parameters: { type: "object", properties: {
      placeholder: { type: "string", description: "At most 60 characters, e.g. \"Or tell me what to change...\"." },
      suggested_replies: { type: "array", items: { type: "string" }, description: "Up to 4 short answers, a few words each." },
      on_right: { type: "boolean", description: "Show the answers as options on the right (the widget side) instead of above the message box: for a question with a few set answers in a setup. Default false." },
      title: { type: "string", description: "With on_right: the options' tab name, a word or two (e.g. \"Proposals\")." }
    }, required: ["placeholder"], additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      replyOptions(run, (Array.isArray(args.suggested_replies) ? args.suggested_replies : []).map(cleanText), cleanText(args.placeholder), args.on_right === true ? { onRight: true, title: cleanText(args.title) } : {});
      return { ok: true, shown_with_your_reply: true };
    }
  }
];

/** A widget render (docs: "Renders"), replacing an earlier one for the same widget in this reply. */
/** An upload offer under a reply (GP-317): the assistant draws its button as it draws an opening line's `upload`. */
export function uploadOfferRender(run: AgentRun, offer: { label: string; accept?: string; message: string }) {
  run.renders.push({ type: "upload_offer", label: offer.label.slice(0, 80), ...(offer.accept ? { accept: offer.accept.slice(0, 200) } : {}), message: offer.message.slice(0, 600) });
}
/** Takes a finished widget away (GP-317): a form the person answered closes when the agent moves on. */
export function closeWidgetRender(run: AgentRun, widget: string) {
  run.renders.push({ type: "agentic_widget", widget, close: true });
}
/** `set` (GP-342): the values a widget takes (the report order's property type, scope, expedite), short strings and booleans only. */
/** The values that are wording, not a choice: a social post's, and a message's in the message editor (comms/message-assistant.ts). */
const WIDGET_TEXT: Record<string, number> = { build: 2000, social_caption: 5000, social_title: 100, message_text: 20000, message_subject: 998, message_title: 200, message_button: 80 };
const widgetValues = (set: JsonObject | undefined) => Object.fromEntries(Object.entries(set || {}).filter(([key, value]) => /^[a-z_]{1,40}$/.test(key) && (typeof value === "boolean" || (typeof value === "string" && value.trim()))).slice(0, 8)
  .map(([key, value]) => [key, typeof value === "string" ? value.trim().slice(0, WIDGET_TEXT[key] || 80) : value]));
export function pushWidgetRender(run: AgentRun, render: { widget: string; open?: boolean; inline?: boolean; title?: string; rows?: JsonObject[]; note?: string; set?: JsonObject }) {
  const earlier = run.renders.findIndex((entry) => entry.type === "agentic_widget" && entry.widget === render.widget);
  if (earlier >= 0) run.renders.splice(earlier, 1);
  const rows = (render.rows || []).map((row) => ({ label: cleanText(row.label).slice(0, 60), value: cleanText(row.value).slice(0, 80) })).filter((row) => row.label).slice(0, 6);
  const set = widgetValues(render.set);
  run.renders.push({ type: "agentic_widget", widget: render.widget, ...(render.open ? { open: true } : {}), ...(render.inline ? { inline: true } : {}), ...(render.title ? { title: render.title.slice(0, 80) } : {}), ...(rows.length ? { rows } : {}), ...(render.note ? { note: render.note.slice(0, 200) } : {}), ...(Object.keys(set).length ? { set } : {}) });
}
/**
 * Templates' New (`flow_template/studio_new`): something a tool just made takes the picker's place, in its own editor,
 * and the conversation goes on there (studio.js openMaker). Answers false in any other conversation.
 */
export function openMadeInTemplates(run: AgentRun, kind: "template" | "page" | "piece" | "form", id: string, name: string, more: JsonObject = {}) {
  if (parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId !== "studio_new") return false;
  pushWidgetRender(run, { widget: "make", open: true, set: { open: id, kind, name, ...more } });
  return true;
}
/**
 * The handoff to the flow this conversation's flow chains into (`agent.next`): the render `{ type: "agentic_flow_next",
 * flow, label? }`, once per reply. A domain's canned answer may push it too. Returns the next flow, or null when there is none.
 */
export async function pushNextRender(run: AgentRun, to = "") {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed || !run.ctx) return null;
  const flow = await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
  // A named flow (GP-342): any other agentic flow of this organization.
  const named = to && to !== parsed.flowId ? await agenticFlow(run.ctx.orgId, to).catch(() => null) : null;
  const next = named ? { id: named.id, title: named.definition.agent!.title || named.definition.name, label: "" } : to ? null : flow ? await nextFlow(run.ctx.orgId, flow) : null;
  if (!next) return null;
  const earlier = run.renders.findIndex((entry) => entry.type === "agentic_flow_next");
  if (earlier >= 0) run.renders.splice(earlier, 1);
  run.renders.push({ type: "agentic_flow_next", flow: next.id, ...(next.label ? { label: next.label.slice(0, 120) } : {}) });
  return next;
}
/** The reply's suggested replies and the composer's placeholder: the one `reply_options` render, shared by every agent (GP-553). */
export { replyOptions };

/*
 * Sub-workflows (GP-393): small reusable flows that a tool's answer hands the agent when something its work needs is not
 * set up (the person's notifications, the company's payments). A domain registers each, built from what is true now
 * (null: nothing is needed). A tool result carries it as `needs` (agenticSubflowNotice): why, the default opening line,
 * its replies, placeholder and steps, so the agent sees the whole flow we would use. It runs it as written
 * (agentic_subflow_start, optionally with its own opening line so it follows the conversation), changes it (its own
 * replies), or handles it by hand with its other tools: its choice. A reply the sub-workflow offered, tapped, is answered
 * by the sub-workflow itself; when that answer ends it (`done`), the flow it was started in goes on from there
 * (registerAgenticSubflowDone), so a canned path never stalls.
 */
export type AgenticSubflowAnswer = (run: AgentRun, said: string) => Promise<{ content: string; done?: string } | null>;
export type AgenticSubflow = { id: string; state: string; why: string; opening: string; steps: string[]; placeholder: string;
  replies: Array<{ label: string; answer?: AgenticSubflowAnswer }>; widget?: string; input?: JsonObject };
type SubflowBuilder = (run: AgentRun, input: JsonObject) => Promise<AgenticSubflow | null>;
const SUBFLOWS = new Map<string, SubflowBuilder>();
export function registerAgenticSubflow(id: string, build: SubflowBuilder) { SUBFLOWS.set(id, build); }
export const agenticSubflowIds = () => [...SUBFLOWS.keys()];
/** The sub-workflow as it stands for this person now, or null when nothing is needed (or it is not registered). */
export async function agenticSubflow(run: AgentRun, id: string, input: JsonObject = {}) {
  const build = SUBFLOWS.get(id);
  if (!build) return null;
  try { const flow = await build(run, input); return flow ? { ...flow, input } : null; } catch (error) { console.warn("[agentic-flow] sub-workflow failed", id, error); return null; }
}
/** What a tool's answer says of a sub-workflow: everything the agent needs to run it, change it or do it by hand. */
export function agenticSubflowNotice(flow: AgenticSubflow) {
  return { subflow: flow.id, state: flow.state, why: flow.why, default_opening: flow.opening, suggested_replies: flow.replies.map((reply) => reply.label), placeholder: flow.placeholder, steps: flow.steps,
    ...(flow.input && Object.keys(flow.input).length ? { input: flow.input } : {}),
    how: "Fold this into the conversation in your next reply: run it as written (say default_opening, or your own line that follows from what was just said, and call agentic_subflow_start with this subflow), change it (pass your own suggested_replies), or handle it yourself with your other tools. Do not drop it silently." };
}
/**
 * Starts a sub-workflow in this reply: its replies (or the agent's) and placeholder, marked with the sub-workflow so a tap
 * is answered by it, and its widget when it has one. Returns the line to say (the agent's own, else the default).
 */
export function startAgenticSubflow(run: AgentRun, flow: AgenticSubflow, own: { opening?: string; replies?: string[] } = {}) {
  replyOptions(run, own.replies?.length ? own.replies : flow.replies.map((reply) => reply.label), flow.placeholder);
  const render = run.renders.filter((entry) => entry.type === "reply_options").at(-1);
  if (render) render.subflow = { id: flow.id, ...(flow.input && Object.keys(flow.input).length ? { input: flow.input } : {}) };
  if (flow.widget) pushWidgetRender(run, { widget: flow.widget, open: true });
  return cleanText(own.opening) || flow.opening;
}
/** What a flow says next when one of its sub-workflows ended with an outcome (`done`): its next question, or null to stop there. */
type SubflowDone = (run: AgentRun, about: { subflow: string; outcome: string }) => Promise<{ content: string } | null>;
const SUBFLOW_DONES = new Map<string, SubflowDone>();
export function registerAgenticSubflowDone(flowId: string, done: SubflowDone) { SUBFLOW_DONES.set(flowId, done); }
/** A tapped reply of a sub-workflow the last message started: its own answer, then (when it ended) the flow's next line. */
async function subflowReply(run: AgentRun, said: string, previous: JsonObject, flowId: string) {
  const marked = (Array.isArray(asObject(previous.data).renders) ? asObject(previous.data).renders as JsonObject[] : []).map(asObject).filter((render) => render.type === "reply_options" && asObject(render.subflow).id).at(-1);
  if (!marked) return null;
  const ref = asObject(marked.subflow), flow = await agenticSubflow(run, cleanText(ref.id), asObject(ref.input));
  const reply = flow?.replies.find((entry) => entry.label.toLowerCase() === said.toLowerCase());
  if (!flow || !reply?.answer) return null;
  const answered = await reply.answer(run, said);
  if (!answered) return null;
  if (!answered.done) return { content: answered.content };
  const next = await SUBFLOW_DONES.get(flowId)?.(run, { subflow: flow.id, outcome: answered.done }).catch((error) => { console.warn("[agentic-flow] after the sub-workflow", flow.id, error); return null; });
  return { content: [answered.content, next?.content].filter(Boolean).join("\n\n") };
}

/*
 * Canned answers (GP-315) per flow: a domain registers what it answers itself, a tap on a suggested reply of the last
 * message (the opening's, the model's or a canned answer's). Anything it does not answer goes to the model.
 */
type AgenticPreset = (run: AgentRun, said: string, context: { flowId: string; record: string; previous: JsonObject }) => Promise<{ content: string } | null>;
const PRESETS = new Map<string, AgenticPreset>();
export function registerAgenticPresets(flowId: string, preset: AgenticPreset) { PRESETS.set(flowId, preset); }
/**
 * A domain's answer to any message, tried first (GP-317): what a widget the person just finished leads to (it says the
 * answer as their message), e.g. "Got it" and the next question. Null hands the message on.
 */
const FOLLOW_UPS = new Map<string, AgenticPreset>();
export function registerAgenticFollowUps(flowId: string, followUp: AgenticPreset) { FOLLOW_UPS.set(flowId, followUp); }
export async function agenticFlowPresetReply(run: AgentRun, message: string, previous: JsonObject | null) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed || !previous) return null;
  // A document flow before its document (GP-512): the domain's answers are about the document, so the model finds the project.
  if (isPersonalRecord(parsed.record) && run.ctx) {
    const flow = await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
    if (!flow || documentBeforeProject(flow.definition, parsed.record)) return null;
  }
  const followUp = FOLLOW_UPS.get(parsed.flowId);
  if (followUp) {
    const answered = await followUp(run, cleanText(message), { flowId: parsed.flowId, record: parsed.record, previous }).catch(() => null);
    if (answered) return answered;
  }
  // Every message of the conversation is the flow's: the opening's, the model's or a canned answer's.
  const data = asObject(previous.data);
  const said = cleanText(message).replace(/[.!]+$/, "");
  const offered = [...(Array.isArray(data.suggested_replies) ? data.suggested_replies : []), ...((Array.isArray(data.renders) ? data.renders : []).map(asObject).filter((render) => render.type === "reply_options").flatMap((render) => Array.isArray(render.suggested_replies) ? render.suggested_replies : []))]
    .map((entry) => cleanText(entry).replace(/[.!]+$/, "").toLowerCase());
  const tapped = offered.includes(said.toLowerCase());
  // A reply a sub-workflow offered (GP-393) is its own to answer.
  if (tapped) {
    const sub = await subflowReply(run, said, previous, parsed.flowId).catch((error) => { console.warn("[agentic-flow] sub-workflow answer failed", error); return null; });
    if (sub) return sub;
    run.renders = []; run.changeLog = [];
  }
  const preset = tapped ? PRESETS.get(parsed.flowId) : null;
  if (preset) {
    const answered = await preset(run, said, { flowId: parsed.flowId, record: parsed.record, previous });
    if (answered) return answered;
    run.renders = []; run.changeLog = [];
  }
  // Then the flow's own data (GP-356): a tap on a reply it offers, or a question widget just answered.
  const answered = await answerFromDefinition(run, said, previous, tapped).catch((error) => { console.warn("[agentic-flow] answer from the data failed", error); return null; });
  if (!answered) run.renders = [];
  return answered;
}

/*
 * Answers from the data (GP-356, flows.md "Answers from the data"): every agentic flow whose steps say what the agent
 * says (`agent.say`, `replies`, `done`) is answered without the model where that is enough, so a tap or a finished
 * widget follows on at once. The model answers what the person types, and every step that declares no `say`.
 *   - A tap on an opening reply enters the first step with work left.
 *   - A tap on a step's reply says its `say`, opens its widget and, with `next`, enters the next step.
 *   - A question widget (`setup_step`, `step`) the last message opened and that is now answered: the step's next
 *     unanswered question (its `ask`, else the setup step's title), else its `done` and the next step.
 * Entering a step skips it when its `when` is false or its questions are all answered (an earlier answer settled them);
 * its `say` is said when its first question is still open (else the open one is asked), and a step without questions
 * left or replies opens its first other widget.
 */
type FlowStepOf = AgenticFlow["definition"]["steps"][number];
const ACKNOWLEDGE = "Got it.";
const QUESTION_SOURCES = new Set(["setup_step", "step"]);
async function answerFromDefinition(run: AgentRun, said: string, previous: JsonObject, tapped: boolean) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  const ctx = run.ctx;
  if (!parsed || !ctx || /\?\s*$/.test(said)) return null;
  const flow = await agenticFlow(ctx.orgId, parsed.flowId).catch(() => null);
  if (!flow || !flow.definition.steps.some((step) => step.agent?.say?.length || step.agent?.replies?.length)) return null;
  const steps = flow.definition.steps;
  const setupSteps = await agenticSetupSteps(ctx, flow).catch(() => [] as AgenticSetupStep[]);
  const flowRun = hasStepWidgets(flow) ? runSummary(flow, await readRun(ctx.orgId, agenticRunId(ctx.orgId, ctx.userId, cleanText(run.scratch.threadSubjectId || run.subjectId))).catch(() => null)) : null;
  const refs = new Map(widgetsOf(flow, setupSteps).map((widget) => [widget.id, widget]));
  const isQuestion = (id: string) => QUESTION_SOURCES.has(refs.get(id)?.source || "");
  // A question the person may not answer (no setup step for them) counts as answered: they are never asked it.
  const answered = (id: string) => {
    const widget = refs.get(id);
    if (!widget) return true;
    if (widget.source === "setup_step") return setupSteps.find((step) => step.id === widget.setup_step)?.answered ?? true;
    return widget.source === "step" ? !!flowRun?.answered[widget.step || ""] : true;
  };
  const pending = (step: FlowStepOf) => (step.agent?.widgets || []).filter((id) => isQuestion(id) && !answered(id));
  const ask = (id: string) => cleanText(refs.get(id)?.ask) || cleanText(setupSteps.find((step) => step.id === refs.get(id)?.setup_step)?.title.text);
  const open = (id: string) => pushWidgetRender(run, { widget: id, open: true, inline: true });
  const offer = (step: FlowStepOf) => replyOptions(run, (step.agent?.replies || []).map((reply) => reply.label), step.agent?.composer_placeholder || "");
  const applies = async (step: FlowStepOf) => {
    const when = step.agent?.when;
    if (!when) return true;
    const [provider = "", exportName = ""] = when.read.split(".");
    const { readPublishedData } = await import("../platform/publication/providers.js");
    const { userPublicationContext } = await import("../platform/publication/context.js");
    const read = await readPublishedData(userPublicationContext(ctx, { mode: "evaluate" }), { provider, export: exportName, target: { scope: "organization", organizationId: ctx.orgId } });
    if (read.status !== "ready") throw new Error(`The step's read ${when.read} is not ready.`);
    const { evaluateConditions } = await import("../work/conditions.js");
    return evaluateConditions(when.conditions, asObject(read.value) as Record<string, unknown>);
  };
  /** The first step from `from` with work left, said with `lead` before it; null when that step is the model's. */
  const enter = async (from: number, lead: string[]) => {
    for (let index = from; index < steps.length; index += 1) {
      const step = steps[index]!;
      if (!(await applies(step))) continue;
      const questions = (step.agent?.widgets || []).filter(isQuestion), left = pending(step);
      if (questions.length && !left.length && !step.agent?.replies?.length) continue;
      if (!step.agent?.say?.length) return null;
      // Its say asks its first question; when an earlier answer settled that one, the next question is asked instead.
      const settled = !!left[0] && left[0] !== questions[0];
      const question = settled ? ask(left[0]!) : "";
      if (settled && !question) return null;
      // A step with no question left and no replies opens its own widget (a page of a setup, the chart).
      const shown = left[0] || (step.agent.replies?.length ? "" : (step.agent.widgets || []).find((id) => refs.has(id) && !isQuestion(id)));
      if (shown) open(shown);
      offer(step);
      return [...lead, ...(settled ? [question] : step.agent.say)].join("\n\n");
    }
    return null;
  };
  const content = await (async () => {
    // An opening line asked again on reopening (GP-370) is still the opening.
    const source = cleanText(asObject(previous.data).source);
    const opening = (source === AGENTIC_REOPEN_SOURCE ? cleanText(asObject(previous.data).repeats) : source) === "agentic_flow_opening";
    if (tapped) {
      const index = steps.findIndex((step) => (step.agent?.replies || []).some((reply) => reply.label.toLowerCase() === said.toLowerCase()));
      const reply = index >= 0 ? steps[index]!.agent!.replies!.find((entry) => entry.label.toLowerCase() === said.toLowerCase())! : null;
      if (reply) {
        if (!reply.say?.length && !reply.open && !reply.next) return null;
        if (reply.open) open(reply.open);
        return reply.next ? enter(index + 1, reply.say || []) : (reply.say || []).join("\n\n") || null;
      }
      return opening ? enter(0, []) : null;
    }
    // A question widget the last message opened, answered now (its widget says the answer as the person's message).
    const widget = cleanText((Array.isArray(asObject(previous.data).renders) ? asObject(previous.data).renders as JsonObject[] : []).map(asObject)
      .filter((render) => render.type === "agentic_widget" && !render.close).at(-1)?.widget);
    if (!widget || !isQuestion(widget) || !answered(widget)) return null;
    const index = steps.findIndex((step) => (step.agent?.widgets || []).includes(widget));
    if (index < 0 || !steps[index]!.agent?.say?.length) return null;
    closeWidgetRender(run, widget);
    const next = pending(steps[index]!)[0];
    if (next) {
      const question = ask(next);
      if (!question) return null;
      open(next);
      offer(steps[index]!);
      return [ACKNOWLEDGE, question].join("\n\n");
    }
    return enter(index + 1, [ACKNOWLEDGE, ...(steps[index]!.agent?.done || [])]);
  })();
  return content ? { content } : null;
}
