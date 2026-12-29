import { createHash } from "node:crypto";

import { normalizeAddress, sendCommunication } from "../../messaging/communications_service.js";
import { optedOutNumbers, SMS_OPTED_OUT } from "../../messaging/opt_out.js";
import { sendCommunicationSchema, type CommunicationChannel } from "../../messaging/schemas.js";
import { LIST_KINDS, removeCallListEntry, upsertCallListEntry } from "../../comms/call-lists.js";
import { readDocument, upsertDocument, type JsonObject } from "../../platform/storage.js";
import { updateProjectData } from "../../platform/project_document_mutation.js";
import { registerWorkAutomation, type WorkAutomationContext } from "../registry.js";
import { registerScopeCodeAutomation } from "./code.js";
import { actionCatalogEntry } from "./catalog.js";
import { listNodeRecords, listPlanRecords } from "../storage.js";

let registered = false;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function stableId(prefix: string, value: string) {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 20)}`;
}

function paymentContext(context: WorkAutomationContext): JsonObject {
  const payload = asObject(context.event.payload);
  const payment = asObject(payload.payment);
  const metadata = asObject(payment.metadata);
  const amountCents = Math.round(Number(payload.amount_cents ?? payment.amount_cents ?? 0));
  const currency = cleanText(payment.currency || payload.currency || "USD").toUpperCase() || "USD";
  const paymentKind = cleanText(payload.payment_kind || payment.kind).toLowerCase();
  const label = cleanText(metadata.payment_label)
    || (paymentKind.includes("deposit") ? "Deposit" : paymentKind.includes("final") ? "Final payment" : paymentKind.includes("progress") ? "Progress payment" : "Payment");
  let formattedAmount = amountCents ? `${(amountCents / 100).toFixed(2)} ${currency}` : "";
  try {
    if (amountCents) formattedAmount = new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountCents / 100);
  } catch {}
  return {
    ...payment,
    id: cleanText(payment.id || payload.payment_id),
    amount_cents: amountCents,
    currency,
    label,
    formatted_amount: formattedAmount
  };
}

async function contextValue(context: WorkAutomationContext, path: string): Promise<unknown> {
  const source: JsonObject = {
    event: context.event,
    plan: context.plan,
    node: context.node,
    project: context.project,
    contact: context.contact || {},
    scope: context.scope,
    proposal: context.proposal,
    payment: paymentContext(context)
  };
  const segments = path.split(".");
  // Core execution context wins; any other head namespace falls through to
  // the registered data providers ({{organization.name}}, {{users.count}},
  // {{pricebook.default.manifest.title}}, {{branch.scheduling....}}, ...).
  if (Object.prototype.hasOwnProperty.call(source, segments[0] ?? "")) {
    return segments.reduce<unknown>((value, key) => (
      value && typeof value === "object" && Object.hasOwn(value,key) ? (value as JsonObject)[key] : undefined
    ), source);
  }
  return await context.data.resolve(segments);
}

/** Interpolates {{templates}} in a binding input exactly as execution does. Reads only. */
export function resolveAutomationInput(value: unknown, context: WorkAutomationContext) {
  return resolveValue(value, context);
}

async function resolveValue(value: unknown, context: WorkAutomationContext): Promise<unknown> {
  if (typeof value === "string") {
    const matches = [...value.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)];
    if (!matches.length) return value;
    // A value that is exactly one template naming a list is that list
    // ({{event.payload.notice.target_role_ids}} for a role list input).
    if (matches.length === 1 && matches[0]![0] === value.trim()) {
      const whole = await contextValue(context, matches[0]![1] ?? "");
      if (Array.isArray(whole)) return whole;
    }
    let resolved = value;
    for (const match of matches) {
      const replacement = String((await contextValue(context, match[1] ?? "")) ?? "");
      resolved = resolved.replace(match[0], replacement);
    }
    return resolved;
  }
  if (Array.isArray(value)) {
    const resolved = [];
    for (const entry of value) resolved.push(await resolveValue(entry, context));
    return resolved;
  }
  if (value && typeof value === "object") {
    const resolved: JsonObject = {};
    for (const [key, entry] of Object.entries(value as JsonObject)) resolved[key] = await resolveValue(entry, context);
    return resolved;
  }
  return value;
}

async function patchProject(context: WorkAutomationContext, input: JsonObject) {
  const values = asObject(await resolveValue(input.values || input.patch || input, context));
  return await context.services.patchProject(values);
}

async function createNotification(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  if (resolved.notify_event_assignees === true) {
    // Whoever is on the appointment the trigger names (payload.event_id): its people, and the members of its groups today.
    const onJob = await scheduledEventAssignees(context, cleanText(context.project.id || context.plan.project_id));
    const users = [...(onJob?.user_ids || [])];
    if (onJob?.group_ids.length) {
      const { membersOfGroupOn } = await import("../../workforce/storage.js");
      const today = new Date().toISOString().slice(0, 10);
      for (const groupId of onJob.group_ids) users.push(...await membersOfGroupOn(cleanText(context.event.organization_id), groupId, today).catch(() => [] as string[]));
    }
    const targets = [...new Set([...asArray(resolved.target_user_ids).map(cleanText), ...users].filter(Boolean))];
    // Nobody on the appointment and no other audience: nothing is sent (an empty audience would tell everyone).
    if (!targets.length && !asArray(resolved.target_role_ids).length && !asArray(resolved.target_department_ids).length) return { skipped: true, reason: "no_event_assignees" };
    resolved.target_user_ids = targets;
    delete resolved.notify_event_assignees;
  }
  return await context.services.createNotification(resolved);
}

async function createScheduleRequirement(context: WorkAutomationContext, input: JsonObject) {
  return await context.services.createScheduleRequirement(asObject(await resolveValue(input, context)));
}

async function createScheduleRequirements(context: WorkAutomationContext, input: JsonObject) {
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const nodes = (await listNodeRecords(cleanText(context.event.organization_id), { plan_id: context.plan.id }));
  const created = [];
  for (const [index, rawRequirement] of asArray(input.requirements).map(asObject).entries()) {
    const requirement = asObject(await resolveValue(rawRequirement, context));
    const key = cleanText(requirement.key || requirement.id || requirement.event_type_default_id || `requirement_${index + 1}`);
    const sourceNodeTemplateId = cleanText(requirement.source_node_template_id);
    const sourceNodeId = cleanText(nodes.find((node) => cleanText(node.template_node_id) === sourceNodeTemplateId)?.id || context.node.id);
    created.push(await context.services.createScheduleRequirement({
      ...requirement,
      id: cleanText(requirement.id) || stableId("event", `${context.idempotencyKey}:${projectId}:${key}`),
      title: cleanText(requirement.title || context.scope.section_name || context.plan.title || key.replace(/[_-]+/g, " ")),
      status: cleanText(requirement.status || "unscheduled") || "unscheduled",
      work_plan_id: context.plan.id,
      scope_piece_id: context.plan.scope_piece_id,
      scope_template_id: context.plan.template_id,
      source_node_id: sourceNodeId,
      metadata: {
        automation: "scheduling.createRequirements.v1",
        idempotency_key: context.idempotencyKey,
        ...asObject(requirement.metadata)
      }
    }));
  }
  return { created };
}

async function sendWorkCommunication(channel: CommunicationChannel, automation: string, context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const to = cleanText(resolved.to);
  const recipients = asArray(resolved.recipients).map(asObject);
  const content = asObject(resolved.content);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  let sendTo: JsonObject[] = recipients.length ? recipients : (to ? [{ address: to }] : []);
  let optedOut: string[] = [];
  if (channel === "sms") {
    // The business has not written this text yet: nothing goes out (messaging/own_words.ts).
    if (!cleanText(content.text || (Object.keys(content).length ? "" : resolved.text || resolved.body)) && !asArray(content.attachments).length) return { skipped: true, reason: "no_message" };
    const organizationId = cleanText(context.event.organization_id), numbers = sendTo.map((recipient) => normalizeAddress("sms", recipient.address));
    optedOut = await optedOutNumbers(organizationId, numbers);
    sendTo = sendTo.filter((_, index) => !optedOut.includes(numbers[index] || ""));
    if (optedOut.length && !sendTo.length) return { skipped: true, reason: SMS_OPTED_OUT, opted_out: optedOut };
  }
  const parsed = sendCommunicationSchema.parse({
    ...resolved,
    channel,
    branch_id: cleanText(resolved.branch_id || context.plan.branch_id || context.event.branch_id || "default") || "default",
    recipients: sendTo,
    content: Object.keys(content).length ? content : {
      subject: cleanText(resolved.subject),
      text: cleanText(resolved.text || resolved.body),
      html: cleanText(resolved.html)
    },
    context: {
      project_id: projectId,
      work_plan_id: context.plan.id,
      work_node_id: context.node.id,
      ...(cleanText(context.contact?.id) ? { contact_id: cleanText(context.contact?.id) } : {}),
      ...asObject(resolved.context)
    },
    source: {
      type: "automation",
      automation_id: automation,
      trigger_event_id: context.event.id,
      ...asObject(resolved.source)
    },
    idempotency_key: cleanText(resolved.idempotency_key || `${context.idempotencyKey}:${automation}`)
  });
  const sent = await sendCommunication(cleanText(context.event.organization_id), parsed, {
    branchId: cleanText(context.plan.branch_id || context.event.branch_id || "default") || "default"
  });
  return optedOut.length ? { ...asObject(sent), opted_out: optedOut } : sent;
}

/**
 * Starts a lead for the contact the event is about (a past customer due for service, a referral partner's
 * yearly check-in): a new project through receiveLead, so intake routing and lead.received run as for any lead.
 */
async function startContactLead(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const contact = asObject(context.contact);
  const contactId = cleanText(contact.id);
  if (!contactId) throw new Error("Start a lead needs a contact: use it on a contact event, or on a project with a contact.");
  const organizationId = cleanText(context.event.organization_id);
  const { createHash } = await import("node:crypto");
  // One lead per execution: a retry finds the project the first attempt made.
  const projectId = `project_r${createHash("sha256").update(context.idempotencyKey).digest("hex").slice(0, 24)}`;
  const existing = await readDocument(organizationId, "projects", projectId).catch(() => null);
  if (existing) return { project_id: projectId, created: false };
  const { receiveLead } = await import("../../leads/receive.js");
  await receiveLead(organizationId, {
    project_id: projectId,
    branch_id: cleanText(context.event.branch_id || asArray(contact.branch_ids)[0] || "default") || "default",
    source: { kind: cleanText(resolved.source_kind) || "contact_rule", provider: "Organization rule", confidence: 1, provider_fields: { rule_event_id: cleanText(context.event.id), trigger: cleanText(context.event.type) } },
    contacts: [{ contact_id: contactId, role: cleanText(resolved.role) }],
    address: cleanText(resolved.address || contact.address),
    title: cleanText(resolved.title) || cleanText(contact.address) || cleanText(contact.name),
    summary: cleanText(resolved.summary),
    ...(resolved.notify === false || resolved.notify === "false" ? { notification: false as const } : {})
  });
  return { project_id: projectId, created: true };
}

/**
 * Sets one of the contact's own fields (docs/architecture/crm-overview.md, "Contact boards"): the event's contact, or
 * the project's primary contact. A board of contacts grouped by a choice field moves the card. Writes through the
 * contacts writer (updateContact), which validates the value against the field; a value it already has changes
 * nothing and emits nothing, so a rule on the field's change does not run again.
 */
async function setContactField(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const organizationId = cleanText(context.event.organization_id);
  const contact = asObject(context.contact);
  let contactId = cleanText(contact.id);
  if (!contactId && cleanText(context.event.project_id)) {
    const { projectContactLinks } = await import("../../contacts/records.js");
    const links = await projectContactLinks(organizationId, cleanText(context.event.project_id));
    contactId = cleanText((links.find((link) => link.primary) || links[0])?.contact_id);
  }
  if (!contactId) throw new Error("Set a contact field needs a contact: use it on a contact event, or on a project with a contact.");
  const path = cleanText(resolved.field).replace(/^contact\./, "").replace(/^(cf|custom_field_values)\./, "");
  if (!path) throw new Error("Set a contact field needs the field to set.");
  const { definitions } = await import("../../custom_fields/records.js");
  const field = (await definitions(organizationId, "default", "contact")).map(asObject).find((def) => cleanText(def.path || def.key) === path);
  if (!field || field.inferred === true || field.builtin === true) throw new Error(`There is no contact field called ${path}.`);
  if (field.read_only === true || field.calculation || cleanText(field.type) === "formula" || field.enabled === false) throw new Error(`The contact field ${path} cannot be set.`);
  const raw = resolved.value;
  const value = raw === undefined || raw === null || cleanText(raw) === "" ? null : raw;
  const nested: JsonObject = {};
  const parts = path.split(".");
  let node = nested;
  for (const part of parts.slice(0, -1)) { node[part] = {}; node = node[part] as JsonObject; }
  node[parts[parts.length - 1]!] = value;
  const { updateContact } = await import("../../contacts/records.js");
  const saved = await updateContact(organizationId, contactId, { custom_field_values: nested });
  return { contact_id: saved.id, field: path, value, revision: saved.revision };
}

async function sendSms(context: WorkAutomationContext, input: JsonObject) {
  return await sendWorkCommunication("sms", "communications.sendSms.v1", context, input);
}

async function sendEmail(context: WorkAutomationContext, input: JsonObject) {
  return await sendWorkCommunication("email", "communications.sendEmail.v1", context, input);
}

/** The people and groups on the scheduled event behind this automation, for `assign_to_event_assignees`. */
async function scheduledEventAssignees(context: WorkAutomationContext, projectId: string) {
  const payload = asObject(context.event.payload);
  let event = asObject(payload.event);
  const eventId = cleanText(event.id || payload.event_id);
  if (!eventId) return null;
  if (!Array.isArray(event.resource_refs) && projectId) {
    const project = asObject(context.project);
    const events = asArray(project.events).length ? asArray(project.events) : asArray(asObject((await readDocument(cleanText(context.event.organization_id), "projects", projectId).catch(() => null))?.data).events);
    event = asObject(events.map(asObject).find((entry) => cleanText(entry.id) === eventId));
  }
  const { eventAssigneeIds } = await import("../event-todos.js");
  return { event_id: eventId, ...(await eventAssigneeIds(event)) };
}

/**
 * A keyed to-do for a visit that this binding already gave under another key: one made before the binding had a key
 * (a pipeline step's to-do, keyed by that step's completion). Its source key ends with the same binding id and its
 * task names the same visit, so moving that visit does not give the crew the to-do a second time.
 */
async function eventTodoAlreadyGiven(organizationId: string, projectId: string, eventId: string, idempotencyKey: string) {
  const bindingId = cleanText(idempotencyKey).split(":").pop() || "";
  if (!bindingId) return "";
  const plans = (await listPlanRecords(organizationId, { project_id: projectId, source_type: "automation_todo" }))
    .filter((plan) => cleanText(plan.source_key).endsWith(`:${bindingId}`));
  for (const plan of plans) {
    const nodes = await listNodeRecords(organizationId, { plan_id: cleanText(plan.id) });
    if (nodes.some((node) => cleanText(asObject(node.metadata).event_id) === eventId)) return cleanText(plan.id);
  }
  return "";
}

async function createTodo(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const organizationId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const title = cleanText(resolved.title || "Follow up");
  const metadata = asObject(resolved.metadata);
  // Rules written before 2026-12-24 ask for a to-do that checks itself off when the appointment is booked by calling it a follow-up.
  const untilBooked = resolved.until_appointment === true || cleanText(metadata.kind) === "follow_up" || asArray(metadata.type_tags).map(cleanText).includes("follow_up");
  if (cleanText(metadata.kind) === "follow_up") metadata.kind = "manual";
  if (Array.isArray(metadata.type_tags)) metadata.type_tags = metadata.type_tags.map(cleanText).filter((tag) => tag && tag !== "follow_up");
  // A to-do from a contact rule has no project: it names the contact, and opening it opens the contact.
  const contactId = projectId ? "" : cleanText(context.contact?.id);
  if (contactId && !asObject(metadata.frontend_action).kind) metadata.frontend_action = { kind: "open_contact", contact_id: contactId, name: cleanText(context.contact?.name) };
  // Whoever is on the scheduled job takes the to-do: the event the trigger carried (a node completed by
  // project.event_scheduled has it in its payload), else the project's copy of that event.
  const onJob = resolved.assign_to_event_assignees === true ? await scheduledEventAssignees(context, projectId) : null;
  if (onJob?.event_id) { metadata.event_id = onJob.event_id; metadata.event_assignees = { user_ids: onJob.user_ids, group_ids: onJob.group_ids }; }
  if (cleanText(resolved.key) && onJob?.event_id && projectId) {
    const given = await eventTodoAlreadyGiven(organizationId, projectId, onJob.event_id, context.idempotencyKey);
    if (given) return { skipped: true, reason: "already_given", plan_id: given };
  }
  const { createWorkPlan } = await import("../service.js");
  return await createWorkPlan({
    organization_id: organizationId,
    branch_id: cleanText(context.plan.branch_id || context.event.branch_id || "default") || "default",
    project_id: projectId,
    department_ids: resolved.department_ids ?? context.node?.department_ids ?? context.plan?.department_ids,
    source_type: "automation_todo",
    source_id: cleanText(context.event.id),
    // A key makes the to-do once per project (and per scheduled visit, for one tied to it), however many boards or
    // reschedules fire the binding; otherwise it is once per event and binding.
    source_key: cleanText(resolved.key) ? `automation_todo:${projectId}:${onJob?.event_id || ""}:${cleanText(resolved.key)}` : `automation_todo:${context.idempotencyKey}`,
    title,
    root_nodes: [{
      id: "task",
      title,
      description: cleanText(resolved.message || resolved.description),
      terminology_key: "work.task",
      actionable: true,
      show_in_todo_list: true,
      assigned_role_ids: asArray(resolved.assigned_role_ids).map(cleanText).filter(Boolean),
      assigned_user_ids: [...new Set([...asArray(resolved.assigned_user_ids).map(cleanText), ...(onJob?.user_ids || [])].filter(Boolean))],
      assigned_resource_group_ids: [...new Set([...asArray(resolved.assigned_resource_group_ids).map(cleanText), ...(onJob?.group_ids || [])].filter(Boolean))],
      priority: Math.max(0, Math.round(Number(resolved.priority) || 0)),
      ...(Number(resolved.due_offset_minutes || 0) > 0 ? { due_offset_minutes: Number(resolved.due_offset_minutes) } : {}),
      ...(untilBooked ? { external_triggers: [{ event:"project.event_scheduled", transition:"completed", conditions:{ "payload.event_type_default_id":"sales_appointment" } }] } : {}),
      metadata: { automation: "work.createTodo.v1", ...metadata, ...(untilBooked ? { manual_completion: true } : {}) }
    }],
    context: { project_id: projectId, parent_work_plan_id: context.plan.id, parent_work_node_id: context.node.id, ...(contactId ? { contact_id: contactId } : {}) },
    metadata: { hide_from_boards: true, automation: "work.createTodo.v1", ...(contactId ? { contact_id: contactId } : {}) },
    start_immediately: true
  });
}

async function addCallListEntry(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const list = asObject(resolved.list);
  const listKey = cleanText(resolved.list_key || list.key || list.id);
  const organizationId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  // Project-keyed by default: parallel scope instances (roof + gutters) or an
  // intake rule plus a pipeline node all converge on ONE entry per project per
  // list. Pass an explicit source_key to opt out.
  const sourceKey = cleanText(resolved.source_key) || (projectId ? `project:${projectId}` : cleanText(context.node.id));
  return await upsertCallListEntry(organizationId, listKey, {
    list: { create_only: list.overwrite === true ? false : true, ...list },
    source_key: sourceKey,
    subject_type: cleanText(resolved.subject_type || "project"),
    subject_id: cleanText(resolved.subject_id || projectId),
    project_id: projectId,
    work_plan_id: context.plan.id,
    work_node_id: context.node.id,
    title: cleanText(resolved.title || context.node.title),
    priority: Number(resolved.priority || 0),
    due_at: cleanText(resolved.due_at || context.node.due_at),
    payload: asObject(resolved.payload),
    metadata: {
      automation: "crm.callLists.add.v1",
      idempotency_key: context.idempotencyKey,
      scope_template_id: context.plan.template_id,
      scope_piece_id: context.plan.scope_piece_id,
      ...asObject(resolved.metadata)
    }
  });
}

async function removeCallListEntryForNode(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const organizationId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const listKey = cleanText(resolved.list_key || asObject(context.node.metadata).call_list_key);
  const results: JsonObject[] = [];
  if (cleanText(resolved.entry_id) || cleanText(resolved.source_key)) {
    results.push(await removeCallListEntry(organizationId, {
      entry_id: cleanText(resolved.entry_id),
      source_key: cleanText(resolved.source_key),
      list_key: listKey
    }));
  } else {
    // The shared project-keyed entry (scoped to this node's list)...
    if (projectId && listKey) {
      results.push(await removeCallListEntry(organizationId, { source_key: `project:${projectId}`, list_key: listKey }));
    }
    // ...plus any entry keyed directly to this node.
    if (cleanText(context.node.id)) {
      results.push(await removeCallListEntry(organizationId, { work_node_id: cleanText(context.node.id) }));
    }
  }
  return { ok: true, removed: results.reduce((total, result) => total + Number(result.removed || 0), 0) };
}

/**
 * `lists.add.v1`: the event's project (or its contact) onto any list (docs/architecture/list-actions.md, "Lists").
 * The list is created on first use with the kind it names. `per_day` keeps one list per day in the organization's
 * time zone ("today's calls"): the key and the title carry the date. One entry per subject per list, as with
 * `crm.callLists.add.v1`, which stays for call lists made from a work item.
 */
async function addListEntry(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const list = asObject(resolved.list);
  const organizationId = cleanText(context.event.organization_id);
  const baseKey = cleanText(resolved.list_key || list.key || list.id);
  if (!baseKey) throw new Error("Add to a list needs the list's key.");
  const kind = cleanText(list.list_kind) || "call";
  if (!(LIST_KINDS as readonly string[]).includes(kind)) throw new Error(`A list is one of: ${LIST_KINDS.join(", ")}.`);
  const projectId = cleanText(context.project?.id || context.plan?.project_id);
  const contactId = cleanText(resolved.contact_id || asObject(context.contact).id);
  const subjectType = cleanText(resolved.subject) === "contact" || !projectId ? "contact" : "project";
  if (subjectType === "contact" && !contactId) throw new Error("Add to a list needs a project or a contact: use it on a project or contact event.");
  let listKey = baseKey, title = cleanText(list.title);
  if (resolved.per_day === true || cleanText(resolved.per_day) === "true") {
    const { resolveOrganizationTimezone, zonedParts } = await import("../../platform/timezone.js");
    const timezone = await resolveOrganizationTimezone(organizationId, cleanText(context.event.branch_id) || "default").catch(() => "UTC");
    const parts = zonedParts(new Date(), timezone);
    const day = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
    listKey = `${baseKey}_${day}`;
    title = `${title || baseKey.replace(/[._-]+/g, " ")} · ${day}`;
  }
  const flowId = cleanText(list.flow_id);
  return await upsertCallListEntry(organizationId, listKey, {
    list: { create_only: list.overwrite === true ? false : true, ...list, list_kind: kind, ...(title ? { title } : {}), metadata: { ...asObject(list.metadata), ...(listKey !== baseKey ? { per_day_of: baseKey } : {}) } },
    source_key: cleanText(resolved.source_key) || `${subjectType}:${subjectType === "contact" ? contactId : projectId}`,
    subject_type: subjectType,
    ...(subjectType === "project" ? { project_id: projectId, contact_id: contactId } : { contact_id: contactId }),
    work_plan_id: cleanText(context.plan?.id),
    title: cleanText(resolved.title || context.node?.title),
    priority: Number(resolved.priority || 0),
    due_at: cleanText(resolved.due_at),
    // Someone already worked today stays worked when the automation fires again; a new day is a new list.
    ...(resolved.reopen === false || cleanText(resolved.reopen) === "false" ? { reopen: false } : {}),
    payload: asObject(resolved.payload),
    metadata: { automation: "lists.add.v1", idempotency_key: context.idempotencyKey, ...(kind === "call" && flowId ? { flow_id: flowId } : {}), ...asObject(resolved.metadata) }
  });
}

/** `lists.remove.v1`: the event's project or contact off a list, or off every list when none is named. Only pending entries go. */
async function removeListEntry(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const organizationId = cleanText(context.event.organization_id);
  const listKey = cleanText(resolved.list_key || asObject(resolved.list).key);
  const projectId = cleanText(context.project?.id || context.plan?.project_id);
  const contactId = cleanText(resolved.contact_id || asObject(context.contact).id);
  let removed = 0;
  const remove = async (reference: JsonObject) => { removed += Number((await removeCallListEntry(organizationId, { ...reference, ...(listKey ? { list_key: listKey } : {}) })).removed || 0); };
  if (cleanText(resolved.entry_id) || cleanText(resolved.source_key)) await remove({ entry_id: cleanText(resolved.entry_id), source_key: cleanText(resolved.source_key) });
  else {
    if (projectId) await remove({ project_id: projectId });
    if (contactId && (cleanText(resolved.subject) === "contact" || !projectId)) await remove({ source_key: `contact:${contactId}` });
  }
  return { ok: true, removed };
}

// Instantiates the production scopes carried by a signed proposal. Bound in
// pipeline templates (e.g. the sales preset's `sign_sales_proposal` node) so
// the sale-to-production transition is template data, not engine code.
/** Sets the outcome of this scope's opportunity, or the project's open one when the trigger is not a sales scope. */
function salesOutcome(outcome: "won" | "lost" | "open") {
  return async (context: WorkAutomationContext, input: JsonObject) => {
    const resolved = asObject(await resolveValue(input, context));
    const { setOpportunityOutcome } = await import("../opportunities.js");
    return setOpportunityOutcome(cleanText(context.event.organization_id), {
      project_id: cleanText(context.project.id || context.plan.project_id),
      plan_id: context.plan.sales === true ? cleanText(context.plan.id) : "",
      outcome, reason: cleanText(resolved.reason) || (outcome === "lost" ? "lost" : "")
    });
  };
}

/**
 * Sets the work item's due date to the end of the cancellation window the organization's
 * rescission rules give this sale (crm/rescission.ts). With rescission off or no rule
 * matching, the work item is skipped: the sale has no window.
 */
async function startRescission(context: WorkAutomationContext, input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const nodeId = cleanText(context.node.id);
  if (!nodeId) return { skipped: true, reason: "no_work_item" };
  const resolved = asObject(await resolveValue(input, context));
  const rescission = await import("../../crm/rescission.js");
  const settings = await rescission.readRescission(orgId);
  const project = asObject(context.project);
  let contact: JsonObject = {};
  const contactId = cleanText(project.primary_contact_id);
  if (contactId) contact = asObject(await (await import("../../contacts/records.js")).readContact(orgId, contactId).catch(() => ({})));
  const rule = cleanText(resolved.rule_id) && settings.enabled
    ? settings.rules.find((entry) => entry.id === cleanText(resolved.rule_id)) || null
    : rescission.pickRescissionRule(settings, rescission.rescissionContext(project, contact));
  const { transitionWorkNode } = await import("../service.js");
  const { updateNodeRecord } = await import("../storage.js");
  // The signed proposal, so a binding can start production once the window closes:
  // scopes.activateFromProposal.v1 with proposal_id {{node.metadata.rescission.proposal_id}}.
  const signed = asArray(project.proposals).map(asObject).find((entry) => cleanText(entry.status) === "signed");
  const proposalId = cleanText(resolved.proposal_id || context.proposal.id || signed?.proposal_id || signed?.id);
  if (!rule) {
    if (proposalId) await updateNodeRecord(orgId, nodeId, { metadata: { ...asObject(context.node.metadata), rescission: { proposal_id: proposalId, skipped: true } } });
    await transitionWorkNode(orgId, nodeId, "skipped", { reason: "no_rescission_rule" });
    return { skipped: true, reason: settings.enabled ? "no_rule_matched" : "rescission_off" };
  }
  const soldAt = new Date(cleanText(asObject(project.lifecycle).sold_at) || cleanText(context.event.created_at) || Date.now());
  const { resolveOrganizationTimezone } = await import("../../platform/timezone.js");
  const zone = await resolveOrganizationTimezone(orgId, cleanText(context.plan.branch_id || context.event.branch_id || "default"));
  const deadline = rescission.rescissionDeadline(rule, soldAt, zone).toISOString();
  await updateNodeRecord(orgId, nodeId, { due_at: deadline, metadata: { ...asObject(context.node.metadata), rescission: { rule_id: rule.id, label: rule.label, days: rule.days, count: rule.count, deadline, time_zone: zone, ...(proposalId ? { proposal_id: proposalId } : {}) } } });
  const planId = cleanText(context.plan.id || context.node.plan_id);
  if (planId) {
    const { readPlanRecord, updatePlanRecord } = await import("../storage.js");
    const plan = await readPlanRecord(orgId, planId);
    if (plan) await updatePlanRecord(orgId, planId, { metadata: { ...asObject(plan.metadata), rescission: { node_id: nodeId, rule_id: rule.id, label: rule.label, deadline } } });
  }
  return { rule_id: rule.id, deadline };
}

/** Completes or skips the work item the binding runs on, for a timer or a hook that ends a step by itself. */
async function finishItem(context: WorkAutomationContext, input: JsonObject) {
  const nodeId = cleanText(context.node.id);
  if (!nodeId) return { skipped: true, reason: "no_work_item" };
  const resolved = asObject(await resolveValue(input, context));
  const transition = cleanText(resolved.transition) === "skipped" ? "skipped" : "completed";
  if (["completed", "skipped", "canceled"].includes(cleanText(context.node.status))) return { skipped: true, reason: "already_finished" };
  const { transitionWorkNode } = await import("../service.js");
  await transitionWorkNode(cleanText(context.event.organization_id), nodeId, transition, { reason: cleanText(resolved.reason) || `automation:${cleanText(context.event.type)}` });
  return { transition };
}

async function activateScopesFromProposal(context: WorkAutomationContext, input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const payload = asObject(context.event.payload);
  const resolved = asObject(await resolveValue(input, context));
  const proposalId = cleanText(resolved.proposal_id || payload.proposal_id || context.proposal.id);
  let snapshotId = cleanText(resolved.snapshot_id || payload.snapshot_id || context.proposal.snapshot_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  if (proposalId && !snapshotId) {
    const proposalDocument = await readDocument(orgId, "proposals", proposalId).catch(() => null);
    snapshotId = cleanText(asObject(asObject(proposalDocument?.data).delivery).signed_snapshot_id
      || asObject(proposalDocument?.data).current_snapshot_id);
  }
  if (!proposalId || !snapshotId) {
    return { skipped: true, reason: "missing_signed_proposal_reference", project_id: projectId };
  }
  const { startWorkPlansForSignedProposal } = await import("../../scopes/service.js");
  const result = await startWorkPlansForSignedProposal(orgId, proposalId, snapshotId);
  return { activated: result.count, proposal_id: proposalId, snapshot_id: snapshotId };
}

// Activates a fixed scope template on the project — the generic
// scope-to-scope transition. Any node or plan binding can chain into another
// pipeline or production scope with `input.template_id`.
async function activateScopeTemplate(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const templateId = cleanText(resolved.template_id);
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  if (!templateId || !projectId) return { skipped: true, reason: "missing_template_or_project" };
  const branchId = cleanText(resolved.branch_id || context.plan.branch_id || context.event.branch_id || "default") || "default";
  const { readScopeTemplate } = await import("../../scopes/storage.js");
  const { instantiateScopeTemplateWorkPlan } = await import("../../scopes/service.js");
  const template = (await readScopeTemplate(orgId, branchId, templateId));
  return await instantiateScopeTemplateWorkPlan(orgId, {
    project_id: projectId,
    branch_id: branchId,
    template,
    source_type: cleanText(resolved.source_type) || "scope_transition",
    source_id: cleanText(context.plan.id) || templateId,
    source_key: `scope_transition:${projectId}:${templateId}:${cleanText(resolved.instance_key)}`,
    title: cleanText(resolved.title),
    context: {
      activated_by_plan_id: cleanText(context.plan.id),
      activated_by_node_id: cleanText(context.node.id),
      activated_by_event: cleanText(context.event.type),
      ...asObject(resolved.context)
    }
  });
}

async function createStructureAppointments(context: WorkAutomationContext, input: JsonObject) {
  const structures = asArray(context.scope.structures || context.scope.measurements || asObject(context.scope).structureMeasurements)
    .map(asObject);
  const created = [];
  for (const [index, structure] of structures.entries()) {
    const structureId = cleanText(structure.id || structure.structure_id || `structure_${index + 1}`);
    created.push(await context.services.createScheduleRequirement({
      id: stableId("event", `${context.idempotencyKey}:structure:${structureId}`),
      event_type_default_id: cleanText(input.event_type_default_id || "project_work"),
      title: cleanText(structure.name || structure.label || `${context.plan.title} - Structure ${index + 1}`),
      status: "unscheduled",
      work_plan_id: context.plan.id,
      scope_piece_id: context.plan.scope_piece_id,
      structure_id: structureId,
      metadata: { idempotency_key: context.idempotencyKey }
    }));
  }
  return { created };
}

// Atomically claims a named key on the project so parallel scope instances
// can coordinate (e.g. only one of two active scopes creates the welcome
// call). Claims live at project.claims[key]; later bindings condition on them
// with e.g. { "project.claims.welcome_call.holder": "{{plan.id}}" } or gate
// on absence with { "project.claims.welcome_call": "" }.
async function claimProjectKey(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const key = cleanText(resolved.key);
  if (!orgId || !projectId || !key) return { skipped: true, reason: "missing_project_or_key" };
  const holder = cleanText(resolved.holder) || cleanText(context.plan.id) || cleanText(context.node.id) || "organization";
  // Optimistic-concurrency test-and-set: the revision check makes the claim
  // atomic across parallel bindings in the same cascade.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const document = await readDocument(orgId, "projects", projectId);
    const data = asObject(document.data);
    const claims = asObject(data.claims);
    const existing = asObject(claims[key]);
    if (cleanText(existing.holder)) {
      return { claimed: cleanText(existing.holder) === holder, holder: cleanText(existing.holder), key, existing: true };
    }
    try {
      await upsertDocument(orgId, "projects", {
        id: projectId,
        expected_revision: document.revision,
        data: {
          ...data,
          claims: { ...claims, [key]: { holder, claimed_at: context.now, event_id: cleanText(context.event.id) } },
          updated_at: new Date().toISOString()
        },
        metadata: document.metadata
      }, { replace: true });
      return { claimed: true, holder, key, existing: false };
    } catch (error) {
      if (cleanText(asObject(error).code) !== "document_revision_conflict" && Number(asObject(error).statusCode) !== 409) throw error;
    }
  }
  return { claimed: false, holder: "", key, reason: "claim_contention" };
}

// ── Scope-instantiation automations ─────────────────────────────────────────
// These used to be imperative "blessed" calls inside scope instantiation.
// They are now ordinary automations bound (by default) to onStarted of every
// scope instance, so templates can reorder, condition, or replace them.

async function initializeScopeResources(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const planId = cleanText(context.plan.id);
  if (!planId) return { skipped: true, reason: "missing_plan" };
  const { initializeScopeResourcesForPlanRecord } = await import("../../scopes/service.js");
  return await initializeScopeResourcesForPlanRecord(orgId, planId) || { skipped: true, reason: "no_resource_context" };
}

/** The stage a starting scope is in: its active (or ready) stage nodes, else the template's first stage. */
async function scopeStartStageIds(orgId: string, plan: JsonObject, definition: JsonObject) {
  const planId = cleanText(plan.id);
  if (planId) {
    const stages = (await listNodeRecords(orgId, { plan_id: planId })).filter((node) => cleanText(node.terminology_key).endsWith("stage"));
    const current = ["active", "ready"].map((status) => stages.filter((node) => cleanText(node.status) === status)).find((nodes) => nodes.length) || [];
    if (current.length) return current.map((node) => cleanText(node.template_node_id)).filter(Boolean);
  }
  const { pipelineStages } = await import("../../workforce/checklist-defaults.js");
  return pipelineStages(definition).slice(0, 1).map((stage) => stage.id);
}

/**
 * A project reached a stage: add the default checklists its pipeline has on for that stage (GP-1). Bound by the
 * default organization rules on `work.node.started` (stage nodes) and `work.plan.stage_manually_set`.
 */
async function addStageDefaultChecklists(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const templateId = cleanText(context.plan.template_id);
  const manual = cleanText(context.event.type) === "work.plan.stage_manually_set";
  if (!manual && !cleanText(context.node.terminology_key).endsWith("stage")) return { skipped: true, reason: "not_a_stage" };
  const stageId = manual ? cleanText(asObject(context.event.payload).to_stage_id) : cleanText(context.node.template_node_id);
  const { addStageDefaultChecklists: add } = await import("../../workforce/checklist-defaults.js");
  return await add(orgId, projectId, templateId, stageId);
}

async function initializeScopeChecklists(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const templateId = cleanText(context.plan.template_id);
  if (!projectId || !templateId) return { skipped: true, reason: "missing_project_or_template" };
  const { readScopeTemplateVersion, readScopeTemplate } = await import("../../scopes/storage.js");
  const branchId = cleanText(context.plan.branch_id || "default") || "default";
  const version = Number(context.plan.template_version || 0);
  const frozen = version ? (await readScopeTemplateVersion(orgId, branchId, templateId, version)) : null;
  const definition = asObject(frozen?.definition || asObject((await readScopeTemplate(orgId, branchId, templateId))).definition);
  // An organization with default checklists (picked in the checklists setup) starts every project with those instead
  // of the template's (FM-448). A pipeline set up in Checklist settings adds the ones on for all stages or for the
  // stage the scope starts in; later stages add theirs as the project reaches them (GP-1).
  const defaults = await import("../../workforce/checklist-defaults.js");
  const starting = await defaults.defaultChecklistsForScopeStart(orgId, templateId, await scopeStartStageIds(orgId, context.plan, definition));
  if (starting?.configured) {
    if (!starting.checklists.length) return { skipped: true, reason: "no_default_checklists_for_stage" };
    const added = await defaults.addScopeStartDefaults(orgId, projectId, starting.checklists);
    return { initialized: true, source: "pipeline_stage_defaults", checklist_count: added.created.length };
  }
  if (!asArray(definition.checklists).length) return { skipped: true, reason: "no_checklists" };
  if (starting) {
    const added = await defaults.addScopeStartDefaults(orgId, projectId, starting.checklists);
    return { initialized: true, source: "organization_starting_checklists", checklist_count: added.created.length };
  }
  // Until then, where the organization has Checklists, nothing: the setup asks which checklists it wants the first
  // time someone opens the tab, and lists added before that would be ones nobody chose (FM-600).
  const { isCapabilityEnabled } = await import("../../platform/capabilities.js");
  if (await isCapabilityEnabled(orgId, "apps.checklists")) return { skipped: true, reason: "checklists_setup_pending" };
  const { initializeProjectChecklistsFromScope } = await import("../../workforce/crew_storage.js");
  (await initializeProjectChecklistsFromScope(orgId, projectId, definition, templateId));
  return { initialized: true, checklist_count: asArray(definition.checklists).length };
}

/**
 * Ask the customer to create a punch list.
 *
 * Bindable at ANY node in a scope template, which is what makes punch lists
 * data-driven rather than a hardcoded end-of-project step: a template can
 * request one at each phase boundary, several concurrently, or none at all.
 *
 * Idempotent through `source_key` — a node that re-fires (retry, reopened
 * stage) reuses the existing list rather than stacking duplicates. Pass an
 * explicit `instance_key` when a template genuinely wants more than one.
 *
 * docs/customer-portal-v2-spec.md §8.2
 */
async function requestPunchList(context: WorkAutomationContext, input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  if (!projectId) return { skipped: true, reason: "missing_project" };

  const { ensureProjectChecklists } = await import("../../workforce/crew_storage.js");
  const { normalizePunchConfig, resolvePunchLabels } = await import("../../workforce/punch_lists.js");
  const { readPortalPunchDefaults } = await import("../../platform/portal_punch.js");

  const orgDefaults = await readPortalPunchDefaults(orgId).catch(() => ({}));
  const config = normalizePunchConfig({
    ...asObject(input.config),
    state: "requested",
    requested_at: new Date().toISOString(),
    ...(cleanText(input.terminology_key) ? { terminology_key: cleanText(input.terminology_key) } : {}),
    ...(asObject(input.labels) && Object.keys(asObject(input.labels)).length ? { labels: asObject(input.labels) } : {})
  }, orgDefaults);
  const labels = resolvePunchLabels(config as unknown as JsonObject, orgDefaults);

  const instanceKey = cleanText(input.instance_key)
    || cleanText(context.plan.template_id)
    || "punch";
  const nodeKey = cleanText(context.node?.id || context.node?.template_node_id);
  const sourceKey = `punch:${instanceKey}${nodeKey ? `:${nodeKey}` : ""}`;

  const result = (await ensureProjectChecklists(orgId, projectId, {
    definitions: [{
      id: `checklist_${createHash("sha256").update(`${orgId}:${projectId}:${sourceKey}`).digest("hex").slice(0, 24)}`,
      title: cleanText(input.title) || labels.request_title,
      description: cleanText(input.description) || labels.request_body,
      // Punch items are worked by the crew, so the list lives in the crew
      // audience; `customer_access` is what exposes it in the portal.
      audience: "crew",
      icon: cleanText(input.icon) || "fa-clipboard-check",
      source: "scope",
      source_key: sourceKey,
      items: [],
      metadata: { punch: config },
      customer_access: {
        visible: true,
        can_complete: false,
        can_edit_items: config.customer_can_add || config.customer_can_edit
      }
    }] as any,
    actorUserId: "system"
  }));

  const created = Array.isArray(result?.created) ? result.created : [];
  if (!created.length) return { skipped: true, reason: "already_requested", source_key: sourceKey };

  // Dynamic import: the engine imports the automation registry, so a static
  // import back into the engine would close a cycle.
  const { emitWorkEvent } = await import("../engine.js");
  await emitWorkEvent({
    organization_id: orgId,
    project_id: projectId,
    type: "punch_list.requested",
    payload: {
      checklist_id: cleanText(asObject(created[0]).id),
      source_key: sourceKey,
      required: config.required,
      noun: labels.noun
    },
    context: { source: "scope_automation" }
  }).catch(() => null);

  return { requested: true, checklist_id: cleanText(asObject(created[0]).id), source_key: sourceKey };
}

async function initializeScopeCustomFields(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  const templateId = cleanText(context.plan.template_id);
  if (!projectId || !templateId) return { skipped: true, reason: "missing_project_or_template" };
  const { readScopeTemplateVersion, readScopeTemplate } = await import("../../scopes/storage.js");
  const branchId = cleanText(context.plan.branch_id || "default") || "default";
  const version = Number(context.plan.template_version || 0);
  const frozen = version ? (await readScopeTemplateVersion(orgId, branchId, templateId, version)) : null;
  const definition = asObject(frozen?.definition || asObject((await readScopeTemplate(orgId, branchId, templateId))).definition);
  const { materializeScopeCustomFields } = await import("../../custom_fields/service.js");
  return await materializeScopeCustomFields(orgId, projectId, definition, {
    kind: "scope",
    scope_template_id: templateId,
    scope_template_version: version,
    work_plan_id: cleanText(context.plan.id),
    proposal_id: cleanText(asObject(context.plan.context).proposal_id || asObject(asObject(context.plan.context).proposal).id || context.plan.source_id)
  });
}

async function reconcileProjectResources(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id);
  if (!projectId) return { skipped: true, reason: "missing_project" };
  const { activateProjectScopeResourcesAfterDeposit } = await import("../../scopes/service.js");
  return await activateProjectScopeResourcesAfterDeposit(orgId, projectId);
}

async function ensureProposalReceivables(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const orgId = cleanText(context.event.organization_id);
  const payload = asObject(context.event.payload);
  const proposalId = cleanText(resolved.proposal_id || payload.proposal_id || context.proposal.id);
  const snapshotId = cleanText(resolved.snapshot_id || payload.snapshot_id || context.proposal.snapshot_id);
  if (!proposalId || !snapshotId) return { skipped: true, reason: "missing_signed_proposal_reference" };
  const { ensureReceivablesForSignedProposal } = await import("../../payments/storage.js");
  try {
    return await ensureReceivablesForSignedProposal(orgId, proposalId, snapshotId, {
      signed_at: cleanText(payload.signed_at) || context.now,
      source: cleanText(resolved.source) || "automation"
    });
  } catch (error) {
    if (cleanText(asObject(error).code) === "app_flag_disabled") return { skipped: true, reason: "app_flag_disabled" };
    throw error;
  }
}

// Stamps due dates onto milestone-bound payment obligations (due_rule
// project_completion / node recognition) and resolves expression-priced
// obligations when the bound work completes. Bound as default org rules on
// work.node.completed / work.plan.completed / project.completion.signed.
async function reconcilePaymentRecognition(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(context.project.id || context.plan.project_id || context.event.project_id);
  if (!projectId) return { skipped: true, reason: "missing_project" };
  const { reconcileObligationRecognition } = await import("../../payments/recognition.js");
  try {
    return await reconcileObligationRecognition(orgId, projectId, {
      completion_signed: cleanText(context.event.type) === "project.completion.signed"
    });
  } catch (error) {
    if (cleanText(asObject(error).code) === "app_flag_disabled") return { skipped: true, reason: "app_flag_disabled" };
    throw error;
  }
}

// Runs the document type's declared behaviors.on_signed list when a
// document-engine document is signed. The registry declares WHAT happens on
// signature (types/registry.ts `behaviors`); this automation is the engine
// side that makes the declaration real — bound as a default org rule on
// `document.signed`, so it inherits engine idempotency and execution records.
async function dispatchDocumentSignedBehaviors(context: WorkAutomationContext, _input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  const payload = asObject(context.event.payload);
  if (payload.document_source === "proposals") return { skipped: true, reason: "legacy_proposal_dispatch" };
  const documentId = cleanText(payload.document_id);
  if (!documentId) return { skipped: true, reason: "missing_document_id" };
  const { documentType } = await import("../../documents/types/registry.js");
  const type = documentType(cleanText(payload.document_type));
  const behaviors = (type?.behaviors?.on_signed || []).map(cleanText).filter(Boolean);
  if (!behaviors.length) return { skipped: true, reason: "no_on_signed_behaviors" };
  const results: JsonObject = {};
  for (const behavior of behaviors) {
    if (behavior === "payments.ensureReceivables.v1") {
      const { ensureReceivablesForSignedDocument } = await import("../../documents/receivables.js");
      try {
        results[behavior] = await ensureReceivablesForSignedDocument(orgId, documentId, cleanText(payload.snapshot_id), {
          signed_at: cleanText(payload.signed_at) || context.now
        });
      } catch (error) {
        if (cleanText(asObject(error).code) === "app_flag_disabled") {
          results[behavior] = { skipped: true, reason: "app_flag_disabled" };
        } else {
          throw error;
        }
      }
    } else if (behavior === "projects.recordCompletionSigned.v1") {
      const { emitWorkEvent } = await import("../engine.js");
      await emitWorkEvent({
        organization_id: orgId,
        project_id: cleanText(payload.project_id || context.event.project_id),
        type: "project.completion.signed",
        payload: {
          document_id: documentId,
          snapshot_id: cleanText(payload.snapshot_id),
          signed_at: cleanText(payload.signed_at) || context.now
        },
        context: { source: "completion_certificate" }
      });
      results[behavior] = { emitted: true };
    } else if (behavior === "scopes.activateFromProposal.v1") {
      // Document-engine equivalent of the legacy proposal scope activation:
      // activate every scope template the signed document references — either
      // declared on the instance (metadata.on_signed_scope_template_ids) or
      // carried by its selected scope items (scope_template_id per row).
      const { readDocumentInstance } = await import("../../documents/storage.js");
      const document = await readDocumentInstance(orgId, documentId).catch(() => null);
      if (!document) {
        results[behavior] = { skipped: true, reason: "document_not_found" };
        continue;
      }
      const metadata = asObject(document.metadata);
      const params = asObject(document.params);
      const fromMetadata = asArray(metadata.on_signed_scope_template_ids).map(cleanText).filter(Boolean);
      const fromItems = asArray(params.scope_items)
        .map(asObject)
        .filter((item) => item.selected !== false)
        .map((item) => cleanText(item.scope_template_id || asObject(item.piece).template_id))
        .filter(Boolean);
      const templateIds = [...new Set([...fromMetadata, ...fromItems])];
      if (!templateIds.length) {
        results[behavior] = { skipped: true, reason: "no_scope_template_references" };
        continue;
      }
      const branchId = cleanText(document.branch_id || context.event.branch_id || "default") || "default";
      const projectId = cleanText(document.project_id || payload.project_id || context.event.project_id);
      const { readScopeTemplate } = await import("../../scopes/storage.js");
      const { instantiateScopeTemplateWorkPlan } = await import("../../scopes/service.js");
      const activated: JsonObject[] = [];
      for (const templateId of templateIds) {
        const template = (await readScopeTemplate(orgId, branchId, templateId));
        const result = await instantiateScopeTemplateWorkPlan(orgId, {
          project_id: projectId,
          branch_id: branchId,
          template,
          source_type: "document_signed",
          source_id: documentId,
          source_key: `document_signed:${documentId}:${cleanText(payload.snapshot_id)}:${templateId}`,
          context: {
            document: {
              id: documentId,
              snapshot_id: cleanText(payload.snapshot_id),
              document_type: cleanText(payload.document_type),
              template_id: cleanText(payload.template_id)
            }
          }
        });
        activated.push({ template_id: templateId, plan_id: cleanText(asObject(asObject(result).plan).id) });
      }
      results[behavior] = { activated: activated.length, plans: activated };
    } else {
      // Unknown behavior ids record the skip so the execution log stays
      // honest instead of silently dropping the declaration.
      results[behavior] = { skipped: true, reason: "behavior_not_implemented_for_documents" };
    }
  }
  return results;
}

// Issues a document (proposal, invoice, change order, contract, ...) from the
// document engine. Bound in scope templates so "when the job reaches this
// node, send the contract / issue a change order" is template data. Params
// support {{...}} interpolation against the work context before they reach
// the document engine's own param resolution.
async function issueDocument(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(resolved.project_id || context.project.id || context.plan.project_id);
  const documentType = cleanText(resolved.document_type);
  const templateId = cleanText(resolved.template_id);
  if (!orgId || !projectId) return { skipped: true, reason: "missing_project" };
  if (!documentType && !templateId) return { skipped: true, reason: "missing_document_type_or_template" };
  const { issueDocumentFromAutomation } = await import("../../documents/service.js");
  return await issueDocumentFromAutomation(orgId, {
    document_type: documentType || undefined,
    template_id: templateId || undefined,
    ...(Object.prototype.hasOwnProperty.call(resolved, "workflow_id") ? { workflow_id: resolved.workflow_id as string | null } : {}),
    project_id: projectId,
    params: asObject(resolved.params),
    deliver: (cleanText(resolved.deliver) || "none") as "portal" | "email" | "none",
    title: cleanText(resolved.title) || undefined,
    customer_presentation: asObject(resolved.customer_presentation),
    recipients: asArray(resolved.recipients).map(asObject),
    consent_contact: cleanText(resolved.consent_contact) || undefined,
    source: {
      type: "automation",
      automation_id: "documents.issue.v1",
      trigger_event_id: cleanText(context.event.id),
      work_plan_id: cleanText(context.plan.id),
      work_node_id: cleanText(context.node.id),
      idempotency_key: `${context.idempotencyKey}:documents.issue.v1`
    }
  });
}

async function requestCompletionSignoff(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const mode = cleanText(resolved.mode || "hybrid").toLowerCase();
  const tabId = cleanText(asObject(resolved.tab).id || resolved.tab_id || "sign_off") || "sign_off";
  return issueDocument(context, {
    ...resolved,
    document_type: "completion_certificate",
    template_id: cleanText(resolved.template_id) || "tpl_roofing_completion_certificate",
    workflow_id: mode === "document" ? null : (cleanText(resolved.workflow_id) || "wfl_roofing_completion_signoff"),
    deliver: cleanText(resolved.deliver) || "portal",
    title: cleanText(resolved.title) || "Project Completion Sign-Off",
    customer_presentation: {
      tab: {
        id: tabId,
        label: cleanText(asObject(resolved.tab).label || resolved.tab_label || "Sign-Off") || "Sign-Off",
        icon: cleanText(asObject(resolved.tab).icon || "fa-flag-checkered") || "fa-flag-checkered",
        order: Number(asObject(resolved.tab).order || 70) || 70
      },
      mode: ["document", "workflow", "hybrid"].includes(mode) ? mode : "hybrid",
      workflow_cta: cleanText(resolved.workflow_cta) || "Complete project sign-off"
    }
  });
}

// Creates (idempotently) and sends a customer feedback / review request for
// the project, using the org's Feedback System settings for channels, message
// templates, and review destinations. Bind to work.plan.completed, the final
// payment.received, crew.checklist.completed, or any other closeout signal.
async function requestCustomerFeedback(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const orgId = cleanText(context.event.organization_id);
  const projectId = cleanText(resolved.project_id || context.project.id || context.plan.project_id);
  if (!orgId || !projectId) return { skipped: true, reason: "missing_project" };
  const { isCapabilityEnabled } = await import("../../platform/capabilities.js");
  if (!(await isCapabilityEnabled(orgId, "feedback.review_requests").catch(() => false))) {
    return { skipped: true, reason: "app_flag_disabled" };
  }
  const { requestProjectFeedback } = await import("../../feedback/service.js");
  return await requestProjectFeedback(orgId, {
    project_id: projectId,
    branch_id: cleanText(resolved.branch_id || context.plan.branch_id || context.event.branch_id || "default") || "default",
    source_key: cleanText(resolved.source_key) || `project:${projectId}`,
    channels: asArray(resolved.channels).map(cleanText).filter(Boolean),
    message_overrides: asObject(resolved.message_overrides),
    resend: resolved.resend === true,
    source: {
      type: "automation",
      automation_id: "feedback.requestReview.v1",
      trigger_event_id: cleanText(context.event.id)
    }
  });
}

async function requestFinishedFeedback(context: WorkAutomationContext, input: JsonObject) {
  const resolved = asObject(await resolveValue(input, context));
  const orgId = cleanText(context.event.organization_id);
  if (!orgId) return { skipped: true, reason: "missing_organization" };
  const { isCapabilityEnabled } = await import("../../platform/capabilities.js");
  if (!(await isCapabilityEnabled(orgId, "feedback.review_requests").catch(() => false))) return { skipped: true, reason: "app_flag_disabled" };
  const { requestFeedbackForFinishedWork } = await import("../../feedback/service.js");
  return await requestFeedbackForFinishedWork(orgId, resolved, { trigger_event_id: cleanText(context.event.id) });
}

async function sendInvoiceReminders(context: WorkAutomationContext, input: JsonObject) {
  const orgId = cleanText(context.event.organization_id);
  if (!orgId) return { skipped: true, reason: "missing_organization" };
  const { runInvoiceReminders } = await import("../../payments/reminders.js");
  return await runInvoiceReminders(orgId, input);
}

export function registerBuiltinWorkAutomations() {
  if (registered) return;
  registered = true;
  registerScopeCodeAutomation();
  registerWorkAutomation("project.patch.v1", patchProject, {
    description: "Writes fields onto the project document.",
    input: { values: "Object of fields to set; values support {{template}} interpolation." }
  });
  registerWorkAutomation("notification.create.v1", createNotification, {
    description: "Creates a declared, individually configurable notification (or celebration) for users or roles. Scope code must supply notification_id from the scope notification declarations.",
    input: { notification_id: "Declared notification ID for scope code; visual notification actions are discovered automatically.", id: "Stable id for dedupe.", title: "Headline.", body: "Body text.", target_department_ids: "Departments whose current members receive this notification.", target_role_ids: "Roles to notify.", target_user_ids: "Specific users.", notify_event_assignees: "true also notifies the people on the appointment the trigger names (payload.event_id) and its groups' members; nothing is sent when nobody is on it and no other audience is named.", kind: "passive | celebration.", category: "What kind of notification it is (leads, messages, payments, ...): its icon in the bell.", sound: "ding or chime instead of the usual sound.", celebration: "Celebration payload {size, reason, text, devices}.", frontend_action: "Click-through action {kind, ...}." }
  });
  registerWorkAutomation("communications.sendSms.v1", sendSms, {
    description: "Sends an SMS through the org's messaging service (respects consent and compliance).",
    input: { to: "Destination phone.", text: "Message body.", recipients: "Alternative recipient list." }
  });
  registerWorkAutomation("communications.sendEmail.v1", sendEmail, {
    description: "Sends an email through the org's messaging service.",
    input: { to: "Destination address.", subject: "Subject line.", text: "Body text.", html: "Optional HTML body." }
  });
  registerWorkAutomation("contacts.startLead.v1", startContactLead, {
    description: "Starts a lead (a new project through receiveLead) for the event's contact.",
    inputSchema: { type: "object", additionalProperties: true, properties: { title: { type: "string" }, summary: { type: "string" }, source_kind: { type: "string" }, role: { type: "string" }, address: { type: "string" }, notify: { type: ["boolean", "string"] } } },
    input: { title: "Lead title; defaults to the contact's address or name.", summary: "What the lead is for.", source_kind: "How the lead arrived; defaults to contact_rule.", role: "The contact's role on the project.", address: "Defaults to the contact's address.", notify: "false to skip the new-lead notice." }
  });
  registerWorkAutomation("contacts.setField.v1", setContactField, {
    description: "Sets one of the contact's own fields (the event's contact, or the project's primary contact); a contact board grouped by that field moves the card.",
    inputSchema: { type: "object", additionalProperties: true, required: ["field"], properties: { field: { type: "string" }, value: {} } },
    input: { field: "The contact field's path, such as partner_stage.", value: "The value to set; empty clears it." }
  });
  registerWorkAutomation("work.createTodo.v1", createTodo, {
    description: "Creates a standalone to-do (a hidden one-node work plan) assigned to users, roles, or resource groups.",
    input: { title: "To-do title.", message: "Description.", assigned_role_ids: "Roles.", assigned_user_ids: "Users.", assigned_resource_group_ids: "Crews/resource groups.", priority: "0-9.", due_offset_minutes: "Due offset from creation.", metadata: "kind, type_tags, frontend_action." }
  });
  registerWorkAutomation("crm.callLists.add.v1", addCallListEntry, {
    description: "Adds this work item to an org-wide call queue (creates the list if needed).",
    input: { list: "List definition {key, title, kind, icon, tone, assigned_role_ids...}.", title: "Entry title." }
  });
  registerWorkAutomation("crm.callLists.remove.v1", removeCallListEntryForNode, {
    description: "Removes this work item's pending call-queue entry."
  });
  registerWorkAutomation("lists.add.v1", addListEntry, {
    description: "Adds the project (or its contact) to any list: a call list, a worklist (mixed) or a list that plays a flow per entry. Creates the list if needed; per_day keeps one list per day.",
    inputSchema: { type: "object", additionalProperties: true, required: ["list"], properties: { list: { type: "object", additionalProperties: true }, subject: { type: "string" }, per_day: { type: ["boolean", "string"] }, reopen: { type: ["boolean", "string"] }, title: { type: "string" } } },
    input: { list: "List definition {key, title, list_kind: call|mixed|flow, flow_id, assigned_role_ids, assigned_user_ids}.", subject: "project (default) or contact.", per_day: "true for one list per day.", title: "Entry title.", reopen: "false to leave an entry already worked as it is." }
  });
  registerWorkAutomation("lists.remove.v1", removeListEntry, {
    description: "Removes the project's or contact's pending entry from one list (list_key) or from every list.",
    inputSchema: { type: "object", additionalProperties: true, properties: { list_key: { type: "string" }, subject: { type: "string" } } },
    input: { list_key: "The list; omitted removes from every list.", subject: "project (default) or contact." }
  });
  registerWorkAutomation("scheduling.createRequirement.v1", createScheduleRequirement, {
    description: "Creates one unscheduled calendar requirement on the project.",
    input: {
      event_type_default_id: "Calendar event type.",
      title: "Event title.",
      kind: "project_work | material_delivery | ...",
      resource_refs: "Optional concrete assignments: [{kind:'equipment_unit', id, name, role:'equipment'}]. Multiple units are supported.",
      resource_requirements: "Optional type-only requirements: [{kind:'equipment_type', equipment_type_id, label, quantity}]. A unit is chosen later."
    }
  });
  registerWorkAutomation("scheduling.createRequirements.v1", createScheduleRequirements, {
    description: "Creates multiple unscheduled calendar requirements in one shot.",
    input: { requirements: "Array of requirement objects (see scheduling.createRequirement.v1)." }
  });
  registerWorkAutomation("scheduling.createPerStructure.v1", createStructureAppointments, {
    description: "Creates one unscheduled work event per structure in the scope piece.",
    input: { event_type_default_id: "Calendar event type for each structure." }
  });
  registerWorkAutomation("sales.markWon.v1", salesOutcome("won"), {
    description: "Marks this sales scope's opportunity won (or the project's open one). Sets the project's sold date the first time.",
    input: { reason: "Optional note." }
  });
  registerWorkAutomation("sales.markLost.v1", salesOutcome("lost"), {
    description: "Marks the opportunity lost and stops its sales scope.",
    input: { reason: "Why it was lost." }
  });
  registerWorkAutomation("sales.reopen.v1", salesOutcome("open"), {
    description: "Reopens a won opportunity.",
    input: { reason: "Why it is open again." }
  });
  registerWorkAutomation("sales.startRescission.v1", startRescission, {
    description: "Sets the work item's due date to the end of the sale's cancellation window from the organization's rescission rules, or skips it when none applies.",
    input: { rule_id: "A rescission rule to use instead of the first matching one." }
  });
  registerWorkAutomation("work.finishItem.v1", finishItem, {
    description: "Completes or skips the work item it runs on, for a timer or hook that ends a step by itself.",
    input: { transition: "completed or skipped.", reason: "Why, for the history." }
  });
  registerWorkAutomation("scopes.activateFromProposal.v1", activateScopesFromProposal, {
    description: "Instantiates the production scopes carried by the signed proposal (the sale-to-production transition)."
  });
  registerWorkAutomation("scopes.activateTemplate.v1", activateScopeTemplate, {
    description: "Activates a specific scope template on the project — chain into another pipeline or production scope.",
    input: { template_id: "The scope template to activate.", instance_key: "Optional key to allow repeated activations." }
  });
  registerWorkAutomation("project.claim.v1", claimProjectKey, {
    description: "Atomically claims a named key on the project so parallel scope instances can coordinate (first caller wins). Later bindings can condition on project.claims.<key>.holder.",
    input: { key: "Claim name (e.g. welcome_call).", holder: "Holder identity; defaults to the plan id." }
  });
  registerWorkAutomation("materials.initializeFromScope.v1", initializeScopeResources, {
    description: "Generates the template's material/labor/equipment lists onto the project (default scope setup)."
  });
  registerWorkAutomation("checklists.initializeFromScope.v1", initializeScopeChecklists, {
    description: "Instantiates the template's crew/supervisor checklists on the project (default scope setup)."
  });
  registerWorkAutomation("checklists.addStageDefaults.v1", addStageDefaultChecklists, {
    description: "Adds the organization's default checklists that the project's pipeline has on for the stage it just reached (Checklist settings). Each list is added once per project; nothing is taken off."
  });
  registerWorkAutomation("punchlist.request.v1", requestPunchList, {
    description: "Asks the customer to create a punch list in their portal. Bind at any node — a template can request one per phase, several at once, or none. Idempotent per node.",
    input: {
      title: "Optional heading shown to the customer (defaults to the resolved request copy).",
      description: "Optional body copy (defaults to the resolved request copy).",
      instance_key: "Distinguishes multiple lists on one project; defaults to the scope template id + node.",
      terminology_key: "Terminology key for the noun (default 'punch_list' — override for trades that call it something else).",
      labels: "Per-instance copy overrides: noun, request_title, request_body, submit_cta, accept_cta, ...",
      config: "Gates: required, customer_can_add, customer_can_edit, max_items, require_photo, require_comment, allow_empty, require_submit_signature, require_accept_signature."
    }
  });
  registerWorkAutomation("customFields.initializeFromScope.v1", initializeScopeCustomFields, {
    description: "Adds the scope template's durable custom-field definitions to the project and applies empty defaults."
  });
  registerWorkAutomation("scopes.reconcileProjectResources.v1", reconcileProjectResources, {
    description: "Re-reconciles the project's scope resources (typically bound to the deposit)."
  });
  registerWorkAutomation("payments.ensureReceivables.v1", ensureProposalReceivables, {
    description: "Creates the payment schedule (deposit/completion obligations) from a signed proposal snapshot."
  });
  registerWorkAutomation("documents.dispatchOnSigned.v1", dispatchDocumentSignedBehaviors, {
    description: "Runs the signed document type's declared on_signed behaviors (receivables minting, change-order appends)."
  });
  registerWorkAutomation("payments.reconcileRecognition.v1", reconcilePaymentRecognition, {
    description: "Recognizes milestone-due payment obligations (project completion / work-node bindings) and resolves expression-priced amounts."
  });
  registerWorkAutomation("documents.issue.v1", issueDocument, {
    description: "Issues a document (contract, change order, invoice, ...) from a document template, optionally delivering it by portal link or email.",
    input: { document_type: "Registered document type (falls back to the org default template for the type).", template_id: "Explicit document template id (overrides document_type resolution).", params: "Param values for the document; values support {{template}} interpolation.", deliver: "portal | email | none (default none — the document is issued as a draft).", title: "Optional document title." }
  });
  registerWorkAutomation("completion.request.v1", requestCompletionSignoff, {
    description: "Issues the optional customer completion sign-off as a document, workflow, or hybrid portal experience.",
    input: { mode: "document | workflow | hybrid", deliver: "portal | email | none", params: "Completion date, work summary, warranty summary, and final payment.", tab: "Optional data-driven customer portal tab descriptor." }
  });
  registerWorkAutomation("payments.sendInvoiceReminders.v1", sendInvoiceReminders, {
    inputSchema: actionCatalogEntry("payments.sendInvoiceReminders.v1")?.input_schema,
    description: "Emails customers about invoices around their due date: each step once per invoice, none once it is paid."
  });
  registerWorkAutomation("feedback.requestFinished.v1", requestFinishedFeedback, {
    inputSchema: actionCatalogEntry("feedback.requestFinished.v1")?.input_schema,
    description: "Asks every customer whose work finished (or final payment came in, or crew closed out) within a window of days, and who has not been asked, for feedback. For a scheduled rule (a feedback schedule, GP-517).",
    input: { after: "work_finished | final_payment | crew_closeout.", min_days: "Finished at least this many days ago.", max_days: "Finished at most this many days ago." }
  });
  registerWorkAutomation("feedback.requestReview.v1", requestCustomerFeedback, {
    description: "Creates and delivers the project's customer feedback invitation from any workflow or scope-set trigger. One request per project by default.",
    input: {
      project_id: "Optional project override; defaults to the workflow project.",
      branch_id: "Optional branch override; defaults to the work plan or event branch.",
      channels: "Optional delivery override containing any combination of sms, email, and portal; defaults to Feedback settings.",
      message_overrides: "Optional per-run copy overrides: sms_text, email_subject, email_body, portal_title, portal_body, and portal_cta.",
      source_key: "Stable request key. Change it to create a separate request for the same project.",
      resend: "Set true to deliver the existing request again."
    }
  });
}

export async function patchProjectDocument(orgId: string, projectId: string, patch: JsonObject) {
  // Conditional write so an automation patch never drops concurrently saved
  // schedule items (see platform/project_document_mutation.ts).
  const next = await updateProjectData(orgId, projectId, (current) => ({ ...current, ...patch, updated_at: new Date().toISOString() }));
  return { id: projectId, ...asObject(next?.data) };
}

export async function createProjectScheduleRequirement(orgId: string, projectId: string, input: JsonObject) {
  const id = cleanText(input.id) || stableId("event", `${projectId}:${JSON.stringify(input)}`);
  const now = new Date().toISOString();
  const event = {
    ...input,
    id,
    project_id: projectId,
    status: cleanText(input.status || "unscheduled") || "unscheduled",
    start_at: cleanText(input.start_at),
    end_at: cleanText(input.end_at),
    created_at: cleanText(input.created_at || now),
    updated_at: now
  };
  await updateProjectData(orgId, projectId, (project) => {
    const requirements = asArray(project.events).map(asObject);
    const index = requirements.findIndex((entry) => cleanText(entry.id) === id);
    if (index >= 0) requirements[index] = { ...requirements[index], ...event };
    else requirements.push(event);
    return { ...project, events: requirements, updated_at: now };
  });
  return event;
}

export async function createWorkNotification(orgId: string, branchId: string, projectId: string, input: JsonObject) {
  if (input.custom_notification === true) {
    const { backgroundAuthContext, hasPermission } = await import('../../platform/auth.js');
    const { builtInEventDefinitions, eventGroups } = await import('../../platform/notification_catalog.js');
    const { isAppFlagEnabled } = await import('../../platform/app_flags.js');
    const definition = builtInEventDefinitions().find(d => d.event === input.custom_event);
    const recipients = asArray(input.target_user_ids).map(cleanText);
    const auth = recipients.length === 1 ? await backgroundAuthContext(orgId, recipients[0]!).catch(() => null) : null;
    const app = (eventGroups[String(input.custom_event).split('.')[0]!] || eventGroups.project!).app;
    if (!definition || !auth || !hasPermission(auth, definition.permission) || String(auth.branchId || 'default') !== branchId
      || !await isAppFlagEnabled(orgId, 'apps', 'notifications') || (app && !await isAppFlagEnabled(orgId, 'apps', app))) {
      return { id: cleanText(input.id), suppressed: true };
    }
  }

  const now = new Date().toISOString();
  const id = cleanText(input.id) || stableId("notification", `${projectId}:${JSON.stringify(input)}`);
  const data = {
    id,
    title: cleanText(input.title || "Work item updated"),
    body: cleanText(input.body || input.message),
    status: "active",
    channel: cleanText(input.channel || "passive"),
    kind: cleanText(input.kind || "passive"),
    notification_event: asObject(input.notification_event),
    target_portal_ids: asArray(input.target_portal_ids),
    customer_copy: asObject(input.customer_copy),
    delivery_methods: asArray(input.delivery_methods),
    // v1 saved bindings historically broadcast when no audience was supplied.
    broadcast: input.broadcast === true || (input.broadcast === undefined && !asArray(input.target_user_ids).length && !asArray(input.target_role_ids).length && !asArray(input.target_department_ids).length),
    push: input.push === true,
    passive: input.passive !== false,
    manual_dismissible: input.manual_dismissible !== false,
    target_user_ids: asArray(input.target_user_ids).map(cleanText).filter(Boolean),
    target_role_ids: asArray(input.target_role_ids).map(cleanText).filter(Boolean),
    target_department_ids: asArray(input.target_department_ids).map(cleanText).filter(Boolean),
    branch_id: branchId || "default",
    source: cleanText(input.source || "work.automation"),
    category: cleanText(input.category || "tasks"),
    preference_key: cleanText(input.preference_key),
    preference_defaults: asObject(input.preference_defaults),
    sound: cleanText(input.sound),
    celebration: asObject(input.celebration),
    celebration_size: cleanText(input.celebration_size || input.celebrationSize || asObject(input.celebration).size),
    frontend_action: asObject(input.frontend_action || input.frontendAction || input.action),
    context: { project_id: projectId, ...asObject(input.context) },
    created_at: now,
    updated_at: now
  };
  const { createPlatformNotification } = await import("../../platform/api.js");
  const saved = await createPlatformNotification(orgId, data);
  return { ...data, revision: saved.revision };
}
