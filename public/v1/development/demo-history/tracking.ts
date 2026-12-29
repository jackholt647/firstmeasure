/**
 * Development-only: where the demo company's people went while they were on the clock, so Timesheets › Map has days to
 * show (docs/architecture/assignee-tracking.md). It follows the shifts timesheets.ts wrote, read back from the time
 * clock, and never adds a fix outside one: from clock-in to clock-out, as the phone app records.
 *
 * Each shift is mostly time on site (a fix every few minutes while still, as the phone samples). On some days the group
 * runs to the yard for materials mid-morning, or drops by its next job's house after lunch, and drives back; the routes
 * go between the real demo project addresses (and the yard) along two legs, like streets, a fix every 15 seconds. One
 * person's phone allows location only while the app is open (`foreground_only`: fixes only around their clock punches),
 * and one has no phone app, so the map's permission states have examples. Everyone else's phone allows it always.
 *
 * `planDemoTracking` is pure and deterministic (the shifts and the places). `writeDemoTracking` stores the fixes through
 * the tracking store, keyed by person, device and time, so running it again stores nothing twice. It writes only where
 * the organization's Location Tracking switch (`crew.location_tracking`) is on.
 */
import { createHash } from 'node:crypto';
import type { PermissionReport } from '../../assignee-tracking/core.js';
import type { StoredPoint } from '../../assignee-tracking/store.js';
import type { ProjectPlan } from './plan.js';
import { timesheetPeople, type TimesheetPerson } from './timesheets.js';

const MIN = 60_000;
const text = (value: unknown) => String(value ?? '').trim();
const draw = (key: string, n: number) => parseInt(createHash('sha256').update(key).digest('hex').slice(0, 8), 16) % Math.max(1, n);
/** The company's yard (demo-company's `yard_address`), as timesheets.ts. */
export const YARD = { lat: 39.1659, lng: -84.5396 };

type LatLng = { lat: number; lng: number };
export type TrackingShift = {
  id: string; userId: string;
  clocked_in_at: number; clocked_out_at: number | null;
  breaks: Array<{ start: number; end: number | null }>;
  /** Where the shift's job is (its project's point), and the group's next job, when there is one. */
  site: LatLng; next: LatLng | null;
};
export type DeviceKind = 'always' | 'foreground_only' | 'no_app';
export type PlannedTrack = { userId: string; shiftId: string; device: DeviceKind; points: Array<{ t: number; lat: number; lng: number; acc: number; spd: number; moving: boolean }> };

const metersBetween = (a: LatLng, b: LatLng) => {
  const dLat = (b.lat - a.lat) * 111_195, dLng = (b.lng - a.lng) * 111_195 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
};
/** A small, stable wobble so a still phone does not sit on one spot. */
const wobble = (key: string, meters: number) => ({
  lat: ((draw(`${key}:a`, 2001) - 1000) / 1000) * meters / 111_195,
  lng: ((draw(`${key}:b`, 2001) - 1000) / 1000) * meters / 85_000
});

/** Fixes at a place from `from` to `to`, every few minutes. */
function still(key: string, at: LatLng, from: number, to: number) {
  const out: PlannedTrack['points'] = [];
  for (let t = from, i = 0; t <= to; i++) {
    const w = wobble(`${key}:${i}`, 18);
    out.push({ t, lat: round(at.lat + w.lat), lng: round(at.lng + w.lng), acc: 6 + draw(`${key}:${i}:acc`, 18), spd: 0, moving: false });
    t += (3 + draw(`${key}:${i}:gap`, 4)) * MIN;
  }
  return out;
}

/** A drive along two legs (north–south, then east–west, or the other way), a fix every 15 seconds at town speeds. */
function drive(key: string, from: LatLng, to: LatLng, startMs: number) {
  const corner = draw(`${key}:corner`, 2) ? { lat: to.lat, lng: from.lng } : { lat: from.lat, lng: to.lng };
  const legs: Array<[LatLng, LatLng]> = [[from, corner], [corner, to]];
  const total = legs.reduce((sum, [a, b]) => sum + metersBetween(a, b), 0);
  const speed = 11 + draw(`${key}:speed`, 6);   // 11–16 m/s, about 25–36 mph with stops folded in
  const seconds = Math.max(60, Math.round(total / speed));
  const out: PlannedTrack['points'] = [];
  for (let s = 0; s <= seconds; s += 15) {
    let along = (s / seconds) * total, point = to;
    for (const [a, b] of legs) {
      const length = metersBetween(a, b);
      if (along <= length) { const f = length ? along / length : 0; point = { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f }; break; }
      along -= length;
    }
    const w = wobble(`${key}:${s}`, 6);
    out.push({ t: startMs + s * 1000, lat: round(point.lat + w.lat), lng: round(point.lng + w.lng), acc: 5 + draw(`${key}:${s}:acc`, 8), spd: speed, moving: true });
  }
  return { points: out, end: startMs + seconds * 1000 };
}
const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** Who has which phone: the fourth person allows location only while the app is open, the sixth has no app. */
export function deviceKinds(userIds: string[]): Map<string, DeviceKind> {
  return new Map(userIds.map((id, index) => [id, index === 3 ? 'foreground_only' : index === 5 ? 'no_app' : 'always']));
}

export function planDemoTracking(shifts: TrackingShift[], devices: Map<string, DeviceKind>, now: number): PlannedTrack[] {
  const tracks: PlannedTrack[] = [];
  for (const shift of shifts) {
    const device = devices.get(shift.userId) || 'always';
    if (device === 'no_app') continue;
    const key = `${shift.userId}:${shift.id}`;
    const end = Math.min(shift.clocked_out_at ?? now, now);
    if (end <= shift.clocked_in_at) continue;
    const points: PlannedTrack['points'] = [];
    // Mid-morning: a run to the yard for materials (one day in four), else after lunch now and then: by the next job.
    const trip = draw(`${key}:trip`, 8);
    const lunchEnd = shift.breaks.find((b) => b.end)?.end ?? null;
    let errand: { to: LatLng; at: number; stay: number } | null = null;
    if (trip <= 1) errand = { to: YARD, at: shift.clocked_in_at + (120 + draw(`${key}:yardat`, 60)) * MIN, stay: (12 + draw(`${key}:yardstay`, 14)) * MIN };
    else if (trip === 2 && shift.next && lunchEnd && metersBetween(shift.site, shift.next) > 400) errand = { to: shift.next, at: lunchEnd + (10 + draw(`${key}:nextat`, 30)) * MIN, stay: (15 + draw(`${key}:nextstay`, 20)) * MIN };
    let t = shift.clocked_in_at;
    if (errand && errand.at < end - 90 * MIN) {
      points.push(...still(`${key}:am`, shift.site, t, errand.at));
      const out = drive(`${key}:out`, shift.site, errand.to, errand.at + MIN);
      points.push(...out.points);
      const leave = out.end + errand.stay;
      points.push(...still(`${key}:there`, errand.to, out.end + 2 * MIN, leave));
      const back = drive(`${key}:back`, errand.to, shift.site, leave + MIN);
      points.push(...back.points);
      t = back.end + 3 * MIN;
    }
    points.push(...still(`${key}:pm`, shift.site, t, end));
    let kept = points.filter((p) => p.t >= shift.clocked_in_at && p.t <= end).sort((a, b) => a.t - b.t);
    // Location only while the app is open: around the clock punches, when they had it open.
    if (device === 'foreground_only') {
      const open = [shift.clocked_in_at, ...shift.breaks.flatMap((b) => [b.start, b.end ?? b.start]), shift.clocked_out_at ?? end];
      kept = kept.filter((p) => open.some((at) => p.t >= at - 2 * MIN && p.t <= at + 6 * MIN));
    }
    tracks.push({ userId: shift.userId, shiftId: shift.id, device, points: kept });
  }
  return tracks;
}

export function permissionFor(device: DeviceKind): PermissionReport {
  return device === 'foreground_only'
    ? { foreground: 'granted', background: 'denied', precise: true, services_enabled: true, notifications: 'granted' } as PermissionReport
    : { foreground: 'granted', background: 'granted', precise: true, services_enabled: true, notifications: 'granted' } as PermissionReport;
}

export type TrackingWriteInput = {
  org: string;
  now: number;
  plans: ProjectPlan[];
  company: { crews: { memberIds: string[] }[]; serviceTech?: string };
  projectId: (key: string) => string;
  /** As in `writeDemoTimesheets`. */
  people?: TimesheetPerson[];
  step: <T>(name: string, run: () => Promise<T>) => Promise<T | undefined>;
};

/** Stores the planned fixes and each phone's permission report for the shifts in the time clock. */
export async function writeDemoTracking(input: TrackingWriteInput) {
  const { org, now, step } = input;
  const people = input.people?.length ? input.people : timesheetPeople(input.company);
  if (!people.length) return { shifts: 0, points: 0 };
  const clock = await import('../../workforce/crew_storage.js');
  const { insertPoints, recordStatus } = await import('../../assignee-tracking/store.js');
  const { permissionState } = await import('../../assignee-tracking/core.js');
  // Where each job is, by project id, and each group's jobs in order, for "the next job".
  const placeOf = new Map<string, LatLng>();
  const jobs: Array<{ crew: number | null; start: number; projectId: string }> = [];
  for (const plan of input.plans) {
    const lat = Number(plan.address.lat), lng = Number(plan.address.lng);
    const id = input.projectId(plan.key);
    if (plan.address.lat != null && plan.address.lng != null && Number.isFinite(lat) && Number.isFinite(lng)) placeOf.set(id, { lat, lng });
    for (const work of plan.work) if (work.assignee.kind === 'crew' || work.assignee.kind === 'tech') jobs.push({ crew: work.assignee.kind === 'crew' ? work.assignee.index : null, start: +new Date(work.start_at), projectId: id });
  }
  const devices = deviceKinds(people.map((person) => person.userId));
  const from = new Date(now - 30 * 86_400_000).toISOString();
  const shifts: TrackingShift[] = [];
  for (const person of people) {
    const rows = await clock.listCrewTimeShifts(org, { user_id: person.userId, from, limit: 1000 }) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const shiftId = text(row.id);
      const projectId = text(row.project_id);
      const inAt = Date.parse(text(row.clocked_in_at));
      if (!Number.isFinite(inAt)) continue;
      const site = placeOf.get(projectId) || YARD;
      const next = jobs.filter((job) => job.crew === person.crew && job.start > inAt && job.projectId !== projectId).sort((a, b) => a.start - b.start)[0];
      const breaks = (Array.isArray(row.events) ? row.events as Array<Record<string, unknown>> : [])
        .filter((event) => ['break_start', 'break_end'].includes(text(event.action)))
        .reduce((list: TrackingShift['breaks'], event) => {
          const at = Date.parse(text(event.occurred_at));
          if (text(event.action) === 'break_start') list.push({ start: at, end: null });
          else if (list.length && list[list.length - 1]!.end === null) list[list.length - 1]!.end = at;
          return list;
        }, []);
      const out = Date.parse(text(row.clocked_out_at));
      shifts.push({ id: shiftId, userId: person.userId, clocked_in_at: inAt, clocked_out_at: Number.isFinite(out) ? out : null, breaks, site, next: next ? placeOf.get(next.projectId) || null : null });
    }
  }
  const tracks = planDemoTracking(shifts, devices, now);
  let stored = 0;
  const firstShift = new Map<string, number>();
  for (const shift of shifts) firstShift.set(shift.userId, Math.min(firstShift.get(shift.userId) ?? Infinity, shift.clocked_in_at));
  for (const [userId, device] of devices) {
    if (device === 'no_app' || !firstShift.has(userId)) continue;
    const permission = permissionFor(device);
    await step('tracking.permission', () => recordStatus(org, { user_id: userId, device_id: `demo-${userId}`.slice(0, 120), reported_ms: firstShift.get(userId)! - 5 * MIN,
      platform: 'android', app_version: '1.0.10', os_version: '15', state: permissionState(permission, 'android'), permission }, new Date(now).toISOString()));
  }
  for (const track of tracks) {
    const rows: StoredPoint[] = track.points.map((p) => ({ ...p, src: p.moving ? 'gps' : 'fused', mock: false, device_id: `demo-${track.userId}`.slice(0, 120), shift_id: track.shiftId, battery: null, charging: null, alt: null, hdg: null }));
    const count = await step('tracking.points', () => insertPoints(org, track.userId, rows, new Date(now).toISOString()));
    stored += count || 0;
  }
  return { shifts: tracks.length, points: stored, devices: Object.fromEntries(devices) };
}

export const _test = { drive, still, metersBetween };
