import { notifyWorkEvent, workflowNotificationInput } from "../platform/notification_events.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { env } from "../src/config/env.js";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

import { readDocument, type JsonObject } from "../platform/storage.js";
import {
  beginExecutionRecord,
  claimEvents,
  createEventRecord,
  finishEventRecord,
  renewEventLease,
  finishExecutionRecord,
  listNodeRecords,
  readNodeRecord,
  readPlanRecord,
  listPlanRecords,
  nodeBindingRanSince
} from "./storage.js";
import { workAutomation, type WorkAutomationContext } from "./registry.js";
import { createWorkDataResolver, registerBuiltinContextProviders, type WorkContextScope } from "./context.js";
import { expandAutomationRules, readAutomationRules } from "./rules.js";
import { evaluateConditions } from "./conditions.js";
import { bindingExecutionId, bindingsForEvent } from "./bindings.js";
const deferredEvents=new AsyncLocalStorage<boolean>();
/** Record events during domain transactions; dispatch only after their commit. */
export function withDeferredWorkEvents<T>(operation:()=>Promise<T>){return deferredEvents.run(true,operation);}
const historyEvents=new AsyncLocalStorage<boolean>();
/**
 * Development only (development/demo-history): every event `run` emits is history that already happened, recorded as
 * delivered (`completed`) and never run. Delivering it would apply today's rules, notifications, integrations and
 * bindings to months-old work, long after the history is built; what the history wants of a delivery (Feed posts) it
 * writes itself.
 */
export function recordingWorkHistory<T>(run:()=>Promise<T>){
  if(env.isProduction)throw new Error("Work history is recorded only on development.");
  return historyEvents.run(true,run);
}
export async function dispatchDeferredWorkEvents(){
  if(deferredEvents.getStore()||!(env.deploymentTopology==="single"||process.env.PLATFORM_PROCESS_ROLE==="worker"))return;
  if(env.isTest||process.env.NODE_ENV==="test")await drainWorkEvents();else scheduleWorkEventDrain();
}
import {
  createProjectScheduleRequirement,
  createWorkNotification,
  patchProjectDocument,
  registerBuiltinWorkAutomations
} from "./automations/builtins.js";

const workerId = `work_worker_${process.pid}_${randomUUID().slice(0, 8)}`;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

// Conditions are evaluated over the full condition context: event, payload,
// context, project, plan, and node. The contract — the original equality map
// ({ "project.claims.welcome_call": "" } reads as "not yet claimed") and
// operator groups — lives in ./conditions.ts and is shared by every surface.
export function conditionMatches(conditions: JsonObject, context: JsonObject) {
  return evaluateConditions(conditions, context);
}

/**
 * `proposal.signed` subscriptions remain readable; only document.signed is
 * emitted. They match a signed proposal from either path: the retired proposal
 * link (`document_source: "proposals"`) or a proposal signed through Documents
 * (`document_type: "proposal"` or a `proposal` tag).
 */
export function matchesWorkEvent(subscription: string, event: JsonObject) {
  if (subscription === event.type) return true;
  if (subscription !== "proposal.signed" || event.type !== "document.signed") return false;
  const payload = asObject(event.payload);
  return payload.document_source === "proposals" || payload.document_type === "proposal"
    || asArray(payload.document_tags).map(cleanText).includes("proposal");
}

/** The scope a project event names (a delivery or payment for one scope), or "" when it is about the whole project. */
function eventTargetPlanId(event: JsonObject) {
  const payload = asObject(event.payload);
  const entity = asObject(payload.event || payload.delivery || payload.payment);
  return cleanText(payload.work_plan_id || entity.work_plan_id || asObject(entity.metadata).work_plan_id);
}

function eventTargetsNode(event: JsonObject, node: JsonObject) {
  const payload = asObject(event.payload);
  const entity = asObject(payload.event || payload.delivery || payload.payment);
  const metadata = asObject(entity.metadata);
  const targetPlanId = eventTargetPlanId(event);
  const targetScopePieceId = cleanText(payload.scope_piece_id || entity.scope_piece_id || metadata.scope_piece_id);
  if (targetPlanId && targetPlanId !== cleanText(node.plan_id)) return false;
  if (targetScopePieceId && targetScopePieceId !== cleanText(node.scope_piece_id)) return false;
  return true;
}

async function projectForEvent(event: JsonObject, plan: JsonObject): Promise<JsonObject> {
  const orgId = cleanText(event.organization_id);
  const projectId = cleanText(event.project_id || plan.project_id);
  if (!orgId || !projectId) return {};
  const document = await readDocument(orgId, "projects", projectId).catch(() => null);
  return document ? { id: projectId, ...asObject(document.data) } : { id: projectId };
}

/**
 * The contact an event is about: a contact event names it; for a project event it is the project's primary
 * contact, read only when a rule or binding mentions `contact` (docs/architecture/automation-authoring.md).
 */
export async function contactForEvent(event: JsonObject, project: JsonObject): Promise<JsonObject> {
  const orgId = cleanText(event.organization_id);
  let contactId = cleanText(asObject(event.payload).contact_id || asObject(event.context).contact_id);
  if (!contactId && cleanText(project.id)) {
    const { projectContactLinks } = await import("../contacts/records.js");
    const links = await projectContactLinks(orgId, cleanText(project.id)).catch(() => []);
    contactId = cleanText((links.find((link) => link.primary) || links[0])?.contact_id);
  }
  if (!orgId || !contactId) return {};
  const { readContact } = await import("../contacts/records.js");
  const { contactView } = await import("../contacts/events.js");
  const record = await readContact(orgId, contactId).catch(() => null);
  return record ? contactView(record) : {};
}
const mentionsContact = (value: unknown) => /contact/.test(JSON.stringify(value ?? null));

function automationBindingsForEvent(event: JsonObject, plan: JsonObject, node: JsonObject) {
  // A lifecycle hook means this container's own work event and nothing else;
  // see ./bindings.ts.
  return cleanText(event.node_id)
    ? bindingsForEvent(node.automation_bindings, cleanText(event.type), "node")
    : bindingsForEvent(plan.automation_bindings, cleanText(event.type), "plan");
}

async function applyExternalTriggers(event: JsonObject, project: JsonObject) {
  const type = cleanText(event.type);
  if (type.startsWith("work.")) return;
  const orgId = cleanText(event.organization_id);
  const nodes = (await listNodeRecords(orgId, {
    ...(cleanText(event.project_id) ? { project_id: cleanText(event.project_id) } : {}),
    open_only: true
  }));
  for (const node of nodes) {
    if (!eventTargetsNode(event, node)) continue;
    const triggers = asArray(node.external_triggers).map(asObject);
    for (const trigger of triggers) {
      if (!matchesWorkEvent(cleanText(trigger.event), event)) continue;
      const conditionContext = {
        event,
        payload: asObject(event.payload),
        context: asObject(event.context),
        project,
        plan: {},
        node
      };
      if (!conditionMatches(asObject(trigger.conditions), conditionContext)) continue;
      const { transitionWorkNode } = await import("./service.js");
      await transitionWorkNode(orgId, cleanText(node.id), cleanText(trigger.transition || "completed"), {
        reason: `external_event:${type}`,
        payload: asObject(event.payload),
        actor_user_id: cleanText(asObject(event.context).actor_user_id)
      });
    }
  }
}

type ExecutableBinding = {
  binding: JsonObject;
  bindingId: string;
  plan: JsonObject;
  node: JsonObject;
};

async function assertEventLease(event: JsonObject) {
  if (!(await renewEventLease(cleanText(event.id), cleanText(event.lease_owner)))) throw new Error("Work event lease lost.");
}

async function executeBinding(event: JsonObject, executable: ExecutableBinding, project: JsonObject, contact: JsonObject = {}) {
  await assertEventLease(event);
  const orgId = cleanText(event.organization_id);
  const { binding, bindingId, plan, node } = executable;
  const automationId = cleanText(binding.automation);
  const execution = (await beginExecutionRecord({
    organization_id: orgId,
    event_id: event.id,
    lease_owner: event.lease_owner,
    binding_id: bindingId,
    automation: automationId,
    input: asObject(binding.input)
  }));
  if (!execution.execute) return { executed: false };
  try {
    const handler = workAutomation(automationId);
    if (!handler) throw new Error(`Unknown work automation '${automationId}'.`);
    const idempotencyKey = `${cleanText(event.idempotency_key)}:${bindingId}`;
    const dataScope: WorkContextScope = {
      organization_id: orgId,
      branch_id: cleanText(event.branch_id || "default") || "default",
      project_id: cleanText(project.id || plan.project_id || event.project_id),
      event,
      plan,
      node
    };
    const planContext = asObject(plan.context);
    const automationContext: WorkAutomationContext = {
      origin: bindingId.startsWith("org_rule:") ? "organization_rule" : "scope",
      event,
      plan,
      node,
      project,
      contact,
      scope: asObject(planContext.scope_piece || planContext.scope),
      proposal: asObject(planContext.proposal),
      now: new Date().toISOString(),
      idempotencyKey,
      data: createWorkDataResolver(dataScope),
      services: {
        patchProject: async (patch) => (await assertEventLease(event), await patchProjectDocument(orgId, cleanText(project.id || plan.project_id), patch)),
        createScheduleRequirement: async (input) => await createProjectScheduleRequirement(orgId, cleanText(project.id || plan.project_id), input),
        createNotification: async (input) => await createWorkNotification(orgId, cleanText(event.branch_id), cleanText(project.id || plan.project_id), await workflowNotificationInput(event,plan,node,binding,bindingId,input)),
        transitionNode: async (nodeId, status, input = {}) => {
          const { transitionWorkNode } = await import("./service.js");
          await assertEventLease(event);
          return await transitionWorkNode(orgId, nodeId, status, input) || {};
        },
        emit: async (type, payload = {}, context = {}) => (await emitWorkEvent({
          organization_id: orgId,
          branch_id: event.branch_id,
          project_id: event.project_id,
          plan_id: event.plan_id,
          node_id: event.node_id,
          type,
          payload,
          context,
          idempotency_key: `${idempotencyKey}:${type}`
        })) || {}
      }
    };
    await assertEventLease(event);
    const output = await handler(automationContext, asObject(binding.input));
    (await finishExecutionRecord(cleanText(event.id), bindingId, cleanText(event.lease_owner), output));
    return { executed: true };
  } catch (error) {
    (await finishExecutionRecord(cleanText(event.id), bindingId, cleanText(event.lease_owner), {}, error));
    await assertEventLease(event);
    if (binding.continue_on_error !== true) throw error;
    return { executed: true };
  }
}

async function executeEvent(event: JsonObject) {
  await assertEventLease(event);
  // When a feedback request goes out is organization rules running feedback.requestReview.v1 (feedback/setup.ts).
  // A delivered measurement report brings the project's default work order and its lists (GP-294). Runs under the
  // durable claim; a failure is logged and never stops the rules and scopes listening to the event.
  if (cleanText(event.type) === "measurement.report.completed" && cleanText(event.project_id)) {
    try {
      const { ensureMeasurementOperations } = await import("../operations/measurement-operations.js");
      await ensureMeasurementOperations(cleanText(event.organization_id), cleanText(event.project_id), { trigger: "report" });
    } catch (error) { console.warn("Measurement work order on report delivery failed", cleanText(event.project_id), error instanceof Error ? error.message : error); }
    await assertEventLease(event);
  }
  // The wait after a manual stage move ended (work/service.ts, "A stage set by hand"). Run under this event's
  // claim, so two schedulers or two people moving the same project start the stage once.
  if (cleanText(event.type) === "work.plan.manual_stage_due") {
    const { startSettledManualStage } = await import("./service.js");
    await startSettledManualStage(cleanText(event.organization_id), cleanText(event.plan_id), asObject(event.payload));
    return;
  }
  registerBuiltinWorkAutomations();
  registerBuiltinContextProviders();
  const orgId = cleanText(event.organization_id);
  const branchId = cleanText(event.branch_id || "default") || "default";
  const plan: JsonObject = cleanText(event.plan_id) ? (await readPlanRecord(orgId, cleanText(event.plan_id))) || {} : {};
  const node: JsonObject = cleanText(event.node_id) ? (await readNodeRecord(orgId, cleanText(event.node_id))) || {} : {};
  let project = await projectForEvent(event, plan);
  // Loaded once per event, and for a project event only when something asks for it.
  let contact: JsonObject | null = null;
  const contactFor = async (...uses: unknown[]) => {
    if (contact) return contact;
    if (!cleanText(asObject(event.payload).contact_id) && !uses.some(mentionsContact)) return {};
    contact = await contactForEvent(event, project);
    return contact;
  };

  await notifyWorkEvent(event);
  await (await import('../integrations/jobs.js')).enqueueConnectionEvent(event);
  await assertEventLease(event);

  // 1. Organization automation rules — the always-on layer above every scope
  //    set. Evaluated first so org policy supersedes scope behavior.
  const { rules } = await readAutomationRules(orgId, branchId).catch(() => ({ rules: [] as JsonObject[] }));
  const type = cleanText(event.type);
  // Work that was re-entered (metadata.rerun_at, set by a manual stage move) starts again, but what already ran
  // for this work item within the organization's no-repeat window is not run again. Not sequencing: the same
  // once-only rule the idempotency keys give, kept across a re-entry.
  let repeatSince = "";
  if (cleanText(asObject(node.metadata).rerun_at) && ["work.node.ready", "work.node.started", "work.node.timer"].includes(type)) {
    const { readWorkConfiguration } = await import("./config.js");
    const hours = Number(asObject(asObject(await readWorkConfiguration(orgId, branchId)).stage_moves).no_repeat_hours ?? 24);
    if (hours > 0) repeatSince = new Date(Date.now() - hours * 3_600_000).toISOString();
  }
  const ranRecently = async (bindingId: string) => !!repeatSince && (await nodeBindingRanSince(orgId, cleanText(node.id), bindingId, repeatSince));
  // A rule may carry several actions; each runs as its own execution, in order.
  for (const rule of expandAutomationRules(rules)) {
    if (rule.enabled === false || !cleanText(rule.automation)) continue;
    if (!matchesWorkEvent(cleanText(rule.event), event)) continue;
    const ruleContact = await contactFor(rule.conditions, rule.input, rule.automation);
    const conditionContext = { event, payload: asObject(event.payload), context: asObject(event.context), project, plan, node, contact: ruleContact };
    if (!conditionMatches(asObject(rule.conditions), conditionContext)) continue;
    if (await ranRecently(`org_rule:${cleanText(rule.id)}`)) continue;
    const result = await executeBinding(event, {
      binding: { id: cleanText(rule.id), automation: rule.automation, input: asObject(rule.input), continue_on_error: rule.continue_on_error === true },
      bindingId: `org_rule:${cleanText(rule.id)}`,
      plan,
      node
    }, project, ruleContact);
    if (result.executed) { project = await projectForEvent(event, plan); if (contact) contact = null; }
  }

  // 1b. A flow step's actions or a flow outcome's effects (docs/architecture/flows.md), read from the stored flow
  //     version the run plays, run like rules so flows add no second automation runtime.
  if (type === "flow.step.completed" || type === "flow.run.completed") {
    const { flowAutomationsForEvent } = await import("../flows/service.js");
    const payload = asObject(event.payload);
    for (const entry of await flowAutomationsForEvent(event)) {
      const flowContact = await contactFor(entry.conditions, entry.input, entry.automation);
      const conditionContext = { event, payload, answers: asObject(payload.answers), context: asObject(event.context), project, plan, node, contact: flowContact };
      if (!conditionMatches(asObject(entry.conditions), conditionContext)) continue;
      const result = await executeBinding(event, {
        binding: { id: entry.id, automation: entry.automation, input: entry.input, continue_on_error: true },
        bindingId: `flow:${cleanText(payload.run_id)}:${entry.id}`,
        plan,
        node
      }, project, flowContact);
      if (result.executed) { project = await projectForEvent(event, plan); if (contact) contact = null; }
    }
  }

  // 2. Declarative node transitions (external triggers) across the project.
  await applyExternalTriggers(event, project);

  // 3. Scope bindings on the targeted plan or node. Project state is
  //    refreshed after each executed binding so later bindings (and their
  //    conditions) observe earlier writes — e.g. a claim taken by a sibling
  //    binding in the same cascade.
  const bindings = automationBindingsForEvent(event, plan, node);
  for (const [index, binding] of bindings.entries()) {
    if (binding.enabled === false) continue;
    const bindingContact = await contactFor(binding.conditions, binding.input);
    const conditionContext = { event, payload: asObject(event.payload), context: asObject(event.context), project, plan, node, contact: bindingContact };
    if (!conditionMatches(asObject(binding.conditions), conditionContext)) continue;
    const bindingId = bindingExecutionId(binding, type, index);
    if (await ranRecently(bindingId)) continue;
    const result = await executeBinding(event, { binding, bindingId, plan, node }, project, bindingContact);
    if (result.executed && index < bindings.length - 1) project = await projectForEvent(event, plan);
  }

  // 4. A project event (a visit scheduled, a payment received) reaches the scopes running on its project: a board's
  //    own bindings keyed by the event's full name run once for each of its running instances, unless the event
  //    names another scope. This is how a board acts on its jobs without a pipeline step to hang the binding on.
  if (!cleanText(event.plan_id) && !cleanText(event.node_id) && !type.startsWith("work.") && cleanText(event.project_id)) {
    const target = eventTargetPlanId(event);
    const scopes = (await listPlanRecords(orgId, { project_id: cleanText(event.project_id) }))
      .filter((scope) => !["completed", "canceled"].includes(cleanText(scope.status)) && (!target || cleanText(scope.id) === target));
    for (const scope of scopes) {
      const scopeBindings = bindingsForEvent(scope.automation_bindings, type, "plan");
      for (const [index, binding] of scopeBindings.entries()) {
        if (binding.enabled === false) continue;
        const bindingContact = await contactFor(binding.conditions, binding.input);
        const conditionContext = { event, payload: asObject(event.payload), context: asObject(event.context), project, plan: scope, node: {}, contact: bindingContact };
        if (!conditionMatches(asObject(binding.conditions), conditionContext)) continue;
        const result = await executeBinding(event, { binding, bindingId: `scope:${cleanText(scope.id)}:${bindingExecutionId(binding, type, index)}`, plan: scope, node: {} }, project, bindingContact);
        if (result.executed) project = await projectForEvent(event, scope);
      }
    }
  }
}

/**
 * How many events this process works on at once (WORK_EVENT_CONCURRENCY). Each is a different organization's:
 * the claim never hands out two events of one organization together. The platform worker defaults to 4, or to
 * half its database pool when that is less (its other lanes share the pool); any other process that drains (a
 * single-node deployment's HTTP process, a test) stays at one at a time.
 */
export function workEventConcurrency() {
  const configured = Number(process.env.WORK_EVENT_CONCURRENCY);
  if (Number.isInteger(configured) && configured >= 1) return Math.min(configured, 64);
  if (process.env.PLATFORM_PROCESS_ROLE !== "worker") return 1;
  const pool = Number(process.env.POSTGRES_POOL_MAX);
  return Number.isFinite(pool) && pool >= 1 ? Math.max(1, Math.min(4, Math.floor(pool / 2))) : 4;
}

/** Runs one claimed event under its lease and records how it ended. */
async function processClaimedEvent(event: JsonObject) {
  let leaseLost = false;
  const heartbeat = setInterval(() => {
    void renewEventLease(cleanText(event.id), cleanText(event.lease_owner)).then(owned => { if (!owned) leaseLost = true; }).catch(() => { leaseLost = true; });
  }, 15000);
  heartbeat.unref();
  try {
    try { await (await import("../channels/feed.js")).recordFeedEvent(event); } catch { console.warn("Unable to materialize Feed event", cleanText(event.id)); }
    if (await isCapabilityEnabled(cleanText(event.organization_id), "platform.expanded_access")) await executeEvent(event);
    if (!leaseLost) await finishEventRecord(cleanText(event.id), cleanText(event.lease_owner));
  } catch (error) {
    if (!leaseLost) await finishEventRecord(cleanText(event.id), cleanText(event.lease_owner), error);
  } finally { clearInterval(heartbeat); }
}

let draining = false;
// A drain requested while one runs (an event emitted after that pass last
// looked at the queue) runs again right after it instead of waiting a tick.
let drainRequested = false;
/**
 * Processes up to `limit` events. It claims only what it can start at once, so no claimed event waits here
 * while its lease runs. As one finishes, the next claim takes that organization's following event or another
 * organization's; the pass ends when nothing is claimable and nothing is running. Other processes drain the
 * same queue at the same time (see claimEvents).
 */
export async function drainWorkEvents(limit = 100, eventTypes?: readonly string[]) {
  if (draining) { if(!eventTypes)drainRequested = true; return 0; }
  draining = true;
  let processed = 0;
  const concurrency = workEventConcurrency();
  const active = new Set<Promise<void>>();
  try {
    for (;;) {
      const room = Math.min(concurrency - active.size, limit - processed - active.size);
      if (room > 0) {
        for (const event of await claimEvents(workerId, room, 5, eventTypes)) {
          const running: Promise<void> = processClaimedEvent(event).then(() => { processed++; }).finally(() => { active.delete(running); });
          active.add(running);
        }
      }
      if (!active.size) break;
      await Promise.race(active);
    }
    return processed;
  } finally {
    // A claim or an event's bookkeeping failed: let the events already started end before the pass does.
    await Promise.allSettled(active);
    draining = false;
    if (drainRequested) { drainRequested = false; scheduleWorkEventDrain(); }
  }
}

/*
 * The platform worker's own drain loop. Draining used to be the last step of the scheduler tick, which one
 * worker process runs at a time under the `work-scheduler` task lease: a second worker host could not help, and
 * a tick that failed before its last step drained nothing. Claims are safe across processes, so every worker
 * process polls the queue itself (WORK_EVENT_POLL_MS, default 2 seconds; an empty queue costs one index probe).
 * WORK_EVENT_WORKER_DISABLED=1 keeps a worker process out of the queue.
 */
let eventWorkerTimer: ReturnType<typeof setInterval> | null = null;
let eventWorkerPass: Promise<unknown> | null = null;
export function startWorkEventWorker() {
  if (eventWorkerTimer || process.env.WORK_EVENT_WORKER_DISABLED === "1") return;
  const configured = Number(process.env.WORK_EVENT_POLL_MS);
  const every = Number.isFinite(configured) && configured >= 250 ? configured : 2000;
  eventWorkerTimer = setInterval(() => {
    if (eventWorkerPass) return;
    eventWorkerPass = drainWorkEvents()
      .then((processed) => { if (processed >= 100) scheduleWorkEventDrain(); })
      .catch((error) => console.warn("Work event drain failed", error))
      .finally(() => { eventWorkerPass = null; });
  }, every);
  eventWorkerTimer.unref?.();
}
/** Stops polling and waits for the pass in progress, so a shutdown ends its events instead of abandoning them. */
export async function stopWorkEventWorker() {
  if (eventWorkerTimer) clearInterval(eventWorkerTimer);
  eventWorkerTimer = null;
  await eventWorkerPass;
}

/* R4-RAIL-2: the event record is durable once createEventRecord returns, so
 * the HTTP request that emitted it must not wait while this process drains
 * the whole queue (every organization's pending events, up to 100 per pass —
 * 16–90 s under load). The drain is scheduled right after the response
 * instead; an event it cannot reach is claimed by the next scheduler tick
 * (single topology) or the platform worker (cluster), exactly as before. */
let drainScheduled = false;
export function scheduleWorkEventDrain() {
  if (drainScheduled) return;
  drainScheduled = true;
  setImmediate(() => {
    drainScheduled = false;
    void drainWorkEvents().then((processed) => {
      // A full pass may have left more work: keep going in the background.
      if (processed >= 100) scheduleWorkEventDrain();
    }).catch((error) => console.warn("Background work event drain failed", error));
  });
}

/* process: false only records the event; "inline" drains before returning
 * (deterministic test suites and callers that need the effects applied);
 * "background" (the runtime default) schedules the drain. */
/**
 * `occurredAt` (server callers only, never request input) dates an event that happened before it was emitted, such as
 * a queued signing delivered later: the activity and feed show it then. It is ignored when it is not in the past.
 */
export async function emitWorkEvent(input: JsonObject, options: { process?: boolean | "inline" | "background"; occurredAt?: string } = {}) {
  if (!(await isCapabilityEnabled(cleanText(input.organization_id), "platform.expanded_access"))) {
    return { ...input, status: "disabled" };
  }
  const result = (await createEventRecord({
    ...input,
    type: cleanText(input.type || input.event) === "proposal.signed" ? "document.signed" : cleanText(input.type || input.event),
    ...(cleanText(input.type || input.event) === "proposal.signed" ? { payload: { ...asObject(input.payload), document_type: "proposal", document_tags: ["proposal"], document_source: "proposals", document_id: asObject(input.payload).proposal_id } } : {}),
    idempotency_key: cleanText(input.idempotency_key) || `${cleanText(input.type || input.event)}:${randomUUID()}`
  }, { occurredAt: options.occurredAt, delivered: historyEvents.getStore() === true }));
  if (historyEvents.getStore() === true) return result.event;
  if (!deferredEvents.getStore() && options.process !== false && (env.deploymentTopology === "single" || process.env.PLATFORM_PROCESS_ROLE === "worker")) {
    // Test runs drain inline so assertions see automation effects; NODE_ENV is
    // read at call time because suites set it after importing the config.
    const testRuntime = env.isTest || process.env.NODE_ENV === "test";
    const inline = options.process === "inline" || (options.process !== "background" && testRuntime);
    if (inline) await drainWorkEvents();
    else scheduleWorkEventDrain();
  }
  return result.event;
}
