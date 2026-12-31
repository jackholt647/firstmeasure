import { randomUUID } from "node:crypto";

import { badRequest, notFound } from "../platform/errors.js";
import { readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { systemTimezone, resolveOrganizationTimezone, zonedInstant, zonedParts } from "../platform/timezone.js";
import { readWorkConfiguration } from "./config.js";
import { createWorkPlan, patchWorkNode, transitionWorkNode } from "./service.js";
import { readNodeRecord, readPlanRecord, updateNodeRecord } from "./storage.js";

/**
 * Following up (docs/architecture/todos.md, "Calls to make"). There is no follow-up kind of work. Something to do later is an
 * ordinary to-do; when it is a call it carries `metadata.call` (who, which number, where on the retry schedule it is) and
 * has an entry on an ordinary call list, due when the to-do is. Texts and emails that go out later are automations.
 */

/** Plans that hold one to-do somebody (or an automation) made, as opposed to a step of a scope. */
export const MADE_TODO_SOURCES = ["manual_todo", "automation_todo", "follow_up"];
/** How to-dos were marked before 2026-12-24. Read so older records keep working; never written. */
const OLD_TAG = "follow_up";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function stringArray(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.map(cleanText).filter(Boolean))] : [];
}

function hasOldTag(node: JsonObject) {
  const metadata = asObject(node.metadata);
  return cleanText(metadata.kind) === OLD_TAG || stringArray(metadata.type_tags || metadata.tags).includes(OLD_TAG);
}

/** What a to-do says about the call it asks for, or null when it is not a call. */
export function todoCall(node: JsonObject | null | undefined): JsonObject | null {
  if (!node) return null;
  const metadata = asObject(node.metadata), call = asObject(metadata.call);
  if (Object.keys(call).length) return call;
  const old = asObject(metadata.follow_up);
  return hasOldTag(node) && Object.keys(old).length && (cleanText(old.channel) || "call") === "call" ? old : null;
}

export function isCallTodo(node: JsonObject | null | undefined) {
  return !!todoCall(node);
}

/** True when somebody (or an automation) made this to-do on its own; false for a step of a scope. */
export async function isMadeTodo(orgId: string, node: JsonObject | null | undefined) {
  if (!node) return false;
  const plan = await readPlanRecord(orgId, cleanText(node.plan_id));
  return !!plan && MADE_TODO_SOURCES.includes(cleanText(plan.source_type));
}

const BOOKED_TRIGGER = { event: "project.event_scheduled", transition: "completed", conditions: { "payload.event_type_default_id": "sales_appointment" } };

function addPolicyInterval(date: Date, amountValue: unknown, unitValue: unknown) {
  const amount = Math.max(1, Math.round(Number(amountValue) || 1));
  const unit = cleanText(unitValue) || "days";
  if (unit === "months") date.setUTCMonth(date.getUTCMonth() + amount);
  else date.setUTCDate(date.getUTCDate() + (unit === "weeks" ? amount * 7 : amount));
}

/** When the next try is due: a date, or the company's own time of day on it. `timezone` is where the company is. */
export function nextFollowUpPolicySchedule(configurationValue: unknown, node: JsonObject | null, triggerValue: unknown, nowValue: Date = new Date(), timezone = systemTimezone()) {
  const configuration = asObject(configurationValue);
  const policy = asObject(configuration.retry_policy);
  const trigger = cleanText(triggerValue);
  const triggers = stringArray(policy.triggers);
  const steps = Array.isArray(policy.steps) ? policy.steps.map(asObject) : [];
  if (policy.enabled === false || !triggers.includes(trigger) || !steps.length) return null;
  const followUp = todoCall(node) || {};
  const currentIndex = Number.isInteger(Number(followUp.policy_step_index)) ? Number(followUp.policy_step_index) : -1;
  let policyStepIndex = currentIndex + 1;
  if (policyStepIndex >= steps.length) {
    if (cleanText(policy.after_last) === "stop") return null;
    policyStepIndex = steps.length - 1;
  }
  const step = steps[policyStepIndex] || steps[steps.length - 1] || {};
  const today = zonedParts(new Date(nowValue), timezone);
  const due = new Date(Date.UTC(today.year, today.month - 1, today.day, 12));
  addPolicyInterval(due, step.amount, step.unit);
  const defaultTime = cleanText(configuration.default_time);
  const [hour, minute] = defaultTime.split(":").map(Number);
  return {
    due_at: defaultTime ? zonedInstant(due.getUTCFullYear(), due.getUTCMonth() + 1, due.getUTCDate(), hour || 0, minute || 0, timezone).toISOString() : due.toISOString().slice(0, 10),
    policy_step_index: policyStepIndex,
    policy_step_id: cleanText(step.id),
    policy_step_label: cleanText(step.label),
    policy_trigger: trigger
  };
}

/**
 * Something to do for a customer later. A call (the default channel) carries its call details and goes on a call list: the
 * entry it came from when `call.entry_id` names one, so its attempts keep counting, else the organization's list for
 * calls to make. Any other channel is a plain to-do. Both check themselves off when the appointment is booked, unless
 * `completion_policy` is `explicit`. Details may still arrive under `metadata.follow_up`, as older callers send them.
 */
export async function createFollowUpTodo(orgIdValue: unknown, inputValue: JsonObject = {}) {
  const orgId = cleanText(orgIdValue);
  const input = asObject(inputValue);
  const branchId = cleanText(input.branch_id || input.branchId || "default") || "default";
  const projectId = cleanText(input.project_id || input.projectId);
  const configuration = await readWorkConfiguration(orgId, branchId);
  const followUps = asObject(configuration.follow_ups);
  const id = cleanText(input.id) || `follow_up_${randomUUID()}`;
  const sourceKey = cleanText(input.source_key || input.sourceKey) || `follow_up:${id}`;
  const { follow_up: oldDetails, call: givenCall, kind: _kind, type_tags: givenTags, ...metadata } = asObject(input.metadata);
  const details: JsonObject = { ...asObject(oldDetails), ...asObject(givenCall) };
  const channel = cleanText(details.channel || input.channel || "call") || "call";
  const isCall = channel === "call";
  const origin = cleanText(details.origin || input.origin || "manual") || "manual";
  const title = cleanText(input.title || followUps.default_title || "Follow-up call");
  const { channel: _channel, completion_policy: completionPolicy, ...callDetails } = details;
  const tags = stringArray(givenTags).filter((tag) => tag !== OLD_TAG);
  const contact = { contact_id: cleanText(details.contact_id), name: cleanText(details.contact_name), phone: cleanText(details.phone) };
  const result = await createWorkPlan({
    organization_id: orgId,
    branch_id: branchId,
    project_id: projectId,
    department_ids: input.department_ids,
    source_type: "manual_todo",
    source_id: id,
    source_key: sourceKey,
    title,
    root_nodes: [{
      id: "task",
      title,
      description: cleanText(input.body || input.description),
      terminology_key: "work.task",
      actionable: true,
      show_in_todo_list: true,
      priority: Math.max(0, Math.round(Number(input.priority) || 0)),
      assigned_user_ids: stringArray(input.assigned_user_ids),
      assigned_role_ids: stringArray(input.assigned_role_ids),
      assigned_resource_group_ids: stringArray(input.assigned_resource_group_ids),
      external_triggers: completionPolicy === "explicit" ? [] : [BOOKED_TRIGGER],
      metadata: {
        ...metadata,
        kind: "manual",
        ...(tags.length ? { type_tags: tags } : {}),
        // It checks itself off when the appointment is booked, and a person can always check it off too.
        manual_completion: true,
        origin,
        ...(isCall ? { call: { ...callDetails, origin, ...(completionPolicy ? { completion_policy: completionPolicy } : {}) } } : {}),
        ...(!isCall && (contact.contact_id || contact.phone || contact.name) ? { contact_refs: [contact] } : {}),
        frontend_action: Object.keys(asObject(metadata.frontend_action)).length
          ? asObject(metadata.frontend_action)
          : isCall
            ? { kind: "open_customer_call", project_id: projectId, contact_id: contact.contact_id, customer_number: contact.phone, purpose: title }
            : { kind: "open_project", project_id: projectId, tab: "comms" },
        payload: { project_id: projectId, ...asObject(metadata.payload), ...asObject(input.payload) }
      }
    }],
    context: { project_id: projectId, ...asObject(input.context) },
    metadata: { hide_from_boards: true, kind: "manual" },
    start_immediately: true
  });
  const roots = Array.isArray(asObject(result.tree).root_nodes) ? asObject(result.tree).root_nodes as unknown[] : [];
  let node = asObject(roots[0]);
  const dueAt = cleanText(input.due_at || input.dueAt);
  const nodeId = cleanText(node.id);
  if (dueAt && nodeId && (result.created || !cleanText(node.due_at))) node = asObject(await patchWorkNode(orgId, nodeId, { due_at: dueAt }));
  if (isCall && nodeId) await (await import("../comms/call-lists.js")).placeCallTodo(orgId, node);
  return { ...result, node };
}

/**
 * Records made before 2026-12-24 marked as follow-ups become what they are: a call to make, or a plain to-do. Runs with the
 * call lists' own sync and finds nothing once an organization's records are converted.
 */
export async function convertOldFollowUp(orgId: string, node: JsonObject) {
  if (!hasOldTag(node)) return node;
  const { follow_up: oldDetails, type_tags: givenTags, tags: _tags, ...metadata } = asObject(node.metadata);
  const call = todoCall(node);
  const tags = stringArray(givenTags).filter((tag) => tag !== OLD_TAG);
  const old = asObject(oldDetails);
  const { channel: _channel, ...details } = call || {};
  return asObject(await updateNodeRecord(orgId, cleanText(node.id), { metadata: {
    ...metadata, kind: "manual", ...(tags.length ? { type_tags: tags } : {}), manual_completion: true,
    ...(cleanText(old.origin) ? { origin: cleanText(old.origin) } : {}),
    ...(call ? { call: { origin: "manual", ...details } } : {}),
    ...(!call && cleanText(old.contact_id || old.phone) && !Array.isArray(metadata.contact_refs)
      ? { contact_refs: [{ contact_id: cleanText(old.contact_id), name: cleanText(old.contact_name), phone: cleanText(old.phone) }] } : {})
  } }));
}

async function markProjectLost(orgId: string, projectId: string, reason = "lost") {
  if (!projectId) return null;
  // Losing a lead marks its open opportunities lost, which stops their sales scopes;
  // lifecycle status "lost" is derived from the outcomes.
  return await (await import("./opportunities.js")).setOpportunityOutcome(orgId, { project_id: projectId, outcome: "lost", reason });
}

export async function resolveFollowUpOutcome(orgIdValue: unknown, nodeIdValue: unknown, inputValue: JsonObject = {}, configuredOutcomes?:JsonObject[]) {
  const orgId = cleanText(orgIdValue);
  const nodeId = cleanText(nodeIdValue);
  const input = asObject(inputValue);
  const node = (await readNodeRecord(orgId, nodeId));
  if (!node) throw notFound("follow_up_not_found", "This to-do was not found.");
  if (!isCallTodo(node) && !(await isMadeTodo(orgId, node))) throw badRequest("not_a_follow_up", "A step of a scope is finished where the scope says, not with a result.");
  const configuration = await readWorkConfiguration(orgId, cleanText(node.branch_id || "default") || "default");
  const followUps = asObject(configuration.follow_ups);
  const outcomeId = cleanText(input.outcome_id || input.outcome || input.id);
  const outcomes = configuredOutcomes || (Array.isArray(followUps.outcomes) ? followUps.outcomes.map(asObject) : []);
  const outcome = outcomes.find((entry) => cleanText(entry.id) === outcomeId || cleanText(entry.action) === outcomeId);
  if (!outcome) throw badRequest("invalid_follow_up_outcome", "Choose one of the configured results.");
  const action = cleanText(outcome.action);
  const commonTransition = {
    reason: `follow_up_outcome:${outcomeId}`,
    follow_up_outcome: outcomeId,
    actor_user_id: cleanText(input.actor_user_id),
    actor_email: cleanText(input.actor_email),
    payload: { outcome_id: outcomeId, action }
  };

  if (action === "reschedule") {
    const policySchedule = nextFollowUpPolicySchedule(followUps, node, cleanText(input.policy_trigger || "manual_follow_up"), new Date(), await resolveOrganizationTimezone(orgId, cleanText(node.branch_id)));
    const dueAt = cleanText(input.due_at || input.dueAt || (input.use_policy === true ? policySchedule?.due_at : ""));
    if (!dueAt || !Number.isFinite(Date.parse(dueAt))) throw badRequest("follow_up_due_at_required", "Choose when to try again.");
    const metadata = asObject(node.metadata), call = todoCall(node);
    // A to-do that is not a call simply gets its new date.
    if (!call) return { outcome, completed: null, successor: asObject(await patchWorkNode(orgId, nodeId, { due_at: dueAt })) };
    const policyMetadata = policySchedule && (input.use_policy === true || cleanText(input.policy_trigger)) ? policySchedule : {};
    // The next try is its own to-do; a call keeps its place (and its attempts) on the list it is on.
    const entry = await (await import("../comms/call-lists.js")).callTodoEntry(orgId, nodeId);
    const successor = await createFollowUpTodo(orgId, {
      branch_id: node.branch_id,
      project_id: node.project_id,
      department_ids: node.department_ids,
      source_key: `follow_up:successor:${nodeId}:${dueAt}`,
      title: node.title,
      body: node.description,
      due_at: dueAt,
      priority: node.priority,
      assigned_user_ids: node.assigned_user_ids,
      assigned_role_ids: node.assigned_role_ids,
      assigned_resource_group_ids: node.assigned_resource_group_ids,
      metadata: {
        ...metadata,
        follow_up: {},
        call: { ...call, channel: "call", ...policyMetadata, ...(entry ? { entry_id: entry.id } : {}), parent_todo_id: nodeId, origin: "rescheduled" }
      }
    });
    const completed = await transitionWorkNode(orgId, nodeId, "completed", commonTransition);
    return { outcome, completed, successor: successor.node };
  }

  if (action === "scheduled") {
    const projectId = cleanText(node.project_id);
    const document = projectId ? await readDocument(orgId, "projects", projectId).catch(() => null) : null;
    const events = document && Array.isArray(asObject(document.data).events) ? asObject(document.data).events as unknown[] : [];
    const appointmentExists = events.map(asObject).some((event) => {
      const type = cleanText(event.event_type_default_id || event.kind || event.type_id);
      return type === "sales_appointment" && cleanText(event.status).toLowerCase() !== "canceled" && !!cleanText(event.start_at);
    });
    if (!appointmentExists && input.appointment_scheduled !== true) {
      throw badRequest("follow_up_appointment_required", "Schedule the appointment before completing this to-do.");
    }
  }

  if (action === "lost") {
    await markProjectLost(orgId, cleanText(node.project_id), cleanText(outcome.label || outcome.key) || "lost");
  }
  const completed = await transitionWorkNode(orgId, nodeId, "completed", commonTransition);
  return { outcome, completed, successor: null };
}
