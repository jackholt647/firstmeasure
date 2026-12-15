/**
 * Door-knocking lists (docs/architecture/canvassing.md, "Door-knocking lists").
 *
 * A list is leads to knock, made from the CRM's list action `door_knocking_list` (a stage, a view or checked rows):
 * each lead becomes a door at its project's stored map point (found or made, one door per address), and the list
 * keeps the doors in walking order with who works it and when. A knock on a door ticks it off every open list it
 * waits on (`recordKnock`), so the list's progress is read from its entries and never counted by hand. Leads with no
 * address or no point are answered as skipped, each with its reason, never dropped.
 */
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import {
  addressKey, asObject, assigneeRefs, canManageCanvassing, cleanText, dateOnly, derivedId, doorVisible, generatedId, noteCanvassingChanged, nowIso,
  publicDoor, requireCanvassing, territoryForPoint
} from "./service.js";
import {
  canvassingStore, deleteDoorListEntry, doorListEntries, doorListEntryCounts, findDoorRow, insertDoor, insertDoorList, insertDoorListEntry,
  listDoorListRows, listTerritoryRows, maxDoorListPosition, queryDoorRows, readDoorListRow, readDoorRow, readTerritoryRow, setDoorListEntryState,
  updateDoor, updateDoorList, type Door, type DoorList, type DoorListEntry
} from "./store.js";

/** At most this many leads a request; a bigger set is sent in parts (the CRM's stage or view is read when the action runs). */
export const DOOR_LIST_MAX_SUBJECTS = 2000;
/** Leads with an address but no point yet are looked up on the spot, at most this many a request; the rest wait for the worker's sweep. */
const LOCATE_NOW_LIMIT = 25;

export type SkipReason = "unavailable" | "not_found" | "no_project" | "no_address" | "no_location" | "do_not_knock" | "already_on_list";

type Subject = { type: "project" | "contact"; project_id: string; contact_id: string };

function requireManager(ctx: PlatformAuthContext) {
  if (!canManageCanvassing(ctx)) throw forbidden("canvassing_manager_required", "Door-knocking lists need Manage canvassing.");
}

/** The assignee keys that name this person: themselves and every group they are an active member of. */
async function keysFor(ctx: PlatformAuthContext) {
  const { listAssigneeRecords } = await import("../assignees/base.js");
  const groups = await listAssigneeRecords(ctx.orgId, ["resource_group"]).catch(() => []);
  return new Set([`organization_user:${ctx.userId}`, ...groups.filter((group) => group.members.some((member) => member.user_id === ctx.userId)).map((group) => group.key)]);
}

function assignedTo(list: DoorList, keys: Set<string>) {
  return list.assignee_refs.some((ref) => keys.has(ref));
}

/** People and groups a list can be given to (the assignee base's users and groups of users, active ones). */
export async function doorListAssignees(ctx: PlatformAuthContext) {
  requireManager(ctx);
  const { listAssigneeRecords } = await import("../assignees/base.js");
  const records = await listAssigneeRecords(ctx.orgId, ["organization_user", "resource_group"]);
  return {
    assignees: records
      .filter((record) => !["archived", "disabled", "deleted", "inactive", "removed"].includes(cleanText(record.status).toLowerCase()))
      .map((record) => ({ key: record.key, kind: record.kind, name: record.name || record.key, member_count: record.members.length }))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "organization_user" ? -1 : 1))
  };
}

async function checkedAssignees(ctx: PlatformAuthContext, value: unknown) {
  const refs = assigneeRefs(value) || [];
  if (!refs.length) return refs;
  const known = new Set((await doorListAssignees(ctx)).assignees.map((assignee) => assignee.key));
  const unknown = refs.filter((ref) => !known.has(ref));
  if (unknown.length) throw badRequest("invalid_assignee", `Not a person or group of this organization: ${unknown.join(", ")}.`);
  return refs;
}

async function checkedTerritory(orgId: string, branchId: string, value: unknown) {
  const id = cleanText(value);
  if (!id) return "";
  const territory = await readTerritoryRow(canvassingStore(), orgId, id);
  if (!territory || territory.branch_id !== branchId) throw badRequest("invalid_territory", "That territory is not in this branch.");
  return territory.id;
}

export type DoorListProgress = { total: number; knocked: number; skipped: number; remaining: number };

function progressOf(count?: { total: number; knocked: number; skipped: number; pending: number }): DoorListProgress {
  return { total: count?.total || 0, knocked: count?.knocked || 0, skipped: count?.skipped || 0, remaining: count?.pending || 0 };
}

export function publicDoorList(list: DoorList, progress: DoorListProgress) {
  const { organization_id: _org, ...rest } = list;
  return { ...rest, progress };
}

/** A list this person may see: a canvassing manager sees every list, anyone else the lists given to them or a group they are in. */
async function visibleList(ctx: PlatformAuthContext, listId: string) {
  const list = await readDoorListRow(canvassingStore(), ctx.orgId, cleanText(listId));
  if (!list || (!canManageCanvassing(ctx) && !assignedTo(list, await keysFor(ctx)))) throw notFound("door_list_not_found", "That door-knocking list is not available.");
  return list;
}

/** Normalises the subjects the CRM sends: `{ type, project_id, contact_id }`, one each. */
function subjectsOf(value: unknown): Subject[] {
  if (!Array.isArray(value)) throw badRequest("subjects_required", "subjects is a list of { type, project_id, contact_id }.");
  if (value.length > DOOR_LIST_MAX_SUBJECTS) throw badRequest("too_many_subjects", `At most ${DOOR_LIST_MAX_SUBJECTS} leads a request; send the rest to POST /door-lists/:id/entries.`);
  const seen = new Set<string>();
  const out: Subject[] = [];
  for (const raw of value) {
    const item = asObject(raw);
    const projectId = cleanText(item.project_id), contactId = cleanText(item.contact_id);
    const type = cleanText(item.type) === "contact" || (!projectId && contactId) ? "contact" : "project";
    const id = type === "project" ? projectId : contactId;
    if (!id || seen.has(`${type}:${id}`)) continue;
    seen.add(`${type}:${id}`);
    out.push({ type, project_id: type === "project" ? projectId : "", contact_id: contactId });
  }
  return out;
}

type Placed = { subject: Subject; project_id: string; contact_id: string; label: string; lat: number; lng: number; address: string; department_ids: string[] };
type Skipped = { type: Subject["type"]; project_id: string; contact_id: string; reason: SkipReason; label?: string };

const strings = (value: unknown) => (Array.isArray(value) ? value.map(cleanText).filter(Boolean) : []);
const closed = (data: JsonObject) => !!cleanText(data.merged_into) || ["archived", "deleted", "canceled", "cancelled", "lost"].includes(cleanText(data.status).toLowerCase());

async function readProject(orgId: string, projectId: string) {
  const document = await readDocument(orgId, "projects", projectId).catch(() => null);
  return document ? { id: cleanText(document.id), data: asObject(document.data) } : null;
}

/** Where each lead is: its project's stored map point (projects/location.ts), looked up now for a few that have only an address. */
async function placeSubjects(ctx: PlatformAuthContext, subjects: Subject[]) {
  const { allowedSubjects } = await import("../comms/lists.js");
  const { allowed } = await allowedSubjects(ctx, subjects.map((subject) => ({ type: subject.type, ...(subject.project_id ? { project_id: subject.project_id } : {}), ...(subject.contact_id ? { contact_id: subject.contact_id } : {}) })));
  const visible = new Set(allowed.map((row) => `${cleanText(row.subject_type)}:${cleanText(row.subject_id)}`));
  const { projectSatellitePoint } = await import("../projects/satellite-media.js");
  const { locateProject } = await import("../projects/location.js");
  const { contactProjectIds } = await import("../contacts/records.js");
  const placed: Placed[] = [];
  const skipped: Skipped[] = [];
  let located = 0;
  for (const subject of subjects) {
    const skip = (reason: SkipReason, label = "") => skipped.push({ type: subject.type, project_id: subject.project_id, contact_id: subject.contact_id, reason, ...(label ? { label } : {}) });
    if (!visible.has(`${subject.type}:${subject.type === "project" ? subject.project_id : subject.contact_id}`)) { skip("unavailable"); continue; }
    let project: { id: string; data: JsonObject } | null = null;
    if (subject.type === "project") {
      project = await readProject(ctx.orgId, subject.project_id);
      if (!project) { skip("not_found"); continue; }
    } else {
      // A contact alone is knocked at the house of its lead: its open project with a point, else one with an address.
      const candidates = (await Promise.all((await contactProjectIds(ctx.orgId, subject.contact_id)).map((id) => readProject(ctx.orgId, id)))).filter((p): p is { id: string; data: JsonObject } => !!p && !closed(p.data));
      project = candidates.find((p) => projectSatellitePoint(p.data)) || candidates.find((p) => cleanText(p.data.address)) || candidates[0] || null;
      if (!project) { skip("no_project"); continue; }
    }
    const contacts = Array.isArray(project.data.contacts) ? project.data.contacts.map(asObject) : [];
    const contactId = subject.contact_id || cleanText(project.data.primary_contact_id) || cleanText(contacts[0]?.contact_id || contacts[0]?.id);
    // What the rep sees on the door: the person, else the lead's title or address.
    const person = contacts.find((c) => cleanText(c.contact_id || c.id) === contactId) || contacts[0] || {};
    const label = cleanText(person.name || [person.first_name, person.last_name].map(cleanText).filter(Boolean).join(" ") || project.data.title || project.data.name || project.data.address);
    const address = cleanText(project.data.address);
    let point = projectSatellitePoint(project.data);
    if (!point && address && located < LOCATE_NOW_LIMIT) {
      located += 1;
      if (await locateProject(ctx.orgId, project.id).catch(() => "error") === "found") point = projectSatellitePoint((await readProject(ctx.orgId, project.id))?.data || {});
    }
    if (!point) { skip(address ? "no_location" : "no_address", label); continue; }
    placed.push({ subject, project_id: project.id, contact_id: contactId, label, lat: point.lat, lng: point.lng, address, department_ids: strings(project.data.department_ids) });
  }
  return { placed, skipped };
}

/** A walking order: nearest next door, starting from the first lead as the CRM sent them. */
function walkingOrder<T extends { lat: number; lng: number }>(items: T[]) {
  if (items.length < 3) return items;
  const left = items.slice(1), order = [items[0]!];
  while (left.length) {
    const last = order[order.length - 1]!, scale = Math.cos((last.lat * Math.PI) / 180);
    let best = 0, bestDistance = Infinity;
    left.forEach((item, index) => {
      const d = (item.lat - last.lat) ** 2 + ((item.lng - last.lng) * scale) ** 2;
      if (d < bestDistance) { bestDistance = d; best = index; }
    });
    order.push(left.splice(best, 1)[0]!);
  }
  return order;
}

/** Puts the placed leads on the list: each finds or makes its door, which takes the lead when it has none. */
async function addPlaced(ctx: PlatformAuthContext, list: DoorList, placed: Placed[], skipped: Skipped[]) {
  const db = canvassingStore();
  const territories = await listTerritoryRows(ctx.orgId, list.branch_id);
  const added: Array<{ door_id: string; project_id: string; contact_id: string; new_door: boolean }> = [];
  const doors: string[] = [];
  let position = await maxDoorListPosition(db, ctx.orgId, list.id);
  for (const item of walkingOrder(placed)) {
    const result = await db.transaction(async (tx) => {
      const now = nowIso();
      const key = addressKey(item.address, item.lat, item.lng);
      let door: Door | null = await findDoorRow(tx, ctx.orgId, list.branch_id, "", key);
      let made = false;
      if (door && door.do_not_knock) return { skip: "do_not_knock" as const };
      if (!door) {
        made = true;
        door = {
          id: generatedId("door"), organization_id: ctx.orgId, branch_id: list.branch_id, lat: item.lat, lng: item.lng, address: item.address, address_key: key,
          place_id: "", territory_id: territoryForPoint(territories, item)?.id || "", outcome_id: "", outcome_at: "", knock_count: 0, last_knock_user_id: "",
          revisit_after: "", do_not_knock: false, contact_ids: item.contact_id ? [item.contact_id] : [], project_id: item.project_id,
          department_ids: item.department_ids, notes: "", created_by: ctx.userId, created_at: now, updated_at: now, archived_at: "", revision: 1
        };
        await insertDoor(tx, door);
      } else if (!door.project_id || door.archived_at || (item.contact_id && !door.contact_ids.includes(item.contact_id) && door.project_id === item.project_id)) {
        // A door that was no lead becomes this lead's; an archived one is back on the map, since it is on a list now.
        const next: Door = {
          ...door, project_id: door.project_id || item.project_id, archived_at: "",
          contact_ids: item.contact_id && !door.contact_ids.includes(item.contact_id) && (door.project_id || item.project_id) === item.project_id ? [...door.contact_ids, item.contact_id] : door.contact_ids,
          updated_at: now, revision: door.revision + 1
        };
        if (!(await updateDoor(tx, next, door.revision))) throw conflict("door_changed", "A door changed while the list was made; try again.");
        door = next;
      }
      position += 1;
      const entry: DoorListEntry = {
        organization_id: ctx.orgId, list_id: list.id, door_id: door.id, position, project_id: item.project_id, contact_id: item.contact_id,
        label: item.label.slice(0, 200), state: "pending", knock_id: "", outcome_id: "", knocked_at: "", knocked_by: "", added_at: now
      };
      if (!(await insertDoorListEntry(tx, entry))) return { skip: "already_on_list" as const };
      return { door, made };
    }, ctx.orgId);
    if ("skip" in result) { skipped.push({ type: item.subject.type, project_id: item.project_id, contact_id: item.contact_id, reason: result.skip!, label: item.label }); continue; }
    added.push({ door_id: result.door.id, project_id: item.project_id, contact_id: item.contact_id, new_door: result.made });
    doors.push(result.door.id);
  }
  noteCanvassingChanged(ctx.orgId, list.branch_id, { doors, lists: [list.id] });
  return added;
}

function skippedSummary(skipped: Skipped[]) {
  const counts: Partial<Record<SkipReason, number>> = {};
  for (const item of skipped) counts[item.reason] = (counts[item.reason] || 0) + 1;
  return counts;
}

export type DoorListInput = {
  name?: unknown; assignee_refs?: unknown; assignee?: unknown; scheduled_on?: unknown; territory_id?: unknown; subjects?: unknown;
  key?: unknown; source?: unknown; status?: unknown; expected_revision?: unknown;
};

/**
 * Makes a door-knocking list from leads (the list action `door_knocking_list`). With a `key` (the action's run id) a
 * retry answers the list it made and adds nothing. Answers the list, what was added and every lead skipped with why.
 */
export async function createDoorList(ctx: PlatformAuthContext, branchId: string, input: DoorListInput) {
  requireManager(ctx);
  await requireCanvassing(ctx.orgId, branchId);
  const subjects = subjectsOf(input.subjects);
  const assignees = await checkedAssignees(ctx, input.assignee_refs ?? (input.assignee ? [input.assignee] : []));
  if (!assignees.length) throw badRequest("assignee_required", "A door-knocking list is given to a person or a group (assignee_refs).");
  const key = cleanText(input.key).slice(0, 120);
  const db = canvassingStore();
  const id = key ? derivedId("dlist", ctx.orgId, key) : generatedId("dlist");
  const earlier = await readDoorListRow(db, ctx.orgId, id);
  if (earlier) return { ...(await readDoorList(ctx, earlier.id)), added: [], skipped: [], skipped_counts: {}, duplicate: true };
  const now = nowIso();
  const source = asObject(input.source);
  const list: DoorList = {
    id, organization_id: ctx.orgId, branch_id: branchId,
    name: cleanText(input.name).slice(0, 120) || `Door knocking ${now.slice(0, 10)}`,
    assignee_refs: assignees, scheduled_on: dateOnly(input.scheduled_on, "scheduled_on"), territory_id: await checkedTerritory(ctx.orgId, branchId, input.territory_id),
    status: "open", source: { action_id: cleanText(source.action_id).slice(0, 80), scope: asObject(source.scope) }, created_by: ctx.userId, created_at: now, updated_at: now, revision: 1
  };
  if (!(await insertDoorList(db, list))) return { ...(await readDoorList(ctx, id)), added: [], skipped: [], skipped_counts: {}, duplicate: true };
  const { placed, skipped } = await placeSubjects(ctx, subjects);
  const added = await addPlaced(ctx, list, placed, skipped);
  return { ...(await readDoorList(ctx, list.id)), added, skipped, skipped_counts: skippedSummary(skipped), duplicate: false };
}

/** More leads on a list (a manager). Leads already on it are answered as `already_on_list`. */
export async function addToDoorList(ctx: PlatformAuthContext, listId: string, subjectsValue: unknown) {
  requireManager(ctx);
  const list = await visibleList(ctx, listId);
  await requireCanvassing(ctx.orgId, list.branch_id);
  if (list.status !== "open") throw badRequest("door_list_archived", "That list is put away; open it again first.");
  const { placed, skipped } = await placeSubjects(ctx, subjectsOf(subjectsValue));
  const added = await addPlaced(ctx, list, placed, skipped);
  return { ...(await readDoorList(ctx, list.id)), added, skipped, skipped_counts: skippedSummary(skipped) };
}

/** The lists this person sees, newest first, with progress. `mine` keeps only lists given to them (or a group they are in). */
export async function listDoorLists(ctx: PlatformAuthContext, branchId: string, options: { mine?: boolean; includeArchived?: boolean; ids?: string[] } = {}) {
  await requireCanvassing(ctx.orgId, branchId);
  const keys = await keysFor(ctx);
  let lists = await listDoorListRows(ctx.orgId, branchId, !!options.includeArchived);
  if (options.mine || !canManageCanvassing(ctx)) lists = lists.filter((list) => assignedTo(list, keys));
  if (options.ids?.length) lists = lists.filter((list) => options.ids!.includes(list.id));
  const counts = await doorListEntryCounts(ctx.orgId, lists.map((list) => list.id));
  return { lists: lists.map((list) => publicDoorList(list, progressOf(counts.get(list.id)))) };
}

/** One list: its doors in walking order, each with its state, and the progress. */
export async function readDoorList(ctx: PlatformAuthContext, listId: string) {
  const list = await visibleList(ctx, listId);
  const config = await requireCanvassing(ctx.orgId, list.branch_id);
  const entries = await doorListEntries(canvassingStore(), ctx.orgId, list.id);
  const doors = new Map<string, Door>();
  for (let i = 0; i < entries.length; i += 500) {
    const ids = entries.slice(i, i + 500).map((entry) => entry.door_id);
    for (const door of (await queryDoorRows(ctx.orgId, { branchId: list.branch_id, ids, includeArchived: true, limit: ids.length })).doors) doors.set(door.id, door);
  }
  const counts = await doorListEntryCounts(ctx.orgId, [list.id]);
  return {
    list: publicDoorList(list, progressOf(counts.get(list.id))),
    entries: entries.map((entry) => {
      const door = doors.get(entry.door_id);
      const { organization_id: _org, ...rest } = entry;
      return { ...rest, door: door && doorVisible(ctx, door) ? publicDoor(door, config) : null };
    }),
    outcomes: config.outcomes
  };
}

/** A list's name, people, day, territory or status (`archived` puts it away). Managers. */
export async function patchDoorList(ctx: PlatformAuthContext, listId: string, input: DoorListInput) {
  requireManager(ctx);
  const current = await visibleList(ctx, listId);
  await requireCanvassing(ctx.orgId, current.branch_id);
  const expected = input.expected_revision === undefined ? current.revision : Number(input.expected_revision);
  const next: DoorList = { ...current, updated_at: nowIso(), revision: current.revision + 1 };
  if (input.name !== undefined) next.name = cleanText(input.name).slice(0, 120) || current.name;
  if (input.assignee_refs !== undefined) {
    next.assignee_refs = await checkedAssignees(ctx, input.assignee_refs);
    if (!next.assignee_refs.length) throw badRequest("assignee_required", "A door-knocking list is given to a person or a group (assignee_refs).");
  }
  if (input.scheduled_on !== undefined) next.scheduled_on = dateOnly(input.scheduled_on, "scheduled_on");
  if (input.territory_id !== undefined) next.territory_id = await checkedTerritory(ctx.orgId, current.branch_id, input.territory_id);
  if (input.status !== undefined) {
    const status = cleanText(input.status);
    if (status !== "open" && status !== "archived") throw badRequest("invalid_status", "status is open or archived.");
    next.status = status;
  }
  if (!(await updateDoorList(canvassingStore(), next, expected))) throw conflict("door_list_changed", "The list changed since it was read.");
  noteCanvassingChanged(ctx.orgId, next.branch_id, { lists: [next.id] });
  const counts = await doorListEntryCounts(ctx.orgId, [next.id]);
  return { list: publicDoorList(next, progressOf(counts.get(next.id))) };
}

/**
 * A door the rep passes over (`skipped`) or puts back (`pending`): the list's people and managers. A knocked door
 * stays knocked; only a knock ticks a door off.
 */
export async function setDoorListEntry(ctx: PlatformAuthContext, listId: string, doorId: string, input: { state?: unknown }) {
  const list = await visibleList(ctx, listId);
  await requireCanvassing(ctx.orgId, list.branch_id);
  const state = cleanText(input.state);
  if (state !== "skipped" && state !== "pending") throw badRequest("invalid_state", "state is skipped or pending.");
  const db = canvassingStore();
  const entry = (await doorListEntries(db, ctx.orgId, list.id)).find((item) => item.door_id === cleanText(doorId));
  if (!entry) throw notFound("door_list_entry_not_found", "That door is not on this list.");
  if (entry.state === "knocked") throw badRequest("door_list_entry_knocked", "That door is knocked already.");
  await setDoorListEntryState(db, ctx.orgId, list.id, entry.door_id, { state });
  noteCanvassingChanged(ctx.orgId, list.branch_id, { lists: [list.id] });
  return readDoorList(ctx, list.id);
}

/** Takes a door off a list (managers). The door and its knocks stay. */
export async function removeDoorListEntry(ctx: PlatformAuthContext, listId: string, doorId: string) {
  requireManager(ctx);
  const list = await visibleList(ctx, listId);
  if (!(await deleteDoorListEntry(canvassingStore(), ctx.orgId, list.id, cleanText(doorId)))) throw notFound("door_list_entry_not_found", "That door is not on this list.");
  noteCanvassingChanged(ctx.orgId, list.branch_id, { lists: [list.id] });
  return readDoorList(ctx, list.id);
}
