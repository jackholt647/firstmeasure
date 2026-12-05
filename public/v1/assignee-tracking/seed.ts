/**
 * A realistic tracked day for development and demos (docs/architecture/assignee-tracking.md). Writes, into one
 * organization, for one date:
 *
 * - Two groups and six people. The north group (3) clocks in together at the yard, drives to project A, and one
 *   member peels off to a supplier, buys materials (a receipt at 10:42) and comes back. The south group (2) works
 *   project B; one of them has background location denied, so only moments with the app open are recorded, and the
 *   other's phone goes quiet on the drive back (a gap). A sixth person has no app: only the browser clock-in fix.
 * - Shifts with breaks, breadcrumbs, permission reports, a receipt, a checklist completion and a photo.
 *
 * Every record id starts with `seedtrack_` and the date, so running it again for the same date replaces nothing and
 * adds nothing twice. Development only: never run against production.
 */
import { randomUUID } from "node:crypto";
import { saveCapabilityValues } from "../platform/capabilities.js";
import "../platform/capability_defs.js";
import { readDocument, upsertDocument } from "../platform/storage.js";
import { createProject } from "../projects/create.js";
import { createResourceGroup, getWorkforceDatabase, listResourceGroupRows } from "../workforce/storage.js";
import { distanceMeters } from "./core.js";
import { zonedDayStart } from "./service.js";
import { insertPoints, recordStatus, type StoredPoint } from "./store.js";

type LatLng = { lat: number; lng: number };
const YARD: LatLng = { lat: 40.6084, lng: -75.4902 };
const PROJECT_A: LatLng = { lat: 40.6312, lng: -75.4510 };
const PROJECT_B: LatLng = { lat: 40.5795, lng: -75.5302 };
const SUPPLIER: LatLng = { lat: 40.6452, lng: -75.4794 };

/** A deterministic wobble so reruns are identical. */
function jitter(seed: number, meters: number): LatLng {
  const a = Math.sin(seed * 12.9898) * 43758.5453, b = Math.sin(seed * 78.233) * 12543.123;
  return { lat: ((a - Math.floor(a)) - 0.5) * 2 * meters / 111_195, lng: ((b - Math.floor(b)) - 0.5) * 2 * meters / 84_000 };
}

/** Drive along a street grid: first along latitude, then longitude, at about 12 m/s, one fix every 15 s. */
function drivePoints(from: LatLng, to: LatLng, startMs: number, seed: number, offset: LatLng = { lat: 0, lng: 0 }) {
  const corner = { lat: to.lat, lng: from.lng };
  const legs = [[from, corner], [corner, to]] as const;
  const total = distanceMeters(from, corner) + distanceMeters(corner, to);
  const seconds = Math.max(120, Math.round(total / 12));
  const out: Array<{ t: number; lat: number; lng: number; spd: number }> = [];
  for (let s = 15; s < seconds; s += 15) {
    let along = total * s / seconds;
    let point: LatLng = to;
    for (const [a, b] of legs) {
      const length = distanceMeters(a, b);
      if (along <= length) { point = { lat: a.lat + (b.lat - a.lat) * along / length, lng: a.lng + (b.lng - a.lng) * along / length }; break; }
      along -= length;
    }
    const wobble = jitter(seed + s, 4);
    out.push({ t: startMs + s * 1000, lat: point.lat + wobble.lat + offset.lat, lng: point.lng + wobble.lng + offset.lng, spd: 12 });
  }
  return { points: out, endMs: startMs + seconds * 1000 };
}

function stillPoints(at: LatLng, fromMs: number, toMs: number, seed: number, everyS = 300) {
  const out: Array<{ t: number; lat: number; lng: number; spd: number }> = [];
  for (let t = fromMs; t <= toMs; t += everyS * 1000) {
    const wobble = jitter(seed + t / 1000, 12);
    out.push({ t, lat: at.lat + wobble.lat, lng: at.lng + wobble.lng, spd: 0 });
  }
  return out;
}

export async function seedTrackingDay(orgId: string, options: { date: string; tz?: string }) {
  const tz = options.tz || "America/New_York";
  const date = options.date;
  const day0 = zonedDayStart(date, tz);
  const at = (hh: number, mm: number) => day0 + (hh * 60 + mm) * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const tag = `seedtrack_${date.replace(/-/g, "")}`;

  await saveCapabilityValues(orgId, { "crew.location_tracking": true });

  // People.
  const people = [
    { key: "alex", name: "Alex Rivera", group: "north" }, { key: "jordan", name: "Jordan Lee", group: "north" }, { key: "sam", name: "Sam Patel", group: "north" },
    { key: "casey", name: "Casey Morgan", group: "south" }, { key: "taylor", name: "Taylor Brooks", group: "south" }, { key: "drew", name: "Drew Kim", group: "" }
  ].map((p) => ({ ...p, id: `seedtrack_user_${p.key}` }));
  for (const person of people) {
    const existing = await readDocument(orgId, "users", person.id).catch(() => null);
    if (!existing) await upsertDocument(orgId, "users", { id: person.id, data: { name: person.name, email: `${person.key}.seedtrack@example.test`, status: "active", role: "viewer", access_role_ids: ["crew_member"] } });
  }
  const groups = { north: "seedtrack_group_north", south: "seedtrack_group_south" };
  const existingGroups = new Set((await listResourceGroupRows(orgId)).map((g) => String(g.id)));
  if (!existingGroups.has(groups.north)) await createResourceGroup(orgId, { id: groups.north, name: "North team", member_user_ids: people.filter((p) => p.group === "north").map((p) => p.id), metadata: { display_color: "#2563eb" } });
  if (!existingGroups.has(groups.south)) await createResourceGroup(orgId, { id: groups.south, name: "South team", member_user_ids: people.filter((p) => p.group === "south").map((p) => p.id), metadata: { display_color: "#16a34a" } });

  // Projects, scheduled for the day.
  const projectA = `seedtrack_project_a`, projectB = `seedtrack_project_b`;
  const projectDoc = (id: string, title: string, address: string, point: LatLng, groupId: string) => ({ id, data: {
    title, address, lat: point.lat, lng: point.lng, status: "active",
    events: [{ id: `${id}_${tag}`, kind: "project_work", type: "project_work", title: `${title} — install`, start_date: date, end_date: date, all_day: true,
      resource_refs: [{ kind: "resource_group", id: groupId, role: "crew" }] }]
  } });
  for (const [id, title, address, point, groupId] of [
    [projectA, "Hartman roof replacement", "1420 N Cedar Crest Blvd, Allentown, PA", PROJECT_A, groups.north],
    [projectB, "Okafor siding and gutters", "2210 S 4th St, Allentown, PA", PROJECT_B, groups.south]
  ] as const) {
    const existing = await readDocument(orgId, "projects", id).catch(() => null);
    const doc = projectDoc(id, title, address, point, groupId);
    if (!existing) await createProject(orgId, doc);
    else {
      const data = (existing as any).data || {};
      const events = Array.isArray(data.events) ? data.events : [];
      if (!events.some((e: any) => e?.id === doc.data.events[0]!.id)) await upsertDocument(orgId, "projects", { id, data: { ...data, events: [...events, doc.data.events[0]] } }, { mustExist: true });
    }
  }

  // Shifts and their clock events.
  const db = getWorkforceDatabase();
  const shiftOf = new Map<string, string>();
  const clock = async (personId: string, inMs: number, outMs: number, where: { in: LatLng; out: LatLng }, breaks: Array<[number, number]>, source: "app" | "web") => {
    const shiftId = `${tag}_${personId}`;
    shiftOf.set(personId, shiftId);
    if (await db.prepare("SELECT id FROM crew_time_shifts WHERE organization_id=? AND id=?").get(orgId, shiftId)) return;
    const breakSeconds = breaks.reduce((sum, [a, b]) => sum + Math.round((b - a) / 1000), 0);
    const location = (p: LatLng, ms: number) => ({ status: "captured", latitude: p.lat, longitude: p.lng, accuracy_meters: source === "web" ? 35 : 8, captured_at: iso(ms) });
    await db.prepare(`INSERT INTO crew_time_shifts (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, break_seconds, metadata_json, revision, created_at, updated_at)
      VALUES (?, ?, ?, 'closed', ?, ?, ?, ?, 1, ?, ?)`).run(shiftId, orgId, personId, iso(inMs), iso(outMs), breakSeconds,
      JSON.stringify({ location: location(where.in, inMs), source: "crew_app", seed: tag }), iso(inMs), iso(outMs));
    const event = async (action: string, ms: number, data: Record<string, unknown>) => db.prepare(`INSERT INTO crew_time_events (id, organization_id, user_id, shift_id, action, occurred_at, data_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(`${shiftId}_${action}_${ms}`, orgId, personId, shiftId, action, iso(ms), JSON.stringify(data), iso(ms));
    await event("clock_in", inMs, { location: location(where.in, inMs), source: "crew_app" });
    for (const [a, b] of breaks) { await event("break_start", a, {}); await event("break_end", b, { break_seconds: Math.round((b - a) / 1000) }); }
    await event("clock_out", outMs, { location: location(where.out, outMs), source: "crew_app" });
  };

  const points = new Map<string, Array<{ t: number; lat: number; lng: number; spd: number }>>();
  const add = (personId: string, list: Array<{ t: number; lat: number; lng: number; spd: number }>) => points.set(personId, [...(points.get(personId) || []), ...list]);
  const lunch: Array<[number, number]> = [[at(12, 0), at(12, 30)]];

  // North: together to A; Sam to the supplier and back.
  const north = people.filter((p) => p.group === "north");
  for (const [index, person] of north.entries()) {
    const seed = index * 1000 + 7;
    const inMs = at(6, 58 + index);
    await clock(person.id, inMs, at(16, index), { in: YARD, out: YARD }, lunch, "app");
    const offset = jitter(seed, 6);
    add(person.id, stillPoints(YARD, inMs, at(7, 20), seed, 120));
    const toA = drivePoints(YARD, PROJECT_A, at(7, 20) + index * 20_000, seed, offset);
    add(person.id, toA.points);
    if (person.key === "sam") {
      add(person.id, stillPoints(PROJECT_A, toA.endMs, at(10, 20), seed, 300));
      const toSupplier = drivePoints(PROJECT_A, SUPPLIER, at(10, 20), seed + 1);
      add(person.id, toSupplier.points);
      add(person.id, stillPoints(SUPPLIER, toSupplier.endMs, at(10, 50), seed + 2, 60));
      const back = drivePoints(SUPPLIER, PROJECT_A, at(10, 50), seed + 3);
      add(person.id, back.points);
      add(person.id, stillPoints(PROJECT_A, back.endMs, at(15, 30), seed + 4, 300));
    } else {
      add(person.id, stillPoints(PROJECT_A, toA.endMs, at(15, 30), seed, 300));
    }
    const home = drivePoints(PROJECT_A, YARD, at(15, 30) + index * 20_000, seed + 5, offset);
    add(person.id, home.points);
    add(person.id, stillPoints(YARD, home.endMs, at(16, index), seed + 6, 120));
  }

  // South: to B; Taylor records only with the app open; Casey's phone goes quiet on the way back.
  const casey = people.find((p) => p.key === "casey")!, taylor = people.find((p) => p.key === "taylor")!;
  for (const [index, person] of [casey, taylor].entries()) {
    const seed = 5000 + index * 1000;
    await clock(person.id, at(7, 30 + index), at(15, 30 + index), { in: YARD, out: YARD }, lunch, "app");
    const all = [
      ...stillPoints(YARD, at(7, 30 + index), at(7, 45), seed, 120),
      ...drivePoints(YARD, PROJECT_B, at(7, 45), seed, jitter(seed, 6)).points,
      ...stillPoints(PROJECT_B, at(8, 2), at(15, 0), seed, 300),
      ...drivePoints(PROJECT_B, YARD, at(15, 0), seed + 1, jitter(seed, 6)).points,
      ...stillPoints(YARD, at(15, 16), at(15, 30 + index), seed + 2, 120)
    ];
    if (person.key === "taylor") {
      const open = [[at(7, 31), at(7, 38)], [at(12, 0), at(12, 6)], [at(15, 20), at(15, 31)]];
      add(person.id, all.filter((p) => open.some(([a, b]) => p.t >= a! && p.t <= b!)));
    } else {
      add(person.id, all.filter((p) => !(p.t > at(15, 1) && p.t < at(15, 20))));
    }
  }

  // Drew: no app; a browser clock-in at project A.
  const drew = people.find((p) => p.key === "drew")!;
  await clock(drew.id, at(8, 0), at(16, 30), { in: PROJECT_A, out: PROJECT_A }, [[at(12, 15), at(12, 45)]], "web");

  for (const [personId, list] of points) {
    const rows: StoredPoint[] = list.map((p) => ({ t: Math.round(p.t), lat: p.lat, lng: p.lng, acc: p.spd > 0 ? 6 : 12, spd: p.spd, src: "fused", moving: p.spd > 0,
      battery: 0.9 - (p.t - day0) / 86_400_000, charging: false, mock: false, device_id: `seedtrack_device_${personId}`, shift_id: shiftOf.get(personId)! }));
    await insertPoints(orgId, personId, rows, iso(Date.now()));
  }

  // Permission reports.
  const granted = { foreground: "granted", background: "granted", precise: true, services_enabled: true, battery_unrestricted: true, low_power_mode: false, notifications: "granted" };
  for (const person of people) {
    const deviceId = person.key === "drew" ? `seedtrack_browser_${person.id}` : `seedtrack_device_${person.id}`;
    const platform = person.key === "drew" ? "web" : person.key === "taylor" ? "ios" : "android";
    const permission = person.key === "taylor" ? { ...granted, background: "denied", battery_unrestricted: null } : person.key === "drew" ? { foreground: "granted", background: "not_applicable", precise: null, services_enabled: null, battery_unrestricted: null, low_power_mode: null, notifications: "undetermined" } : granted;
    const state = person.key === "taylor" ? "foreground_only" : person.key === "drew" ? "no_app" : "ok";
    await recordStatus(orgId, { user_id: person.id, device_id: deviceId, reported_ms: at(6, 50), platform, app_version: platform === "web" ? "" : "1.0.10", os_version: platform === "ios" ? "18.2" : "15", state, permission }, iso(Date.now()));
  }

  // The receipt Sam captured at the supplier.
  const receiptId = `${tag}_receipt_sam`;
  if (!(await readDocument(orgId, "payment_receipts", receiptId).catch(() => null))) {
    await upsertDocument(orgId, "payment_receipts", { id: receiptId, data: {
      schema_version: 1, organization_id: orgId, branch_id: "default", project_id: projectA, status: "extracted",
      owner: { kind: "project", id: projectA }, associations: [{ kind: "project", id: projectA }],
      uploaded_by: { user_id: people.find((p) => p.key === "sam")!.id, name: "Sam Patel" }, uploaded_at: iso(at(10, 44)),
      file: { file_name: "receipt.jpg", content_type: "image/jpeg", size_bytes: 0 },
      extraction: { title: "Home Depot #4142", vendor_name: "Home Depot", total_cents: 18420, currency: "USD", purchase_date: date, purchase_time: "10:42", purchase_timezone: tz }
    } });
  }

  // Actions: a checklist completed and a photo, as the work engine records them.
  const { createEventRecord, getWorkDatabase } = await import("../work/storage.js");
  const alex = people.find((p) => p.key === "alex")!, jordan = people.find((p) => p.key === "jordan")!;
  for (const [type, person, ms, payload] of [
    ["crew.checklist.completed", alex, at(14, 30), { title: "Tear-off inspection" }],
    ["media.uploaded", jordan, at(13, 10), { title: "Decking photo", kind: "image" }]
  ] as const) {
    const { event, created } = await createEventRecord({ organization_id: orgId, project_id: projectA, type, idempotency_key: `${tag}:${type}:${person.id}`,
      payload: { ...payload, seed: tag }, context: { actor_user_id: person.id }, actor_user_id: person.id, visibility: "activity" }, { occurredAt: iso(ms) });
    if (created) await getWorkDatabase().prepare("UPDATE work_events SET status='completed', processed_at=? WHERE id=?").run(iso(Date.now()), String((event as any).id));
  }

  return { organization_id: orgId, date, tz, people: people.map((p) => p.id), groups: Object.values(groups), projects: [projectA, projectB], receipt: receiptId, run: randomUUID() };
}
