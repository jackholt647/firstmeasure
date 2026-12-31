import type { JsonObject } from "../platform/storage.js";
import { zonedInstant, zonedParts } from "../platform/timezone.js";
import { eventIsFixed, eventIsLocked, eventWindow } from "./event-model.js";

/**
 * What moving one item does to the items linked to it with `depends_on` (docs/architecture/schedule-events.md). The
 * server twin of `dependencyRescheduleImpact` in libraries/platform-scheduling/platform-scheduling.js: the page works
 * it out while something is dragged, the published schedule changes work it out here, and
 * tests/schedule-changes.test.ts holds the two to the same answer. Pure.
 *
 * Followers are pushed later only when the new range breaks their link, never pulled earlier; what comes before is
 * pulled earlier only when the moved item now starts before it allows. Whole-day items land on days, timed ones keep
 * their time of day. Locked and finished items never move and are returned in `blocked`.
 */
type Window = { start: number; end: number };
export type LinkType = "finish_to_start" | "start_to_start" | "finish_to_finish";
export type EventLink = { id: string; event_id: string; type: LinkType; lag_minutes: number };
export type LinkImpact = { moved: Map<string, Window>; blocked: Array<{ event: JsonObject; related_id: string; direction: "successor" | "predecessor"; reason: "locked" | "completed" }> };
type Edge = { from: string; to: string; type: LinkType; lag_minutes: number };
type Span = { all_day: boolean; days: number; minutes: number; time_of_day: number };

const MINUTE = 60_000;
const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const TYPES: LinkType[] = ["finish_to_start", "start_to_start", "finish_to_finish"];

export function eventLinks(eventValue: unknown): EventLink[] {
  const event = obj(eventValue);
  return list(event.depends_on || obj(event.metadata).depends_on).map((raw, index): EventLink => {
    if (typeof raw === "string") return { id: `dep_${index + 1}`, event_id: text(raw), type: "finish_to_start", lag_minutes: 0 };
    const input = obj(raw), type = text(input.type || input.kind).toLowerCase().replace(/-/g, "_") as LinkType;
    return { id: text(input.id) || `dep_${index + 1}`, event_id: text(input.event_id || input.predecessor_id), type: TYPES.includes(type) ? type : "finish_to_start", lag_minutes: Math.round(Number(input.lag_minutes ?? Number(input.lag_days || 0) * 1440) || 0) };
  }).filter((link) => link.event_id);
}

/** Whether `id` would wait on itself if it waited on `afterId`. */
export function linkWouldCircle(events: unknown[], id: string, afterId: string) {
  const byId = new Map(events.map((event) => [text(obj(event).id), event]));
  const seen = new Set<string>();
  const reaches = (from: string): boolean => from === id || (!seen.has(from) && !!seen.add(from) && eventLinks(byId.get(from)).some((link) => reaches(link.event_id)));
  return reaches(afterId);
}

// ---- Days in the company's time zone ----
const dayAt = (at: number, days: number, minute: number, timezone: string) => {
  const parts = zonedParts(new Date(at), timezone), day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return zonedInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(minute / 60), minute % 60, timezone).getTime();
};
const minuteOfDay = (at: number, timezone: string) => { const parts = zonedParts(new Date(at), timezone); return parts.hour * 60 + parts.minute; };
/** The same time of day, whole days later or earlier. */
export const shiftLocalDays = (at: number, days: number, timezone: string) => dayAt(at, days, minuteOfDay(at, timezone), timezone) + (at % MINUTE);
export const eventIsAllDay = (eventValue: unknown, timezone: string) => {
  const event = obj(eventValue);
  if (event.all_day === true || event.all_day === false) return event.all_day;
  const granularity = text(event.schedule_granularity).toLowerCase();
  if (granularity === "date" || granularity === "time") return granularity === "date";
  const window = eventWindow(event);
  return !!window && window.end > window.start && minuteOfDay(window.start, timezone) === 0 && minuteOfDay(window.end, timezone) === 0;
};
function spanOf(event: JsonObject, window: Window, timezone: string): Span {
  const allDay = eventIsAllDay(event, timezone), minutes = Math.max(1, Math.round((window.end - window.start) / MINUTE));
  if (!allDay) return { all_day: false, days: minutes / 1440, minutes, time_of_day: minuteOfDay(window.start, timezone) };
  const days = Math.max(1, Math.round(minutes / 1440));
  return { all_day: true, days, minutes: days * 1440, time_of_day: 0 };
}
const endOf = (start: number, span: Span, timezone: string) => (span.all_day ? shiftLocalDays(start, span.days, timezone) : start + span.minutes * MINUTE);

function earliestStart(edge: Edge, before: Window, span: Span, timezone: string) {
  const lag = edge.lag_minutes * MINUTE;
  const base = edge.type === "start_to_start" ? before.start + lag : edge.type === "finish_to_finish" ? before.end + lag - span.minutes * MINUTE : before.end + lag;
  const sameDay = dayAt(base, 0, span.time_of_day, timezone);
  return sameDay >= base ? sameDay : dayAt(base, 1, span.time_of_day, timezone);
}
function latestStart(edge: Edge, after: Window, span: Span, timezone: string) {
  const lag = edge.lag_minutes * MINUTE;
  const limit = edge.type === "start_to_start" ? after.start - lag + span.minutes * MINUTE : edge.type === "finish_to_finish" ? after.end - lag : after.start - lag;
  if (span.all_day) return dayAt(limit, -span.days, 0, timezone);
  const latest = limit - span.minutes * MINUTE, sameDay = dayAt(latest, 0, span.time_of_day, timezone);
  return sameDay <= latest ? sameDay : dayAt(latest, -1, span.time_of_day, timezone);
}

/** `events` are a project's events with the moved one already in its new range. */
export function linkedMoves(events: unknown[], movedId: string, timezone: string): LinkImpact {
  const byId = new Map(events.map((event) => [text(obj(event).id), obj(event)]));
  const edges: Edge[] = [...byId].flatMap(([to, event]) => eventLinks(event).filter((link) => byId.has(link.event_id)).map((link) => ({ from: link.event_id, to, type: link.type, lag_minutes: link.lag_minutes })));
  const moved = new Map<string, Window>(), blocked: LinkImpact["blocked"] = [];
  const windowOf = (id: string) => moved.get(id) || eventWindow(byId.get(id));
  const place = (id: string, start: number, span: Span) => { moved.set(id, { start, end: endOf(start, span, timezone) }); };
  const block = (id: string, related: string, direction: "successor" | "predecessor") => {
    const event = byId.get(id)!;
    if (!blocked.some((entry) => text(entry.event.id) === id)) blocked.push({ event, related_id: related, direction, reason: eventIsLocked(event) ? "locked" : "completed" });
  };
  const budget = Math.max(8, edges.length * 4);
  for (let steps = 0, queue = [movedId]; queue.length && steps < budget; steps += 1) {
    const id = queue.shift()!, range = windowOf(id);
    if (range) for (const edge of edges.filter((entry) => entry.from === id && entry.to !== movedId)) {
      const own = windowOf(edge.to), event = byId.get(edge.to)!;
      if (!own) continue;
      const span = spanOf(event, own, timezone), earliest = earliestStart(edge, range, span, timezone);
      if (own.start >= earliest) continue;
      if (eventIsFixed(event)) { block(edge.to, id, "successor"); continue; }
      place(edge.to, earliest, span); queue.push(edge.to);
    }
  }
  for (let steps = 0, queue = [movedId]; queue.length && steps < budget; steps += 1) {
    const id = queue.shift()!, range = windowOf(id);
    if (range) for (const edge of edges.filter((entry) => entry.to === id && entry.from !== movedId)) {
      if (moved.has(edge.from)) continue;
      const own = windowOf(edge.from), event = byId.get(edge.from)!;
      if (!own) continue;
      const span = spanOf(event, own, timezone), latest = latestStart(edge, range, span, timezone);
      if (own.start <= latest) continue;
      if (eventIsFixed(event)) { block(edge.from, id, "predecessor"); continue; }
      place(edge.from, latest, span); queue.push(edge.from);
    }
  }
  return { moved, blocked };
}
