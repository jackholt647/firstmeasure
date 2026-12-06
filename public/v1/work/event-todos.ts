import type { JsonObject } from "../platform/storage.js";

/**
 * To-dos tied to a scheduled event (docs/architecture/project-overview.md "The crew job view"). A scope template's
 * `work.createTodo.v1` with `assign_to_event_assignees` gives a to-do to the people and groups on the scheduled event and
 * stamps `metadata.event_id` and `metadata.event_assignees` (who it got from the event). When the event's people change,
 * the schedule writer calls syncEventTodoAssignees: each open to-do tied to it swaps the assignees it got from the event
 * for the event's new ones and keeps any it was given otherwise. A to-do that is done is left as it is.
 */
const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown) => Array.isArray(value) ? value.map(text).filter(Boolean) : [];
const DONE = new Set(["completed", "skipped", "canceled", "cancelled"]);

export type EventAssigneeIds = { user_ids: string[]; group_ids: string[] };

/** The people (users) and groups on an event, from its resources and its assigned users. */
export async function eventAssigneeIds(event: unknown): Promise<EventAssigneeIds> {
  const { eventAssignees, eventAssignedUserIds } = await import("../scheduling/event-model.js");
  const refs = eventAssignees(event);
  return {
    user_ids: [...new Set([...refs.filter((ref) => ref.kind === "organization_user").map((ref) => ref.id), ...eventAssignedUserIds(event)])],
    group_ids: [...new Set(refs.filter((ref) => ref.kind === "resource_group").map((ref) => ref.id))]
  };
}

const same = (a: EventAssigneeIds, b: EventAssigneeIds) => [...a.user_ids].sort().join("|") === [...b.user_ids].sort().join("|") && [...a.group_ids].sort().join("|") === [...b.group_ids].sort().join("|");

/** The event's people changed: its open to-dos follow. Returns the ids of the to-dos it changed. */
export async function syncEventTodoAssignees(orgId: string, projectId: string, before: unknown, after: unknown) {
  const eventId = text(obj(after).id || obj(before).id);
  if (!orgId || !projectId || !eventId) return [];
  const [was, now] = await Promise.all([eventAssigneeIds(before), eventAssigneeIds(after)]);
  if (same(was, now)) return [];
  const [{ listNodeRecords }, { patchWorkNode }] = await Promise.all([import("./storage.js"), import("./service.js")]);
  const nodes = (await listNodeRecords(orgId, { project_id: projectId, open_only: true }) as JsonObject[])
    .filter((node) => node.show_in_todo_list === true && text(obj(node.metadata).event_id) === eventId && !DONE.has(text(node.status)));
  const changed: string[] = [];
  for (const node of nodes) {
    const metadata = obj(node.metadata);
    const stamped = obj(metadata.event_assignees);
    // Who it got from the event: as stamped, else (an older to-do) the event's people before this change.
    const from: EventAssigneeIds = Object.keys(stamped).length ? { user_ids: list(stamped.user_ids), group_ids: list(stamped.group_ids) } : was;
    const users = [...new Set([...list(node.assigned_user_ids).filter((id) => !from.user_ids.includes(id)), ...now.user_ids])];
    const groups = [...new Set([...list(node.assigned_resource_group_ids).filter((id) => !from.group_ids.includes(id)), ...now.group_ids])];
    try {
      await patchWorkNode(orgId, text(node.id), { assigned_user_ids: users, assigned_resource_group_ids: groups, metadata: { event_assignees: now } });
      changed.push(text(node.id));
    } catch (error) {
      console.error("event to-do reassignment failed", text(node.id), error);
    }
  }
  return changed;
}
