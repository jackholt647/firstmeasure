import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { listDocuments, mutatePlatformConfiguration, readPlatformConfiguration } from "../platform/storage.js";
import { SCHEDULE_INDEX_VERSION } from "./event-index.js";
import { eventWindow } from "./event-model.js";
import type { ScheduleIndexProgress, ScheduleRangeQuery, ScheduleSources } from "./event-index-postgres.js";

/**
 * Where readers get schedule events from (docs/architecture/schedule-events.md, "The event index").
 *
 * `scheduleSources` answers with the project and calendar event documents a reader would have listed, cut down to the
 * events that can matter to it: read from the index when it is complete, and otherwise the documents themselves, read
 * whole, exactly as before the index existed. A reader loops over the answer the same way in both cases and applies
 * its own rules to every event, so the index only has to return at least the events those rules would keep.
 *
 * The index is complete once its backfill has been recorded for this version of the rows. Until then, and always on
 * local file storage, every read is the document scan.
 */
const CONFIGURATION = "schedule_events_index";
const RECHECK_MS = 15_000;

let complete = false;
let checkedAt = 0;
let forcedScan = false;

/** Whether range reads use the index. Once true it stays true for the process. */
export async function scheduleIndexReady() {
  if (forcedScan || !isFirstMeasurePostgresEnabled()) return false;
  if (complete) return true;
  if (Date.now() - checkedAt < RECHECK_MS) return false;
  const state = await readPlatformConfiguration(CONFIGURATION).catch(() => null);
  checkedAt = Date.now();
  complete = Number(state?.version || 0) === SCHEDULE_INDEX_VERSION && !!state?.completed_at;
  return complete;
}

/** Every project and calendar event document, as a reader listed them before the index. */
export async function scanScheduleSources(orgId: string): Promise<ScheduleSources> {
  const projects = await listDocuments(orgId, "projects");
  const calendar = await listDocuments(orgId, "calendar_events").catch(() => []);
  return { projects: projects as unknown as ScheduleSources["projects"], calendar: calendar as unknown as ScheduleSources["calendar"] };
}

/**
 * The documents holding the events asked for. `query` left out, or a range that is not a finite pair, reads everything.
 * The answer always contains every event in the range (that names one of `keys`, when given) and every event in `also`;
 * it may contain more, so callers keep their own checks.
 */
export async function scheduleSources(orgId: string, query?: ScheduleRangeQuery | null): Promise<ScheduleSources> {
  if (!query || !Number.isFinite(query.from) || !Number.isFinite(query.until) || !(await scheduleIndexReady())) return scanScheduleSources(orgId);
  return (await import("./event-index-postgres.js")).readScheduleIndex(orgId, query);
}

/**
 * Events as a plan would leave them: a project's whole list, or a calendar event (null when it goes). Checks run over
 * several planned moves at once read the schedule with these in place of what is stored (scheduling/changes.ts).
 */
export type ScheduleOverlay = { projects: Map<string, { title: string; data: Record<string, unknown>; events: Record<string, unknown>[] }>; calendar: Map<string, Record<string, unknown> | null> };
export function overlaySources(sources: ScheduleSources, overlay?: ScheduleOverlay | null): ScheduleSources {
  if (!overlay || (!overlay.projects.size && !overlay.calendar.size)) return sources;
  const known = new Set(sources.projects.map((document) => document.id));
  return {
    projects: [
      ...sources.projects.map((document) => (overlay.projects.has(document.id) ? { ...document, data: { ...document.data, events: overlay.projects.get(document.id)!.events } } : document)),
      ...[...overlay.projects].filter(([id]) => !known.has(id)).map(([id, planned]) => ({ id, data: { title: planned.title, events: planned.events } }))
    ],
    calendar: [...sources.calendar.filter((document) => !overlay.calendar.has(document.id)), ...[...overlay.calendar].flatMap(([id, data]) => (data ? [{ id, data }] : []))]
  };
}

/** The longest range one calendar read may ask for. */
export const MAX_SCHEDULE_RANGE_DAYS = 400;

/**
 * The calendar's range read: every event that holds part of `[from, until)` (`eventWindow`, so unscheduled and
 * cancelled events are left out), grouped as the documents that store them and in `listDocuments` order. A project
 * comes with the fields a calendar shows beside its events and nothing else. The answer is the same whether the index
 * or the documents were read; `indexed` only says which.
 */
export async function readScheduleRange(orgId: string, from: number, until: number) {
  const indexed = await scheduleIndexReady();
  const sources = await scheduleSources(orgId, { from, until });
  const inRange = (event: unknown) => { const window = eventWindow(event); return !!window && window.start < until && from < window.end; };
  const projects = sources.projects.map((document) => {
    const data: Record<string, unknown> = document.data && typeof document.data === "object" ? document.data : {};
    const fields: Record<string, unknown> = {};
    for (const field of ["title", "customer_name", "address"]) if (data[field] !== undefined && data[field] !== null) fields[field] = data[field];
    return { id: document.id, data: { ...fields, events: (Array.isArray(data.events) ? data.events : []).filter(inRange) } };
  }).filter((document) => document.data.events.length);
  const calendar = sources.calendar.map((document) => ({ id: document.id, data: document.data })).filter((document) => inRange({ ...document.data, id: document.id }));
  return { indexed, projects, calendar };
}

/**
 * Writes the rows of every document stored before the index existed and then records it as complete, which is what
 * moves readers onto it. Run it once every API and worker process is on code that writes the index: a process on
 * older code stores events without rows. Safe on live data and safe to run again; it rewrites only rows that differ.
 */
export async function runScheduleIndexBackfill(options: { organizationId?: string; batchSize?: number; markComplete?: boolean; onBatch?: (progress: ScheduleIndexProgress) => void } = {}) {
  if (!isFirstMeasurePostgresEnabled()) return { organizations: 0, documents: 0, events: 0, mismatched: 0, orphaned: 0, examples: [], completed: false, skipped: "The schedule event index exists on PostgreSQL only." };
  const started = new Date().toISOString();
  const { walkScheduleIndex } = await import("./event-index-postgres.js");
  await (await import("../platform/storage_postgres.js")).ensurePostgresPlatformStorage();
  const progress = await walkScheduleIndex("write", options);
  if (options.markComplete === false || options.organizationId) return { ...progress, completed: false };
  const { examples: _examples, ...counts } = progress;
  await mutatePlatformConfiguration(CONFIGURATION, (current) => ({ ...(current || {}), version: SCHEDULE_INDEX_VERSION, started_at: started, completed_at: new Date().toISOString(), ...counts }));
  checkedAt = 0;
  return { ...progress, completed: true };
}

/** One organization's rows, for a store that wrote its documents without the storage layer (an organization copy). */
export async function rebuildOrganizationScheduleIndex(orgId: string) {
  return runScheduleIndexBackfill({ organizationId: orgId, markComplete: false });
}

/**
 * Compares every row with the document it was made from and changes nothing. `mismatched` and `orphaned` are zero when
 * the index is exact; `examples` names up to twenty documents that are not.
 */
export async function verifyScheduleIndex(options: { organizationId?: string; batchSize?: number } = {}) {
  if (!isFirstMeasurePostgresEnabled()) return { organizations: 0, documents: 0, events: 0, mismatched: 0, orphaned: 0, examples: [], ok: true };
  await (await import("../platform/storage_postgres.js")).ensurePostgresPlatformStorage();
  const progress = await (await import("./event-index-postgres.js")).walkScheduleIndex("verify", options);
  return { ...progress, ok: progress.mismatched === 0 && progress.orphaned === 0 };
}

/** Takes readers off the index and forgets the completion marker, until the backfill is run again. For a rollback. */
export async function markScheduleIndexIncomplete(reason: string) {
  await mutatePlatformConfiguration(CONFIGURATION, (current) => ({ ...(current || {}), completed_at: "", cleared_at: new Date().toISOString(), cleared_reason: reason }));
  complete = false; checkedAt = 0;
}

export function resetScheduleIndexStateForTests(options: { forceScan?: boolean } = {}) {
  complete = false; checkedAt = 0; forcedScan = options.forceScan === true;
}
