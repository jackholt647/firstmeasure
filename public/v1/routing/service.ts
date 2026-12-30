/* One day's routes: how long the drives between its visits take, and a plan of who should go to which.
 *
 * A plan changes who goes, never when: the times were promised. It only reads. Applying it is the ordinary reassign
 * write for each of `changes` (docs/architecture/schedule-views.md, "Plan route"), so history, notifications, overlap
 * rules and undo are the same as for a visit handed over by hand.
 *
 * Who may take a visit comes from what already decides it elsewhere: the event type's assignment policy, the branch
 * and departments, working hours and time off (assignees/availability.ts), and every other thing they hold that day.
 */

import type { PlatformAuthContext } from "../platform/auth.js";
import { PlatformError } from "../platform/errors.js";
import { readBranchModule, readDocument, type JsonObject } from "../platform/storage.js";
import { addDays, loadAvailabilityContext, localInstant, resolveFor } from "../assignees/availability.js";
import { projectSatellitePoint } from "../projects/satellite-media.js";
import { eventAssigneeKeys, eventIsFixed, eventIsLocked, eventIsSpan, eventParentId, eventWindow } from "../scheduling/event-model.js";
import { scheduleSources } from "../scheduling/event-store.js";
import { assigneeCapacities } from "../scheduling/occupancy.js";
import { listAssigneeRecords } from "../assignees/base.js";
import { assignmentPolicyForEventType, filterAssignableSubjects } from "../workforce/assignability.js";
import { branchScope, canManageBranches, canSeeBranches } from "../workforce/branch-scope.js";
import { listAssignableResources } from "../workforce/service.js";
import { optimizeRoutes, type RoutingStop, type RoutingSubject } from "./optimizer.js";
import { addProjectTravelTimes, travelConfigFromScheduling, travelLegMinutes, type TravelStop } from "./travel_legs.js";

const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const texts = (value: unknown) => (Array.isArray(value) ? value : []).map(text).filter(Boolean);

/** Moving a visit to someone else has to save more driving than this: two people hear about every change. */
const CHANGE_WORTH_MINUTES = 5;
/** More visits in a day than this and the pairs of drives are not all sent. */
const MAX_TRAVEL_STOPS = 200;

type DayStop = {
  id: string; event: JsonObject; project_id: string; project_title: string; branch_id: string;
  start: number; end: number; all_day: boolean; place: TravelStop; holders: string[];
};

function usableAddress(...candidates: unknown[]) {
  return candidates.map(text).find((value) => value && !/^(?:no|missing|unknown|n\/?a)(?:\s+address)?(?:\s+yet)?$/i.test(value)) || "";
}
const eventTypeIdOf = (event: JsonObject) => text(event.event_type_default_id || event.type_id || event.event_type_id);
const isAllDay = (event: JsonObject) => event.all_day === true || text(event.schedule_granularity).toLowerCase() === "date";
/** Production work, deliveries, equipment and anything placed against a job follow the job: they are never handed around. */
function isVisit(event: JsonObject, eventType: JsonObject) {
  const typeId = eventTypeIdOf(event);
  const kind = text(eventType.kind || eventType.category || eventType.base_type).toLowerCase();
  return !["project_work", "material_delivery", "equipment"].includes(typeId) && !["project_work", "production"].includes(kind)
    && !text(event.resource_type) && !eventParentId(event) && !eventIsSpan(event);
}

/** Everything scheduled on one local day, and what the drives between it take. */
async function loadDay(orgId: string, date: string, branchId: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new PlatformError("routing_date_required", 400, "Give the day as YYYY-MM-DD.");
  const availability = await loadAvailabilityContext(orgId, branchId);
  const from = localInstant(date, 0, availability.timezone), until = localInstant(addDays(date, 1), 0, availability.timezone);
  const [sources, module] = await Promise.all([scheduleSources(orgId, { from, until }), readBranchModule(orgId, branchId, "scheduling").catch(() => null)]);
  const scheduling = obj(obj(module).data);
  const stored = new Map<string, number>();
  const stops: DayStop[] = [];
  const add = (event: JsonObject, project: JsonObject | null, projectId: string) => {
    const window = eventWindow(event), id = text(event.id);
    // A span only holds the range of the items under it, but a crew on it is busy all the same.
    if (!id || !window || window.start >= until || window.end <= from) return;
    const point = project ? projectSatellitePoint(project) : null;
    const manifest = obj(project?.manifest);
    stops.push({
      id, event, project_id: projectId, project_title: text(project?.title || project?.customer_name || event.title), branch_id: text(project?.branch_id || event.branch_id) || "default",
      start: window.start, end: window.end, all_day: isAllDay(event), holders: eventAssigneeKeys(event),
      place: {
        address: project ? usableAddress(project.address, project.project_address, project.property_address, project.formatted_address, manifest.address, event.project_address) : usableAddress(event.location),
        lat: point?.lat ?? null, lng: point?.lng ?? null
      }
    });
  };
  // The event index carries a project's title and address only; its map point and stored drive times are on the project.
  const projects = await Promise.all(sources.projects.map(async (document) => {
    const events = (Array.isArray(document.data.events) ? document.data.events : []).map(obj);
    const inDay = events.some((event) => { const window = eventWindow(event); return !!window && window.start < until && window.end > from; });
    if (!inDay) return null;
    const whole = await readDocument(orgId, "projects", document.id).then((found) => obj(found.data)).catch(() => obj(document.data));
    return { id: document.id, project: whole, events };
  }));
  for (const entry of projects) {
    if (!entry) continue;
    const { project, events } = entry;
    for (const event of events) add(event, project, entry.id);
    addProjectTravelTimes(stored, project);
  }
  for (const document of sources.calendar) add({ ...obj(document.data), id: document.id }, null, "");
  stops.sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));

  const config = travelConfigFromScheduling(scheduling);
  const placeOf = new Map(stops.map((stop) => [stop.id, stop.place]));
  const memo = new Map<string, { minutes: number; known: boolean }>();
  /** The drive between two stops. `known` is false when it is only the default for "somewhere". */
  const drive = (fromId: string, toId: string) => {
    const key = `${fromId}|${toId}`;
    let leg = memo.get(key);
    if (!leg) {
      const origin = placeOf.get(fromId), destination = placeOf.get(toId);
      const same = !!origin?.address && origin.address === destination?.address;
      const found = same ? null : travelLegMinutes(origin, destination, config, stored);
      leg = found ? { minutes: Math.round(found.minutes), known: found.source !== "fallback" } : { minutes: 0, known: true };
      memo.set(key, leg);
    }
    return leg;
  };
  return { date, from, until, availability, scheduling, config, stops, drive };
}

export type DayTravel = { ok: true; date: string; event_ids: string[]; minutes: Array<Array<number | null>> };

/** Minutes of driving between the day's visits (`minutes[from][to]`, `null` when a place is not known). Reads only. */
export async function readDayTravel(orgId: string, input: { date: string; branch_id?: string }, auth?: PlatformAuthContext | null): Promise<DayTravel> {
  const day = await loadDay(orgId, text(input.date), text(input.branch_id) || "default");
  const scope = auth ? branchScope(auth) : null;
  const visits = day.stops.filter((stop) => !stop.all_day && (!scope || canSeeBranches(scope, [stop.branch_id]))).slice(0, MAX_TRAVEL_STOPS);
  const minutes = visits.map((from) => visits.map((to) => { if (from === to) return 0; const leg = day.drive(from.id, to.id); return leg.known ? leg.minutes : null; }));
  return { ok: true, date: day.date, event_ids: visits.map((stop) => stop.id), minutes };
}

export type LeftOutReason = "locked" | "several_assignees" | "no_address" | "not_on_map" | "nobody_free";
export type RoutePlan = {
  ok: true;
  date: string;
  /** `no_travel_times`: no two of the day's visits have a known drive between them, so there is nothing to go by. */
  status: "ready" | "no_change" | "no_travel_times" | "no_visits";
  /** The day's driving as it is and as planned, for the same people. */
  drive_minutes: { before: number; after: number };
  changes: Array<{ event_id: string; project_id: string; project_title: string; start_at: string; end_at: string; from: string; to: string; to_name: string; event_revision: number }>;
  left_out: Array<{ event_id: string; project_id: string; project_title: string; reason: LeftOutReason }>;
  routes: Array<{ assignee: string; name: string; drive_minutes: number; stops: Array<{ event_id: string; drive_minutes: number | null }> }>;
};
export type RoutePlanInput = { date: string; /** Assignee keys who may be given visits. Left out: everyone. */ assignees?: string[]; branch_id?: string; now?: number };

export async function previewDayRoutes(orgId: string, input: RoutePlanInput, auth?: PlatformAuthContext | null): Promise<RoutePlan> {
  const branchId = text(input.branch_id) || "default";
  const [day, records, capacityOf] = await Promise.all([loadDay(orgId, text(input.date), branchId), listAssigneeRecords(orgId), assigneeCapacities(orgId)]);
  const now = input.now ?? Date.now();
  const scope = auth ? branchScope(auth) : null;
  const manageable = (branchIds: string[], everywhere = false) => !scope || canManageBranches(scope, branchIds, everywhere);
  const asked = input.assignees ? new Set(input.assignees.map((key) => key.toLowerCase())) : null;
  const active = records.filter((record) => !["archived", "disabled", "deleted"].includes(text(record.status).toLowerCase()));
  const people = new Map(active.map((record) => [record.key.toLowerCase(), record]));
  const open = new Set(active.filter((record) => (!asked || asked.has(record.key.toLowerCase())) && manageable(record.branch_ids, record.kind === "organization_connection")).map((record) => record.key.toLowerCase()));

  /* ---- Who may take a visit ---- */
  const catalogs = new Map<string, Awaited<ReturnType<typeof listAssignableResources>>["subjects"]>();
  const eligible = new Map<string, Set<string>>();
  const eventTypeOf = (event: JsonObject) => obj(obj(day.scheduling.event_types)[eventTypeIdOf(event)]);
  async function whoMayTake(stop: DayStop) {
    const typeId = eventTypeIdOf(stop.event), departments = texts(stop.event.department_ids);
    const cacheKey = JSON.stringify([stop.branch_id, typeId, departments]);
    if (eligible.has(cacheKey)) return eligible.get(cacheKey)!;
    if (!catalogs.has(stop.branch_id)) catalogs.set(stop.branch_id, (await listAssignableResources(orgId, stop.branch_id, { lean_users: true })).subjects);
    const allowed = filterAssignableSubjects(catalogs.get(stop.branch_id)! as JsonObject[], assignmentPolicyForEventType(eventTypeOf(stop.event), typeId)) as JsonObject[];
    const keys = new Set(allowed.map((subject) => `${text(subject.subject_type)}:${text(subject.id)}`.toLowerCase()).filter((key) => {
      const record = people.get(key);
      if (!record || !open.has(key)) return false;
      const elsewhere = record.kind === "organization_connection" ? record.branch_ids.length > 0 && !record.branch_ids.includes(stop.branch_id) : !record.branch_ids.includes(stop.branch_id);
      const otherDepartment = departments.length > 0 && record.department_ids.length > 0 && !record.department_ids.some((id) => departments.includes(id));
      return !elsewhere && !otherDepartment;
    }));
    eligible.set(cacheKey, keys);
    return keys;
  }

  /* ---- What can move, and what only takes up its person's time ---- */
  const left: RoutePlan["left_out"] = [];
  const movable = new Map<string, DayStop>();
  const leave = (stop: DayStop, reason: LeftOutReason) => left.push({ event_id: stop.id, project_id: stop.project_id, project_title: stop.project_title, reason });
  const isOpenVisit = (stop: DayStop) => !stop.all_day && !!stop.project_id && isVisit(stop.event, eventTypeOf(stop.event)) && stop.start >= Math.max(day.from, now)
    && !(eventIsFixed(stop.event) && !eventIsLocked(stop.event)) && manageable([stop.branch_id])
    && (!stop.holders.length || stop.holders.some((key) => open.has(key)));
  const visits = day.stops.filter(isOpenVisit);
  // A place is known when a drive to or from it is.
  const located = new Set(visits.filter((stop) => day.stops.some((other) => other !== stop && !other.all_day && other.place.address !== stop.place.address && (day.drive(other.id, stop.id).known || day.drive(stop.id, other.id).known))
    || (stop.place.lat !== null && stop.place.lng !== null)).map((stop) => stop.id));
  for (const stop of visits) {
    if (eventIsLocked(stop.event)) leave(stop, "locked");
    else if (stop.holders.length > 1) leave(stop, "several_assignees");
    else if (!stop.place.address && !located.has(stop.id)) leave(stop, "no_address");
    else if (!located.has(stop.id)) leave(stop, "not_on_map");
    else movable.set(stop.id, stop);
  }
  const answer = (status: RoutePlan["status"], rest: Partial<RoutePlan> = {}): RoutePlan => ({ ok: true, date: day.date, status, drive_minutes: { before: 0, after: 0 }, changes: [], left_out: left, routes: [], ...rest });
  if (!visits.length) return answer("no_visits");
  const placed = [...movable.values()];
  if (!placed.some((stop) => placed.some((other) => other !== stop && day.drive(stop.id, other.id).known))) return answer(placed.length === 1 && !left.length ? "no_change" : "no_travel_times");

  /* ---- The people taking part, and everyone made of the same people ---- */
  const takers = new Map<string, Set<string>>();
  for (const stop of placed) takers.set(stop.id, await whoMayTake(stop));
  const taking = new Set<string>([...placed.flatMap((stop) => [...takers.get(stop.id)!, ...stop.holders])].filter((key) => people.has(key)));
  const membership = active.filter((record) => record.traits.has_members).map((group) => ({ key: group.key.toLowerCase(), members: group.members.map((member) => `organization_user:${member.user_id}`.toLowerCase()) }));
  const shares = new Map<string, Set<string>>();
  const share = (a: string, b: string) => { if (!shares.has(a)) shares.set(a, new Set()); shares.get(a)!.add(b); };
  for (const group of membership) for (const member of group.members) if (taking.has(group.key) || taking.has(member)) { share(group.key, member); share(member, group.key); }
  const everyone = new Set([...taking, ...[...taking].flatMap((key) => [...(shares.get(key) || [])])]);
  // An assignee with several units can be in several places: one lane each.
  const lanesOf = new Map([...everyone].map((key) => {
    const at = key.indexOf(":"), record = people.get(key);
    const count = capacityOf(key.slice(0, at), record?.ref.id || key.slice(at + 1));
    return [key, Array.from({ length: count }, (_, index) => (index ? `${key}::${index + 1}` : key))] as const;
  }));
  const holderOfLane = new Map([...lanesOf].flatMap(([key, lanes]) => lanes.map((lane) => [lane, key] as const)));
  const window = { from: new Date(day.from).toISOString(), until: new Date(day.until).toISOString() };
  const subjects: RoutingSubject[] = [...lanesOf].flatMap(([key, lanes]) => {
    const resolved = resolveFor(day.availability, key, window);
    const available = resolved ? resolved.available.map((span) => [Date.parse(span.from), Date.parse(span.until)] as const) : undefined;
    const shares_with = [...(shares.get(key) || [])].flatMap((other) => lanesOf.get(other) || []);
    return lanes.map((id) => ({ id, ...(available ? { available } : {}), ...(open.has(key) ? {} : { closed: true }), ...(shares_with.length ? { shares_with } : {}) }));
  });

  /* ---- The day, as the optimizer reads it. A stop held by two people takes up both. ---- */
  const stops: RoutingStop[] = [], eventOf = new Map<string, DayStop>();
  const held = new Map<string, DayStop[]>();
  const laneFor = (key: string, stop: DayStop) => {
    const lanes = lanesOf.get(key)!;
    const lane = lanes.find((id) => !(held.get(id) || []).some((other) => stop.start < other.end && other.start < stop.end)) || lanes[0]!;
    held.set(lane, [...(held.get(lane) || []), stop]);
    return lane;
  };
  const push = (id: string, stop: DayStop, rest: Partial<RoutingStop>) => { eventOf.set(id, stop); stops.push({ id, start_ms: stop.start, end_ms: stop.end, ...rest }); };
  // What cannot move takes its lane first.
  for (const stop of day.stops) if (!movable.has(stop.id)) for (const key of stop.holders) if (lanesOf.has(key)) push(`${stop.id}@${key}`, stop, { subject_id: laneFor(key, stop), fixed: true });
  for (const stop of placed) push(stop.id, stop, {
    ...(stop.holders[0] && lanesOf.has(stop.holders[0]) ? { subject_id: laneFor(stop.holders[0], stop) } : {}),
    subject_ids: new Set([...takers.get(stop.id)!].flatMap((key) => lanesOf.get(key) || []))
  });
  // An all-day item has no place in the round: nothing drives to or from it.
  const travel = (fromId: string, toId: string) => { const from = eventOf.get(fromId)!, to = eventOf.get(toId)!; return from.all_day || to.all_day ? 0 : day.drive(from.id, to.id).minutes; };
  const result = optimizeRoutes(stops, subjects, travel, { slackMinutes: day.config.travel_slack_minutes, changeMinutes: CHANGE_WORTH_MINUTES, callInMinutes: 2 * day.config.default_travel_minutes });

  const changes = result.changes.map((change) => ({ stop: eventOf.get(change.stop_id)!, from: change.from ? holderOfLane.get(change.from)! : "", to: holderOfLane.get(change.to)! }))
    .filter((change) => change.from !== change.to)
    .map(({ stop, from, to }) => ({
      event_id: stop.id, project_id: stop.project_id, project_title: stop.project_title, start_at: new Date(stop.start).toISOString(), end_at: new Date(stop.end).toISOString(),
      from: from ? people.get(from)?.key || from : "", to: people.get(to)!.key, to_name: people.get(to)!.name, event_revision: Number(stop.event.event_revision || 0)
    }));
  for (const entry of result.unplaced) leave(eventOf.get(entry.stop_id)!, "nobody_free");

  /* ---- Driving, before and after, counted the same way: known drives between one person's stops ---- */
  const drives = (order: DayStop[]) => order.map((stop, index) => { if (!index) return null; const leg = day.drive(order[index - 1]!.id, stop.id); return leg.known ? leg.minutes : null; });
  const sum = (minutes: Array<number | null>) => minutes.reduce<number>((total, value) => total + (value || 0), 0);
  const today = new Map<string, DayStop[]>();
  for (const stop of stops) { const event = eventOf.get(stop.id)!; if (stop.subject_id && !event.all_day) today.set(stop.subject_id, [...(today.get(stop.subject_id) || []), event]); }
  const counted = (route: (typeof result.routes)[number]) => open.has(holderOfLane.get(route.subject_id)!);
  const before = result.routes.filter(counted).reduce((total, route) => total + sum(drives((today.get(route.subject_id) || []).sort((a, b) => a.start - b.start || a.end - b.end))), 0);
  const routes = result.routes.filter(counted).map((route) => {
    const order = route.stop_ids.map((id) => eventOf.get(id)!).filter((stop) => !stop.all_day);
    const minutes = drives(order), record = people.get(holderOfLane.get(route.subject_id)!)!;
    return { assignee: record.key, name: record.name, drive_minutes: sum(minutes), stops: order.map((stop, index) => ({ event_id: stop.id, drive_minutes: minutes[index]! })) };
  }).filter((route) => route.stops.length);
  return answer(changes.length ? "ready" : "no_change", { drive_minutes: { before, after: routes.reduce((total, route) => total + route.drive_minutes, 0) }, changes, routes });
}
