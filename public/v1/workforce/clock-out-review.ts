/**
 * Forgotten clock-outs (docs/architecture/time-clock-edge-cases.md).
 *
 * A shift that ran on after the work stopped is settled on the shift itself, in `metadata.clock_out_review`:
 *
 *   status          open      waiting for an approver (or, closed by the clock, for the person to say when they stopped)
 *                   accepted  the person's stop time was taken without an approver (the location tracker, or a tap the
 *                             phone made while offline, shows it)
 *                   approved  an approver took the claimed time or set another
 *                   rejected  an approver kept the time the clock recorded
 *   reason          claimed | auto_closed: how the review began
 *   recorded_out_at when the clock actually closed the shift (a tap, or the automatic clock-out)
 *   claimed_out_at  when the person says they stopped ('' until they say), claimed_at, claimed_note
 *   evidence        what the location tracker shows about the claim (stopEvidence)
 *   decided_by_user_id, decided_at, decided_out_at, decision_note
 *
 * While a review is open the shift's `clocked_out_at` stays what the clock recorded, and the shift cannot be approved,
 * so nothing is paid on a time nobody has confirmed. A stop time that is taken moves `clocked_out_at`, trims breaks to
 * the new end and adds a `corrected` entry to the shift's audit, exactly as a manager's correction does, so the
 * published time clock and the pay rules see an ordinary corrected shift. The original punch stays in the events.
 * Every rule a customer might want different is an organization setting (clockRules); the defaults are library data.
 */
import { badRequest, conflict, notFound } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { getWorkforceDatabase } from "./storage.js";
import {
  assertNoOverlap,
  insertTimeEvent,
  performCrewTimeClockAction,
  readCrewTimeShift,
  shiftView
} from "./crew_storage.js";

const cleanText = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {});
const asArray = (value: unknown) => (Array.isArray(value) ? value : []);
const iso = (ms: number) => new Date(ms).toISOString();
const parse = (value: unknown) => Date.parse(cleanText(value));
const nowIso = () => new Date().toISOString();

export type ClockRules = {
  reminder_hours: number;
  reminder_after_schedule_minutes: number;
  auto_clock_out_hours: number;
  auto_accept: "location" | "never";
  tolerance_minutes: number;
  far_from_job_meters: number;
};

/** The organization's time clock rules from its capability values (defaults: config library `capability_defaults`). */
export function clockRulesFrom(valuesValue: unknown): ClockRules {
  const values = asObject(valuesValue);
  const number = (key: string, min = 0) => { const value = Number(values[key]); return Number.isFinite(value) && value >= min ? value : 0; };
  return {
    reminder_hours: number("crew.clock_reminder_hours"),
    reminder_after_schedule_minutes: number("crew.clock_reminder_after_schedule_minutes"),
    auto_clock_out_hours: number("crew.auto_clock_out_hours"),
    auto_accept: cleanText(values["crew.clock_out_claim_auto_accept"]) === "location" ? "location" : "never",
    tolerance_minutes: Math.max(1, number("crew.clock_out_claim_tolerance_minutes")),
    far_from_job_meters: number("crew.far_from_job_meters")
  };
}

export async function clockRules(orgId: string) {
  const { rawCapabilityValues } = await import("../platform/capabilities.js");
  return clockRulesFrom(await rawCapabilityValues(orgId).catch(() => ({})));
}

/** Seconds of break inside [start, end]: breaks from the shift's events, a break never ended running to the end. */
export function breakSecondsWithin(eventsValue: unknown, startMs: number, endMs: number) {
  let open: number | null = null, total = 0;
  const add = (from: number, to: number) => { const a = Math.max(from, startMs), b = Math.min(to, endMs); if (b > a) total += b - a; };
  const events = asArray(eventsValue).map(asObject).sort((a, b) => parse(a.occurred_at) - parse(b.occurred_at));
  for (const event of events) {
    const at = parse(event.occurred_at);
    if (!Number.isFinite(at)) continue;
    if (cleanText(event.action) === "break_start") open = at;
    if (cleanText(event.action) === "break_end" && open !== null) { add(open, at); open = null; }
  }
  if (open !== null) add(open, endMs);
  return Math.floor(total / 1000);
}

/** The last thing the person did on the clock before it closed: a stop time cannot come before it. */
function lastOwnPunch(shift: JsonObject) {
  return asArray(shift.events).map(asObject)
    .filter((event) => ["clock_in", "break_start", "break_end"].includes(cleanText(event.action)) && asObject(event.data).automatic !== true)
    .reduce((latest, event) => Math.max(latest, parse(event.occurred_at) || 0), 0);
}

/** The longest shift a manager may type; past it, a day was mistyped. */
export const LONGEST_SHIFT_SECONDS = 24 * 3600;

export type StopEvidence = {
  result: "supports" | "contradicts" | "no_data";
  reason: string;
  work_place: "project" | "clock_in" | "";
  radius_meters: number;
  tolerance_minutes: number;
  last_at_work_at: string;
  first_away_at: string;
  points: number;
};

/**
 * Whether the location tracker backs a claimed stop time. The work place is the shift's project, or where the person
 * clocked in when the shift has no project with a place; "at work" is inside the tracker's geofence of it. The claim is
 * supported when the person was last seen at work, and first seen away from it, within the tolerance of the claimed
 * time. Seen at work well after it, or away well before it, contradicts it; anything less certain is no data.
 * Pure: `points` are the person's breadcrumbs during the shift, oldest first.
 */
export function judgeStop(input: {
  points: Array<{ t: number; lat: number; lng: number; acc?: number }>;
  place: { lat: number; lng: number } | null;
  work_place: "project" | "clock_in" | "";
  claimed_ms: number;
  radius_m: number;
  tolerance_minutes: number;
  max_accuracy_m?: number;
}): StopEvidence {
  const tolerance = input.tolerance_minutes * 60_000;
  const base = { work_place: input.work_place, radius_meters: input.radius_m, tolerance_minutes: input.tolerance_minutes, last_at_work_at: "", first_away_at: "", points: 0 };
  if (!input.place) return { ...base, result: "no_data", reason: "no_work_place" };
  const usable = input.points.filter((point) => !Number.isFinite(Number(point.acc)) || Number(point.acc) <= (input.max_accuracy_m ?? 100));
  if (!usable.length) return { ...base, result: "no_data", reason: "no_points" };
  const at = (point: { lat: number; lng: number }) => metersBetween(point, input.place!) <= input.radius_m;
  let lastAtWork = -1;
  usable.forEach((point, index) => { if (at(point)) lastAtWork = index; });
  if (lastAtWork < 0) return { ...base, points: usable.length, result: "no_data", reason: "never_at_work" };
  const lastAt = usable[lastAtWork]!.t;
  const away = usable.slice(lastAtWork + 1).find((point) => !at(point));
  const evidence = { ...base, points: usable.length, last_at_work_at: iso(lastAt), first_away_at: away ? iso(away.t) : "" };
  if (lastAt > input.claimed_ms + tolerance) return { ...evidence, result: "contradicts", reason: "at_work_later" };
  if (!away) return { ...evidence, result: "no_data", reason: "never_left" };
  if (input.claimed_ms > away.t + tolerance) return { ...evidence, result: "contradicts", reason: "left_earlier" };
  if (input.claimed_ms < lastAt - tolerance) return { ...evidence, result: "contradicts", reason: "at_work_later" };
  return { ...evidence, result: "supports", reason: "left_at_claimed_time" };
}

function metersBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (deg: number) => deg * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** stopEvidence with storage: the tracker's points for the shift, the project's place, the tracker's geofence. */
export async function stopEvidence(orgId: string, shift: JsonObject, claimedMs: number, rules: ClockRules): Promise<StopEvidence> {
  const empty = (reason: string): StopEvidence => ({ result: "no_data", reason, work_place: "", radius_meters: 0, tolerance_minutes: rules.tolerance_minutes, last_at_work_at: "", first_away_at: "", points: 0 });
  try {
    const { isCapabilityEnabled } = await import("../platform/capabilities.js");
    if (!(await isCapabilityEnabled(orgId, "crew.location_tracking"))) return empty("tracking_off");
    const { readTrackingSettings } = await import("../assignee-tracking/service.js");
    const { readPoints } = await import("../assignee-tracking/store.js");
    const { eventLocation, projectLocation } = await import("../payroll/time-clock-sources.js");
    const { readDocument } = await import("../platform/storage.js");
    const settings = await readTrackingSettings(orgId);
    const startMs = parse(shift.clocked_in_at);
    const review = asObject(shift.clock_out_review);
    const endMs = parse(review.recorded_out_at || shift.clocked_out_at) || Date.now();
    const userId = cleanText(shift.user_id);
    const points = (await readPoints(orgId, [userId], startMs, endMs + 5 * 60_000)).get(userId) || [];
    const projectId = cleanText(shift.project_id || asObject(shift.metadata).project_id);
    const project = projectId ? projectLocation(await readDocument(orgId, "projects", projectId).catch(() => null)) : {};
    const clockIn = eventLocation(asArray(shift.events).map(asObject).find((event) => cleanText(event.action) === "clock_in"));
    const place = Number.isFinite(Number(project.latitude)) ? { lat: Number(project.latitude), lng: Number(project.longitude) }
      : "latitude" in clockIn ? { lat: Number(clockIn.latitude), lng: Number(clockIn.longitude) } : null;
    return judgeStop({
      points: points.filter((point) => !point.mock), place, work_place: !place ? "" : Number.isFinite(Number(project.latitude)) ? "project" : "clock_in",
      claimed_ms: claimedMs, radius_m: settings.geofence_m, tolerance_minutes: rules.tolerance_minutes, max_accuracy_m: settings.sampling.max_accuracy_m
    });
  } catch (error) {
    console.error("clock-out evidence failed", error);
    return empty("unavailable");
  }
}

/**
 * Moves a closed shift's end (a stop time taken), trims its breaks to the new end, records the change in the shift's
 * audit as a correction and sets the review. Inside one transaction with a revision check.
 */
async function writeEnd(orgId: string, shift: JsonObject, endAt: string | null, review: JsonObject, audit: JsonObject | null) {
  return getWorkforceDatabase().transaction(async () => {
    const metadata = asObject(shift.metadata);
    const timesheet = asObject(metadata.timesheet);
    const entries = asArray(timesheet.audit).map(asObject);
    if (audit) entries.push(audit);
    const nextTimesheet = endAt ? { ...timesheet, status: "pending", approved_by_user_id: "", approved_at: "", audit: entries } : { ...timesheet, audit: entries };
    const nextMetadata = { ...metadata, clock_out_review: review, timesheet: nextTimesheet };
    const now = nowIso();
    const result = endAt
      ? await getWorkforceDatabase().prepare(`UPDATE crew_time_shifts SET clocked_out_at=?, break_seconds=?, metadata_json=?, revision=revision+1, updated_at=?
          WHERE organization_id=? AND id=? AND revision=? AND status='closed'`)
        .run(endAt, breakSecondsWithin(shift.events, parse(shift.clocked_in_at), parse(endAt)), JSON.stringify(nextMetadata), now, orgId, cleanText(shift.id), Number(shift.revision))
      : await getWorkforceDatabase().prepare(`UPDATE crew_time_shifts SET metadata_json=?, revision=revision+1, updated_at=?
          WHERE organization_id=? AND id=? AND revision=?`)
        .run(JSON.stringify(nextMetadata), now, orgId, cleanText(shift.id), Number(shift.revision));
    if (Number(asObject(result).changes ?? 1) === 0) throw conflict("time_shift_revision_conflict", "The timesheet changed elsewhere. Reload and try again.");
    return readCrewTimeShift(orgId, cleanText(shift.id));
  }, orgId);
}

/**
 * The person says when they stopped working on a shift of theirs that the clock has closed (by their own late tap or
 * the automatic clock-out). Accepted on its own when the organization allows it and the tracker shows it, or when it
 * is a tap the phone recorded offline (`source: "device"`); otherwise it waits for an approver.
 */
export async function claimStop(orgId: string, userId: string, shiftId: string, input: { stopped_at: unknown; note?: unknown }, options: { source?: "person" | "device"; rules?: ClockRules } = {}) {
  const shift = await readCrewTimeShift(orgId, shiftId);
  if (cleanText(shift.user_id) !== userId) throw notFound("time_shift_not_found", "The time shift was not found.");
  if (cleanText(shift.status) !== "closed") throw conflict("time_shift_open", "Clock out first.");
  if (cleanText(shift.approval_status) === "approved") {
    throw conflict("time_shift_already_approved", "This shift is already approved. Ask your manager to change it.");
  }
  const review = asObject(shift.clock_out_review);
  if (["accepted", "approved", "rejected"].includes(cleanText(review.status))) {
    throw conflict("clock_out_review_decided", "The stop time for this shift was already settled.", { status: cleanText(review.status) });
  }
  const recordedOut = cleanText(review.recorded_out_at || shift.clocked_out_at);
  const stopped = parse(input.stopped_at);
  if (!Number.isFinite(stopped)) throw badRequest("stopped_at_invalid", "Say when you stopped working.");
  if (stopped <= parse(shift.clocked_in_at)) throw badRequest("stopped_before_clock_in", "That is before you clocked in.");
  if (stopped >= parse(recordedOut)) throw badRequest("stopped_after_clock_out", "That is not earlier than when you were clocked out.");
  const punch = lastOwnPunch(shift);
  if (punch && stopped < punch) {
    throw badRequest("stopped_before_last_punch", "You used the time clock after that time.", { last_punch_at: iso(punch) });
  }
  const rules = options.rules || await clockRules(orgId);
  const stoppedAt = iso(stopped);
  const evidence = options.source === "device"
    ? { result: "supports", reason: "device_tap", work_place: "", radius_meters: 0, tolerance_minutes: rules.tolerance_minutes, last_at_work_at: "", first_away_at: "", points: 0 }
    : await stopEvidence(orgId, { ...shift, clock_out_review: { ...review, recorded_out_at: recordedOut } }, stopped, rules);
  const accepted = options.source === "device" || (rules.auto_accept === "location" && evidence.result === "supports");
  const next = {
    ...review,
    status: accepted ? "accepted" : "open",
    reason: cleanText(review.reason) || "claimed",
    recorded_out_at: recordedOut,
    claimed_out_at: stoppedAt,
    claimed_at: nowIso(),
    claimed_note: cleanText(input.note).slice(0, 500),
    evidence
  };
  if (!accepted) return writeEnd(orgId, shift, null, next, null);
  return writeEnd(orgId, shift, stoppedAt, { ...next, decided_out_at: stoppedAt, decided_at: nowIso() }, {
    action: "corrected", actor_user_id: userId, at: nowIso(), reason: "forgot_clock_out", automatic: true,
    before: { clocked_in_at: shift.clocked_in_at, clocked_out_at: recordedOut, break_seconds: shift.break_seconds, project_id: cleanText(shift.project_id) },
    after: { clocked_in_at: shift.clocked_in_at, clocked_out_at: stoppedAt, break_seconds: breakSecondsWithin(shift.events, parse(shift.clocked_in_at), stopped), project_id: cleanText(shift.project_id) },
    note: evidence.reason === "device_tap" ? "Clock-out tapped on the phone while offline." : "Location shows leaving the job at this time."
  });
}

/**
 * Clock out now and say the work stopped earlier: the clock-out is recorded as tapped, then the stop time is claimed.
 * A stop time within a minute of the tap is just the tap.
 */
export async function clockOutWithStop(orgId: string, userId: string, input: { stopped_at: unknown; note?: unknown }, metadata: JsonObject, options: { deviceOccurredAt?: string } = {}) {
  const result = asObject(await performCrewTimeClockAction(orgId, userId, "clock_out", metadata, options));
  const shiftId = cleanText(asObject(result.shift).id);
  const recorded = parse(asObject(result.shift).clocked_out_at);
  const stopped = parse(input.stopped_at);
  if (!shiftId || !Number.isFinite(stopped) || recorded - stopped < 60_000) return result;
  const shift = await claimStop(orgId, userId, shiftId, input);
  return { ...result, shift: { ...shiftView(await rawShift(orgId, shiftId)), clock_out_review: shift.clock_out_review }, clock_out_review: shift.clock_out_review };
}

async function rawShift(orgId: string, shiftId: string) {
  return getWorkforceDatabase().prepare("SELECT * FROM crew_time_shifts WHERE organization_id=? AND id=?").get(orgId, shiftId);
}

/**
 * A replayed offline clock-out that arrives after the shift was closed some other way (the automatic clock-out): the
 * tap is the person's real clock-out, so it is taken as their stop time when it falls inside the shift. Returns the
 * shift, or null when it does not apply (the caller then refuses the tap as before).
 */
export async function lateDeviceClockOut(orgId: string, userId: string, deviceAt: string) {
  const at = parse(deviceAt);
  if (!Number.isFinite(at)) return null;
  const row = asObject(await getWorkforceDatabase().prepare(`SELECT * FROM crew_time_shifts WHERE organization_id=? AND user_id=? AND status='closed'
    ORDER BY clocked_in_at DESC LIMIT 1`).get(orgId, userId));
  if (!cleanText(row.id)) return null;
  const shift = await readCrewTimeShift(orgId, cleanText(row.id));
  const review = asObject(shift.clock_out_review);
  if (cleanText(review.reason) !== "auto_closed" || cleanText(review.status) !== "open") return null;
  if (at <= parse(shift.clocked_in_at) || at >= parse(review.recorded_out_at)) return null;
  return claimStop(orgId, userId, cleanText(shift.id), { stopped_at: deviceAt, note: "" }, { source: "device" });
}

/**
 * The automatic clock-out: a shift still open `hours` after clock-in is closed at that moment (not at whatever later
 * minute the sweep ran), a break still running ends there too, and the shift opens a review waiting for the person to
 * say when they stopped. Never closes before the person's last punch. Returns the shift, or null if it was not open.
 */
export async function autoCloseShift(orgId: string, shiftId: string, hours: number, nowMs = Date.now()) {
  return getWorkforceDatabase().transaction(async () => {
    const row = asObject(await rawShift(orgId, shiftId));
    if (cleanText(row.status) !== "active") return null;
    const startMs = parse(row.clocked_in_at);
    const events = await getWorkforceDatabase().prepare(`SELECT * FROM crew_time_events WHERE organization_id=? AND shift_id=? ORDER BY occurred_at ASC`).all(orgId, shiftId);
    const lastEvent = events.map(asObject).reduce((latest, event) => Math.max(latest, parse(event.occurred_at) || 0), 0);
    const closeMs = Math.min(nowMs, Math.max(startMs + hours * 3600_000, lastEvent + 1000));
    const closeAt = iso(closeMs);
    const userId = cleanText(row.user_id);
    const breakStarted = cleanText(row.active_break_started_at);
    if (breakStarted) {
      await insertTimeEvent(orgId, userId, shiftId, "break_end", closeAt, { automatic: true, reason: "auto_clock_out", break_seconds: Math.max(0, Math.floor((closeMs - parse(breakStarted)) / 1000)) });
    }
    await insertTimeEvent(orgId, userId, shiftId, "clock_out", closeAt, { automatic: true, reason: "auto_clock_out", after_hours: hours, source: "time_clock" });
    const allEvents = (await getWorkforceDatabase().prepare(`SELECT * FROM crew_time_events WHERE organization_id=? AND shift_id=? ORDER BY occurred_at ASC`).all(orgId, shiftId))
      .map((event) => ({ action: asObject(event).action, occurred_at: asObject(event).occurred_at }));
    const metadata = asObject(JSON.parse(cleanText(row.metadata_json) || "{}"));
    const review = { status: "open", reason: "auto_closed", auto_closed: true, auto_clock_out_hours: hours, recorded_out_at: closeAt, claimed_out_at: "", claimed_at: "", claimed_note: "" };
    await getWorkforceDatabase().prepare(`UPDATE crew_time_shifts SET status='closed', clocked_out_at=?, active_break_started_at=NULL, break_seconds=?,
      metadata_json=?, revision=revision+1, updated_at=? WHERE organization_id=? AND id=? AND status='active'`)
      .run(closeAt, breakSecondsWithin(allEvents, startMs, closeMs), JSON.stringify({ ...metadata, clock_out_review: review }), nowIso(), orgId, shiftId);
    return readCrewTimeShift(orgId, shiftId);
  }, orgId);
}

/**
 * An approver settles an open review: `approve` takes the claimed time, or `clocked_out_at` when they set another
 * ("edit and approve"); `reject` keeps the time the clock recorded and needs a note saying why. The shift itself
 * still waits for ordinary approval afterwards; the person is told either way.
 */
export async function decideClockOutReview(orgId: string, shiftId: string, inputValue: unknown, actorUserId: string) {
  const input = asObject(inputValue);
  const decision = cleanText(input.decision);
  if (!["approve", "reject"].includes(decision)) throw badRequest("clock_out_decision_invalid", "Choose approve or reject.");
  const shift = await readCrewTimeShift(orgId, shiftId);
  const review = asObject(shift.clock_out_review);
  if (cleanText(review.status) !== "open") throw conflict("clock_out_review_not_open", "There is no stop time waiting for a decision on this shift.");
  const expected = Number(input.expected_revision || 0);
  if (expected && expected !== Number(shift.revision)) {
    throw conflict("time_shift_revision_conflict", "The timesheet changed elsewhere. Reload and try again.", { current_revision: shift.revision });
  }
  const note = cleanText(input.note).slice(0, 1000);
  const at = nowIso();
  let result: JsonObject;
  if (decision === "reject") {
    if (!note) throw badRequest("clock_out_reject_note_required", "Say why the stop time is not accepted.");
    result = await writeEnd(orgId, shift, null, { ...review, status: "rejected", decided_by_user_id: actorUserId, decided_at: at, decided_out_at: cleanText(review.recorded_out_at), decision_note: note },
      { action: "clock_out_kept", actor_user_id: actorUserId, at, note });
  } else {
    const endMs = parse(input.clocked_out_at || review.claimed_out_at);
    if (!Number.isFinite(endMs)) throw badRequest("clock_out_time_required", "Set the time the shift ended.");
    if (endMs <= parse(shift.clocked_in_at)) throw badRequest("time_shift_window_invalid", "Clock-out must be after clock-in.");
    if (endMs > Date.now()) throw badRequest("clock_out_in_future", "The shift cannot end in the future.");
    if (cleanText(input.clocked_out_at) && endMs - parse(shift.clocked_in_at) > LONGEST_SHIFT_SECONDS * 1000) throw badRequest("time_shift_too_long", "A shift cannot be longer than 24 hours. Check the day.");
    const endAt = iso(endMs);
    const breakSeconds = breakSecondsWithin(shift.events, parse(shift.clocked_in_at), endMs);
    if (breakSeconds >= Math.floor((endMs - parse(shift.clocked_in_at)) / 1000)) throw badRequest("time_shift_break_invalid", "Break time must be shorter than the shift.");
    await assertNoOverlap(orgId, cleanText(shift.user_id), shiftId, cleanText(shift.clocked_in_at), endAt);
    result = await writeEnd(orgId, shift, endAt, { ...review, status: "approved", decided_by_user_id: actorUserId, decided_at: at, decided_out_at: endAt, decision_note: note }, {
      action: "corrected", actor_user_id: actorUserId, at, reason: "forgot_clock_out",
      before: { clocked_in_at: shift.clocked_in_at, clocked_out_at: shift.clocked_out_at, break_seconds: shift.break_seconds, project_id: cleanText(shift.project_id) },
      after: { clocked_in_at: shift.clocked_in_at, clocked_out_at: endAt, break_seconds: breakSeconds, project_id: cleanText(shift.project_id) },
      note
    });
  }
  await (await import("./crew_notifications.js")).notifyClockOutDecided(orgId, result, actorUserId);
  return result;
}

/**
 * What the timesheet shows beside a shift, worked out in the shift's own time zone (the one the phone reported at
 * clock-in, else the organization's): `overnight` when it ends on a later day than it started (or, still open, started
 * on an earlier day than today), `days_open`, and `far_from_job` when a punch was recorded farther from the project
 * than the organization's setting.
 */
export function shiftFlags(shiftValue: unknown, zone: string, rules: ClockRules, nowMs = Date.now()) {
  const shift = asObject(shiftValue);
  const tz = validZone(cleanText(asObject(shift.metadata).timezone)) || validZone(zone) || "UTC";
  const startMs = parse(shift.clocked_in_at);
  const endMs = cleanText(shift.status) === "active" ? nowMs : parse(shift.clocked_out_at);
  const day = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const days = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.round((Date.parse(day(endMs)) - Date.parse(day(startMs))) / 86_400_000) : 0;
  const far = (location: unknown) => { const meters = Number(asObject(location).distance_to_project_meters); return rules.far_from_job_meters > 0 && Number.isFinite(meters) && meters > rules.far_from_job_meters ? Math.round(meters) : null; };
  const farIn = far(shift.clock_in_location), farOut = cleanText(asObject(asObject(shift.clock_out_review)).reason) === "auto_closed" ? null : far(shift.clock_out_location);
  return {
    overnight: days > 0,
    days_open: Math.max(0, days),
    time_zone: tz,
    far_from_job: farIn !== null || farOut !== null ? { clock_in_meters: farIn, clock_out_meters: farOut, threshold_meters: rules.far_from_job_meters } : null
  };
}

function validZone(zone: string) {
  if (!zone) return "";
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { return ""; }
}
