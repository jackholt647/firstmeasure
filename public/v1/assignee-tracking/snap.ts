/**
 * Road snapping for finished shifts (docs/architecture/assignee-tracking.md#roads).
 *
 * The day view never calls a provider and never writes: it draws a drive snapped to roads only when this task has
 * already stored the snapped line, and otherwise the smoothed line, labelled as such. The platform worker task
 * `assignee-tracking-snap` takes shifts that closed in the last two days, rebuilds their journey and snaps each
 * drive once with the Google Roads API (100 points a request). A drive's key includes its first and last fix and
 * its number of fixes, so a late batch that changes the drive makes it snap again rather than show a stale line.
 *
 * When Google refuses the key (the Roads API is not enabled), the task stops for six hours and the view keeps
 * showing smoothed lines; `roadSnappingStatus` says why.
 */
import { env } from "../src/config/env.js";
import { buildJourney, DEFAULT_JOURNEY_OPTIONS, type PathPoint, type Segment } from "./core.js";
import { readPoints, readSnap, trackingStore, writeSnap } from "./store.js";

const CHUNK = 100;
let refusedUntil = 0;
let lastRefusal = "";

export function segmentKey(userId: string, segment: Pick<Segment, "start" | "end" | "path">) {
  return `${userId}:${segment.start}:${segment.end}:${segment.path.length}`;
}

export function roadSnappingStatus() {
  if (!String(env.googleMapsApiKey || "").trim()) return { provider: "none", state: "no_key" };
  if (Date.now() < refusedUntil) return { provider: "google_roads", state: "refused", reason: lastRefusal };
  return { provider: "google_roads", state: "on" };
}

type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** Snaps a path; answers null when the provider refuses or fails. Times of points added along the road are interpolated. */
export async function snapPath(path: PathPoint[], fetcher: Fetcher = fetch as unknown as Fetcher): Promise<PathPoint[] | null> {
  const key = String(env.googleMapsApiKey || "").trim();
  if (!key || path.length < 2 || Date.now() < refusedUntil) return null;
  const out: PathPoint[] = [];
  for (let start = 0; start < path.length - 1; start += CHUNK - 1) {
    const chunk = path.slice(start, start + CHUNK);
    const url = `https://roads.googleapis.com/v1/snapToRoads?interpolate=true&path=${encodeURIComponent(chunk.map((p) => `${p[0]},${p[1]}`).join("|"))}&key=${encodeURIComponent(key)}`;
    const response = await fetcher(url).catch(() => null);
    if (!response) return null;
    const body = await response.json().catch(() => ({})) as { snappedPoints?: Array<{ location?: { latitude?: number; longitude?: number }; originalIndex?: number }>; error?: { status?: string; message?: string } };
    if (!response.ok) {
      if (response.status === 403 || body.error?.status === "PERMISSION_DENIED" || body.error?.status === "REQUEST_DENIED") {
        refusedUntil = Date.now() + 6 * 3600_000;
        lastRefusal = String(body.error?.status || response.status);
      }
      return null;
    }
    const snapped = body.snappedPoints || [];
    if (!snapped.length) return null;
    // Points with an originalIndex keep that fix's time; points between them get times spread evenly.
    const timed: Array<[number, number, number | null]> = snapped.map((p) => [Number(p.location?.latitude), Number(p.location?.longitude), Number.isInteger(p.originalIndex) ? chunk[p.originalIndex!]![2] : null]);
    let lastKnown = 0;
    for (let k = 0; k < timed.length; k += 1) {
      if (timed[k]![2] === null) continue;
      for (let g = lastKnown + 1; g < k; g += 1) {
        const a = timed[lastKnown]![2] ?? chunk[0]![2], b = timed[k]![2]!;
        timed[g]![2] = Math.round(a + (b - a) * (g - lastKnown) / (k - lastKnown));
      }
      lastKnown = k;
    }
    const lastTime = chunk[chunk.length - 1]![2];
    for (const p of timed) {
      const point: PathPoint = [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6, p[2] ?? lastTime];
      if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
      if (out.length && out[out.length - 1]![0] === point[0] && out[out.length - 1]![1] === point[1]) continue;
      out.push(point);
    }
  }
  return out.length >= 2 ? out : null;
}

/** Drives of the day replaced by their stored snapped lines, where one exists. Reads only. */
export async function withStoredSnaps(orgId: string, userId: string, segments: Segment[]) {
  const out: Segment[] = [];
  for (const segment of segments) {
    if (segment.kind !== "drive") { out.push(segment); continue; }
    const stored = await readSnap(orgId, segmentKey(userId, segment)).catch(() => null);
    out.push(stored ? { ...segment, method: "roads", path: stored.path } : segment);
  }
  return out;
}

/** Platform worker task: snap the drives of shifts that closed in the last two days. */
export async function snapRecentShifts(nowMs = Date.now(), options: { limit?: number; fetcher?: Fetcher } = {}) {
  if (roadSnappingStatus().state !== "on") return { snapped: 0, skipped: roadSnappingStatus().state };
  const { getWorkforceDatabase } = await import("../workforce/storage.js");
  const { readTrackingSettings } = await import("./service.js");
  const orgRows = await trackingStore().prepare("SELECT DISTINCT organization_id, shift_id, user_id FROM assignee_location_points WHERE recorded_ms>=?").all(nowMs - 2 * 86_400_000);
  let snapped = 0, requests = 0;
  const limit = options.limit ?? 400;
  for (const row of orgRows) {
    if (requests >= limit) break;
    const orgId = String(row.organization_id), shiftId = String(row.shift_id), userId = String(row.user_id);
    const shift = await getWorkforceDatabase().prepare("SELECT clocked_in_at, clocked_out_at FROM crew_time_shifts WHERE organization_id=? AND id=?").get(orgId, shiftId);
    if (!shift?.clocked_out_at) continue;
    const from = Date.parse(String(shift.clocked_in_at)) - 120_000, to = Date.parse(String(shift.clocked_out_at)) + 120_000;
    const points = (await readPoints(orgId, [userId], from, to)).get(userId) || [];
    const settings = await readTrackingSettings(orgId);
    const journey = buildJourney(points, { ...DEFAULT_JOURNEY_OPTIONS, max_accuracy_m: settings.sampling.max_accuracy_m });
    for (const segment of journey.segments) {
      if (segment.kind !== "drive" || segment.path.length < 3) continue;
      const key = segmentKey(userId, segment);
      if (await readSnap(orgId, key)) continue;
      requests += Math.ceil(segment.path.length / (CHUNK - 1));
      const path = await snapPath(segment.path, options.fetcher);
      if (!path) { if (Date.now() < refusedUntil) return { snapped, skipped: "refused" }; continue; }
      await writeSnap(orgId, key, "google_roads", path, new Date(nowMs).toISOString());
      snapped += 1;
    }
  }
  return { snapped, requests };
}
