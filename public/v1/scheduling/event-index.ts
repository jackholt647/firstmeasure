import { eventAssigneeKeys } from "./event-model.js";

/**
 * The schedule event index: what one stored document contributes to it. See docs/architecture/schedule-events.md
 * ("The event index").
 *
 * Project events live in `project.data.events` and events with no project are `calendar_events` documents. Those
 * documents stay the store. The index is one row per event, written by the storage layer in the same transaction as
 * the document, so that "what is scheduled in this range" is answered by the events in the range instead of by reading
 * every project. Everything here is pure; the tables are in `event-index-postgres.ts` and readers use `event-store.ts`.
 */

type Json = Record<string, unknown>;

/** Bump when a row is derived differently. The backfill marker names the version it filled, so readers wait for a new one. */
export const SCHEDULE_INDEX_VERSION = 1;
/**
 * An event that holds more than this is `long`. A range read finds the others by when they start, looking back no
 * further than this before the range, and the few long ones through an index of their own. Changing it changes rows:
 * bump the version.
 */
export const SCHEDULE_INDEX_LONG_MS = 31 * 86_400_000;
export const SCHEDULE_INDEX_COLLECTIONS: readonly string[] = ["projects", "calendar_events"];
/** The project fields readers show beside an event. Kept on the row so a range read opens no project document. */
export const SCHEDULE_INDEX_PROJECT_FIELDS = ["title", "customer_name", "address"] as const;

export type ScheduleIndexRow = {
  /** Where the event sits in `project.data.events`; 0 for a calendar event. Readers return events in this order. */
  position: number;
  event_id: string;
  parent_event_id: string;
  /** The widest range any reader gives the event, in milliseconds, or null when it holds none. */
  start_ms: number | null;
  end_ms: number | null;
  /** Holds more than `SCHEDULE_INDEX_LONG_MS`. */
  is_long: boolean;
  /** `eventAssigneeKeys`: everyone on the event, as lower-cased `kind:id`. Only kept for an event that holds a range. */
  keys: string[];
  /** The event exactly as stored (for a calendar event, the document's `data`). */
  event: Json;
};

const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

/**
 * A range that contains the range every reader gives the event. Readers do not agree on the details (equipment still
 * honours a legacy `start` / `end` / `duration`), so a row holds the union and each reader applies its own rule to the
 * events a range read returns. An event no reader gives a range (unscheduled, cancelled, no start) has none.
 */
export function looseEventWindow(eventValue: unknown): { start: number; end: number } | null {
  const event = obj(eventValue);
  if (["unscheduled", "canceled", "cancelled"].includes(text(event.status).toLowerCase())) return null;
  const windows: Array<[number, number]> = [];
  const add = (startValue: unknown, endValue: unknown, durationValue: unknown) => {
    const start = Date.parse(text(startValue));
    if (!Number.isFinite(start)) return;
    const explicit = Date.parse(text(endValue));
    const end = Number.isFinite(explicit) && explicit > start ? explicit : start + Math.max(1, Number(durationValue || 60)) * 60000;
    if (Number.isFinite(end)) windows.push([start, end]);
  };
  // scheduling/event-model.ts eventWindow and assignees/roster.ts eventWindow.
  add(event.start_at, event.end_at, event.duration_minutes);
  // equipment/service.ts eventWindow.
  add(event.start_at || event.start, event.end_at || event.end, event.duration_minutes || event.duration);
  if (!windows.length) return null;
  return { start: Math.min(...windows.map((window) => window[0])), end: Math.max(...windows.map((window) => window[1])) };
}

function row(position: number, eventId: string, event: Json): ScheduleIndexRow {
  const window = looseEventWindow(event);
  return {
    position, event_id: eventId, parent_event_id: text(event.parent_event_id),
    start_ms: window ? Math.floor(window.start) : null, end_ms: window ? Math.ceil(window.end) : null,
    is_long: !!window && Math.ceil(window.end) - Math.floor(window.start) > SCHEDULE_INDEX_LONG_MS,
    keys: window ? eventAssigneeKeys({ ...event, id: eventId }) : [],
    event
  };
}

/** The project fields kept beside each of its events. Null for a calendar event. */
export function scheduleIndexProject(collection: string, document: unknown): Json | null {
  if (collection !== "projects") return null;
  const data = obj(obj(document).data);
  const project: Json = {};
  for (const field of SCHEDULE_INDEX_PROJECT_FIELDS) if (data[field] !== undefined && data[field] !== null) project[field] = data[field];
  return project;
}

/** The index rows of one stored document: every entry of a project's `events`, or the calendar event itself. */
export function scheduleIndexRows(collection: string, document: unknown): ScheduleIndexRow[] {
  const stored = obj(document);
  if (!document || !SCHEDULE_INDEX_COLLECTIONS.includes(collection)) return [];
  const data = obj(stored.data);
  if (collection === "calendar_events") return [row(0, text(stored.id), data)];
  return (Array.isArray(data.events) ? data.events : []).map((entry, position) => row(position, text(obj(entry).id), obj(entry)));
}

/**
 * What the index holds for a document, as one string. Two documents with the same signature have the same rows, so a
 * write that changes nothing about the schedule (most project saves) touches no index row.
 */
export function scheduleIndexSignature(collection: string, document: unknown): string {
  if (!document) return "";
  return JSON.stringify([scheduleIndexProject(collection, document), scheduleIndexRows(collection, document).map((entry) => entry.event)]);
}
