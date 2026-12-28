import { randomBytes } from "node:crypto";
import { z } from "zod";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { listDocuments, readDocument, type JsonObject } from "../platform/storage.js";
import { relevantDepartmentContext } from "../workforce/department-access.js";
import {
  addListEntries, claimNextListEntry, ensureCallList, listEntries, listLists, listVisibleTo, LIST_KINDS, readListEntry, readListWithCounts,
  releaseListClaims, removeCallListEntry, rescheduleCallListEntry, setListEntryState, type ListKind
} from "./call-lists.js";

// Lists as people use them (docs/architecture/list-actions.md, "Lists"): a set of projects or contacts to go through
// one at a time. The store is the call list store (call-lists.ts); this is who may see a list, who may put what on
// it, and the one way the list runner, the assistant and the list actions create and fill one. Nothing here writes a
// project or a contact: working an entry goes through the writers that already exist (a call disposition, a CRM
// result, a flow run).

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const strings = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];

export const LIST_READ_PERMISSION = "view_projects|view_contacts|manage_projects";
/** Changing someone else's list (archiving it, taking an entry someone holds). */
export const manageLists = (ctx: PlatformAuthContext) => hasPermission(ctx, "manage_communications|manage_company_settings");

export const listSubjectSchema = z.object({
  type: z.enum(["project", "contact"]).optional(),
  project_id: z.string().trim().max(200).optional(),
  contact_id: z.string().trim().max(200).optional(),
  title: z.string().trim().max(300).optional()
}).strict();
export type ListSubject = z.infer<typeof listSubjectSchema>;

export const createListSchema = z.object({
  key: z.string().trim().max(120).optional(),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).optional(),
  list_kind: z.enum(LIST_KINDS).default("call"),
  /** The flow a `flow` list plays per entry; on a call list, the call script. */
  flow_id: z.string().trim().max(160).optional(),
  assigned_user_ids: z.array(z.string().trim().max(160)).max(200).optional(),
  assigned_role_ids: z.array(z.string().trim().max(160)).max(100).optional(),
  /** With nobody named: `me` (the default) keeps the list its maker's; `everyone` leaves it unassigned, for anyone who works lists. */
  visibility: z.enum(["me", "everyone"]).optional(),
  subjects: z.array(listSubjectSchema).max(5000).default([]),
  /** What made it, kept on the list for the record ("stage", "view", "selection", "assistant"). */
  origin: z.record(z.string(), z.unknown()).optional()
}).strict();

export const addEntriesSchema = z.object({ subjects: z.array(listSubjectSchema).min(1).max(5000), reopen: z.boolean().optional() }).strict();

export function listViewer(ctx: PlatformAuthContext): JsonObject {
  return {
    user_id: ctx.userId, user_ids: [ctx.userId], role_ids: [ctx.role, ...strings(ctx.user?.role_ids)].filter(Boolean),
    department_ids: relevantDepartmentContext(ctx).department_ids, include_all: manageLists(ctx)
  };
}

const ICONS: Record<ListKind, string> = { call: "fa-phone", mixed: "fa-list-check", flow: "fa-diagram-next" };

/**
 * The subjects a person may put on a list: projects and contacts they can see (branch scope and department access,
 * the checks the CRM's rows use). The rest are counted, never added.
 */
export async function allowedSubjects(ctx: PlatformAuthContext, subjectsValue: unknown[]) {
  const subjects = subjectsValue.map(value => listSubjectSchema.parse(value)).map(subject => ({
    ...subject, type: subject.type || (subject.project_id || !subject.contact_id ? "project" as const : "contact" as const)
  })).filter(subject => subject.type === "project" ? !!subject.project_id : !!subject.contact_id);
  const { rowAccess } = await import("../crm/records.js");
  const access = rowAccess(ctx);
  const projectIds = [...new Set(subjects.filter(s => s.type === "project").map(s => s.project_id!))];
  const contactIds = [...new Set(subjects.filter(s => s.type === "contact").map(s => s.contact_id!))];
  const projects = new Map<string, JsonObject>();
  if (projectIds.length && hasPermission(ctx, "view_projects|manage_projects")) {
    // A handful are read one by one; a stage or a view of hundreds reads the collection once.
    const documents = projectIds.length <= 20
      ? (await Promise.all(projectIds.map(id => readDocument(ctx.orgId, "projects", id).catch(() => null)))).filter(Boolean)
      : (await listDocuments(ctx.orgId, "projects")).filter(document => projectIds.includes(document.id));
    for (const document of documents) {
      const project: JsonObject = { id: document!.id, ...object(document!.data) };
      if (!text(project.merged_into) && access.project(project)) projects.set(document!.id, project);
    }
  }
  const contacts = new Set<string>();
  if (contactIds.length && hasPermission(ctx, "view_contacts")) {
    const { readContacts } = await import("../contacts/records.js");
    for (const contact of await readContacts(ctx.orgId, contactIds)) if (access.contact(strings(contact.branch_ids))) contacts.add(text(contact.id));
  }
  const seen = new Set<string>();
  const allowed: Array<JsonObject> = [];
  for (const subject of subjects) {
    const id = subject.type === "project" ? subject.project_id! : subject.contact_id!;
    if (subject.type === "project" ? !projects.has(id) : !contacts.has(id)) continue;
    if (seen.has(`${subject.type}:${id}`)) continue;
    seen.add(`${subject.type}:${id}`);
    const project = subject.type === "project" ? projects.get(id)! : {};
    allowed.push({
      subject_type: subject.type, subject_id: id,
      ...(subject.type === "project" ? { project_id: id, contact_id: text(subject.contact_id || project.primary_contact_id) } : { contact_id: id }),
      title: text(subject.title)
    });
  }
  return { allowed, left_out: subjects.length - allowed.length };
}

/** A list the caller may work, or a 404: a list someone cannot see does not exist for them. */
export async function requireList(ctx: PlatformAuthContext, key: string) {
  const list = await readListWithCounts(ctx.orgId, key).catch(() => null);
  if (!list || list.status !== "active" || !listVisibleTo(list, listViewer(ctx))) throw notFound("list_not_found", "That list is not available.");
  return list;
}

async function requireKindAllowed(ctx: PlatformAuthContext, kind: ListKind) {
  const capability = kind === "call" ? "crm.call_lists" : "crm.worklists";
  if (!(await can(ctx, capability).catch(() => false))) throw forbidden("list_kind_off", kind === "call" ? "Call lists are turned off for this company." : "Worklists are turned off for this company.");
}

/**
 * A new list from a set of subjects, or more subjects onto the list with that key. A list made by a person is theirs
 * (and only theirs to see) unless they say who works it.
 */
export async function createList(ctx: PlatformAuthContext, value: unknown) {
  const input = createListSchema.parse(value);
  await requireKindAllowed(ctx, input.list_kind);
  if (input.list_kind === "flow" && !input.flow_id) throw badRequest("list_flow_required", "A list that plays a flow names the flow.");
  if (input.flow_id) await (await import("../flows/service.js")).readFlow(ctx.orgId, input.flow_id);
  const existing = input.key ? await readListWithCounts(ctx.orgId, input.key).catch(() => null) : null;
  if (existing) return addToList(ctx, existing.key, { subjects: input.subjects });
  const { allowed, left_out } = await allowedSubjects(ctx, input.subjects);
  const key = input.key || `${input.title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "list"}_${randomBytes(3).toString("hex")}`;
  const assignedUsers = strings(input.assigned_user_ids), assignedRoles = strings(input.assigned_role_ids);
  const result = await addListEntries(ctx.orgId, key, {
    list: {
      title: input.title, description: input.description || "", list_kind: input.list_kind, flow_id: input.flow_id || "", owner_user_id: ctx.userId,
      icon: ICONS[input.list_kind], actor_email: text(ctx.identity?.email || ctx.user?.email),
      assigned_user_ids: assignedUsers.length || assignedRoles.length || input.visibility === "everyone" ? assignedUsers : [ctx.userId], assigned_role_ids: assignedRoles,
      metadata: { origin: object(input.origin), made_by_user_id: ctx.userId }
    },
    subjects: allowed,
    // A call list's script is named on each entry, where the Calls tab and the runner read it.
    metadata: input.list_kind === "call" && input.flow_id ? { flow_id: input.flow_id } : {}
  });
  return { list: (await readListWithCounts(ctx.orgId, key))!, added: result.added, existing: result.existing, left_out };
}

export async function addToList(ctx: PlatformAuthContext, key: string, value: unknown) {
  const input = addEntriesSchema.parse(value);
  const list = await requireList(ctx, key);
  const { allowed, left_out } = await allowedSubjects(ctx, input.subjects);
  const result = await addListEntries(ctx.orgId, list.key, {
    subjects: allowed, ...(input.reopen === false ? { reopen: false } : {}),
    metadata: list.list_kind === "call" && list.flow_id ? { flow_id: list.flow_id } : {}
  });
  return { list: (await readListWithCounts(ctx.orgId, list.key))!, added: result.added, existing: result.existing, left_out };
}

export async function myLists(ctx: PlatformAuthContext, options: { kinds?: string[]; mine?: boolean } = {}) {
  return listLists(ctx.orgId, listViewer(ctx), options);
}

export async function readList(ctx: PlatformAuthContext, key: string) {
  const list = await requireList(ctx, key);
  return { list, entries: await listEntries(ctx.orgId, list.key) };
}

export async function nextEntry(ctx: PlatformAuthContext, key: string, value: unknown) {
  const input = z.object({ entry_id: z.string().trim().max(200).optional(), exclude_ids: z.array(z.string().trim().max(200)).max(5000).optional() }).strict().parse(value ?? {});
  const list = await requireList(ctx, key);
  const taken = await claimNextListEntry(ctx.orgId, list.key, ctx.userId, input);
  return { ...taken, list: (await readListWithCounts(ctx.orgId, list.key))! };
}

export async function releaseList(ctx: PlatformAuthContext, key: string) {
  const list = await requireList(ctx, key);
  return releaseListClaims(ctx.orgId, list.key, ctx.userId);
}

/** Done, skipped or back to pending, by someone who may work the entry's list. */
export async function setEntryState(ctx: PlatformAuthContext, entryId: string, value: unknown) {
  const input = z.object({ state: z.enum(["pending", "done", "skipped"]), result: z.record(z.string(), z.unknown()).optional() }).strict().parse(value ?? {});
  const entry = await readListEntry(ctx.orgId, entryId);
  if (!entry) throw notFound("call_list_entry_not_found", "The list entry was not found.");
  const list = await requireList(ctx, entry.list_key);
  const updated = await setListEntryState(ctx.orgId, entryId, { state: input.state, result: input.result || {}, user_id: ctx.userId });
  return { entry: updated, list: (await readListWithCounts(ctx.orgId, list.key))! };
}

export async function removeFromList(ctx: PlatformAuthContext, key: string, entryId: string) {
  const list = await requireList(ctx, key);
  return removeCallListEntry(ctx.orgId, { entry_id: entryId, list_key: list.key });
}

/** When a waiting entry is due, by someone who may work its list and can see who it is about. A promised call's to-do moves with it. */
export async function rescheduleEntry(ctx: PlatformAuthContext, key: string, entryId: string, dueAt: string) {
  const list = await requireList(ctx, key), entry = await readListEntry(ctx.orgId, entryId);
  if (!entry || entry.list_key !== list.key || entry.status !== "pending") throw notFound("call_list_entry_not_found", "The list entry was not found.");
  if (entry.project_id || entry.contact_id) {
    const { allowed } = await allowedSubjects(ctx, [entry.project_id ? { type: "project", project_id: entry.project_id } : { type: "contact", contact_id: entry.contact_id }]);
    if (!allowed.length) throw notFound("call_list_entry_not_found", "The list entry was not found.");
  }
  await rescheduleCallListEntry(ctx.orgId, entry.id, dueAt);
  return { entry_id: entry.id, due_at: text((await readListEntry(ctx.orgId, entry.id))?.due_at) || dueAt };
}

/** Changing a list itself: its maker or a manager, and never one the system keeps. */
async function requireOwnList(ctx: PlatformAuthContext, key: string, denied: [string, string]) {
  const list = await requireList(ctx, key);
  if (list.owner_user_id !== ctx.userId && !manageLists(ctx)) throw forbidden(...denied);
  if (text(object(list.metadata).managed_by)) throw badRequest("list_managed", "This list is kept by the system.");
  return list;
}

export async function renameList(ctx: PlatformAuthContext, key: string, value: unknown) {
  const input = z.object({ title: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(1000).optional() }).strict().parse(value ?? {});
  const list = await requireOwnList(ctx, key, ["list_rename_denied", "Only whoever made this list, or a manager, can rename it."]);
  await ensureCallList(ctx.orgId, { key: list.key, ...(input.title !== undefined ? { title: input.title } : {}), ...(input.description !== undefined ? { description: input.description } : {}), actor_email: text(ctx.identity?.email || ctx.user?.email) });
  return (await readListWithCounts(ctx.orgId, list.key))!;
}

/** Put a list away: its maker or a manager. Its entries and what was done on them stay. */
export async function archiveList(ctx: PlatformAuthContext, key: string) {
  const list = await requireOwnList(ctx, key, ["list_archive_denied", "Only whoever made this list, or a manager, can put it away."]);
  await ensureCallList(ctx.orgId, { key: list.key, status: "archived", actor_email: text(ctx.identity?.email || ctx.user?.email) });
  return { ok: true };
}
