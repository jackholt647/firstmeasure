import { createHash, randomBytes } from "node:crypto";

import { badRequest, conflict, notFound } from "../platform/errors.js";
import { listDocuments, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { readWorkConfiguration } from "../work/config.js";
import { emitWorkEvent } from "../work/engine.js";
import { createFollowUpTodo, isFollowUpWorkNode, nextFollowUpPolicySchedule, resolveFollowUpOutcome } from "../work/followups.js";
import { listNodeRecords, readNodeRecord } from "../work/storage.js";
import path from "node:path";
import { env } from "../src/config/env.js";
import { ensureSqlColumn, openSqlStore, type SqlStore } from "../platform/sql_store.js";
let callListDb: SqlStore | undefined;
function database() {
  return callListDb ??= openSqlStore({ id: "crm-call-lists", schemaVersion: 2, filename: path.resolve(env.platformStorageRoot, "crm-call-lists.sqlite"),
    initialize: initializeCallListDatabase });
}
export function getCallListDatabase() { return database(); }
async function withCallListDb<T>(operation: (db: SqlStore) => T | Promise<T>, orgId: string) { return (await database().transaction(operation, orgId)); }

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function stringArray(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.map(cleanText).filter(Boolean))] : [];
}

function json(value: unknown) {
  return JSON.stringify(value ?? null);
}

function parseJson(value: unknown, fallback: unknown) {
  try { return JSON.parse(cleanText(value) || json(fallback)); } catch { return fallback; }
}

function nowIso() {
  return new Date().toISOString();
}

function dueTimestamp(value: unknown) {
  const dueAt = cleanText(value);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dueAt) ? new Date(`${dueAt}T00:00:00`) : new Date(dueAt);
  return date.getTime();
}

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dueCalendarKey(value: unknown) {
  const dueAt = cleanText(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueAt)) return dueAt;
  const date = new Date(dueAt);
  return Number.isNaN(date.getTime()) ? "" : localDateKey(date);
}

function sortFollowUpEntries(entries: JsonObject[], now = Date.now()) {
  return entries.sort((left, right) => {
    const leftTimed = /T\d{2}:\d{2}/.test(cleanText(left.due_at));
    const rightTimed = /T\d{2}:\d{2}/.test(cleanText(right.due_at));
    const leftDue = dueTimestamp(left.due_at);
    const rightDue = dueTimestamp(right.due_at);
    const leftRank = leftTimed ? (leftDue <= now ? 0 : 2) : 1;
    const rightRank = rightTimed ? (rightDue <= now ? 0 : 2) : 1;
    if (leftRank !== rightRank) return leftRank - rightRank;
    if (leftTimed && rightTimed && leftDue !== rightDue) return leftDue - rightDue;
    return Number(right.priority || 0) - Number(left.priority || 0);
  });
}

function stableId(prefix: string, value: string) {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 22)}`;
}

function listKey(value: unknown) {
  const key = cleanText(value).toLowerCase().replace(/[^a-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  if (!key) throw badRequest("call_list_key_required", "A call-list key is required.");
  return key;
}

/**
 * What a list is (docs/architecture/list-actions.md, "Lists"): `call` (every entry is a call, worked in the Calls tab
 * or the runner), `mixed` (the worklist: the person chooses per entry to call, text, email or skip) or `flow` (a named
 * flow is played once per entry). The older `kind` column stays the list's purpose label ("follow_up", "signature").
 */
export const LIST_KINDS = ["call", "mixed", "flow"] as const;
export type ListKind = typeof LIST_KINDS[number];
export const ENTRY_STATES = ["pending", "done", "skipped"] as const;
export type EntryState = typeof ENTRY_STATES[number];
/** How long an entry stays with the person who opened it before someone else may take it. */
export const ENTRY_CLAIM_MS = 15 * 60_000;

function listKind(value: unknown, fallback: ListKind = "call"): ListKind {
  const kind = cleanText(value).toLowerCase();
  if (!kind) return fallback;
  if (!(LIST_KINDS as readonly string[]).includes(kind)) throw badRequest("list_kind_invalid", `A list is one of: ${LIST_KINDS.join(", ")}.`);
  return kind as ListKind;
}

/** The stored status as the state a list shows: `completed` is done; `removed` entries are no longer on the list. */
function entryState(status: unknown): EntryState | "removed" {
  const value = cleanText(status);
  return value === "completed" ? "done" : value === "skipped" ? "skipped" : value === "removed" ? "removed" : "pending";
}

function rowObject(value: unknown): JsonObject {
  return value && typeof value === "object" ? { ...(value as JsonObject) } : {};
}

function normalizeList(rowValue: unknown) {
  const row = rowObject(rowValue);
  return {
    id: cleanText(row.id),
    organization_id: cleanText(row.organization_id),
    key: cleanText(row.list_key),
    title: cleanText(row.title),
    description: cleanText(row.description),
    kind: cleanText(row.kind),
    list_kind: listKind(row.list_kind),
    flow_id: cleanText(row.flow_id),
    owner_user_id: cleanText(row.owner_user_id),
    icon: cleanText(row.icon) || "fa-phone",
    tone: cleanText(row.tone) || "default",
    status: cleanText(row.status) || "active",
    sort_order: Number(row.sort_order || 0),
    assigned_user_ids: stringArray(parseJson(row.assigned_user_ids_json, [])),
    assigned_role_ids: stringArray(parseJson(row.assigned_role_ids_json, [])),
    metadata: asObject(parseJson(row.metadata_json, {})),
    // Per-list workflow configuration (dispositions, outcomes, retry-policy
    // overrides...) — the Calls tab renders each list's workflow from this.
    settings: asObject(asObject(parseJson(row.metadata_json, {})).settings),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at)
  };
}

function normalizeEntry(rowValue: unknown) {
  const row = rowObject(rowValue);
  return {
    id: cleanText(row.id),
    organization_id: cleanText(row.organization_id),
    call_list_id: cleanText(row.call_list_id),
    list_key: cleanText(row.list_key),
    source_key: cleanText(row.source_key),
    subject_type: cleanText(row.subject_type),
    subject_id: cleanText(row.subject_id),
    project_id: cleanText(row.project_id),
    contact_id: cleanText(row.contact_id),
    work_plan_id: cleanText(row.work_plan_id),
    work_node_id: cleanText(row.work_node_id),
    title: cleanText(row.title),
    status: cleanText(row.status),
    state: entryState(row.status),
    flow_run_id: cleanText(row.flow_run_id),
    claimed_by_user_id: cleanText(row.claimed_by_user_id),
    claim_expires_at: cleanText(row.claim_expires_at),
    worked_by_user_id: cleanText(row.worked_by_user_id),
    priority: Number(row.priority || 0),
    due_at: cleanText(row.due_at),
    payload: asObject(parseJson(row.payload_json, {})),
    metadata: asObject(parseJson(row.metadata_json, {})),
    result: asObject(parseJson(row.result_json, {})),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at),
    completed_at: cleanText(row.completed_at)
  };
}

export async function ensureCallListDatabase() { await database().prepare("SELECT 1").get(); }
async function initializeCallListDatabase(db: SqlStore) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS crm_call_lists (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      list_key TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      kind TEXT DEFAULT '',
      icon TEXT DEFAULT 'fa-phone',
      tone TEXT DEFAULT 'default',
      status TEXT DEFAULT 'active',
      sort_order INTEGER DEFAULT 0,
      assigned_user_ids_json TEXT DEFAULT '[]',
      assigned_role_ids_json TEXT DEFAULT '[]',
      metadata_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      created_by_email TEXT DEFAULT '',
      updated_by_email TEXT DEFAULT '',
      UNIQUE (organization_id, list_key)
    );
    CREATE TABLE IF NOT EXISTS crm_call_list_entries (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      call_list_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      subject_type TEXT DEFAULT 'project',
      subject_id TEXT DEFAULT '',
      project_id TEXT DEFAULT '',
      work_plan_id TEXT DEFAULT '',
      work_node_id TEXT DEFAULT '',
      title TEXT DEFAULT '',
      status TEXT DEFAULT 'pending',
      priority INTEGER DEFAULT 0,
      due_at TEXT DEFAULT '',
      payload_json TEXT DEFAULT '{}',
      metadata_json TEXT DEFAULT '{}',
      result_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT DEFAULT '',
      UNIQUE (organization_id, call_list_id, source_key)
    );
    CREATE INDEX IF NOT EXISTS idx_crm_call_lists_org ON crm_call_lists (organization_id, status, sort_order);
    CREATE INDEX IF NOT EXISTS idx_crm_call_entries_queue ON crm_call_list_entries (organization_id, call_list_id, status, priority, created_at);
    CREATE INDEX IF NOT EXISTS idx_crm_call_entries_node ON crm_call_list_entries (organization_id, work_node_id);
    CREATE TABLE IF NOT EXISTS crm_call_entry_sources (
      organization_id TEXT NOT NULL, entry_id TEXT NOT NULL, work_node_id TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY(organization_id,entry_id,work_node_id)
    );
  `);
  // Generic lists (schema 2): what a list is, the flow it plays, who made it; an entry's contact, flow run and claim.
  await ensureSqlColumn(db, "crm_call_lists", "list_kind", "TEXT DEFAULT 'call'");
  await ensureSqlColumn(db, "crm_call_lists", "flow_id", "TEXT DEFAULT ''");
  await ensureSqlColumn(db, "crm_call_lists", "owner_user_id", "TEXT DEFAULT ''");
  await ensureSqlColumn(db, "crm_call_list_entries", "contact_id", "TEXT DEFAULT ''");
  await ensureSqlColumn(db, "crm_call_list_entries", "flow_run_id", "TEXT DEFAULT ''");
  await ensureSqlColumn(db, "crm_call_list_entries", "claimed_by_user_id", "TEXT DEFAULT ''");
  await ensureSqlColumn(db, "crm_call_list_entries", "claim_expires_at", "TEXT DEFAULT ''");
  await ensureSqlColumn(db, "crm_call_list_entries", "worked_by_user_id", "TEXT DEFAULT ''");
}

export async function ensureCallList(orgIdValue: unknown, inputValue: JsonObject = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  if (!orgId) throw badRequest("organization_id_required", "An organization id is required.");
  const input = asObject(inputValue);
  if (input.settings !== undefined) {
    input.metadata = { ...asObject(input.metadata), settings: asObject(input.settings) };
  }
  const key = listKey(input.key || input.list_key || input.id);
  const now = nowIso();
  const actor = cleanText(input.actor_email).toLowerCase();
  const givenKind = Object.hasOwn(input, "list_kind") ? listKind(input.list_kind) : null;
  return (await withCallListDb(async (db) => {
    const current = (await db.prepare("SELECT * FROM crm_call_lists WHERE organization_id = ? AND list_key = ?").get(orgId, key));
    if (!current) {
      if ((givenKind || "call") === "flow" && !cleanText(input.flow_id)) throw badRequest("list_flow_required", "A list that plays a flow names the flow.");
      (await db.prepare(`INSERT INTO crm_call_lists (id, organization_id, list_key, title, description, kind, icon, tone, status, sort_order,
        assigned_user_ids_json, assigned_role_ids_json, metadata_json, created_at, updated_at, created_by_email, updated_by_email, list_kind, flow_id, owner_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          stableId("call_list", `${orgId}:${key}`), orgId, key, cleanText(input.title) || key.replace(/[._-]+/g, " "), cleanText(input.description),
          cleanText(input.kind), cleanText(input.icon) || "fa-phone", cleanText(input.tone) || "default", cleanText(input.status) || "active",
          Number(input.sort_order || 0), json(stringArray(input.assigned_user_ids)), json(stringArray(input.assigned_role_ids)), json(asObject(input.metadata)),
          now, now, actor, actor, givenKind || "call", cleanText(input.flow_id), cleanText(input.owner_user_id)
        ));
    } else if (input.create_only !== true) {
      const row = rowObject(current);
      // What a list is does not change once it has entries: its entries were worked that way.
      if (givenKind && givenKind !== listKind(row.list_kind)) throw conflict("list_kind_fixed", "This list already exists as another kind of list.");
      (await db.prepare(`UPDATE crm_call_lists SET flow_id=?, title=?, description=?, kind=?, icon=?, tone=?, status=?, sort_order=?, assigned_user_ids_json=?,
        assigned_role_ids_json=?, metadata_json=?, updated_at=?, updated_by_email=? WHERE id=?`).run(
          Object.hasOwn(input, "flow_id") && (cleanText(input.flow_id) || listKind(row.list_kind) !== "flow") ? cleanText(input.flow_id) : cleanText(row.flow_id),
          Object.hasOwn(input, "title") ? cleanText(input.title) : cleanText(row.title),
          Object.hasOwn(input, "description") ? cleanText(input.description) : cleanText(row.description),
          Object.hasOwn(input, "kind") ? cleanText(input.kind) : cleanText(row.kind),
          Object.hasOwn(input, "icon") ? cleanText(input.icon) : cleanText(row.icon),
          Object.hasOwn(input, "tone") ? cleanText(input.tone) : cleanText(row.tone),
          Object.hasOwn(input, "status") ? cleanText(input.status) : cleanText(row.status),
          Object.hasOwn(input, "sort_order") ? Number(input.sort_order || 0) : Number(row.sort_order || 0),
          Object.hasOwn(input, "assigned_user_ids") ? json(stringArray(input.assigned_user_ids)) : cleanText(row.assigned_user_ids_json),
          Object.hasOwn(input, "assigned_role_ids") ? json(stringArray(input.assigned_role_ids)) : cleanText(row.assigned_role_ids_json),
          Object.hasOwn(input, "metadata") ? json({ ...asObject(parseJson(row.metadata_json, {})), ...asObject(input.metadata) }) : cleanText(row.metadata_json),
          now, actor, cleanText(row.id)
        ));
    }
    return normalizeList((await db.prepare("SELECT * FROM crm_call_lists WHERE organization_id = ? AND list_key = ?").get(orgId, key)));
  }, orgId));
}

export async function readCallList(orgId:string,key:string){
  await ensureCallListDatabase();
  return withCallListDb(async db=>{const row=await db.prepare('SELECT * FROM crm_call_lists WHERE organization_id=? AND list_key=?').get(orgId,listKey(key));return row?normalizeList(row):null;}, orgId);
}

const ENTRY_SELECT = "SELECT e.*, l.list_key FROM crm_call_list_entries e JOIN crm_call_lists l ON l.id=e.call_list_id";

/** What an entry points at: a project (with its contact when one is named) or a contact alone. */
function entrySubject(input: JsonObject, row: JsonObject = {}) {
  const type = cleanText(input.subject_type || row.subject_type) || (cleanText(input.project_id || row.project_id) || !cleanText(input.contact_id) ? "project" : "contact");
  const contactId = cleanText(input.contact_id || row.contact_id || (type === "contact" ? input.subject_id || row.subject_id : ""));
  const projectId = cleanText(input.project_id || row.project_id || (type === "contact" ? "" : input.subject_id || row.subject_id));
  return { type, contactId, projectId, subjectId: cleanText(input.subject_id || row.subject_id) || (type === "contact" ? contactId : projectId) };
}

function entrySourceKey(input: JsonObject) {
  const subject = entrySubject(input);
  return cleanText(input.source_key || input.work_node_id || (subject.subjectId ? `${subject.type}:${subject.subjectId}` : ""));
}

/** One entry, inside the caller's transaction: created, or put back to pending unless `reopen: false`. */
async function upsertEntryIn(db: SqlStore, orgId: string, list: ReturnType<typeof normalizeList>, input: JsonObject, now: string) {
  const sourceKey = entrySourceKey(input);
  if (!sourceKey) throw badRequest("call_list_source_required", "A stable source_key, work_node_id, or subject id is required.");
  const entryId = stableId("call_entry", `${orgId}:${list.id}:${sourceKey}`);
  if (cleanText(input.work_node_id)) (await db.prepare("INSERT INTO crm_call_entry_sources(organization_id,entry_id,work_node_id,created_at) VALUES(?,?,?,?) ON CONFLICT(organization_id,entry_id,work_node_id) DO NOTHING")
    .run(orgId,entryId,cleanText(input.work_node_id),now));
  const read = async () => normalizeEntry((await db.prepare(`${ENTRY_SELECT} WHERE e.organization_id=? AND e.call_list_id=? AND e.source_key=?`).get(orgId, list.id, sourceKey)));
  const current = (await db.prepare("SELECT * FROM crm_call_list_entries WHERE organization_id = ? AND call_list_id = ? AND source_key = ?")
    .get(orgId, list.id, sourceKey));
  if (!current) {
    const subject = entrySubject(input);
    (await db.prepare(`INSERT INTO crm_call_list_entries (id, organization_id, call_list_id, source_key, subject_type, subject_id, project_id, contact_id,
      work_plan_id, work_node_id, title, status, priority, due_at, payload_json, metadata_json, result_json, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, '{}', ?, ?, '')`).run(
        entryId, orgId, list.id, sourceKey, subject.type, subject.subjectId, subject.projectId, subject.contactId, cleanText(input.work_plan_id),
        cleanText(input.work_node_id), cleanText(input.title), Number(input.priority || 0), cleanText(input.due_at), json(asObject(input.payload)),
        json(asObject(input.metadata)), now, now
      ));
    return { entry: await read(), created: true };
  }
  const row = rowObject(current);
  if (input.reopen === false && cleanText(row.status) !== "pending") return { entry: await read(), created: false };
  const subject = entrySubject(input, row);
  // Back to pending is a fresh turn: the last result, flow run and claim are cleared with it.
  const reopened = cleanText(row.status) !== "pending";
  (await db.prepare(`UPDATE crm_call_list_entries SET subject_type=?, subject_id=?, project_id=?, contact_id=?, work_plan_id=?, work_node_id=?, title=?,
    status='pending', priority=?, due_at=?, payload_json=?, metadata_json=?, result_json='{}', updated_at=?, completed_at='', flow_run_id=?, claimed_by_user_id=?, claim_expires_at=? WHERE id=?`).run(
      subject.type, subject.subjectId, subject.projectId, subject.contactId, cleanText(input.work_plan_id || row.work_plan_id),
      cleanText(input.work_node_id || row.work_node_id), cleanText(input.title || row.title),
      Object.hasOwn(input, "priority") ? Number(input.priority || 0) : Number(row.priority || 0), cleanText(input.due_at || row.due_at),
      json({ ...asObject(parseJson(row.payload_json, {})), ...asObject(input.payload) }),
      json({ ...asObject(parseJson(row.metadata_json, {})), ...asObject(input.metadata) }), now,
      reopened ? "" : cleanText(row.flow_run_id), reopened ? "" : cleanText(row.claimed_by_user_id), reopened ? "" : cleanText(row.claim_expires_at), cleanText(row.id)
    ));
  return { entry: await read(), created: false };
}

export async function upsertCallListEntry(orgIdValue: unknown, listKeyValue: unknown, inputValue: JsonObject = {}) {
  const orgId = cleanText(orgIdValue);
  const input = asObject(inputValue);
  if (!entrySourceKey(input)) throw badRequest("call_list_source_required", "A stable source_key, work_node_id, or subject id is required.");
  const list = await ensureCallList(orgId, { ...asObject(input.list), key: listKeyValue });
  return (await withCallListDb(async (db) => (await upsertEntryIn(db, orgId, list, input, nowIso())).entry, orgId));
}

/**
 * Many subjects onto one list in one transaction (a stage, a view, checked rows, what the assistant chose). The list is
 * created when it does not exist. A subject already on the list keeps its one entry: pending stays as it is, and a
 * worked one is put back to pending unless `reopen` is false.
 */
export async function addListEntries(orgIdValue: unknown, listKeyValue: unknown, inputValue: JsonObject = {}) {
  const orgId = cleanText(orgIdValue);
  const input = asObject(inputValue);
  const subjects = (Array.isArray(input.subjects) ? input.subjects : []).map(asObject).filter(subject => entrySourceKey(subject));
  const list = await ensureCallList(orgId, { create_only: true, ...asObject(input.list), key: listKeyValue });
  const shared = { ...(input.reopen === false ? { reopen: false } : {}), ...(cleanText(input.title) ? { title: cleanText(input.title) } : {}) };
  return (await withCallListDb(async (db) => {
    const now = nowIso();
    let added = 0, existing = 0;
    const entries: ReturnType<typeof normalizeEntry>[] = [];
    for (const subject of subjects) {
      const result = await upsertEntryIn(db, orgId, list, { ...shared, ...subject, metadata: { ...asObject(input.metadata), ...asObject(subject.metadata) } }, now);
      if (result.created) added++; else existing++;
      entries.push(result.entry);
    }
    return { ok: true, success: true, list, added, existing, entries };
  }, orgId));
}

export async function removeCallListEntry(orgIdValue: unknown, inputValue: JsonObject = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const input = asObject(inputValue);
  const now = nowIso();
  const conditions: string[] = ["organization_id = ?", "status = 'pending'"];
  const params: string[] = [orgId];
  for (const [column, value] of [["id", input.entry_id], ["work_node_id", input.work_node_id], ["source_key", input.source_key], ["project_id", input.project_id], ["contact_id", input.contact_id]] as const) {
    if (!cleanText(value)) continue;
    conditions.push(`${column} = ?`);
    params.push(cleanText(value));
  }
  if (conditions.length === 2) throw badRequest("call_list_entry_reference_required", "An entry_id, work_node_id, source_key, project_id or contact_id is required.");
  if (cleanText(input.list_key)) {
    conditions.push("call_list_id IN (SELECT id FROM crm_call_lists WHERE organization_id = ? AND list_key = ?)");
    params.push(orgId, cleanText(input.list_key));
  }
  return (await withCallListDb(async (db) => {
    const result = (await db.prepare(`UPDATE crm_call_list_entries SET status='removed', updated_at=?, completed_at=? WHERE ${conditions.join(" AND ")}`)
      .run(now, now, ...params));
    return { ok: true, success: true, removed: Number(result.changes || 0) };
  }, orgId));
}

/** Who a list is for: its maker always, then its departments, people and roles; unassigned means everyone. */
export function listVisibleTo(list: ReturnType<typeof normalizeList>, viewer: JsonObject) {
  if (viewer.include_all === true) return true;
  if (list.owner_user_id && stringArray(viewer.user_ids || [viewer.user_id]).includes(list.owner_user_id)) return true;
  const departments=stringArray(asObject(list.metadata).department_ids);
  if(departments.length)return departments.some(id=>stringArray(viewer.department_ids).includes(id));
  const users = new Set(stringArray(viewer.user_ids || [viewer.user_id]));
  const roles = new Set(stringArray(viewer.role_ids));
  if (!list.assigned_user_ids.length && !list.assigned_role_ids.length) return true;
  return list.assigned_user_ids.some((id) => users.has(id)) || list.assigned_role_ids.some((id) => roles.has(id));
}

function contactForProject(project: JsonObject) {
  const contacts = Array.isArray(project.contacts) ? project.contacts.map(asObject) : [];
  const contact = contacts.find((item) => item.primary === true && cleanText(item.phone || item.mobile || item.phone_number)) || contacts.find((item) => cleanText(item.phone || item.mobile || item.phone_number)) || contacts[0] || {};
  return {
    name: cleanText(contact.name || contact.full_name || project.customer_name || project.customer || project.title) || "Contact",
    phone: cleanText(contact.phone || contact.mobile || contact.phone_number || project.customer_phone || project.phone),
    address: cleanText(project.address || project.property_address),
    city: cleanText(project.city), state: cleanText(project.state), postal_code: cleanText(project.postal_code)
  };
}

// No blessed lists: every call list is data, created by automations
// (crm.callLists.add.v1 bindings and org rules), the follow-up projection
// below, or the call-list settings API.
async function syncProjectBackedLists(orgId: string) {
  const projects = await listDocuments(orgId, "projects");
  const projectsById = new Map(projects.map(document => [document.id, document]));
  const desired = new Set<string>();
  const now = Date.now();
  const todayKey = localDateKey(new Date(now));
  // New-lead calls are published by the pipeline scope's `contact_lead` node
  // through `crm.callLists.add.v1` bindings — no stage inference here.
  for (const document of projects) {
    const project: JsonObject = { id: document.id, ...asObject(document.data) };
    if (!contactForProject(project).phone) continue;
    const legacyFollowupAt = cleanText(project.call_followup_at || project.followup_at || project.next_followup_at);
    if (legacyFollowupAt && Number.isFinite(Date.parse(legacyFollowupAt))) {
      await createFollowUpTodo(orgId, {
        branch_id: cleanText(project.branch_id || "default") || "default",
        project_id: document.id,
        source_key: `follow_up:legacy_project:${document.id}:${legacyFollowupAt}`,
        due_at: legacyFollowupAt,
        origin: "legacy_project_field",
        metadata: { legacy_follow_up_at: legacyFollowupAt }
      });
      await upsertDocument(orgId, "projects", {
        id: document.id,
        expected_revision: document.revision,
        data: { ...project, call_followup_at: null, followup_at: null, next_followup_at: null, updated_at: nowIso() },
        metadata: document.metadata
      });
    }
  }
  const followUps = (await listNodeRecords(orgId, { actionable: true, open_only: true })).filter(isFollowUpWorkNode)
    .filter(node => ["ready","active"].includes(cleanText(node.status)) && cleanText(asObject(asObject(node.metadata).follow_up).channel || "call") === "call");
  for (const node of followUps) {
    const followUp = asObject(asObject(node.metadata).follow_up);
    const dueAt = cleanText(node.due_at);
    const dueAtTimestamp = dueTimestamp(dueAt);
    let nodeToday = todayKey;
    if (cleanText(followUp.timezone)) {
      try { nodeToday = new Intl.DateTimeFormat("en-CA", { timeZone:cleanText(followUp.timezone),year:"numeric",month:"2-digit",day:"2-digit" }).format(new Date(now)); } catch { /* legacy invalid zones retain branch/server behavior */ }
    }
    if (!dueAt || !Number.isFinite(dueAtTimestamp) || dueCalendarKey(dueAt) > nodeToday) continue;
    const projectId = cleanText(node.project_id);
    const projectDocument = projectsById.get(projectId);
    const project = projectDocument ? { id: projectDocument.id, ...asObject(projectDocument.data) } : {};
    if (!contactForProject(project).phone && !cleanText(followUp.phone)) continue;
    const sourceKey = `work_follow_up:${cleanText(node.id)}`;
    desired.add(sourceKey);
    await upsertCallListEntry(orgId, "follow_ups", {
      list: {
        key: "follow_ups", title: "Follow-ups", description: "Due call follow-ups.", kind: "follow_up",
        icon: "fa-clock", tone: "followup", sort_order: 20, create_only: true,
        metadata: { managed_by: "follow_up_projection" }
      },
      source_key: sourceKey,
      project_id: projectId,
      work_plan_id: node.plan_id,
      work_node_id: node.id,
      title: cleanText(node.title || "Follow-up call"),
      due_at: dueAt,
      priority: Number(node.priority || 0),
      payload: { phone:cleanText(followUp.phone),contact_id:cleanText(followUp.contact_id),name:cleanText(followUp.contact_name || node.title) },
      metadata: { work_follow_up_projection: true, follow_up: asObject(asObject(node.metadata).follow_up) }
    });
  }
  (await withCallListDb(async (db) => {
    const legacyPending = (await db.prepare(`SELECT e.id, e.source_key FROM crm_call_list_entries e
      JOIN crm_call_lists l ON l.id=e.call_list_id WHERE e.organization_id=? AND e.status='pending'
      AND l.list_key IN ('new_leads','follow_ups') AND (e.source_key LIKE 'project_stage:new_lead:%' OR e.source_key LIKE 'project_followup:%' OR e.source_key LIKE 'work_follow_up:%')`).all(orgId)) as unknown[];
    const nowValue = nowIso();
    for (const value of legacyPending) {
      const row = rowObject(value);
      if (!desired.has(cleanText(row.source_key))) (await db.prepare("UPDATE crm_call_list_entries SET status='removed', updated_at=?, completed_at=? WHERE id=?").run(nowValue, nowValue, cleanText(row.id)));
    }
  }, orgId));
  return projects;
}

export async function callListQueue(orgIdValue: unknown, viewerValue: JsonObject = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const viewer = asObject(viewerValue);
  const projectDocuments = await syncProjectBackedLists(orgId);
  const raw = (await withCallListDb(async (db) => {
    const lists = ((await db.prepare("SELECT * FROM crm_call_lists WHERE organization_id=? AND status='active' ORDER BY sort_order ASC, created_at ASC").all(orgId)) as unknown[])
      // The Calls tab works call lists; worklists and flow lists are worked in the list runner.
      .map(normalizeList).filter((list) => list.list_kind === "call" && listVisibleTo(list, viewer));
    return (await Promise.all(lists.map(async (list) => ({
      ...list,
      entries: ((await db.prepare("SELECT e.*, ? AS list_key FROM crm_call_list_entries e WHERE e.organization_id=? AND e.call_list_id=? AND e.status='pending' ORDER BY priority DESC, COALESCE(NULLIF(due_at,''), created_at) ASC").all(list.key, orgId, list.id)) as unknown[]).map(normalizeEntry)
    }))));
  }, orgId));
  // Reuse the projection's snapshot instead of reading every queued project again.
  const projects = new Map<string, JsonObject>(projectDocuments.map(document => [document.id, { id:document.id, ...asObject(document.data) }]));
  const branchId = cleanText(viewer.branch_id || viewer.branchId || "default") || "default";
  const configuration = await readWorkConfiguration(orgId, branchId);
  return {
    ok: true, success: true,
    follow_up_configuration: configuration.follow_ups,
    columns: (await Promise.all(raw.map(async (list) => {
      const tasks = (await Promise.all(list.entries.map(async (entry) => {
        const project = projects.get(entry.project_id) || {};
        const contact=contactForProject(project);
        const sourceIds=(await withCallListDb(async db=>(await db.prepare("SELECT work_node_id FROM crm_call_entry_sources WHERE organization_id=? AND entry_id=?").all(orgId,entry.id)), orgId)) as unknown[];
        return { ...entry, ...contact,phone:cleanText(asObject(entry.payload).phone)||contact.phone,name:cleanText(asObject(entry.payload).name)||contact.name,
          work_node_ids:[...new Set([...sourceIds.map(row=>cleanText(rowObject(row).work_node_id)),entry.work_node_id].filter(Boolean))],project, meta: cleanText(entry.title || list.title) };
      })));
      return { ...list, tasks: list.kind === "follow_up" ? sortFollowUpEntries(tasks) : tasks };
    })))
  };
}

export async function recordCallListDisposition(orgIdValue: unknown, entryIdValue: unknown, inputValue: JsonObject = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const entryId = cleanText(entryIdValue);
  const input = asObject(inputValue);
  const disposition = cleanText(input.disposition).toLowerCase();
  if (!["answered", "voicemail", "no_answer", "skipped"].includes(disposition)) throw badRequest("invalid_disposition", "A valid call disposition is required.");
  const entry = (await withCallListDb(async (db) => normalizeEntry((await db.prepare("SELECT e.*, l.list_key FROM crm_call_list_entries e JOIN crm_call_lists l ON l.id=e.call_list_id WHERE e.organization_id=? AND e.id=?").get(orgId, entryId))), orgId));
  if (!entry.id) throw notFound("call_list_entry_not_found", "The call-list entry was not found.");
  // Skipping is navigation within a work session, never an attempt or a Work completion.
  if (disposition === "skipped") return { ok:true,success:true,skipped:true,entry,note:null,follow_up_result:null };
  const linkedNode = entry.work_node_id ? (await readNodeRecord(orgId, entry.work_node_id)) : null;
  const branchId = cleanText(input.branch_id || linkedNode?.branch_id || "default") || "default";
  const configuration = await readWorkConfiguration(orgId, branchId);
  const requestedOutcome = cleanText(input.outcome_id || input.outcome);
  let normalizedOutcome = requestedOutcome === "appointment_booked" ? "scheduled"
    : requestedOutcome === "not_interested" ? "lost"
      : requestedOutcome;
  const policyTrigger = ["voicemail", "no_answer"].includes(disposition) ? disposition
    : normalizedOutcome === "follow_up" ? "manual_follow_up" : "";
  const policySchedule = policyTrigger ? nextFollowUpPolicySchedule(configuration.follow_ups, linkedNode, policyTrigger) : null;
  if (!normalizedOutcome && policySchedule && ["voicemail", "no_answer"].includes(disposition)) normalizedOutcome = "follow_up";
  if (linkedNode && isFollowUpWorkNode(linkedNode) && !normalizedOutcome) {
    throw badRequest("follow_up_outcome_required", "Choose whether to follow up again, schedule the appointment, or mark the lead lost.");
  }
  const completedAt = cleanText(input.completed_at) || nowIso();
  const noteText = cleanText(input.note_text || input.note);
  const noteId = noteText ? (cleanText(input.call_id) ? `note_${cleanText(input.call_id)}` : `note_${randomBytes(8).toString("hex")}`) : "";
  const event = {
    id: cleanText(input.call_id) || `call_${randomBytes(8).toString("hex")}`, created_at: completedAt, owner_email: cleanText(input.actor_email).toLowerCase(),
    disposition, outcome: cleanText(input.outcome), note_id: noteId,
    followup_at: cleanText(asObject(input.followup).due_at || input.followup_at || policySchedule?.due_at), call_list_key: entry.list_key, call_list_entry_id: entry.id
  };
  const callNote = noteText ? {
    id: noteId,
    text: noteText,
    created_at: completedAt,
    updated_at: completedAt,
    created_by: {
      id: cleanText(input.actor_user_id || input.actor_id),
      name: cleanText(input.actor_name) || cleanText(input.actor_email),
      email: cleanText(input.actor_email).toLowerCase()
    },
    tagged_people: [],
    mention_users: [],
    visibility: ["office", "crew", "sales"],
    type_tags: ["call_note"],
    metadata: { call: event }
  } : null;
  // Call notes are messages in the project's channel (the shared internal
  // messaging backend), tagged call_note — not project-document JSON.
  if (entry.project_id && callNote) {
    const document = await readDocument(orgId, "projects", entry.project_id).catch(() => null);
    if (document) {
      const project = asObject(document.data);
      const { ensureProjectChannelRecord } = await import("../channels/service.js");
      const { createMessageRecord } = await import("../channels/storage.js");
      const channel = (await ensureProjectChannelRecord(orgId, document.id, cleanText(project.title || project.name || project.project_title)));
      (await createMessageRecord({
        organization_id: orgId,
        channel_id: channel.id,
        author_id: cleanText(input.actor_user_id || input.actor_id) || cleanText(input.actor_email).toLowerCase() || "system",
        text: noteText,
        tags: ["call_note"],
        client_msg_id: `call_disposition:${noteId}`,
        metadata: { call: event }
      }));
    }
  }
  let followUpResult: JsonObject | null = null;
  if (linkedNode && isFollowUpWorkNode(linkedNode)) {
    followUpResult = await resolveFollowUpOutcome(orgId, entry.work_node_id, {
      outcome: normalizedOutcome,
      due_at: event.followup_at,
      use_policy: !!policySchedule,
      policy_trigger: policyTrigger,
      appointment_scheduled: input.appointment_scheduled === true,
      actor_user_id: input.actor_user_id,
      actor_email: input.actor_email
    });
  } else if (event.followup_at) {
    const created = await createFollowUpTodo(orgId, {
      branch_id: branchId,
      project_id: entry.project_id,
      due_at: event.followup_at,
      origin: "call_disposition",
      channel: "call",
      assigned_user_ids: cleanText(input.actor_user_id) ? [cleanText(input.actor_user_id)] : [],
      source_key: `follow_up:call_disposition:${entry.id}:${event.id}`,
      metadata: {
        originating_call_list_key: entry.list_key,
        originating_call_list_entry_id: entry.id,
        follow_up: policySchedule || {}
      }
    });
    followUpResult = { successor: created.node };
  } else if (entry.work_node_id) {
    const { transitionWorkNode } = await import("../work/service.js");
    await transitionWorkNode(orgId, entry.work_node_id, "completed", {
      reason: "call_list_disposition", actor_email: cleanText(input.actor_email), payload: { disposition, call_list_key: entry.list_key, call_list_entry_id: entry.id }
    });
  }
  (await withCallListDb(async (db) => (await db.prepare("UPDATE crm_call_list_entries SET status='completed', result_json=?, updated_at=?, completed_at=?, worked_by_user_id=?, claimed_by_user_id='', claim_expires_at='' WHERE organization_id=? AND id=?")
    .run(json(event), completedAt, completedAt, cleanText(input.actor_user_id || input.actor_id), orgId, entryId)), orgId));
  await emitWorkEvent({
    organization_id: orgId,
    branch_id: branchId,
    project_id: entry.project_id,
    type: "call.completed",
    idempotency_key: `call.completed:${event.id}`,
    payload: {
      call_id: event.id,
      disposition,
      outcome: normalizedOutcome,
      contact_name: cleanText(asObject(entry.payload).contact_name || asObject(entry.payload).name || entry.title),
      phone: cleanText(asObject(entry.payload).phone),
      call_list_key: entry.list_key
    },
    context: {
      actor_user_id: cleanText(input.actor_user_id || input.actor_id),
      actor_email: cleanText(input.actor_email),
      actor_name: cleanText(input.actor_name)
    }
  });
  return { ok: true, success: true, note: callNote, follow_up_result: followUpResult, entry: { ...entry, status: "completed", result: event, completed_at: completedAt } };
}

export async function listCallLists(orgIdValue: unknown) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  await syncProjectBackedLists(orgId);
  return (await withCallListDb(async (db) => ({
    ok: true, success: true,
    call_lists: ((await db.prepare(`SELECT l.*, (SELECT COUNT(*) FROM crm_call_list_entries e WHERE e.call_list_id=l.id AND e.status='pending') AS pending_count
      FROM crm_call_lists l WHERE l.organization_id=? AND COALESCE(l.list_kind,'call')='call' ORDER BY l.sort_order ASC, l.created_at ASC`).all(orgId)) as unknown[]).map((row) => ({ ...normalizeList(row), pending_count: Number(rowObject(row).pending_count || 0) }))
  }), orgId));
}

/** Which flow each list plays (a call list's call script, a flow list's flow), by list key: lists with none are left
 * out. A read only, for the automation inventory: it runs no projection. */
export async function listFlowsByKey(orgIdValue: unknown): Promise<Map<string, string>> {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const rows = (await withCallListDb(async db => (await db.prepare(`SELECT list_key, flow_id FROM crm_call_lists WHERE organization_id=? AND COALESCE(flow_id,'')<>''`).all(orgId)) as unknown[], orgId));
  return new Map(rows.map(rowObject).map(row => [cleanText(row.list_key), cleanText(row.flow_id)] as [string, string]).filter(([key, flow]) => key && flow));
}

// ---- Generic lists: reading, taking the next entry, and what happened to it ---------------------------------------
// docs/architecture/list-actions.md, "Lists". The Calls tab keeps its own queue and claims (comms/calls); these are for
// the list runner (public/libraries/list-actions/list-runner.js), which works any kind of list.

const COUNT_SQL = `(SELECT COUNT(*) FROM crm_call_list_entries e WHERE e.call_list_id=l.id AND e.status='pending') AS pending_count,
  (SELECT COUNT(*) FROM crm_call_list_entries e WHERE e.call_list_id=l.id AND e.status='completed') AS done_count,
  (SELECT COUNT(*) FROM crm_call_list_entries e WHERE e.call_list_id=l.id AND e.status='skipped') AS skipped_count`;

function withCounts(row: unknown) {
  const raw = rowObject(row), pending = Number(raw.pending_count || 0), done = Number(raw.done_count || 0), skipped = Number(raw.skipped_count || 0);
  return { ...normalizeList(row), counts: { pending, done, skipped, total: pending + done + skipped } };
}

/** The active lists a viewer may work, with how far each is. No projection runs here: follow-ups stay with the Calls queue. */
export async function listLists(orgIdValue: unknown, viewerValue: JsonObject = {}, options: { kinds?: readonly string[]; mine?: boolean } = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue), viewer = asObject(viewerValue);
  const users = stringArray(viewer.user_ids || [viewer.user_id]);
  const rows = (await withCallListDb(async db => (await db.prepare(`SELECT l.*, ${COUNT_SQL} FROM crm_call_lists l WHERE l.organization_id=? AND l.status='active' ORDER BY l.sort_order ASC, l.created_at ASC`).all(orgId)) as unknown[], orgId));
  return rows.map(withCounts)
    .filter(list => list.kind !== "follow_up" && (!options.kinds?.length || options.kinds.includes(list.list_kind)))
    .filter(list => options.mine ? users.includes(list.owner_user_id) || list.assigned_user_ids.some(id => users.includes(id)) : listVisibleTo(list, viewer));
}

export async function readListWithCounts(orgIdValue: unknown, key: unknown) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const row = await withCallListDb(async db => db.prepare(`SELECT l.*, ${COUNT_SQL} FROM crm_call_lists l WHERE l.organization_id=? AND l.list_key=?`).get(orgId, listKey(key)), orgId);
  return row ? withCounts(row) : null;
}

/** A list's entries in working order (priority, then due or added), `removed` ones left out. */
export async function listEntries(orgIdValue: unknown, key: unknown, options: { states?: readonly string[] } = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const rows = (await withCallListDb(async db => (await db.prepare(`${ENTRY_SELECT} WHERE e.organization_id=? AND l.list_key=? AND e.status<>'removed'
    ORDER BY e.priority DESC, COALESCE(NULLIF(e.due_at,''), e.created_at) ASC, e.id ASC`).all(orgId, listKey(key))) as unknown[], orgId)).map(normalizeEntry);
  return options.states?.length ? rows.filter(entry => options.states!.includes(entry.state)) : rows;
}

export async function readListEntry(orgIdValue: unknown, entryIdValue: unknown) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  const row = await withCallListDb(async db => db.prepare(`SELECT e.*, l.list_key, l.list_kind FROM crm_call_list_entries e JOIN crm_call_lists l ON l.id=e.call_list_id WHERE e.organization_id=? AND e.id=?`).get(orgId, cleanText(entryIdValue)), orgId);
  return row ? { ...normalizeEntry(row), list_kind: listKind(rowObject(row).list_kind) } : null;
}

/**
 * The next entry for one person: the first pending entry nobody else holds, which becomes theirs for ENTRY_CLAIM_MS
 * (asking again renews it). Two people working one list never get the same entry; an entry someone walked away from
 * frees itself. `entry_id` asks for that entry (going back, or resuming it); `exclude_ids` are entries this person
 * passed over in this sitting. Their other claims on the list are let go.
 */
export async function claimNextListEntry(orgIdValue: unknown, key: unknown, userIdValue: unknown, options: { entry_id?: string; exclude_ids?: string[]; ttl_ms?: number } = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue), userId = cleanText(userIdValue);
  if (!userId) throw badRequest("list_worker_required", "Working a list needs a signed-in person.");
  const wanted = cleanText(options.entry_id), excluded = new Set(stringArray(options.exclude_ids));
  return (await withCallListDb(async (db) => {
    const now = nowIso(), expires = new Date(Date.now() + (options.ttl_ms || ENTRY_CLAIM_MS)).toISOString();
    const pending = ((await db.prepare(`${ENTRY_SELECT} WHERE e.organization_id=? AND l.list_key=? AND e.status='pending'
      ORDER BY e.priority DESC, COALESCE(NULLIF(e.due_at,''), e.created_at) ASC, e.id ASC`).all(orgId, listKey(key))) as unknown[]).map(normalizeEntry);
    const free = (entry: ReturnType<typeof normalizeEntry>) => !entry.claimed_by_user_id || entry.claimed_by_user_id === userId || entry.claim_expires_at <= now;
    const candidates = wanted ? pending.filter(entry => entry.id === wanted) : pending.filter(entry => !excluded.has(entry.id));
    let taken: ReturnType<typeof normalizeEntry> | null = null;
    for (const entry of candidates) {
      if (!free(entry)) continue;
      // The update itself checks the claim again, so two requests in flight cannot both take the entry.
      const result = await db.prepare(`UPDATE crm_call_list_entries SET claimed_by_user_id=?, claim_expires_at=? WHERE organization_id=? AND id=? AND status='pending'
        AND (COALESCE(claimed_by_user_id,'')='' OR claimed_by_user_id=? OR COALESCE(claim_expires_at,'')<=?)`).run(userId, expires, orgId, entry.id, userId, now);
      if (Number(result.changes || 0) > 0) { taken = { ...entry, claimed_by_user_id: userId, claim_expires_at: expires }; break; }
    }
    if (taken) await db.prepare(`UPDATE crm_call_list_entries SET claimed_by_user_id='', claim_expires_at='' WHERE organization_id=? AND call_list_id=? AND claimed_by_user_id=? AND id<>?`)
      .run(orgId, taken.call_list_id, userId, taken.id);
    return { entry: taken, held_by_others: pending.filter(entry => !free(entry)).length, pending: pending.length };
  }, orgId));
}

/** Let go of everything one person holds on a list (they closed it). */
export async function releaseListClaims(orgIdValue: unknown, key: unknown, userIdValue: unknown) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  return (await withCallListDb(async db => {
    const result = await db.prepare(`UPDATE crm_call_list_entries SET claimed_by_user_id='', claim_expires_at='' WHERE organization_id=? AND claimed_by_user_id=?
      AND call_list_id IN (SELECT id FROM crm_call_lists WHERE organization_id=? AND list_key=?)`).run(orgId, cleanText(userIdValue), orgId, listKey(key));
    return { released: Number(result.changes || 0) };
  }, orgId));
}

/**
 * What happened to an entry: done (with its result), skipped, or back to pending. Someone else's live claim refuses
 * the change. This only records the list's own state: the touch itself (a call disposition, a result, a flow's
 * outcome) is written by its own writer, which calls this or completes the entry itself.
 */
export async function setListEntryState(orgIdValue: unknown, entryIdValue: unknown, inputValue: JsonObject = {}) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue), entryId = cleanText(entryIdValue), input = asObject(inputValue);
  const state = cleanText(input.state) as EntryState;
  if (!(ENTRY_STATES as readonly string[]).includes(state)) throw badRequest("list_entry_state_invalid", `An entry is one of: ${ENTRY_STATES.join(", ")}.`);
  const userId = cleanText(input.user_id);
  return (await withCallListDb(async (db) => {
    const now = nowIso();
    const current = normalizeEntry(await db.prepare(`${ENTRY_SELECT} WHERE e.organization_id=? AND e.id=?`).get(orgId, entryId));
    if (!current.id || current.state === "removed") throw notFound("call_list_entry_not_found", "The list entry was not found.");
    if (userId && current.claimed_by_user_id && current.claimed_by_user_id !== userId && current.claim_expires_at > now && input.force !== true)
      throw conflict("list_entry_claimed", "Someone else is working this entry.");
    const status = state === "done" ? "completed" : state;
    const result = state === "pending" ? {} : { ...(state === "skipped" ? {} : current.result), ...asObject(input.result), state, ...(userId ? { by_user_id: userId } : {}), at: now };
    await db.prepare(`UPDATE crm_call_list_entries SET status=?, result_json=?, updated_at=?, completed_at=?, worked_by_user_id=?, claimed_by_user_id='', claim_expires_at='', flow_run_id=? WHERE organization_id=? AND id=?`)
      .run(status, json(result), now, state === "pending" ? "" : now, state === "pending" ? "" : userId, state === "pending" ? "" : (cleanText(input.flow_run_id) || current.flow_run_id), orgId, entryId);
    return normalizeEntry(await db.prepare(`${ENTRY_SELECT} WHERE e.organization_id=? AND e.id=?`).get(orgId, entryId));
  }, orgId));
}

/** The flow run an entry is being worked with, so the entry resumes on it (flows/runs.ts starts it, the runner reopens it). */
export async function attachEntryRun(orgIdValue: unknown, entryIdValue: unknown, runIdValue: unknown) {
  await ensureCallListDatabase();
  const orgId = cleanText(orgIdValue);
  await getCallListDatabase().prepare("UPDATE crm_call_list_entries SET flow_run_id=?, updated_at=? WHERE organization_id=? AND id=? AND status='pending'")
    .run(cleanText(runIdValue), nowIso(), orgId, cleanText(entryIdValue));
}
