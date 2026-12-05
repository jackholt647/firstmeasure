// What automation did, and will do, on a lead (docs/architecture/crm.md, "Automation on a lead").
//
// Nothing here is stored. A cadence is a work item whose `sequence` was compiled into one-shot
// timers and bindings (work/sequences.ts); what happened to it is read from what the engine
// already records:
//   - the work item itself: when it became ready or started (the anchor every wait counts from),
//     and its history, whose last entry says what ended it (the customer replied, its stage
//     finished, the lead was lost);
//   - the `work.node.timer` event of each later step (`<node>:timer:sequence:<step>`), which is
//     the durable fact that the step fired;
//   - the automation execution of each action, keyed by that event and the compiled binding id
//     (`sequence_<step>_<n>`), with the input it ran with and what it returned (the message).
// A step that fired and ran nothing was held back by its conditions. Reads never write.

import type { JsonObject } from "../platform/storage.js";
import { listAutomationRuns, listEventRecords, listNodeRecords, listPlanRecords } from "../work/storage.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const terminal = (status: unknown) => ["completed", "skipped", "canceled"].includes(text(status));

export type AutomationKind = "text" | "email" | "call_list" | "todo" | "outcome" | "pipeline" | "notification" | "other";
const KINDS: Record<string, AutomationKind> = {
  "communications.sendSms.v1": "text",
  "communications.sendEmail.v1": "email",
  "crm.callLists.add.v1": "call_list",
  "work.createTodo.v1": "todo",
  "sales.markLost.v1": "outcome",
  "sales.markWon.v1": "outcome",
  "scopes.activateTemplate.v1": "pipeline",
  "scopes.activateFromProposal.v1": "pipeline",
  "notification.create.v1": "notification"
};
export const automationKind = (automation: unknown): AutomationKind => KINDS[text(automation)] || "other";
/** The kinds counted as "what went out": the past totals and the drawer's counts. */
export const COUNTED_AUTOMATIONS = ["communications.sendSms.v1", "communications.sendEmail.v1", "crm.callLists.add.v1", "work.createTodo.v1"];

const clip = (value: unknown, max = 240) => { const s = text(value).replace(/\s+/g, " "); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

/** What an action said or made, from the input it ran with. */
function actionSummary(automation: string, input: JsonObject) {
  const kind = automationKind(automation);
  if (kind === "text") return { text: clip(input.text) };
  if (kind === "email") return { subject: clip(input.subject, 160), text: clip(input.text || text(input.html).replace(/<[^>]+>/g, " ")) };
  if (kind === "call_list") return { text: clip(object(input.list).title || object(input.list).key, 160) };
  if (kind === "todo") return { text: clip(input.title, 160) };
  if (kind === "outcome") return { text: clip(input.reason, 160) };
  if (kind === "pipeline") return { text: clip(input.template_id, 160) };
  return {};
}

function stageOf(node: JsonObject, byId: Map<string, JsonObject>) {
  let current: JsonObject | undefined = node;
  for (let guard = 0; current && guard < 20; guard += 1) {
    if (text(current.terminology_key).endsWith("stage")) return current;
    current = byId.get(text(current.parent_id));
  }
  return undefined;
}

/** Why a cadence's work item ended, in the terms a person would use. */
function endedBy(node: JsonObject, plan: JsonObject) {
  if (!terminal(node.status)) return null;
  const history = list(object(node.metadata).history).map(object);
  const last = [...history].reverse().find(entry => terminal(entry.to)) || {};
  const reason = text(last.reason), at = text(last.at || node.completed_at || node.skipped_at || node.canceled_at);
  const base = { at, actor_user_id: text(last.actor_user_id) };
  if (reason === "external_event:communication.received") return { ...base, reason: "replied", channel: text(object(last.payload).channel) };
  if (reason.startsWith("external_event:")) return { ...base, reason: "event", event: reason.slice("external_event:".length) };
  if (reason === "parent_finished" || reason === "manual_stage_move") return { ...base, reason: "stage_finished" };
  if (text(node.status) === "canceled" && (text(plan.outcome) === "lost" || text(object(plan.metadata).canceled_reason) === "lost")) return { ...base, reason: "lost", detail: text(plan.outcome_reason) };
  if (reason === "template_update") return { ...base, reason: "removed" };
  if (text(node.status) === "canceled") return { ...base, reason: "canceled" };
  if (text(last.actor_user_id)) return { ...base, reason: "person" };
  return { ...base, reason: text(node.status) === "completed" ? "completed" : "skipped" };
}

type Run = JsonObject;

function runView(run: Run) {
  const output = object(run.output), message = object(output.message), input = object(run.input);
  return {
    automation: text(run.automation), kind: automationKind(run.automation),
    status: text(run.status) === "succeeded" ? (output.skipped === true ? "skipped" : "done") : text(run.status) === "failed" ? "failed" : "running",
    at: text(run.completed_at || run.created_at), error: text(run.error),
    message_id: text(message.id), message_status: text(message.status),
    ...actionSummary(text(run.automation), input),
    // The execution keeps the input as authored; what was actually sent or made is in its result.
    ...(text(object(message.content).text) ? { text: clip(object(message.content).text) } : {}),
    ...(text(object(message.content).subject) ? { subject: clip(object(message.content).subject, 160) } : {}),
    ...(automationKind(run.automation) === "todo" && text(object(output.plan).title) ? { text: clip(object(output.plan).title, 160) } : {})
  };
}

/** The cadences on one project's work items, with every step's state, and the history of what automation did there. */
export async function leadAutomationActivity(orgId: string, projectId: string) {
  const [plans, nodes, runs] = await Promise.all([
    listPlanRecords(orgId, { project_id: projectId }),
    listNodeRecords(orgId, { project_id: projectId }),
    listAutomationRuns(orgId, { project_id: projectId, limit: 2_000 })
  ]);
  const planById = new Map(plans.map(plan => [text(plan.id), plan]));
  const nodeById = new Map(nodes.map(node => [text(node.id), node]));
  const runsByEvent = new Map<string, Run[]>();
  for (const run of runs) { const key = text(run.event_id); if (!runsByEvent.has(key)) runsByEvent.set(key, []); runsByEvent.get(key)!.push(run); }
  const now = Date.now();

  const cadences: JsonObject[] = [];
  const cadenceBindings = new Map<string, { node_id: string; step_id: string; title: string }>();
  for (const node of nodes) {
    const bindings = object(node.automation_bindings);
    const compiled: { hook: string; binding: JsonObject }[] = [];
    for (const [hook, entries] of Object.entries(bindings)) for (const entry of list(entries).map(object)) if (text(entry.compiled_from) === "sequence") compiled.push({ hook, binding: entry });
    if (!compiled.length) continue;
    const plan = planById.get(text(node.plan_id)) || {};
    const timers = list(object(node.metadata).timers).map(object).filter(timer => text(timer.compiled_from) === "sequence");
    const anchor = text(timers[0]?.anchor) || (compiled.some(entry => entry.hook === "onStarted") ? "started" : "ready");
    const anchorAt = text(anchor === "started" ? node.started_at : node.ready_at);
    const offsets = new Map(timers.map(timer => [text(timer.sequence_step), Number(timer.offset_minutes || 0)]));
    const stepIds: string[] = [];
    for (const { binding } of compiled) { const id = text(binding.sequence_step); if (id && !stepIds.includes(id)) stepIds.push(id); }
    stepIds.sort((a, b) => (offsets.get(a) || 0) - (offsets.get(b) || 0));
    const events = await listEventRecords(orgId, { node_id: text(node.id), limit: 300 });
    const startEvent = events.find(event => text(event.type) === (anchor === "started" ? "work.node.started" : "work.node.ready"));
    const ended = endedBy(node, plan);
    const stage = stageOf(node, nodeById);

    const steps = stepIds.map((stepId, index) => {
      const immediate = !offsets.has(stepId);
      const offset = offsets.get(stepId) || 0;
      const event = immediate ? startEvent : events.find(entry => text(entry.type) === "work.node.timer" && text(object(entry.payload).timer_id) === `sequence:${stepId}`);
      const stepRuns = event ? (runsByEvent.get(text(event.id)) || []) : [];
      const actions = compiled.filter(entry => text(entry.binding.sequence_step) === stepId).map(({ binding }) => {
        const run = stepRuns.find(entry => text(entry.binding_id) === text(binding.id));
        cadenceBindings.set(`${text(node.id)}\n${text(binding.id)}`, { node_id: text(node.id), step_id: stepId, title: text(node.title) });
        if (run) return runView(run);
        return { automation: text(binding.automation), kind: automationKind(binding.automation), status: "", at: "", error: "", message_id: "", message_status: "", ...actionSummary(text(binding.automation), object(binding.input)) };
      });
      const dueAt = anchorAt ? new Date(Date.parse(anchorAt) + offset * 60_000).toISOString() : "";
      let status: string;
      if (event) {
        const processed = ["completed", "failed"].includes(text(event.status));
        if (actions.some(action => action.status === "failed")) status = "failed";
        else if (actions.some(action => action.status === "done")) status = "done";
        else if (processed) status = "held";       // it fired; its conditions let nothing run
        else status = "running";
      } else if (terminal(node.status)) status = "stopped";
      else status = anchorAt ? "scheduled" : "waiting";
      return {
        id: stepId, index: index + 1, after_minutes: offset, status,
        at: event ? text(event.created_at) : "", due_at: event ? "" : dueAt,
        overdue: !event && !!dueAt && Date.parse(dueAt) < now && !terminal(node.status),
        actions
      };
    });

    const done = steps.filter(step => step.status === "done").length;
    const fired = steps.filter(step => ["done", "held", "failed", "running"].includes(step.status)).length;
    const next = steps.find(step => step.status === "scheduled") || null;
    const state = !anchorAt && !terminal(node.status) ? "not_started"
      : fired === steps.length ? "finished"
      : terminal(node.status) ? (anchorAt ? "stopped" : "not_started")
      : "running";
    cadences.push({
      node_id: text(node.id), template_node_id: text(node.template_node_id), title: text(node.title),
      plan_id: text(node.plan_id), template_id: text(plan.template_id), pipeline: text(plan.title),
      stage_id: text(stage?.template_node_id), stage_title: text(stage?.title),
      state, started_at: anchorAt, steps_total: steps.length, steps_done: done, steps_fired: fired,
      next: next ? { step_id: next.id, index: next.index, due_at: next.due_at, kinds: next.actions.map(action => action.kind) } : null,
      ended: state === "not_started" ? null : ended,
      stops_on_reply: list(node.external_triggers).map(object).some(trigger => text(trigger.event) === "communication.received"),
      steps
    });
  }
  // Cadences that never started on a lead that skipped their stage say nothing: leave them out.
  const shown = cadences.filter(cadence => cadence.state !== "not_started" || !terminal(nodeById.get(text(cadence.node_id))?.status))
    .sort((a, b) => Number(a.state !== "running") - Number(b.state !== "running") || text(b.started_at).localeCompare(text(a.started_at)));

  // Everything automation did here, newest first: each action that ran, from a cadence, a stage's own
  // automation or an organization rule.
  const history = runs.map(run => {
    const view = runViewWithSource(run, cadenceBindings, nodeById);
    return view;
  }).filter(entry => entry.kind !== "other" && entry.kind !== "notification");
  const counts = { text: 0, email: 0, call_list: 0, todo: 0 } as Record<string, number>;
  for (const entry of history) if (entry.status === "done" && entry.kind in counts) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  return { project_id: projectId, cadences: shown, history: history.slice(0, 200), counts };
}

function runViewWithSource(run: Run, cadenceBindings: Map<string, { node_id: string; step_id: string; title: string }>, nodeById: Map<string, JsonObject>) {
  const bindingId = text(run.binding_id), nodeId = text(run.node_id);
  const cadence = cadenceBindings.get(`${nodeId}\n${bindingId}`);
  const node = nodeById.get(nodeId);
  const stage = node ? stageOf(node, nodeById) : undefined;
  const source = cadence ? { type: "cadence", node_id: cadence.node_id, step_id: cadence.step_id, title: cadence.title }
    : bindingId.startsWith("org_rule:") ? { type: "rule", rule_id: bindingId.slice("org_rule:".length).split(":")[0] }
    : bindingId.startsWith("flow:") ? { type: "flow" }
    : { type: "stage", node_id: nodeId, title: text(node?.title) };
  return { ...runView(run), event: text(run.event_type), stage_id: text(stage?.template_node_id), stage_title: text(stage?.title), source };
}

/**
 * How many automated texts, emails, call-list entries and to-dos went out in a period, overall and by
 * pipeline and stage. `visible` limits it to the projects a viewer may see.
 */
export async function automationTotals(orgId: string, options: { from?: string; to?: string; template_id?: string; stage_id?: string; visible?: (projectId: string) => boolean } = {}) {
  const to = text(options.to) || new Date().toISOString();
  const from = text(options.from) || new Date(Date.parse(to) - 30 * 86_400_000).toISOString();
  const runs = (await listAutomationRuns(orgId, { from, to, status: "succeeded", automations: COUNTED_AUTOMATIONS, slim: true, limit: 20_000 }))
    .filter(run => !options.visible || !text(run.project_id) || options.visible(text(run.project_id)));
  const plans = new Map((await listPlanRecords(orgId)).map(plan => [text(plan.id), plan]));
  // The stage of each work item that ran something: read once per plan that had activity.
  const stageByNode = new Map<string, { id: string; title: string }>();
  for (const planId of new Set(runs.map(run => text(run.plan_id)).filter(Boolean))) {
    const nodes = await listNodeRecords(orgId, { plan_id: planId });
    const byId = new Map(nodes.map(node => [text(node.id), node]));
    for (const node of nodes) { const stage = stageOf(node, byId); if (stage) stageByNode.set(text(node.id), { id: text(stage.template_node_id), title: text(stage.title) }); }
  }
  const blank = () => ({ text: 0, email: 0, call_list: 0, todo: 0, total: 0 });
  const totals = blank();
  const groups = new Map<string, JsonObject & ReturnType<typeof blank>>();
  for (const run of runs) {
    const plan = plans.get(text(run.plan_id));
    const templateId = text(plan?.template_id), stage = stageByNode.get(text(run.node_id));
    if (text(options.template_id) && templateId !== text(options.template_id)) continue;
    if (text(options.stage_id) && stage?.id !== text(options.stage_id)) continue;
    const kind = automationKind(run.automation) as "text" | "email" | "call_list" | "todo";
    const key = `${templateId}\n${stage?.id || ""}`;
    if (!groups.has(key)) groups.set(key, { template_id: templateId, pipeline: text(plan?.title), stage_id: stage?.id || "", stage_title: stage?.title || "", ...blank() });
    const group = groups.get(key)!;
    group[kind] += 1; group.total += 1; totals[kind] += 1; totals.total += 1;
  }
  return { from, to, truncated: runs.length >= 20_000, totals, groups: [...groups.values()].sort((a, b) => b.total - a.total) };
}
