// The record adapters of the stats warehouse (GP-538): each reads one store the way its own module stores it and
// returns rows in the generic columns its kind declares (record-kinds.ts). sync.ts runs them for an organization
// every few minutes and writes a kind only when its rows changed (a digest), so a quiet organization costs reads,
// never writes. One adapter failing leaves its kind as it was and never stops the others.
//
// Every adapter reads a whole store for one organization: see docs/optimization-backlog.md, "Stats record kinds
// are rebuilt from whole stores".

import { createHash } from "node:crypto";

import { loadAssigneeDirectory } from "../assignees/directory.js";
import { contactStore } from "../contacts/store.js";
import { readSourceCatalog, withPaths } from "../crm/sources.js";
import { crmViewStore } from "../crm/views.js";
import { getCommunicationsDatabase } from "../messaging/communications_storage.js";
import { deriveObligationStatus, obligationPaidCents, PAYMENT_OBLIGATION_COLLECTION, PAYMENT_TRANSACTION_COLLECTION } from "../payments/storage.js";
import { spending } from "../financials/cashflow.js";
import { companyMoney } from "../financials/facts.js";
import { dayIn } from "../financials/values.js";
import { getPayrollDatabase } from "../payroll/storage.js";
import { listDocumentFields, listDocuments, listMedia, type JsonObject } from "../platform/storage.js";
import { eventAssignedUserIds, eventResources } from "../scheduling/event-model.js";
import { getWorkDatabase } from "../work/storage.js";
import { getWorkforceDatabase } from "../workforce/storage.js";
import { readRecordState, replaceRecords, writeRecordState, type StatsRecord } from "./storage.js";
import { RECORD_KINDS } from "./record-kinds.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown) => Array.isArray(value) ? value : [];
const cents = (value: unknown) => { const number = Number(value); return Number.isFinite(number) ? Math.round(number) : 0; };
const dollarsToCents = (value: unknown) => { const number = Number(value); return Number.isFinite(number) ? Math.round(number * 100) : 0; };
const minutesBetween = (from: unknown, to: unknown) => {
  const start = Date.parse(text(from)), end = Date.parse(text(to));
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? (end - start) / 60_000 : null;
};
function parse(value: unknown): JsonObject {
  try { return object(JSON.parse(text(value) || "{}")); } catch { return {}; }
}
function parseList(value: unknown): unknown[] {
  try { return list(JSON.parse(text(value) || "[]")); } catch { return []; }
}
const view = (doc: unknown): JsonObject => {
  const source = object(doc);
  const data = object(source.data);
  return { ...data, id: text(data.id || source.id), created_at: text(data.created_at || source.created_at), updated_at: text(data.updated_at || source.updated_at) };
};
const subjectKind = (kind: unknown) => {
  const value = text(kind);
  if (value === "organization_user" || value === "user") return "user";
  if (value === "resource_group" || value === "group") return "group";
  if (value === "organization_connection" || value === "company" || value === "vendor") return "company";
  if (value.startsWith("equipment")) return "equipment";
  return value;
};

type Assignee = { kind: string; name: string; type: string; members: string[] };

/** Everything the adapters share: who the assignees are (named, typed) and who each user is. */
type Directory = { assignees: Map<string, Assignee>; users: Map<string, string>; contacts: Map<string, string> };

async function loadDirectory(orgId: string): Promise<Directory> {
  const assignees = new Map<string, Assignee>();
  const users = new Map<string, string>();
  try {
    for (const doc of await listDocumentFields(orgId, "users", ["name", "first_name", "last_name", "email"])) {
      const data = object(doc.data);
      const name = text(data.name || `${text(data.first_name)} ${text(data.last_name)}`) || text(data.email);
      if (doc.id && name) users.set(text(doc.id), name);
    }
  } catch {}
  try {
    const directory = await loadAssigneeDirectory(orgId, { fieldsFor: () => [] });
    for (const row of directory.rows) {
      const kind = subjectKind(row.kind);
      const typeNames = list((row as unknown as JsonObject).type_names).map(text).filter(Boolean);
      assignees.set(`${kind}:${text(row.assignee_id)}`, { kind, name: text(row.name), type: typeNames.join(", "), members: row.members.map((member) => text(member.user_id)).filter(Boolean) });
      if (kind === "user" && text(row.name)) users.set(text(row.assignee_id), text(row.name));
    }
  } catch {}
  const contacts = new Map<string, string>();
  try {
    for (const row of await contactStore().prepare("SELECT id, name FROM contacts WHERE organization_id = ? AND merged_into = ''").all(orgId)) {
      contacts.set(text(object(row).id), text(object(row).name));
    }
  } catch {}
  return { assignees, users, contacts };
}

function subject(directory: Directory, kindValue: unknown, idValue: unknown, nameValue?: unknown) {
  const kind = subjectKind(kindValue);
  const id = text(idValue);
  if (!id) return {};
  const known = directory.assignees.get(`${kind}:${id}`);
  const name = known?.name || (kind === "user" ? directory.users.get(id) : "") || text(nameValue) || id;
  return { subject_kind: kind, subject_id: id, subject_label: name, subject_type: known?.type || "" };
}

const contact = (directory: Directory, id: unknown, fallback?: unknown) => {
  const contactId = text(id);
  return contactId ? { contact_id: contactId, contact_label: directory.contacts.get(contactId) || text(fallback) || contactId } : {};
};

// ── Projects' schedule events (and calendar events with no project) ─────────

type Projects = Array<{ id: string; data: JsonObject }>;

async function loadProjects(orgId: string): Promise<Projects> {
  return listDocumentFields(orgId, "projects", ["events", "branch_id", "title"]).catch(() => []);
}

async function scheduleEvents(orgId: string, projects: Projects) {
  const events: Array<{ event: JsonObject; projectId: string; branchId: string }> = [];
  for (const project of projects) {
    for (const raw of list(project.data.events)) events.push({ event: object(raw), projectId: project.id, branchId: text(project.data.branch_id) });
  }
  for (const doc of await listDocuments(orgId, "calendar_events").catch(() => [])) {
    const event = view(doc);
    events.push({ event, projectId: text(event.project_id), branchId: text(event.branch_id) });
  }
  return events.filter(({ event }) => text(event.id));
}

/** The event's assignees as subjects: crews, people, companies and equipment, then anyone in assigned_user_ids. */
function eventSubjects(event: JsonObject) {
  const refs = eventResources(event).map((ref) => ({ kind: subjectKind(ref.kind), id: text(ref.id), name: text(ref.name), role: text(ref.role) || "crew" }));
  for (const userId of eventAssignedUserIds(event)) {
    if (!refs.some((ref) => ref.kind === "user" && ref.id === userId)) refs.push({ kind: "user", id: userId, name: "", role: "crew" });
  }
  return refs;
}

function eventWindow(event: JsonObject) {
  const start = text(event.start_at);
  const end = text(event.end_at);
  const minutes = Number(event.duration_minutes);
  return { start, end, minutes: minutesBetween(start, end) ?? (Number.isFinite(minutes) && minutes > 0 ? minutes : null) };
}

function scheduleRecords(events: Awaited<ReturnType<typeof scheduleEvents>>, directory: Directory): StatsRecord[] {
  return events.map(({ event, projectId, branchId }) => {
    const subjects = eventSubjects(event);
    const primary = subjects.find((ref) => ref.kind !== "equipment") || subjects[0];
    const window = eventWindow(event);
    return {
      record_id: text(event.id), project_id: projectId, branch_id: branchId,
      type: text(event.event_type_id || event.type_id || event.event_type_default_id || event.kind), status: text(event.status) || "scheduled",
      label: text(event.title), ...(primary ? subject(directory, primary.kind, primary.id, primary.name) : {}),
      quantity: subjects.filter((ref) => ref.kind !== "equipment").length, duration_minutes: window.minutes,
      occurred_at: window.start, ended_at: window.end, second_at: text(event.completed_at),
      attrs: { created_at: text(event.created_at), customer_visible: event.customer_visible === false ? 0 : 1 }
    };
  });
}

// ── Assignments: who was on what ────────────────────────────────────────────

function assignmentRecords(events: Awaited<ReturnType<typeof scheduleEvents>>, tasks: JsonObject[], labor: StatsRecord[], directory: Directory): StatsRecord[] {
  const records: StatsRecord[] = [];
  const add = (record: StatsRecord, kind: string, id: string, name: string, role: string) => {
    const who = subject(directory, kind, id, name);
    if (!who.subject_id) return;
    records.push({ ...record, record_id: `${record.record_id}:${kind}:${id}`, ...who, attrs: { ...(record.attrs || {}), role } });
    // A crew's members are credited too, so "jobs each person was on" counts the jobs of their crews.
    if (who.subject_kind === "group") {
      for (const userId of directory.assignees.get(`group:${id}`)?.members || []) {
        const member = subject(directory, "user", userId);
        records.push({ ...record, record_id: `${record.record_id}:group:${id}:user:${userId}`, ...member, attrs: { ...(record.attrs || {}), role: "member", crew_id: id } });
      }
    }
  };
  for (const { event, projectId, branchId } of events) {
    const window = eventWindow(event);
    const base: StatsRecord = {
      record_id: `schedule:${text(event.id)}`, project_id: projectId, branch_id: branchId, type: "schedule", status: text(event.status) || "scheduled",
      label: text(event.title), occurred_at: window.start, ended_at: window.end, duration_minutes: window.minutes,
      attrs: { event_type: text(event.event_type_id || event.type_id || event.event_type_default_id || event.kind) }
    };
    for (const ref of eventSubjects(event)) add(base, ref.kind, ref.id, ref.name, ref.role);
  }
  for (const task of tasks) {
    const base: StatsRecord = {
      record_id: `task:${text(task.id)}`, project_id: text(task.project_id), branch_id: text(task.branch_id), type: "task", status: text(task.status),
      label: text(task.title), occurred_at: text(task.due_at || task.started_at || task.created_at), ended_at: text(task.completed_at), attrs: {}
    };
    for (const userId of parseList(task.assigned_user_ids_json).map(text).filter(Boolean)) add(base, "user", userId, "", "assigned");
    for (const groupId of parseList(task.assigned_resource_group_ids_json).map(text).filter(Boolean)) add(base, "group", groupId, "", "assigned");
  }
  for (const order of labor) {
    if (!order.subject_id) continue;
    add({ ...order, record_id: `labor:${order.record_id}`, type: "labor", occurred_at: text(order.attrs?.scheduled_at) || order.occurred_at, ended_at: order.ended_at, attrs: {} }, text(order.subject_kind), text(order.subject_id), text(order.subject_label), "labor");
  }
  return records;
}

// ── Work nodes: to-dos and pipeline stages ─────────────────────────────────

async function loadWorkNodes(orgId: string) {
  const db = getWorkDatabase();
  const plans = new Map<string, string>();
  const templates = new Map<string, string>();
  for (const row of await db.prepare("SELECT id, name FROM scope_templates WHERE organization_id = ?").all(orgId)) templates.set(text(object(row).id), text(object(row).name));
  for (const row of await db.prepare("SELECT id, template_id, title FROM work_plans WHERE organization_id = ?").all(orgId)) {
    const plan = object(row);
    plans.set(text(plan.id), templates.get(text(plan.template_id)) || text(plan.title));
  }
  const nodes = (await db.prepare(`SELECT id, plan_id, project_id, branch_id, title, status, terminology_key, actionable, show_in_todo_list, priority, sort_order, depth,
      assigned_user_ids_json, assigned_resource_group_ids_json, due_at, ready_at, started_at, completed_at, skipped_at, canceled_at, created_at
    FROM work_nodes WHERE organization_id = ? AND (actionable = 1 OR show_in_todo_list = 1 OR terminology_key LIKE '%stage')`).all(orgId)).map(object);
  return { nodes, plans };
}

function taskRecords(nodes: JsonObject[], plans: Map<string, string>, directory: Directory): StatsRecord[] {
  return nodes.filter((node) => Number(node.actionable) === 1 || Number(node.show_in_todo_list) === 1).map((node) => {
    const users = parseList(node.assigned_user_ids_json).map(text).filter(Boolean);
    const groups = parseList(node.assigned_resource_group_ids_json).map(text).filter(Boolean);
    return {
      record_id: text(node.id), project_id: text(node.project_id), branch_id: text(node.branch_id), label: text(node.title), status: text(node.status),
      type: plans.get(text(node.plan_id)) || "", quantity: Number(node.priority) || 0,
      ...(users[0] ? subject(directory, "user", users[0]) : groups[0] ? subject(directory, "group", groups[0]) : {}),
      occurred_at: text(node.created_at), second_at: text(node.due_at), ended_at: text(node.completed_at)
    };
  });
}

function stageRecords(nodes: JsonObject[], plans: Map<string, string>): StatsRecord[] {
  return nodes.filter((node) => text(node.terminology_key).endsWith("stage")).map((node) => {
    const entered = text(node.started_at || node.ready_at);
    const left = text(node.completed_at || node.skipped_at || node.canceled_at);
    return {
      record_id: text(node.id), project_id: text(node.project_id), branch_id: text(node.branch_id), label: text(node.title),
      status: text(node.status), type: plans.get(text(node.plan_id)) || "", quantity: Number(node.sort_order) || 0,
      // A stage nobody entered has no dates: it is counted, never timed.
      occurred_at: entered, ended_at: entered ? left : ""
    };
  });
}

// ── Money ──────────────────────────────────────────────────────────────────

function methodOf(value: unknown) {
  const method = object(value);
  return text(method.type || method.kind || method.label || (typeof value === "string" ? value : "")).toLowerCase();
}

function paymentRecords(transactions: JsonObject[], directory: Directory): StatsRecord[] {
  return transactions.map((payment) => ({
    record_id: text(payment.id), project_id: text(payment.project_id), branch_id: text(payment.branch_id), type: text(payment.kind), status: text(payment.status),
    amount_cents: Math.max(0, cents(payment.amount_cents)), ...contact(directory, object(payment.contact_ref).id || payment.customer_id, object(payment.contact_ref).name),
    occurred_at: text(payment.received_at || payment.settled_at || payment.created_at), second_at: text(payment.settled_at),
    attrs: { direction: text(payment.direction), method: methodOf(payment.method), fee_cents: cents(payment.fee_cents) }
  }));
}

function invoiceRecords(obligations: JsonObject[], directory: Directory, now: Date): StatsRecord[] {
  return obligations.filter((item) => text(item.direction || "inbound") !== "outbound").map((item) => {
    const amount = Math.max(0, cents(item.amount_cents));
    const settled = Math.max(0, cents(item.allocated_cents));
    const status = (() => { try { return text(deriveObligationStatus(item, now)); } catch { return text(item.status); } })();
    return {
      record_id: text(item.id), project_id: text(item.project_id), branch_id: text(item.branch_id), label: text(item.label), type: text(item.kind), status,
      amount_cents: amount, quantity: status === "void" ? 0 : Math.max(0, amount - settled), ...contact(directory, object(item.contact_ref).id, object(item.contact_ref).name),
      occurred_at: text(item.created_at), second_at: text(item.due_at), attrs: { paid_cents: obligationPaidCents(item) }
    };
  });
}

/** Every cost once, on the day the money left: the list behind the cash chart (financials/cashflow.ts), with the bills still to pay. */
async function expenseRecords(orgId: string, directory: Directory, now: Date): Promise<StatsRecord[]> {
  const facts = await companyMoney(orgId), noon = (day: string) => day ? `${day}T12:00:00.000Z` : "";
  return (await spending(orgId, [...facts.projects, facts.loose], dayIn(now.toISOString(), facts.timeZone), facts.timeZone)).map(({ money, ...item }) => {
    const bill = object(item.record_id.startsWith("bill:") ? money?.payables.find((entry) => `bill:${text(entry.id)}` === item.record_id) : null), payee = object(bill.payee_ref || bill.vendor_ref || bill.crew_ref);
    const amount = -item.amount_cents, paid = item.actual ? amount : 0;
    return {
      record_id: item.id, project_id: item.project?.id || "", branch_id: text(bill.branch_id) || money?.project?.branch_id || "", type: item.kind === "payroll" ? "payroll" : item.category_key, status: item.actual ? "paid" : item.overdue ? "overdue" : "open",
      label: item.party || item.label, ...subject(directory, payee.kind || (bill.vendor_ref ? "company" : ""), payee.id, payee.name),
      amount_cents: amount, quantity: amount - paid, occurred_at: noon(item.date), second_at: noon(item.due_date), attrs: { paid_cents: paid }
    };
  });
}

// ── Documents ──────────────────────────────────────────────────────────────

function documentAmount(document: JsonObject) {
  const params = object(document.params);
  for (const value of [params.amount_cents, params.total_cents, params.contract_cents, object(document.totals).total_cents]) {
    if (Number.isFinite(Number(value)) && Number(value) > 0) return cents(value);
  }
  for (const value of [params.total, params.amount, object(document.totals).total]) {
    if (Number.isFinite(Number(value)) && Number(value) > 0) return dollarsToCents(value);
  }
  return 0;
}

function documentRecords(documents: JsonObject[], proposals: JsonObject[]): StatsRecord[] {
  const row = (document: JsonObject, type: string): StatsRecord => {
    const delivery = object(document.delivery);
    const status = text(document.status);
    const signed = text(delivery.signed_at || document.signed_at || (["completed", "signed", "accepted", "paid"].includes(status) ? document.completed_at : ""));
    return {
      record_id: `${type}:${text(document.id)}`, project_id: text(document.project_id), branch_id: text(document.branch_id),
      type: text(document.document_type) || type, status, label: text(document.title), user_id: text(document.created_by_user_id),
      amount_cents: type === "proposal" ? cents(document.total_cents) : documentAmount(document), quantity: Number(delivery.send_count) || (text(delivery.sent_at) ? 1 : 0),
      occurred_at: text(document.created_at), second_at: text(delivery.sent_at || document.sent_at), ended_at: signed,
      attrs: { viewed_at: text(delivery.first_viewed_at || document.viewed_at), template_id: text(object(document.template_ref).id || document.template_id) }
    };
  };
  return [...documents.map((document) => row(document, "document")), ...proposals.map((proposal) => row(proposal, "proposal"))];
}

// ── Labor and materials ────────────────────────────────────────────────────

function laborRecords(lists: JsonObject[], commitments: JsonObject[], completions: JsonObject[], directory: Directory): StatsRecord[] {
  const committed = new Map<string, JsonObject>();
  for (const commitment of commitments) if (text(commitment.status) !== "superseded") committed.set(text(commitment.list_id), commitment);
  const finalized = new Map<string, JsonObject>();
  for (const completion of completions) if (text(completion.state) === "finalized") finalized.set(text(completion.list_id), completion);
  return lists.filter((entry) => text(entry.resource_type).toLowerCase() === "labor" && text(entry.status) !== "archived").map((entry) => {
    const ref = object(object(entry.assignment).work_resource_ref);
    const commitment = committed.get(text(entry.id));
    const completion = finalized.get(text(entry.id));
    const assignee = object(commitment?.assignee);
    const items = list(entry.current_items).map(object);
    const projected = items.reduce((sum, item) => sum + dollarsToCents(item.projected_total), 0);
    const paid = items.reduce((sum, item) => sum + dollarsToCents(item.paid_total), 0);
    const status = completion ? "finalized" : commitment && text(commitment.status) === "committed" ? "committed" : text(entry.status) || "open";
    return {
      record_id: text(entry.id), project_id: text(entry.project_id), branch_id: text(entry.branch_id), label: text(entry.title), status,
      ...subject(directory, ref.kind || assignee.type, ref.id || assignee.id, ref.name || assignee.name),
      amount_cents: commitment && cents(commitment.total_cents) ? cents(commitment.total_cents) : projected, quantity: items.length,
      occurred_at: text(entry.created_at), second_at: text(commitment?.committed_at), ended_at: text(completion?.finalized_at),
      attrs: { paid_cents: paid, delivery_status: text(entry.delivery_status || object(commitment?.delivery).status), scheduled_at: text(object(entry.schedule).start_at) }
    };
  });
}

function materialRecords(lists: JsonObject[], orders: JsonObject[], directory: Directory): StatsRecord[] {
  const priceCents = (value: unknown) => { const price = object(value); return cents(price.amount_cents ?? price.cents ?? (Number(price.amount) * 100)); };
  const listRows = lists.filter((entry) => text(entry.status) !== "archived" && !["labor", "equipment"].includes(text(entry.resource_type).toLowerCase())).map((entry) => {
    const items = list(entry.current_items).map(object);
    return {
      record_id: `list:${text(entry.id)}`, project_id: text(entry.project_id), branch_id: text(entry.branch_id), type: "list", label: text(entry.title), status: text(entry.status),
      amount_cents: items.reduce((sum, item) => sum + dollarsToCents(item.projected_total), 0), occurred_at: text(entry.created_at),
      attrs: { paid_cents: items.reduce((sum, item) => sum + dollarsToCents(item.paid_total), 0) }
    };
  });
  const orderRows = orders.map((order) => {
    const vendor = object(order.vendor);
    const vendorName = text(vendor.name || order.vendor_name || (typeof order.vendor === "string" ? order.vendor : ""));
    const paid = Math.max(priceCents(order.paid_price), dollarsToCents(object(order.totals).paid_total));
    return {
      record_id: `order:${text(order.id)}`, project_id: text(order.project_id), branch_id: text(order.branch_id), type: "order", label: text(order.title || vendorName), status: text(order.status),
      ...(vendorName || vendor.id ? subject(directory, "company", text(vendor.id) || vendorName, vendorName) : {}),
      amount_cents: Math.max(paid, priceCents(order.quoted_price), priceCents(order.projected_price)), occurred_at: text(order.ordered_at || order.created_at),
      attrs: { paid_cents: paid }
    };
  });
  return [...listRows, ...orderRows];
}

// ── People's time, pay, calls, messages, media, contacts, reviews, checklists ──

async function timeRecords(orgId: string, directory: Directory): Promise<StatsRecord[]> {
  const rows = (await getWorkforceDatabase().prepare("SELECT id, user_id, status, clocked_in_at, clocked_out_at, break_seconds, metadata_json FROM crew_time_shifts WHERE organization_id = ?").all(orgId)).map(object);
  return rows.map((shift) => {
    const worked = minutesBetween(shift.clocked_in_at, shift.clocked_out_at);
    const breaks = Math.max(0, Number(shift.break_seconds) || 0) / 60;
    const metadata = parse(shift.metadata_json);
    return {
      record_id: text(shift.id), project_id: text(metadata.project_id), branch_id: text(metadata.branch_id), status: text(shift.status),
      ...subject(directory, "user", shift.user_id), occurred_at: text(shift.clocked_in_at), ended_at: text(shift.clocked_out_at),
      duration_minutes: worked === null ? null : Math.max(0, worked - breaks), attrs: { break_hours: breaks / 60 }
    };
  });
}

async function payrollRecords(orgId: string, directory: Directory): Promise<StatsRecord[]> {
  const rows = (await getPayrollDatabase().prepare(`SELECT id, payee_type, payee_id, payee_name, worker_type, kind, subgroup, state, amount_cents, project_id, worked_at, completed_at, eligible_at
    FROM payroll_ledger_entries WHERE organization_id = ? AND voided_at IS NULL`).all(orgId)).map(object);
  return rows.map((entry) => ({
    record_id: text(entry.id), project_id: text(entry.project_id), type: text(entry.kind), status: text(entry.state),
    ...subject(directory, entry.payee_type, entry.payee_id, entry.payee_name), amount_cents: cents(entry.amount_cents),
    occurred_at: text(entry.worked_at || entry.completed_at || entry.eligible_at), attrs: { subgroup: text(entry.subgroup), worker_type: text(entry.worker_type) }
  }));
}

async function callRecords(orgId: string, directory: Directory): Promise<StatsRecord[]> {
  const rows = (await getCommunicationsDatabase().prepare(`SELECT id, branch_id, project_id, contact_id, owner_user_id, mode, direction, state, customer_name, created_at, connected_at, ended_at
    FROM customer_calls WHERE organization_id = ? AND mode <> 'diagnostic'`).all(orgId)).map(object);
  return rows.map((call) => ({
    record_id: text(call.id), project_id: text(call.project_id), branch_id: text(call.branch_id), type: text(call.direction), status: text(call.state),
    user_id: text(call.owner_user_id), ...contact(directory, call.contact_id, call.customer_name),
    occurred_at: text(call.created_at), ended_at: text(call.ended_at), second_at: text(call.connected_at),
    duration_minutes: text(call.connected_at) ? minutesBetween(call.connected_at, call.ended_at) : 0,
    attrs: { answered: text(call.connected_at) ? 1 : 0, mode: text(call.mode) }
  }));
}

async function messageRecords(orgId: string, directory: Directory): Promise<StatsRecord[]> {
  const rows = (await getCommunicationsDatabase().prepare(`SELECT id, branch_id, direction, channel, purpose, status, project_id, contact_id, created_by_user_id, sent_at, created_at
    FROM communication_messages WHERE organization_id = ?`).all(orgId)).map(object);
  return rows.map((message) => ({
    record_id: text(message.id), project_id: text(message.project_id), branch_id: text(message.branch_id), type: text(message.channel), status: text(message.status),
    user_id: text(message.created_by_user_id), ...contact(directory, message.contact_id), occurred_at: text(message.sent_at || message.created_at),
    attrs: { direction: text(message.direction), purpose: text(message.purpose) }
  }));
}

async function mediaRecords(orgId: string): Promise<StatsRecord[]> {
  return (await listMedia(orgId)).map(object).filter((media) => !text(media.deleted_at)).map((media) => {
    const metadata = object(media.metadata);
    const owner = object(media.owner);
    return {
      record_id: text(media.id), project_id: text(metadata.project_id || (text(owner.type) === "project" ? owner.id : "")), branch_id: text(media.branch_id),
      type: text(media.kind) || text(media.content_type).split("/")[0] || "", user_id: text(media.uploaded_by_user_id || media.created_by_user_id || metadata.uploaded_by_user_id),
      quantity: Number(media.size_bytes) > 0 ? Number(media.size_bytes) / 1_048_576 : null, occurred_at: text(media.created_at),
      attrs: { content_type: text(media.content_type) }
    };
  });
}

async function contactRecords(orgId: string): Promise<StatsRecord[]> {
  const db = contactStore();
  const links = new Map<string, number>();
  for (const row of await db.prepare("SELECT contact_id, COUNT(*) AS count FROM contact_links WHERE organization_id = ? GROUP BY contact_id").all(orgId)) {
    links.set(text(object(row).contact_id), Number(object(row).count) || 0);
  }
  return (await db.prepare("SELECT id, kind, name, tags_json, created_at FROM contacts WHERE organization_id = ? AND merged_into = ''").all(orgId)).map(object).map((row) => ({
    record_id: text(row.id), type: text(row.kind), label: text(row.name), contact_id: text(row.id), contact_label: text(row.name),
    quantity: links.get(text(row.id)) || 0, occurred_at: text(row.created_at), attrs: { tag: text(parseList(row.tags_json)[0]) }
  }));
}

function reviewRecords(requests: JsonObject[]): StatsRecord[] {
  return requests.map((request) => ({
    record_id: text(request.id), project_id: text(request.project_id), branch_id: text(request.branch_id), status: text(request.status),
    quantity: Number.isFinite(Number(request.rating)) && request.rating !== null && request.rating !== "" ? Number(request.rating) : null,
    occurred_at: text(request.created_at), ended_at: text(request.rated_at), attrs: { source: text(request.source), rating_scale: Number(request.rating_scale) || 5 }
  }));
}

async function checklistRecords(orgId: string): Promise<StatsRecord[]> {
  const db = getWorkforceDatabase();
  const kinds = new Map<string, string>();
  for (const row of await db.prepare("SELECT id, kind FROM crew_checklists WHERE organization_id = ?").all(orgId)) kinds.set(text(object(row).id), text(object(row).kind));
  return (await db.prepare("SELECT id, project_id, checklist_id, title, status, completed_by_user_id, completed_at, created_at FROM crew_checklist_items WHERE organization_id = ? AND deleted_at IS NULL").all(orgId)).map(object).map((item) => ({
    record_id: text(item.id), project_id: text(item.project_id), type: kinds.get(text(item.checklist_id)) || "", label: text(item.title), status: text(item.status),
    user_id: text(item.completed_by_user_id), occurred_at: text(item.created_at), ended_at: text(item.completed_at)
  }));
}

async function spendRecords(orgId: string): Promise<StatsRecord[]> {
  const catalog = withPaths((await readSourceCatalog(orgId).catch(() => ({ sources: [] }))).sources as never);
  const sources = new Map(catalog.map((source) => [text(source.id), source]));
  return (await crmViewStore().prepare("SELECT id, source_id, period_start, period_end, amount_cents, note FROM crm_source_spend WHERE organization_id = ?").all(orgId)).map(object).map((row) => {
    const source = sources.get(text(row.source_id));
    return {
      record_id: text(row.id), subject_kind: "source", subject_id: text(row.source_id), subject_label: text(source?.path_label || source?.label || row.source_id),
      label: text(row.note), amount_cents: cents(row.amount_cents), occurred_at: text(row.period_start), ended_at: text(row.period_end),
      attrs: { channel: text(source?.channel) }
    };
  });
}

// ── Refresh ────────────────────────────────────────────────────────────────

const docs = (orgId: string, collection: string) => listDocuments(orgId, collection).then((rows) => rows.map(view)).catch(() => [] as JsonObject[]);

export type RecordRefresh = { kinds: Record<string, { rows: number; changed: boolean; error?: string }>; changed: number; projectIds: string[] };

/** Rebuilds every record kind of an organization; a kind is written only when its rows changed. */
export async function refreshOrganizationRecords(orgId: string, options: { assertLease?: () => Promise<void>; now?: Date } = {}): Promise<RecordRefresh> {
  const now = options.now ?? new Date();
  const directory = await loadDirectory(orgId);
  const projects = await loadProjects(orgId);
  const result: RecordRefresh = { kinds: {}, changed: 0, projectIds: projects.map((project) => project.id) };
  const state = await readRecordState(orgId);
  let events: Awaited<ReturnType<typeof scheduleEvents>> = [];
  let work: Awaited<ReturnType<typeof loadWorkNodes>> = { nodes: [], plans: new Map() };
  let labor: StatsRecord[] = [];
  const loaders: Record<string, () => Promise<StatsRecord[]>> = {
    schedule: async () => scheduleRecords(events = await scheduleEvents(orgId, projects), directory),
    stage: async () => stageRecords((work = await loadWorkNodes(orgId)).nodes, work.plans),
    task: async () => taskRecords(work.nodes, work.plans, directory),
    labor: async () => (labor = laborRecords(await docs(orgId, "material_lists"), await docs(orgId, "labor_commitments"), await docs(orgId, "labor_completions"), directory)),
    assignment: async () => assignmentRecords(events, work.nodes.filter((node) => Number(node.actionable) === 1 || Number(node.show_in_todo_list) === 1), labor, directory),
    payment: async () => paymentRecords(await docs(orgId, PAYMENT_TRANSACTION_COLLECTION), directory),
    invoice: async () => invoiceRecords(await docs(orgId, PAYMENT_OBLIGATION_COLLECTION), directory, now),
    expense: () => expenseRecords(orgId, directory, now),
    document: async () => documentRecords(await docs(orgId, "documents"), await docs(orgId, "proposals")),
    material: async () => materialRecords(await docs(orgId, "material_lists"), await docs(orgId, "material_orders"), directory),
    time_entry: () => timeRecords(orgId, directory),
    payroll: () => payrollRecords(orgId, directory),
    call: () => callRecords(orgId, directory),
    message: () => messageRecords(orgId, directory),
    media: () => mediaRecords(orgId),
    contact: () => contactRecords(orgId),
    review: async () => reviewRecords(await docs(orgId, "feedback_requests")),
    checklist_item: () => checklistRecords(orgId),
    spend: () => spendRecords(orgId)
  };
  // Order matters: assignments are built from the schedule, to-dos and labor read just before them.
  const order = ["schedule", "stage", "task", "labor", "assignment", ...RECORD_KINDS.map((kind) => kind.kind).filter((kind) => !["schedule", "stage", "task", "labor", "assignment"].includes(kind))];
  for (const kind of order) {
    const load = loaders[kind];
    if (!load) continue;
    await options.assertLease?.();
    try {
      const records = await load();
      const digest = createHash("sha256").update(JSON.stringify(records)).digest("base64url");
      const previous = state.get(kind);
      if (previous && text(previous.digest) === digest && !text(previous.error)) {
        result.kinds[kind] = { rows: records.length, changed: false };
        continue;
      }
      await options.assertLease?.();
      await replaceRecords(orgId, kind, records, digest);
      result.kinds[kind] = { rows: records.length, changed: true };
      result.changed += 1;
    } catch (error) {
      const message = text((error as Error)?.message || error).slice(0, 300);
      result.kinds[kind] = { rows: 0, changed: false, error: message };
      await writeRecordState(orgId, kind, { error: message }).catch(() => null);
    }
  }
  return result;
}

/** Cities, states and postal codes from a project's address: structured fields first, then a "street, city, ST 12345" line. */
export function addressParts(data: JsonObject) {
  const structured = object(data.address_components || data.location || data.property);
  let city = text(data.city || structured.city || structured.locality);
  let state = text(data.state || structured.state || structured.region || structured.administrative_area);
  let postal = text(data.postal_code || data.zip || structured.postal_code || structured.zip);
  const line = typeof data.address === "string" ? data.address : text(object(data.address).formatted || object(data.address).line);
  if (line && (!city || !state || !postal)) {
    const parts = line.split(",").map((part) => part.trim()).filter(Boolean);
    const index = parts.findIndex((part) => /^[A-Za-z]{2}(\s+[A-Za-z0-9][A-Za-z0-9 -]{2,9})?$/.test(part) && /\d|^[A-Za-z]{2}$/.test(part));
    if (index > 0) {
      const [region = "", ...code] = (parts[index] as string).split(/\s+/);
      state ||= region.toUpperCase();
      postal ||= code.join(" ");
      city ||= parts[index - 1] as string;
    }
  }
  return { city, state, postal_code: postal };
}
