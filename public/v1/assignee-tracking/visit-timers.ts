/**
 * Visit timers started and stopped by location (docs/architecture/assignee-tracking.md, "Visit timers").
 *
 * An appointment type says how its visits are timed (`visit_timing` on the appointment configuration): `manual` (the
 * person presses I've arrived and Complete; the default), `location` (the phone's location starts each person's timer
 * when they arrive at the project and stops it when they leave) or `both` (whichever comes first). Each person on a
 * visit has their own timer, `visit_state.timers[userId]`, because the members of a group arrive and leave on their own
 * phones. The first arrival also moves the visit's workflow past On my way and I've arrived, as pressing would, without
 * texting the customer.
 *
 * It runs when a phone's batch is stored, for that person only, and uses the same geofence rules as the day view
 * (`geofenceVisits`): arriving needs a minute inside the project's geofence, and leaving is known once the phone has
 * been outside it for five minutes. Times are when it happened (the fixes), not when the batch arrived. When more than
 * one of the person's visits that have not started share that project around that time, none is started: they choose
 * by pressing I've arrived on the one they are doing, as Jobber asks.
 */
import { cleanPoints, DEFAULT_JOURNEY_OPTIONS, geofenceVisits, type Point } from "./core.js";
import { readPoints } from "./store.js";
import { looseEventWindow } from "../scheduling/event-index.js";
import { eventAssigneeKeys } from "../scheduling/event-model.js";

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {});
const text = (value: unknown) => String(value ?? "").trim();
const iso = (ms: number) => new Date(ms).toISOString();

export type VisitTiming = "manual" | "location" | "both";
export type TimerPoint = { lat: number; lng: number; acc: number | null };
export type PersonTimer = {
  arrived_at?: string; arrived_by?: "location" | "person"; arrived_point?: TimerPoint | null;
  left_at?: string; left_by?: "location" | "person"; left_point?: TimerPoint | null;
};
export type TimerCandidate = {
  project_id: string; event_id: string; title: string;
  start_ms: number; end_ms: number; lat: number; lng: number;
  /** This person's timer on the visit so far. */
  timer: PersonTimer;
  /** When the visit was completed (by anyone), if it was. */
  completed_ms: number | null;
};
export type TimerDecision = {
  project_id: string; event_id: string;
  arrive?: { at: string; point: TimerPoint };
  leave?: { at: string; point: TimerPoint };
};
export type TimerOutcome = { decisions: TimerDecision[]; ambiguous: Array<{ project_id: string; at: string; event_ids: string[] }> };

const HOUR = 3_600_000;
const CLOSED_STATUSES = new Set(["cancelled", "canceled", "deleted", "no_show"]);

export function visitTimingOf(event: unknown): VisitTiming {
  const value = text(obj(obj(event).appointment_configuration).visit_timing);
  return value === "location" || value === "both" ? value : "manual";
}

/** Whether an event names this person, directly or through one of their groups (`eventAssigneeKeys` form). Any kind
 *  of visit counts, not only production work. */
export function assigneeKeysFor(userId: string, groupIds: Iterable<string>) {
  return [`organization_user:${userId.toLowerCase()}`, ...[...groupIds].map((id) => `resource_group:${String(id).toLowerCase()}`)];
}
export function eventIsFor(event: unknown, keys: string[]) {
  const named = new Set(eventAssigneeKeys(event));
  return keys.some((key) => named.has(key));
}

/** This person's timer on a visit, with what a press recorded before timers existed read as theirs. */
export function personTimer(event: unknown, userId: string): PersonTimer {
  const state = obj(obj(event).visit_state || obj(obj(event).metadata).visit_state);
  return { ...obj(obj(state.timers)[userId]) } as PersonTimer;
}

const pointOf = (p: Point): TimerPoint => ({ lat: p.lat, lng: p.lng, acc: Number.isFinite(p.acc) ? p.acc : null });

/**
 * Which timers to start and stop from one person's cleaned fixes. Pure: the caller reads the visits and writes the
 * answer. A visit is matched when its arrival falls between two hours before the appointment starts and two hours after
 * it ends.
 */
export function decideVisitTimers(candidates: TimerCandidate[], points: Point[], options: { radius_m: number; merge_s?: number; window_ms?: number }): TimerOutcome {
  const merge = options.merge_s ?? 300, window = options.window_ms ?? 2 * HOUR;
  const decisions: TimerDecision[] = [];
  const ambiguous: TimerOutcome["ambiguous"] = [];
  const byProject = new Map<string, TimerCandidate[]>();
  for (const candidate of candidates) byProject.set(candidate.project_id, [...(byProject.get(candidate.project_id) || []), candidate]);
  const lastFix = points.length ? points[points.length - 1]!.t : -Infinity;
  for (const [projectId, list] of byProject) {
    const fence = { project_id: projectId, lat: list[0]!.lat, lng: list[0]!.lng, radius_m: options.radius_m };
    const visits = geofenceVisits(points, [fence], { merge_s: merge, min_s: 60 });
    const used = new Set<string>();
    for (const visit of visits) {
      const arrived = Date.parse(visit.arrived_at), left = Date.parse(visit.left_at);
      const eligible = list.filter((c) => !used.has(c.event_id) && arrived >= c.start_ms - window && arrived <= c.end_ms + window && (c.completed_ms === null || c.completed_ms > arrived));
      // A timer already running on one of them is this stay; otherwise exactly one visit that has not started.
      let match = eligible.find((c) => c.timer.arrived_at && !c.timer.left_at) || null;
      if (!match) {
        const unstarted = eligible.filter((c) => !c.timer.arrived_at);
        if (unstarted.length > 1) { ambiguous.push({ project_id: projectId, at: visit.arrived_at, event_ids: unstarted.map((c) => c.event_id) }); continue; }
        match = unstarted[0] || null;
      }
      if (!match) continue;
      used.add(match.event_id);
      const inside = points.filter((p) => p.t >= arrived && p.t <= left);
      const decision: TimerDecision = { project_id: projectId, event_id: match.event_id };
      if (!match.timer.arrived_at) decision.arrive = { at: visit.arrived_at, point: pointOf(inside[0]!) };
      const closed = lastFix > left + merge * 1000;
      const stoppedFirst = match.completed_ms !== null && match.completed_ms <= left;
      if (closed && !match.timer.left_at && !stoppedFirst) decision.leave = { at: visit.left_at, point: pointOf(inside[inside.length - 1]!) };
      if (decision.arrive || decision.leave) decisions.push(decision);
    }
  }
  return { decisions, ambiguous };
}

/** The visit state after this person's timer changed; the first arrival also moves the workflow on. */
export function applyTimerDecision(stateValue: unknown, userId: string, decision: TimerDecision, nowIso: string) {
  const state = obj(stateValue);
  const timers = { ...obj(state.timers) };
  const mine = { ...obj(timers[userId]) } as PersonTimer;
  let changed = false;
  if (decision.arrive && !mine.arrived_at) { Object.assign(mine, { arrived_at: decision.arrive.at, arrived_by: "location", arrived_point: decision.arrive.point }); changed = true; }
  if (decision.leave && !mine.left_at) { Object.assign(mine, { left_at: decision.leave.at, left_by: "location", left_point: decision.leave.point }); changed = true; }
  if (!changed) return { state: null, firstArrival: false };
  timers[userId] = mine;
  const next: Obj = { ...state, timers, updated_at: nowIso };
  const firstArrival = !!decision.arrive && !text(state.arrived_at);
  if (firstArrival) {
    const at = decision.arrive!.at;
    const completed = new Set([...(Array.isArray(state.completed_step_ids) ? state.completed_step_ids : []).map(text).filter(Boolean), "en_route", "arrived"]);
    const results = { ...obj(state.step_results) };
    if (!results.en_route) results.en_route = { transition: "en_route", completed_at: at, skipped: true, source: "location", user_id: userId };
    if (!results.arrived) results.arrived = { transition: "arrived", completed_at: at, source: "location", user_id: userId };
    const status = text(state.status);
    Object.assign(next, {
      status: ["", "scheduled", "en_route", "in_progress"].includes(status) ? "arrived" : status,
      arrived_at: at, arrived_by: "location", started_at: text(state.started_at) || at,
      completed_step_ids: [...completed], step_results: results, current_step_id: ""
    });
  }
  return { state: next, firstArrival };
}

const lastRun = new Map<string, number>();

/**
 * Starts and stops this person's location-timed visits from their stored fixes. Called after a phone's batch is
 * stored; at most once a minute per person. Never throws into the upload: a failure leaves the timers as they were.
 */
export async function runVisitTimers(orgId: string, userId: string, settings: { geofence_m: number; max_accuracy_m: number }, nowMs = Date.now(), options: { force?: boolean } = {}) {
  const key = `${orgId}:${userId}`;
  if (!options.force && nowMs - (lastRun.get(key) || 0) < 60_000) return { skipped: "recent" as const, decisions: [], ambiguous: [] };
  lastRun.set(key, nowMs);
  const [{ scheduleSources }, { activeResourceGroupIdsForUser }, { readDocuments }, { projectSatellitePoint }] = await Promise.all([
    import("../scheduling/event-store.js"), import("../workforce/assignment_scope.js"), import("../platform/storage.js"), import("../projects/satellite-media.js")
  ]);
  const groupIds = await activeResourceGroupIdsForUser(orgId, userId);
  const keys = assigneeKeysFor(userId, groupIds);
  const from = nowMs - 14 * HOUR, until = nowMs + 2 * HOUR;
  const sources = await scheduleSources(orgId, { from, until, keys });
  const wanted: Array<{ project_id: string; event: Obj }> = [];
  for (const document of sources.projects) {
    const project: Obj = { id: text(document.id), ...obj(document.data) };
    for (const event of Array.isArray(project.events) ? project.events : []) {
      const e = obj(event);
      if (!eventIsFor(e, keys)) continue;
      if (visitTimingOf(e) === "manual" || CLOSED_STATUSES.has(text(e.status).toLowerCase())) continue;
      const range = looseEventWindow(e);
      if (!range || range.end < from || range.start > until) continue;
      wanted.push({ project_id: text(project.id), event: e });
    }
  }
  if (!wanted.length) return { decisions: [], ambiguous: [] };
  const projectIds = [...new Set(wanted.map((w) => w.project_id))];
  const documents = await readDocuments(orgId, "projects", projectIds);
  const located = new Map<string, { lat: number; lng: number }>();
  documents.forEach((document, index) => {
    if (!document) return;
    const point = projectSatellitePoint({ id: projectIds[index], ...obj(document.data) } as never);
    if (point) located.set(projectIds[index]!, { lat: point.lat, lng: point.lng });
  });
  const candidates: TimerCandidate[] = [];
  for (const { project_id, event } of wanted) {
    const where = located.get(project_id);
    if (!where) continue;
    const range = looseEventWindow(event)!;
    const state = obj(event.visit_state || obj(event.metadata).visit_state);
    const completed = Date.parse(text(state.completed_at));
    candidates.push({ project_id, event_id: text(event.id), title: text(event.title), start_ms: range.start, end_ms: range.end, lat: where.lat, lng: where.lng,
      timer: personTimer(event, userId), completed_ms: Number.isFinite(completed) ? completed : null });
  }
  if (!candidates.length) return { decisions: [], ambiguous: [] };
  const earliest = Math.min(...candidates.map((c) => c.start_ms)) - 2 * HOUR;
  // A phone may send fixes up to ten minutes ahead of the server clock (service.ts, MAX_FUTURE_MS).
  const raw = (await readPoints(orgId, [userId], Math.max(earliest, nowMs - 20 * HOUR), nowMs + 15 * 60_000)).get(userId) || [];
  const points = cleanPoints(raw as Point[], { ...DEFAULT_JOURNEY_OPTIONS, max_accuracy_m: settings.max_accuracy_m }).kept;
  const outcome = decideVisitTimers(candidates, points, { radius_m: settings.geofence_m });
  for (const decision of outcome.decisions) await writeDecision(orgId, userId, decision, nowMs);
  return outcome;
}

async function writeDecision(orgId: string, userId: string, decision: TimerDecision, nowMs: number) {
  const [{ updateProjectData }, { withChangeSource }, { emitWorkEvent }] = await Promise.all([
    import("../platform/project_document_mutation.js"), import("../history/source.js"), import("../work/engine.js")
  ]);
  const nowIso = iso(nowMs);
  let firstArrival = false, branchId = "default", typeId = "";
  await withChangeSource({ kind: "automation", user_id: userId, tool: "visit_timer_location" }, () => updateProjectData(orgId, decision.project_id, (data) => {
    const events = (Array.isArray(data.events) ? data.events : []).map(obj);
    const index = events.findIndex((e) => text(e.id) === decision.event_id);
    if (index < 0) return null;
    const event = events[index]!;
    const applied = applyTimerDecision(event.visit_state || obj(event.metadata).visit_state, userId, decision, nowIso);
    if (!applied.state) return null;
    firstArrival = applied.firstArrival;
    branchId = text(data.branch_id) || "default";
    typeId = text(event.event_type_default_id);
    events[index] = { ...event, visit_state: applied.state } as never;
    return { ...data, events, updated_at: nowIso } as never;
  }));
  if (firstArrival) {
    // The same key a press of I've arrived uses, so a press afterwards adds nothing.
    await emitWorkEvent({
      organization_id: orgId, branch_id: branchId, project_id: decision.project_id, type: "project.event.started",
      idempotency_key: `project.event.started:${decision.event_id}:arrived`,
      payload: { event_id: decision.event_id, event_type_default_id: typeId, visit_step_id: "arrived", source: "location" },
      context: { actor_user_id: userId }
    } as never);
  }
}

/** For tests: forget when each person last ran. */
export function resetVisitTimerThrottle() { lastRun.clear(); }
