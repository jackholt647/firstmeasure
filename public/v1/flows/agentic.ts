// Agentic flows (GP-317, docs/architecture/flows.md, "Agentic flows"): a flow of kind `agentic` is played by the shared
// assistant in a workspace (libraries/flows/agentic.js) instead of step by step. This file is its server half: the
// person's conversation for a flow (and the record it is about), its opening lines, the flow in the assistant's prompt
// while that conversation is open, and the two tools every agentic flow uses: showing one of its widgets and offering
// replies. The agent has every other assistant tool as anywhere; a domain (the proposal builder) adds its own tools and
// may answer an opening reply itself (registerAgenticPresets).

import { appendAgentMessage, createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { requireCapability, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import type { FlowDefinition } from "./contracts.js";
import { readFlow } from "./service.js";

export const AGENTIC_SUBJECT = "agentic-flow:";
const ID = /^[a-z0-9][a-z0-9_.:-]{0,159}$/i;

type Subject = { document_id?: string; project_id?: string };
/** `agentic-flow:<flow id>[:<document or project id>]`: one conversation per person, flow and record. */
export function agenticSubject(flow: FlowDefinition & { id?: string }, flowId: string, subject: Subject) {
  const kind = flow.agent?.subject || "none";
  const record = kind === "document" ? cleanText(subject.document_id) : kind === "project" ? cleanText(subject.project_id) : "";
  if (kind !== "none" && !record) throw badRequest("agentic_flow_subject_required", `This flow works on a ${kind}: say which.`);
  if (record && !ID.test(record)) throw badRequest("agentic_flow_subject_invalid", "That record id is not valid.");
  return `${AGENTIC_SUBJECT}${flowId}${record ? `:${record}` : ""}`;
}
/** The flow id and record of an agentic conversation's subject; null for any other conversation. */
export function parseAgenticSubject(subject: string) {
  if (!subject.startsWith(AGENTIC_SUBJECT)) return null;
  const [flowId = "", ...rest] = subject.slice(AGENTIC_SUBJECT.length).split(":");
  return flowId ? { flowId, record: rest.join(":") } : null;
}

async function agenticFlow(orgId: string, flowId: string) {
  const flow = await readFlow(orgId, flowId);
  if (flow.definition.kind !== "agentic" || !flow.definition.agent) throw badRequest("agentic_flow_not_agentic", "This flow is not an agentic flow.");
  return flow;
}
/** What the workspace draws: the flow's agent and its steps (titles, the agent's part). */
export function agenticFlowView(flow: Awaited<ReturnType<typeof agenticFlow>>) {
  const definition = flow.definition;
  return { id: flow.id, version: flow.version, name: definition.name, icon: definition.icon, color: definition.color, style: definition.style || { id: "agentic_workspace", params: {} }, agent: definition.agent,
    steps: definition.steps.map((step) => ({ id: step.id, title: step.title, ...(step.subtitle ? { subtitle: step.subtitle } : {}), ...(step.agent ? { agent: step.agent } : {}) })) };
}

/**
 * The person's conversation for an agentic flow and its record, made with the opening lines the first time (or again,
 * while the person has not written in it, when the flow's opening changed). Returns the thread and the flow's view.
 */
export async function ensureAgenticFlowConversation(ctx: PlatformAuthContext, flowId: string, subject: Subject = {}) {
  await requireCapability(ctx, "apps.assistant");
  const flow = await agenticFlow(ctx.orgId, flowId);
  const agent = flow.definition.agent!;
  const subjectId = agenticSubject(flow.definition, flow.id, subject);
  const title = (agent.title || flow.definition.name).slice(0, 80);
  const opening = agent.opening.map((line) => ({ content: line.content, data: {
    source: "agentic_flow_opening", flow_id: flow.id, flow_version: flow.version,
    ...(line.suggested_replies?.length ? { suggested_replies: line.suggested_replies } : {}),
    ...(line.composer_placeholder ? { composer_placeholder: line.composer_placeholder } : {}),
    ...(line.widgets?.length ? { renders: line.widgets.map((widget) => ({ type: "agentic_widget", widget, inline: true })) } : {})
  } }));
  const signature = JSON.stringify(opening.map((line) => [line.content, line.data.suggested_replies || [], line.data.composer_placeholder || "", line.data.renders || []]));
  let fresh = false;
  const thread = asObject(await getAgentsDatabase().transaction(async (database) => {
    const existing = await database.prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, subjectId);
    if (existing) {
      const id = cleanText(asObject(existing).id);
      const messages = (await database.prepare("SELECT role, content, data_json FROM agent_messages WHERE thread_id=? ORDER BY created_at, id").all(id)).map(asObject);
      const untouched = messages.every((message) => cleanText(message.role) === "assistant" && cleanText(asObject(safeJson(message.data_json)).source) === "agentic_flow_opening");
      const stored = JSON.stringify(messages.map((message) => { const data = asObject(safeJson(message.data_json)); return [String(message.content), data.suggested_replies || [], cleanText(data.composer_placeholder), data.renders || []]; }));
      if (!untouched || stored === signature) return existing;
      await database.prepare("DELETE FROM agent_messages WHERE thread_id=?").run(id);
      fresh = true;
      return existing;
    }
    fresh = true;
    return createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: subjectId, title, created_by_user_id: ctx.userId });
  }, `${subjectId}-thread:${ctx.orgId}:${ctx.userId}`));
  if (fresh) {
    // One millisecond apart, so the lines keep their order.
    const at = Date.now();
    for (const [index, line] of opening.entries()) await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", content: line.content, created_at: new Date(at + index).toISOString(), data: line.data });
  }
  return { thread, flow: agenticFlowView(flow) };
}
const safeJson = (value: unknown) => { try { return JSON.parse(String(value || "{}")); } catch { return {}; } };

/** The flow in the assistant's prompt while its conversation is open: instructions, steps, widgets and the record. */
export async function agenticFlowConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  const parsed = parseAgenticSubject(subject);
  if (!parsed) return "";
  if (!ctx) throw forbidden("agentic_flow_user", "Sign in to use this.");
  let flow;
  try { flow = await agenticFlow(ctx.orgId, parsed.flowId); } catch { return ""; }
  const agent = flow.definition.agent!;
  const record = parsed.record ? `\nThis conversation is about ${agent.subject === "document" ? "the document" : "the project"} ${parsed.record}: pass that id (${agent.subject === "document" ? "document_id" : "project_id"}) to tools that need it.` : "";
  const widgets = agent.widgets.map((widget) => `- ${widget.id}: ${widget.label}${widget.description ? `: ${widget.description}` : ""}`).join("\n");
  const steps = flow.definition.steps.map((step, index) => `${index + 1}. ${step.title}${step.agent?.instructions ? `: ${step.agent.instructions}` : ""}${step.agent?.widgets?.length ? ` (widgets: ${step.agent.widgets.join(", ")})` : ""}`).join("\n");
  return `## ${agent.title || flow.definition.name} (an agentic flow)
You are the left side of the "${agent.title || flow.definition.name}" workspace (flow ${flow.id}, version ${flow.version}). The right side shows one widget at a time; its header lists the widgets opened so far. There are no step numbers: never mention steps, say what you are doing.${record}
${agent.instructions}

Steps to work through with the person, in order (skip what they do not need, go back when they ask):
${steps}

Widgets (show one on the right with agentic_flow_show; it can also be a small card in your reply):
${widgets || "- none"}
Ask each question with agentic_flow_reply_options: up to 4 short answers to tap and a placeholder saying what else they can type.`;
}

const isAgentic = (run: AgentRun) => !!parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
export const agenticFlowTools: AgentTool[] = [
  {
    name: "agentic_flow_show",
    description: "In an agentic flow's workspace: show one of its widgets on the right (open: true) and/or as a small card in your reply (inline: true), e.g. the proposal preview once it is generated, or the send widget when the person wants to send it.",
    parameters: { type: "object", properties: {
      widget: { type: "string", description: "The widget id, from the flow's widgets." },
      open: { type: "boolean", description: "Show it on the right. Default true." },
      inline: { type: "boolean", description: "Also show a small card of it in your reply. Default false." },
      title: { type: "string", description: "Optional: the card's title." },
      rows: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "string" } }, required: ["label", "value"], additionalProperties: false }, description: "Optional: up to 6 label/value rows for the card." }
    }, required: ["widget"], additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
      if (!parsed || !run.ctx) return toolError("This is only for an agentic flow's workspace.");
      const flow = await agenticFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
      const widget = cleanText(args.widget);
      if (!flow?.definition.agent?.widgets.some((entry) => entry.id === widget)) return toolError(`"${widget}" is not one of this flow's widgets: ${(flow?.definition.agent?.widgets || []).map((entry) => entry.id).join(", ")}.`);
      pushWidgetRender(run, { widget, open: args.open !== false, inline: args.inline === true, title: cleanText(args.title), rows: Array.isArray(args.rows) ? args.rows as JsonObject[] : [] });
      return { ok: true, shown: widget };
    }
  },
  {
    name: "agentic_flow_reply_options",
    description: "In an agentic flow's workspace: with a question, offer short answers to tap (just above the message box) and set the message box's placeholder to say they can type their own.",
    parameters: { type: "object", properties: {
      placeholder: { type: "string", description: "At most 60 characters, e.g. \"Or tell me what to change...\"." },
      suggested_replies: { type: "array", items: { type: "string" }, description: "Up to 4 short answers, a few words each." }
    }, required: ["placeholder"], additionalProperties: false },
    publication: { effect: "read" },
    gate: (run) => isAgentic(run) ? true : "This is only for an agentic flow's workspace.",
    async execute(run, args) {
      replyOptions(run, (Array.isArray(args.suggested_replies) ? args.suggested_replies : []).map(cleanText), cleanText(args.placeholder));
      return { ok: true, shown_with_your_reply: true };
    }
  }
];

/** A widget render (docs: "Renders"), replacing an earlier one for the same widget in this reply. */
export function pushWidgetRender(run: AgentRun, render: { widget: string; open?: boolean; inline?: boolean; title?: string; rows?: JsonObject[]; note?: string }) {
  const earlier = run.renders.findIndex((entry) => entry.type === "agentic_widget" && entry.widget === render.widget);
  if (earlier >= 0) run.renders.splice(earlier, 1);
  const rows = (render.rows || []).map((row) => ({ label: cleanText(row.label).slice(0, 60), value: cleanText(row.value).slice(0, 80) })).filter((row) => row.label).slice(0, 6);
  run.renders.push({ type: "agentic_widget", widget: render.widget, ...(render.open ? { open: true } : {}), ...(render.inline ? { inline: true } : {}), ...(render.title ? { title: render.title.slice(0, 80) } : {}), ...(rows.length ? { rows } : {}), ...(render.note ? { note: render.note.slice(0, 200) } : {}) });
}
/** The reply's suggested replies and the composer's placeholder (the `reply_options` render, GP-310). */
export function replyOptions(run: AgentRun, replies: string[], placeholder: string) {
  const earlier = run.renders.findIndex((render) => render.type === "reply_options");
  if (earlier >= 0) run.renders.splice(earlier, 1);
  const suggested = replies.map((entry) => entry.slice(0, 60)).filter(Boolean).slice(0, 4);
  run.renders.push({ type: "reply_options", ...(placeholder ? { composer_placeholder: placeholder.slice(0, 80) } : {}), ...(suggested.length ? { suggested_replies: suggested } : {}) });
}

/*
 * Canned answers (GP-315) per flow: a domain registers what it answers itself, a tap on a suggested reply of the last
 * message (the opening's, the model's or a canned answer's). Anything it does not answer goes to the model.
 */
type AgenticPreset = (run: AgentRun, said: string, context: { flowId: string; record: string; previous: JsonObject }) => Promise<{ content: string } | null>;
const PRESETS = new Map<string, AgenticPreset>();
export function registerAgenticPresets(flowId: string, preset: AgenticPreset) { PRESETS.set(flowId, preset); }
export async function agenticFlowPresetReply(run: AgentRun, message: string, previous: JsonObject | null) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed || !previous) return null;
  // Every message of the conversation is the flow's: the opening's, the model's or a canned answer's.
  const data = asObject(previous.data);
  const said = cleanText(message).replace(/[.!]+$/, "");
  const offered = [...(Array.isArray(data.suggested_replies) ? data.suggested_replies : []), ...((Array.isArray(data.renders) ? data.renders : []).map(asObject).filter((render) => render.type === "reply_options").flatMap((render) => Array.isArray(render.suggested_replies) ? render.suggested_replies : []))]
    .map((entry) => cleanText(entry).replace(/[.!]+$/, "").toLowerCase());
  if (!offered.includes(said.toLowerCase())) return null;
  const preset = PRESETS.get(parsed.flowId);
  return preset ? preset(run, said, { flowId: parsed.flowId, record: parsed.record, previous }) : null;
}
