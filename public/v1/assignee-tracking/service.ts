/**
 * Assignee location tracking (docs/architecture/assignee-tracking.md): what a phone may send, what it is told to
 * do, and the day a manager sees.
 *
 * Recording happens only while the person is clocked in: the server keeps a fix only inside one of their shifts
 * (with a short grace either side), whatever the phone sends. The organization switch is the capability
 * `crew.location_tracking` (off by default, under the field app next to the time clock); people can be left out in the tracking settings.
 */
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { badRequest, notFound } from "../platform/errors.js";
import { listDocuments, type JsonObject } from "../platform/storage.js";
import { getWorkforceDatabase, listResourceGroupRows, patchResourceGroup, readResourceGroupKinds } from "../workforce/storage.js";
import { assignedProjectWorkEvents } from "../workforce/assignment_scope.js";
import { loadAssigneeDirectory } from "../assignees/directory.js";
import { projectSatellitePoint } from "../projects/satellite-media.js";
import { payeeScope } from "../payroll/payee-scope.js";
import {
  buildJourney, cleanPermission, cleanPoints, distanceMeters, geofenceVisits, groupColors, locateAt, memberShades, permissionState,
  stopForTime, UNGROUPED_PALETTE, validColor, DEFAULT_JOURNEY_OPTIONS, type Fence, type PermissionState, type Point, type Stop
} from "./core.js";
import { roadSnappingStatus, withStoredSnaps } from "./snap.js";
import { assigneeKeysFor, eventIsFor, personTimer, runVisitTimers, visitTimingOf } from "./visit-timers.js";
import { insertPoints, readPoints, readSettingsRow, readStatuses, recordStatus, writeSettingsRow, type StoredPoint } from "./store.js";

export const TRACKING_CAPABILITY = "crew.location_tracking";
/** The map lives in Timesheets: inside Payroll, or the Timesheets app when Payroll is off. Either one shows it. */
export const VIEWER_APPS = ["apps.payroll", "apps.timesheets"] as const;
export async function viewerAppOn(orgId: string) {
  for (const key of VIEWER_APPS) if (await isCapabilityEnabled(orgId, key).catch(() => false)) return true;
  return false;
}
const GRACE_MS = 2 * 60 * 1000;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 10 * 60 * 1000;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {};
const arr = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const text = (v: unknown) => String(v ?? "").trim();
const iso = (ms: number) => new Date(ms).toISOString();
const ids = (v: unknown) => [...new Set((Array.isArray(v) ? v : text(v).split(",")).map(text).filter(Boolean))];

/** Parses or answers 400 with what was wrong. */
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown, code: string): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw badRequest(code, parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ").slice(0, 500));
  return parsed.data;
}

// Settings --------------------------------------------------------------------------------------------------------

export const settingsSchema = z.object({
  retention_days: z.number().int().min(7).max(730),
  excluded_user_ids: z.array(z.string().trim().min(1).max(200)).max(5000),
  geofence_m: z.number().int().min(30).max(2000),
  record_breaks: z.boolean(),
  sampling: z.object({
    moving_interval_s: z.number().int().min(5).max(600),
    still_interval_s: z.number().int().min(30).max(3600),
    distance_filter_m: z.number().int().min(5).max(500),
    max_accuracy_m: z.number().int().min(10).max(1000),
    batch_max_points: z.number().int().min(10).max(500),
    upload_every_s: z.number().int().min(30).max(3600)
  }).strict()
}).strict();
export type TrackingSettings = z.infer<typeof settingsSchema>;
export const DEFAULT_TRACKING_SETTINGS: TrackingSettings = Object.freeze({
  retention_days: 90,
  excluded_user_ids: [],
  geofence_m: 150,
  record_breaks: true,
  sampling: { moving_interval_s: 15, still_interval_s: 300, distance_filter_m: 25, max_accuracy_m: 100, batch_max_points: 200, upload_every_s: 120 }
}) as TrackingSettings;

export async function readTrackingSettings(orgId: string): Promise<TrackingSettings> {
  const stored = obj(await readSettingsRow(orgId));
  const merged = { ...DEFAULT_TRACKING_SETTINGS, ...stored, sampling: { ...DEFAULT_TRACKING_SETTINGS.sampling, ...obj(stored.sampling) } };
  const parsed = settingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_TRACKING_SETTINGS;
}

export async function saveTrackingSettings(orgId: string, patch: unknown) {
  const current = await readTrackingSettings(orgId);
  const input = obj(patch);
  const next = checked(settingsSchema, { ...current, ...input, sampling: { ...current.sampling, ...obj(input.sampling) } }, "tracking_settings_invalid");
  await writeSettingsRow(orgId, next, new Date().toISOString());
  return next;
}

async function trackingEnabled(orgId: string) {
  return await isCapabilityEnabled(orgId, TRACKING_CAPABILITY).catch(() => false);
}

// The phone ----------------------------------------------------------------------------------------------------

type ShiftRow = { id: string; user_id: string; clocked_in_at: string; clocked_out_at: string; status: string; metadata: Obj };
function shiftRow(row: unknown): ShiftRow {
  const r = obj(row);
  let metadata: Obj = {};
  try { metadata = obj(JSON.parse(text(r.metadata_json) || "{}")); } catch { metadata = {}; }
  return { id: text(r.id), user_id: text(r.user_id), clocked_in_at: text(r.clocked_in_at), clocked_out_at: text(r.clocked_out_at), status: text(r.status), metadata };
}

async function shiftsOverlapping(orgId: string, fromMs: number, toMs: number, userIds?: string[]) {
  const params: unknown[] = [orgId, iso(toMs), iso(fromMs)];
  const userFilter = userIds ? ` AND user_id IN (${userIds.map(() => "?").join(",")})` : "";
  if (userIds) { if (!userIds.length) return []; params.push(...userIds); }
  const rows = await getWorkforceDatabase().prepare(`SELECT * FROM crew_time_shifts WHERE organization_id=? AND clocked_in_at<=?
    AND (clocked_out_at IS NULL OR clocked_out_at>=?)${userFilter} ORDER BY clocked_in_at`).all(...(params as string[]));
  return rows.map(shiftRow);
}

async function activeShift(orgId: string, userId: string) {
  const row = await getWorkforceDatabase().prepare("SELECT * FROM crew_time_shifts WHERE organization_id=? AND user_id=? AND status='active' LIMIT 1").get(orgId, userId);
  return row ? shiftRow(row) : null;
}

/** What the phone should be doing now. The page asks on load, after each clock action and on return to the app. */
export async function trackingStateFor(orgId: string, userId: string) {
  const [enabled, settings] = await Promise.all([trackingEnabled(orgId), readTrackingSettings(orgId)]);
  const included = !settings.excluded_user_ids.includes(userId);
  const shift = enabled && included ? await activeShift(orgId, userId).catch(() => null) : null;
  return {
    enabled: enabled && included,
    recording: !!shift,
    reason: !enabled ? "tracking_off" : !included ? "not_included" : shift ? "clocked_in" : "not_clocked_in",
    shift: shift ? { id: shift.id, clocked_in_at: shift.clocked_in_at } : null,
    upload_url: `/v1/workforce/organizations/${encodeURIComponent(orgId)}/crew/me/location-points`,
    user_id: userId,
    organization_id: orgId,
    sampling: settings.sampling
  };
}

const pointSchema = z.object({
  t: z.number().finite(), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), acc: z.number().min(0).max(100_000),
  alt: z.number().finite().nullish(), alt_acc: z.number().finite().nullish(), spd: z.number().finite().nullish(), spd_acc: z.number().finite().nullish(),
  hdg: z.number().finite().nullish(), src: z.string().max(40).nullish(), moving: z.boolean().nullish(),
  battery: z.number().min(0).max(1).nullish(), charging: z.boolean().nullish(), mock: z.boolean().nullish()
}).passthrough();
export const batchSchema = z.object({
  batch_id: z.string().trim().max(200).optional(),
  device: z.object({
    id: z.string().trim().min(1).max(200), platform: z.enum(["android", "ios", "web"]),
    app_version: z.string().trim().max(40).optional(), os_version: z.string().trim().max(40).optional()
  }).passthrough(),
  permission: z.record(z.unknown()).optional(),
  points: z.array(z.unknown()).max(500).default([])
}).passthrough();

/**
 * Takes a batch from a phone. Fixes outside the person's shifts are refused (`not_clocked_in`), as are fixes too
 * old or from the future. The permission report is stored when it changed. Nothing is kept while the organization
 * switch is off or the person is left out: the answer's `tracking` tells the phone to stop.
 */
export async function ingestLocationBatch(orgId: string, userId: string, body: unknown, nowMs = Date.now()) {
  const batch = checked(batchSchema, body ?? {}, "location_batch_invalid");
  const tracking = await trackingStateFor(orgId, userId);
  const rejected: Array<{ t: number | null; reason: string }> = [];
  if (!tracking.enabled) {
    return { accepted: 0, duplicates: 0, rejected: batch.points.map((p) => ({ t: Number(obj(p).t) || null, reason: tracking.reason })), permission_recorded: false, tracking };
  }
  const receivedAt = iso(nowMs);
  let permissionRecorded = false;
  if (batch.permission) {
    const permission = cleanPermission(batch.permission);
    const reportedMs = Number(obj(batch.permission).changed_at);
    permissionRecorded = await recordStatus(orgId, {
      user_id: userId, device_id: batch.device.id,
      reported_ms: Number.isFinite(reportedMs) && reportedMs > nowMs - MAX_AGE_MS && reportedMs < nowMs + MAX_FUTURE_MS ? Math.round(reportedMs) : nowMs,
      platform: batch.device.platform, app_version: text(batch.device.app_version), os_version: text(batch.device.os_version),
      state: permissionState(permission, batch.device.platform), permission
    }, receivedAt);
  }
  const valid: Array<z.infer<typeof pointSchema>> = [];
  for (const value of batch.points) {
    const parsed = pointSchema.safeParse(value);
    if (!parsed.success) { rejected.push({ t: Number(obj(value).t) || null, reason: "invalid" }); continue; }
    const t = Math.round(parsed.data.t);
    if (t < nowMs - MAX_AGE_MS) { rejected.push({ t, reason: "too_old" }); continue; }
    if (t > nowMs + MAX_FUTURE_MS) { rejected.push({ t, reason: "in_future" }); continue; }
    valid.push({ ...parsed.data, t });
  }
  let accepted = 0, duplicates = 0;
  if (valid.length) {
    const from = Math.min(...valid.map((p) => p.t)), to = Math.max(...valid.map((p) => p.t));
    const shifts = await shiftsOverlapping(orgId, from - GRACE_MS, to + GRACE_MS, [userId]);
    const breaks = (await getWorkforceDatabase().prepare(`SELECT shift_id, action, occurred_at FROM crew_time_events WHERE organization_id=? AND user_id=?
      AND action IN ('break_start','break_end') AND occurred_at>=? AND occurred_at<=? ORDER BY occurred_at`).all(orgId, userId, iso(from - MAX_AGE_MS), iso(to + GRACE_MS)))
      .map((row) => ({ shift_id: text(row.shift_id), action: text(row.action), at: Date.parse(text(row.occurred_at)) }));
    const settings = await readTrackingSettings(orgId);
    const rows: StoredPoint[] = [];
    for (const p of valid) {
      const shift = shifts.find((s) => Date.parse(s.clocked_in_at) - GRACE_MS <= p.t && (!s.clocked_out_at || Date.parse(s.clocked_out_at) + GRACE_MS >= p.t));
      if (!shift) { rejected.push({ t: p.t, reason: "not_clocked_in" }); continue; }
      if (!settings.record_breaks && onBreak(breaks.filter((b) => b.shift_id === shift.id), p.t)) { rejected.push({ t: p.t, reason: "on_break" }); continue; }
      rows.push({ t: p.t, lat: p.lat, lng: p.lng, acc: p.acc, alt: p.alt ?? null, spd: p.spd ?? null, hdg: p.hdg ?? null, src: text(p.src).slice(0, 40),
        moving: p.moving ?? null, battery: p.battery ?? null, charging: p.charging ?? null, mock: p.mock === true, device_id: batch.device.id, shift_id: shift.id });
    }
    accepted = rows.length ? await insertPoints(orgId, userId, rows, receivedAt) : 0;
    duplicates = rows.length - accepted;
    // Location-timed visits (visit-timers.ts): their timers start and stop from what was just stored.
    if (accepted) {
      try { await runVisitTimers(orgId, userId, { geofence_m: settings.geofence_m, max_accuracy_m: settings.sampling.max_accuracy_m }, nowMs); }
      catch (error) { console.warn("[assignee-tracking] visit timers", (error as Error)?.message || error); }
    }
  }
  return { accepted, duplicates, rejected, permission_recorded: permissionRecorded, tracking };
}

function onBreak(events: Array<{ action: string; at: number }>, t: number) {
  let on = false;
  for (const event of events) { if (event.at > t) break; on = event.action === "break_start"; }
  return on;
}

// The day ------------------------------------------------------------------------------------------------------

function validZone(zone: string) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { return "UTC"; }
}
function zoneOffsetMs(ms: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(ms / 1000) * 1000;
}
/** The instant a calendar day begins in a time zone. */
export function zonedDayStart(date: string, zone: string) {
  const guess = Date.parse(`${date}T00:00:00Z`);
  const first = guess - zoneOffsetMs(guess, zone);
  return guess - zoneOffsetMs(first, zone);
}
export function zonedDate(ms: number, zone: string) {
  return new Date(ms + zoneOffsetMs(ms, zone)).toISOString().slice(0, 10);
}
function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}

function eventDateRange(event: Obj) {
  const day = (v: unknown) => (text(v).match(/^\d{4}-\d{2}-\d{2}/) || [""])[0];
  const start = day(event.start_date || event.start_at || event.start);
  let end = day(event.end_date);
  if (!end) {
    const rawEnd = day(event.end_at || event.end) || start;
    const allDay = event.all_day === true || text(event.schedule_granularity) !== "time";
    end = allDay && rawEnd && start && rawEnd > start ? addDays(rawEnd, -1) : rawEnd;
  }
  return { start, end: end || start };
}

const projectTitle = (p: Obj) => text(p.title || p.project_title || p.name || p.address || "Project") || "Project";
const projectAddress = (p: Obj) => text(p.address || p.project_address || p.property_address);

/** Work event types that are a person doing something worth a point on the map. */
function actionKind(type: string, payload: Obj): string {
  if (type === "crew.checklist.completed") return "checklist";
  if (type === "crew.checklist.item_completed") return "task";
  if (type === "media.uploaded") return text(payload.kind || payload.media_kind) === "video" ? "photo" : "photo";
  if (type.startsWith("payment.") && ["payment.received", "payment.created"].includes(type)) return "payment";
  if (/visit/.test(type) && /(start|arriv)/.test(type)) return "visit_start";
  if (/visit/.test(type) && /(stop|end|complet|leave)/.test(type)) return "visit_stop";
  if (/note/.test(type)) return "note";
  if (type === "flow.step.completed" || type === "work.node.status_changed" && text(payload.status) === "completed") return "task";
  return "";
}

async function actionEvents(orgId: string, userIds: string[], fromMs: number, toMs: number) {
  if (!userIds.length) return [] as Array<{ id: string; type: string; user_id: string; project_id: string; payload: Obj; at: string }>;
  try {
    const { getWorkDatabase } = await import("../work/storage.js");
    const rows = await getWorkDatabase().prepare(`SELECT id, type, project_id, payload_json, actor_user_id, created_at FROM work_events
      WHERE organization_id=? AND created_at>=? AND created_at<=? AND actor_user_id IN (${userIds.map(() => "?").join(",")}) ORDER BY created_at LIMIT 5000`)
      .all(orgId, iso(fromMs), iso(toMs), ...userIds);
    return rows.map((row) => {
      let payload: Obj = {};
      try { payload = obj(JSON.parse(text(row.payload_json) || "{}")); } catch { payload = {}; }
      return { id: text(row.id), type: text(row.type), user_id: text(row.actor_user_id), project_id: text(row.project_id), payload, at: text(row.created_at) };
    });
  } catch {
    // Organizations without the work engine's store have no action events to show.
    return [];
  }
}

function receiptMoment(receipt: Obj, zone: string) {
  const extraction = obj(receipt.extraction), overrides = obj(receipt.user_overrides);
  const date = text(overrides.purchase_date || extraction.purchase_date), time = text(overrides.purchase_time || extraction.purchase_time);
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{1,2}:\d{2}/.test(time)) {
    const [h, m] = time.split(":").map(Number);
    const receiptZone = validZone(text(overrides.purchase_timezone || extraction.purchase_timezone) || zone);
    return { ms: zonedDayStart(date, receiptZone) + ((h || 0) * 60 + (m || 0)) * 60_000, from: "printed" as const };
  }
  const uploaded = Date.parse(text(receipt.uploaded_at || receipt.created_at));
  return Number.isFinite(uploaded) ? { ms: uploaded, from: "uploaded" as const } : null;
}
function receiptTotalCents(receipt: Obj) {
  const extraction = obj(receipt.extraction), overrides = obj(receipt.user_overrides);
  const value = Object.prototype.hasOwnProperty.call(overrides, "total_cents") ? overrides.total_cents : extraction.total_cents;
  const cents = Number(value);
  return Number.isFinite(cents) ? Math.round(cents) : null;
}

const STATE_RANK: Record<PermissionState, number> = { ok: 0, foreground_only: 1, never_granted: 2, denied: 3, services_off: 4, no_app: 5, not_included: 6, tracking_off: 7 };

export const dayQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  tz: z.string().max(80).optional(),
  shift_id: z.string().max(200).optional(),
  user_ids: z.union([z.string(), z.array(z.string())]).optional(),
  group_ids: z.union([z.string(), z.array(z.string())]).optional(),
  project_ids: z.union([z.string(), z.array(z.string())]).optional(),
  branch_id: z.string().max(200).optional(),
  branch_ids: z.union([z.string(), z.array(z.string())]).optional()
}).passthrough();

/**
 * One day of tracking for everyone the viewer may see: each person's journey, stops, project visits, action points
 * and receipts, coloured by group. Reads only.
 */
export async function buildTrackingDay(ctx: PlatformAuthContext, queryValue: unknown, nowMs = Date.now()) {
  const orgId = ctx.orgId;
  const query = checked(dayQuerySchema, queryValue ?? {}, "tracking_query_invalid");
  const zone = validZone(text(query.tz) || "UTC");
  const [enabled, settings] = await Promise.all([trackingEnabled(orgId), readTrackingSettings(orgId)]);
  let date = text(query.date);
  let userFilter = ids(query.user_ids);
  let focusShift = "";
  if (query.shift_id) {
    const row = await getWorkforceDatabase().prepare("SELECT * FROM crew_time_shifts WHERE organization_id=? AND id=?").get(orgId, text(query.shift_id));
    if (!row) throw notFound("time_shift_not_found", "The time shift was not found.");
    const shift = shiftRow(row);
    focusShift = shift.id;
    date = zonedDate(Date.parse(shift.clocked_in_at), zone);
    userFilter = [shift.user_id];
  }
  if (!date) date = zonedDate(nowMs, zone);
  const dayStart = zonedDayStart(date, zone), dayEnd = zonedDayStart(addDays(date, 1), zone) - 1;
  const scope = payeeScope(ctx, query.branch_ids !== undefined ? { branch_ids: query.branch_ids } : {});

  const [directory, groupRows, kinds, shiftsAll] = await Promise.all([
    loadAssigneeDirectory(orgId, { fieldsFor: () => [] }),
    listResourceGroupRows(orgId),
    readResourceGroupKinds(orgId).catch(() => [] as JsonObject[]),
    shiftsOverlapping(orgId, dayStart, dayEnd)
  ]);
  const users = directory.rows.filter((row) => row.kind === "organization_user");
  const userById = new Map(users.map((row) => [row.assignee_id, row]));
  const groupDirectory = directory.rows.filter((row) => row.kind === "resource_group" && row.status !== "archived");
  const groupMeta = new Map(groupRows.map((group) => [text(group.id), group]));
  const colors = groupColors(groupDirectory.map((g) => ({ id: g.assignee_id, color: text(obj(groupMeta.get(g.assignee_id)?.metadata).display_color) })));
  const membersOf = new Map(groupDirectory.map((g) => [g.assignee_id, [...new Set(g.members.map((m) => m.user_id))].sort((a, b) => (userById.get(a)?.name || a).localeCompare(userById.get(b)?.name || b))]));
  const groupOfUser = new Map<string, string>();
  for (const [groupId, members] of membersOf) for (const member of members) if (!groupOfUser.has(member)) groupOfUser.set(member, groupId);

  const groupFilter = ids(query.group_ids);
  const branchFilter = text(query.branch_id);
  const projectFilter = ids(query.project_ids);
  let peopleIds = [...new Set(shiftsAll.map((s) => s.user_id))];
  if (userFilter.length) peopleIds = peopleIds.filter((id) => userFilter.includes(id)).concat(userFilter.filter((id) => !peopleIds.includes(id) && userById.has(id)));
  if (groupFilter.length) peopleIds = peopleIds.filter((id) => groupFilter.some((g) => membersOf.get(g)?.includes(id)));
  if (branchFilter) peopleIds = peopleIds.filter((id) => (userById.get(id)?.branch_ids || []).includes(branchFilter) || !(userById.get(id)?.branch_ids || []).length);
  peopleIds = peopleIds.filter((id) => scope.visible({ type: "organization_user", id }));

  const windowFrom = Math.min(dayStart, ...shiftsAll.filter((s) => peopleIds.includes(s.user_id)).map((s) => Date.parse(s.clocked_in_at)));
  const windowTo = Math.max(dayEnd, ...shiftsAll.filter((s) => peopleIds.includes(s.user_id)).map((s) => s.clocked_out_at ? Date.parse(s.clocked_out_at) : Math.min(nowMs, dayEnd)));
  const [pointsByUser, statusesByUser, timeEvents, actions, projectDocs, receiptDocs] = await Promise.all([
    enabled ? readPoints(orgId, peopleIds, windowFrom, windowTo) : Promise.resolve(new Map<string, StoredPoint[]>()),
    readStatuses(orgId, peopleIds, windowFrom, windowTo),
    peopleIds.length ? getWorkforceDatabase().prepare(`SELECT * FROM crew_time_events WHERE organization_id=? AND occurred_at>=? AND occurred_at<=?
      AND user_id IN (${peopleIds.map(() => "?").join(",")}) ORDER BY occurred_at`).all(orgId, iso(windowFrom), iso(windowTo), ...peopleIds) : Promise.resolve([]),
    actionEvents(orgId, peopleIds, windowFrom, windowTo),
    listDocuments(orgId, "projects"),
    listDocuments(orgId, "payment_receipts").catch(() => [])
  ]);

  // Projects: everyone's assignments that day, and every located project for geofences.
  type ProjectInfo = { id: string; title: string; address: string; lat: number | null; lng: number | null; branch_id: string; assigned: Set<string> };
  const projects = new Map<string, ProjectInfo>();
  const timersOf = new Map<string, Array<Obj & { event_id: string; project_id: string; title: string; arrived_at?: string; left_at?: string; arrived_by?: string; left_by?: string; arrived_point?: Obj | null; left_point?: Obj | null }>>();
  const groupIdsOf = new Map(peopleIds.map((userId) => [userId, new Set(groupDirectory.filter((g) => membersOf.get(g.assignee_id)?.includes(userId)).map((g) => g.assignee_id))]));
  for (const doc of projectDocs) {
    const data = { id: text(obj(doc).id), ...obj(obj(doc).data) } as Obj;
    const point = projectSatellitePoint(data as JsonObject);
    const info: ProjectInfo = { id: text(data.id), title: projectTitle(data), address: projectAddress(data), lat: point?.lat ?? null, lng: point?.lng ?? null, branch_id: text(data.branch_id || "default"), assigned: new Set() };
    for (const userId of peopleIds) {
      const events = assignedProjectWorkEvents(data as JsonObject, { userId, groupIds: groupIdsOf.get(userId)! });
      const today = events.map(obj).filter((event) => { const range = eventDateRange(event); return !!range.start && range.start <= date && range.end >= date; });
      if (today.length) info.assigned.add(userId);
      // Each person's visit timers (visit-timers.ts), pressed or started by location, on any visit naming them.
      const keys = assigneeKeysFor(userId, groupIdsOf.get(userId)!);
      for (const event of (Array.isArray(data.events) ? data.events : []).map(obj)) {
        const range = eventDateRange(event);
        if (!range.start || range.start > date || range.end < date || !eventIsFor(event, keys)) continue;
        const timer = personTimer(event, userId);
        if (!timer.arrived_at) continue;
        const list = timersOf.get(userId) || [];
        list.push({ event_id: text(event.id), project_id: info.id, title: text(event.title), timing: visitTimingOf(event), ...timer });
        timersOf.set(userId, list);
      }
    }
    projects.set(info.id, info);
  }

  const terms = groupTerms(kinds as JsonObject[], groupDirectory.map((g) => g.type_ids[0] || ""));
  const ungroupedShades = new Map<string, string>();
  const people = [];
  const usedProjects = new Set<string>();
  for (const userId of peopleIds) {
    const user = userById.get(userId);
    const groupId = groupOfUser.get(userId) || "";
    const groupColor = groupId ? colors.get(groupId)! : "";
    const members = groupId ? membersOf.get(groupId)! : [];
    let color = "";
    if (groupId) color = memberShades(groupColor, members.length)[Math.max(0, members.indexOf(userId))]!;
    else { color = UNGROUPED_PALETTE[ungroupedShades.size % UNGROUPED_PALETTE.length]!; ungroupedShades.set(userId, color); }

    const shifts = shiftsAll.filter((s) => s.user_id === userId);
    const ownTimeEvents = timeEvents.map(obj).filter((e) => text(e.user_id) === userId);
    const raw = (pointsByUser.get(userId) || []) as Point[];
    const options = { ...DEFAULT_JOURNEY_OPTIONS, max_accuracy_m: settings.sampling.max_accuracy_m };
    const journey = buildJourney(raw, options);
    const kept = cleanPoints(raw, options).kept;

    // Geofences: assigned projects always; any other located project near the track.
    const fences: Fence[] = [];
    const near = (p: ProjectInfo) => p.lat !== null && p.lng !== null && kept.some((k, i) => i % 5 === 0 && distanceMeters(k, { lat: p.lat!, lng: p.lng! }) < 3000);
    for (const project of projects.values()) {
      if (project.lat === null || project.lng === null) continue;
      if (project.assigned.has(userId) || near(project)) fences.push({ project_id: project.id, lat: project.lat, lng: project.lng, radius_m: settings.geofence_m });
    }
    const visits = geofenceVisits(kept, fences);
    // A clock-in with a project and no breadcrumbs still says where they started.
    for (const shift of shifts) {
      const projectId = text(shift.metadata.project_id);
      if (projectId && !visits.some((v) => v.project_id === projectId)) {
        visits.push({ project_id: projectId, arrived_at: shift.clocked_in_at, left_at: shift.clocked_out_at || shift.clocked_in_at, duration_s: 0, source: "clock" });
      }
    }
    const stops: Stop[] = journey.stops.map((stop) => {
      const fence = fences.find((f) => distanceMeters(f, stop) <= f.radius_m + stop.radius_m / 2);
      return fence ? { ...stop, place: { kind: "project", project_id: fence.project_id, label: projects.get(fence.project_id)?.title || "" } } : stop;
    });

    // Receipts the person captured that day, tied to the stop where they bought.
    const receipts = [];
    for (const doc of receiptDocs) {
      const receipt = { id: text(obj(doc).id), ...obj(obj(doc).data) } as Obj;
      if (text(obj(receipt.uploaded_by).user_id) !== userId || text(receipt.status) === "void") continue;
      const moment = receiptMoment(receipt, zone);
      if (!moment || moment.ms < windowFrom - 3_600_000 || moment.ms > windowTo + 3_600_000) continue;
      const extraction = obj(receipt.extraction), overrides = obj(receipt.user_overrides);
      const vendor = text(overrides.vendor_name || extraction.vendor_name || overrides.title || extraction.title);
      const stop = stopForTime(stops, moment.ms);
      const located = stop ? { lat: stop.lat, lng: stop.lng } : locateAt(kept, moment.ms, 900);
      if (stop && stop.place.kind !== "project") { stop.place = { kind: "receipt", receipt_id: text(receipt.id), label: vendor || "Receipt" }; }
      receipts.push({ id: text(receipt.id), at: iso(moment.ms), time_from: moment.from, vendor, total_cents: receiptTotalCents(receipt), currency: text(overrides.currency || extraction.currency || "USD").toUpperCase(),
        project_id: text(receipt.project_id), lat: located?.lat ?? null, lng: located?.lng ?? null, stop_id: stop?.id || "",
        url: null });
    }

    // Action points.
    const events: Obj[] = [];
    const place = (atMs: number, projectId: string, own?: Obj) => {
      const location = obj(own);
      if (text(location.status) === "captured" && Number.isFinite(Number(location.latitude))) {
        return { lat: Number(location.latitude), lng: Number(location.longitude), acc: Number(location.accuracy_meters ?? NaN) || null, located: "device" };
      }
      const crumb = locateAt(kept, atMs, 600);
      if (crumb) return { lat: crumb.lat, lng: crumb.lng, acc: crumb.acc, located: "breadcrumb", offset_s: crumb.offset_s };
      const project = projects.get(projectId);
      if (project && project.lat !== null) return { lat: project.lat, lng: project.lng, acc: null, located: "project" };
      return { lat: null, lng: null, acc: null, located: "none" };
    };
    for (const event of ownTimeEvents) {
      const data = parseObject(event.data_json);
      const at = text(event.occurred_at);
      const projectId = text(data.project_id);
      events.push({ id: text(event.id), kind: text(event.action), at, ...place(Date.parse(at), projectId, obj(data.location)), label: "", project_id: projectId,
        ...(data.automatic ? { automatic: true } : {}), location_status: text(obj(data.location).status) || "" });
    }
    for (const action of actions.filter((a) => a.user_id === userId)) {
      const kind = actionKind(action.type, action.payload);
      if (!kind) continue;
      events.push({ id: action.id, kind, at: action.at, ...place(Date.parse(action.at), action.project_id), label: text(action.payload.title || action.payload.name || action.payload.checklist_title), project_id: action.project_id, type: action.type });
    }
    const ownTimers = (timersOf.get(userId) || []).sort((a, b) => text(a.arrived_at).localeCompare(text(b.arrived_at)));
    const timerPlace = (at: string, projectId: string, point: Obj | null | undefined) => point && Number.isFinite(Number(point.lat))
      ? { lat: Number(point.lat), lng: Number(point.lng), acc: Number(point.acc ?? NaN) || null, located: "device" }
      : place(Date.parse(at), projectId);
    for (const timer of ownTimers) {
      events.push({ id: `visit:${timer.event_id}:start`, kind: "visit_start", at: timer.arrived_at, ...timerPlace(text(timer.arrived_at), timer.project_id, timer.arrived_point), label: timer.title,
        project_id: timer.project_id, ...(timer.arrived_by === "location" ? { automatic: true } : {}) });
      if (timer.left_at) events.push({ id: `visit:${timer.event_id}:stop`, kind: "visit_stop", at: timer.left_at, ...timerPlace(text(timer.left_at), timer.project_id, timer.left_point), label: timer.title,
        project_id: timer.project_id, ...(timer.left_by === "location" ? { automatic: true } : {}) });
    }
    for (const receipt of receipts) events.push({ id: `receipt:${receipt.id}`, kind: "receipt", at: receipt.at, lat: receipt.lat, lng: receipt.lng, acc: null,
      located: receipt.stop_id ? "breadcrumb" : receipt.lat !== null ? "breadcrumb" : "none", label: receipt.vendor, project_id: receipt.project_id, ref: { type: "receipt", id: receipt.id, url: receipt.url } });

    // Permission: the state each report put them in, and now.
    const statuses = statusesByUser.get(userId) || [];
    const timeline = [];
    let lastState = "";
    for (const status of statuses) {
      const state = status.state as PermissionState;
      if (state === lastState) continue;
      lastState = state;
      timeline.push({ at: iso(status.reported_ms), state, platform: status.platform, device_id: status.device_id, detail: status.permission });
      if (status.reported_ms >= dayStart) {
        const crumb = locateAt(kept, status.reported_ms, 900);
        events.push({ id: `permission:${status.device_id}:${status.reported_ms}`, kind: "permission", at: iso(status.reported_ms), lat: crumb?.lat ?? null, lng: crumb?.lng ?? null,
          acc: crumb?.acc ?? null, located: crumb ? "breadcrumb" : "none", label: state });
      }
    }
    const latestDevice = statuses[statuses.length - 1];
    const excluded = settings.excluded_user_ids.includes(userId);
    const current: PermissionState = !enabled ? "tracking_off" : excluded ? "not_included" : latestDevice ? latestDevice.state as PermissionState : "no_app";
    events.sort((a, b) => text(a.at).localeCompare(text(b.at)));

    for (const visit of visits) usedProjects.add(visit.project_id);
    for (const project of projects.values()) if (project.assigned.has(userId)) usedProjects.add(project.id);
    people.push({
      user_id: userId, name: user?.name || userId, initials: initials(user?.name || userId), group_id: groupId, color, group_color: groupColor || color,
      branch_id: (user?.branch_ids || [])[0] || "", branch_ids: user?.branch_ids || [],
      app: { installed: statuses.some((s) => s.platform !== "web"), platform: latestDevice?.platform || "", version: latestDevice?.app_version || "",
        last_seen_at: raw.length ? iso(raw[raw.length - 1]!.t) : latestDevice ? iso(latestDevice.reported_ms) : "" },
      permission: { current, timeline },
      shifts: shifts.map((s) => ({ id: s.id, clocked_in_at: s.clocked_in_at, clocked_out_at: s.clocked_out_at || "", active: !s.clocked_out_at, project_id: text(s.metadata.project_id),
        breaks: breakSpans(ownTimeEvents.filter((e) => text(e.shift_id) === s.id)), focus: s.id === focusShift })),
      track: { distance_m: journey.distance_m, moving_s: journey.moving_s, raw_points: journey.raw_points, kept_points: journey.kept_points,
        dropped: { accuracy: journey.dropped.filter((d) => d.reason === "accuracy").length, speed: journey.dropped.filter((d) => d.reason === "speed").length },
        segments: await withStoredSnaps(orgId, userId, journey.segments) },
      stops, visits: visits.sort((a, b) => a.arrived_at.localeCompare(b.arrived_at)), events, receipts,
      visit_timers: ownTimers.map((timer) => ({ event_id: timer.event_id, project_id: timer.project_id, title: timer.title, timing: timer.timing,
        arrived_at: timer.arrived_at, arrived_by: timer.arrived_by || "person", left_at: timer.left_at || "", left_by: timer.left_at ? timer.left_by || "person" : "",
        duration_s: timer.left_at ? Math.max(0, Math.round((Date.parse(text(timer.left_at)) - Date.parse(text(timer.arrived_at))) / 1000)) : null }))
    });
  }

  let shownPeople = people;
  if (projectFilter.length) shownPeople = people.filter((p) => p.visits.some((v) => projectFilter.includes(v.project_id)) || projectFilter.some((id) => projects.get(id)?.assigned.has(p.user_id)));
  shownPeople.sort((a, b) => (a.group_id || "~").localeCompare(b.group_id || "~") || STATE_RANK[a.permission.current] - STATE_RANK[b.permission.current] || a.name.localeCompare(b.name));

  return {
    date, timezone: zone, window: { from: iso(dayStart), to: iso(dayEnd + 1) },
    terms,
    tracking: { enabled, retention_days: settings.retention_days, geofence_m: settings.geofence_m, road_snapping: roadSnappingStatus() },
    groups: groupDirectory.map((g) => ({ id: g.assignee_id, name: g.name, color: colors.get(g.assignee_id)!, type_id: g.type_ids[0] || "", member_user_ids: membersOf.get(g.assignee_id) || [],
      branch_ids: g.branch_ids })).filter((g) => g.member_user_ids.some((id) => peopleIds.includes(id)) || groupFilter.includes(g.id)),
    branches: await branchList(ctx),
    // Where the organization works (the middle of its located projects), so a day with nothing on the map opens there.
    area: workArea([...projects.values()]),
    projects: [...usedProjects].map((id) => projects.get(id)).filter((p): p is ProjectInfo => !!p).map((p) => ({ id: p.id, title: p.title, address: p.address, lat: p.lat, lng: p.lng,
      geofence_m: settings.geofence_m, branch_id: p.branch_id, assigned_user_ids: [...p.assigned].filter((id) => peopleIds.includes(id)), url: null })),
    people: shownPeople
  };
}

/** The median of the located projects: one far-off job does not move it. Null when none has a location. */
export function workArea(list: Array<{ lat: number | null; lng: number | null }>) {
  const located = list.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0));
  if (!located.length) return null;
  const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); const mid = sorted.length >> 1; return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2; };
  return { lat: median(located.map((p) => p.lat!)), lng: median(located.map((p) => p.lng!)) };
}

function breakSpans(events: Obj[]) {
  const spans: Array<{ start: string; end: string }> = [];
  for (const event of events) {
    if (text(event.action) === "break_start") spans.push({ start: text(event.occurred_at), end: "" });
    if (text(event.action) === "break_end" && spans.length && !spans[spans.length - 1]!.end) spans[spans.length - 1]!.end = text(event.occurred_at);
  }
  return spans;
}

function initials(name: string) {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] || "") + (words.length > 1 ? words[words.length - 1]![0] : "")).toUpperCase() || "?";
}

/** The word for a group: the name of the group type the day's groups share, else the first type's name. */
function groupTerms(kinds: JsonObject[], typeIds: string[]) {
  const used = [...new Set(typeIds.filter(Boolean))];
  const kind = kinds.find((k) => text(k.id) === used[0]) || kinds[0];
  const singular = text(kind?.name) || "Group";
  const plural = text(obj(kind).plural_name || obj(kind).plural) || (used.length > 1 ? "Groups" : `${singular}s`);
  return used.length > 1 ? { group: "Group", groups: "Groups" } : { group: singular, groups: plural };
}

async function branchList(ctx: PlatformAuthContext) {
  try {
    const { readBranchStructure } = await import("../workforce/branches.js");
    const structure = obj(await readBranchStructure(ctx));
    if (structure.multiple !== true) return [];
    return arr(structure.branches).map(obj).filter((b) => text(b.status) !== "archived").map((b) => ({ id: text(b.id), name: text(b.name) }));
  } catch {
    return [];
  }
}

/** A group's display colour, stored on the group (`metadata.display_color`) so every app can use it. */
export async function setGroupColor(orgId: string, groupId: string, colorValue: unknown) {
  const color = validColor(colorValue);
  if (!color) throw badRequest("color_invalid", "Choose a colour as #rrggbb.");
  const [group] = await listResourceGroupRows(orgId, { id: groupId });
  if (!group) throw notFound("resource_group_not_found", "The group was not found.");
  await patchResourceGroup(orgId, groupId, { expected_revision: group.revision, metadata: { display_color: color } });
  return { id: groupId, color };
}

function parseObject(value: unknown): Obj {
  try { return obj(JSON.parse(text(value) || "{}")); } catch { return {}; }
}

/** Deletes breadcrumbs past each organization's retention (platform worker task `assignee-tracking-retention`, daily). */
export async function purgeExpiredTracking(nowMs = Date.now()) {
  const { organizationsWithPoints, purgeBefore } = await import("./store.js");
  let removed = 0;
  for (const orgId of await organizationsWithPoints()) {
    const settings = await readTrackingSettings(orgId);
    removed += await purgeBefore(orgId, nowMs - settings.retention_days * 86_400_000);
  }
  return { removed };
}
