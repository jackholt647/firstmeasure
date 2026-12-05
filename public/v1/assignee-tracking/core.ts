/**
 * Assignee location tracking: the pure part (docs/architecture/assignee-tracking.md).
 *
 * Nothing here reads storage or the clock. It turns a person's stored breadcrumbs into a journey: it drops fixes
 * that cannot be trusted, finds where they stopped, smooths what is left between stops, marks gaps honestly, and
 * says when they were inside each project's geofence. The service feeds it rows and the day endpoint publishes the
 * result, so the rules can be tested without a database.
 */

export type Point = {
  t: number; lat: number; lng: number; acc: number;
  spd?: number | null; src?: string; moving?: boolean | null; mock?: boolean;
};
export type PathPoint = [number, number, number];
export type Segment = {
  kind: "drive" | "walk" | "still" | "gap";
  method: "roads" | "smoothed" | "straight";
  start: string; end: string; distance_m: number; path: PathPoint[];
};
export type Stop = {
  id: string; lat: number; lng: number; radius_m: number;
  arrived_at: string; left_at: string; duration_s: number; points: number;
  place: { kind: "project" | "receipt" | "unknown"; project_id?: string; receipt_id?: string; label: string };
};
export type Visit = { project_id: string; arrived_at: string; left_at: string; duration_s: number; source: "geofence" | "clock" };
export type JourneyOptions = {
  max_accuracy_m: number;
  max_speed_mps: number;
  stop_radius_m: number;
  stop_min_s: number;
  gap_s: number;
  smoothing_window: number;
};
export const DEFAULT_JOURNEY_OPTIONS: JourneyOptions = {
  max_accuracy_m: 100,
  // 70 m/s is 250 km/h: faster than any road trip, slower than a fix jumping between towers.
  max_speed_mps: 70,
  stop_radius_m: 75,
  stop_min_s: 180,
  gap_s: 900,
  smoothing_window: 2
};

const EARTH_M = 6_371_008.8;
const rad = (deg: number) => deg * Math.PI / 180;
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}
const iso = (ms: number) => new Date(ms).toISOString();
const round = (value: number, places = 6) => Math.round(value * 10 ** places) / 10 ** places;

export type CleanResult = { kept: Point[]; dropped: { t: number; reason: "accuracy" | "speed" | "duplicate" }[] };

/** Fixes worse than the accuracy limit, and fixes that imply an impossible jump from the last trusted one, are left out. */
export function cleanPoints(input: Point[], options: JourneyOptions = DEFAULT_JOURNEY_OPTIONS): CleanResult {
  const sorted = [...input].filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
  const kept: Point[] = [];
  const dropped: CleanResult["dropped"] = [];
  for (const point of sorted) {
    const previous = kept[kept.length - 1];
    if (previous && previous.t === point.t) { dropped.push({ t: point.t, reason: "duplicate" }); continue; }
    if (!(point.acc >= 0) || point.acc > options.max_accuracy_m) { dropped.push({ t: point.t, reason: "accuracy" }); continue; }
    if (previous) {
      const seconds = (point.t - previous.t) / 1000;
      // Allow for both fixes' error before calling a jump impossible.
      const meters = Math.max(0, distanceMeters(previous, point) - point.acc - previous.acc);
      if (seconds > 0 && meters / seconds > options.max_speed_mps) { dropped.push({ t: point.t, reason: "speed" }); continue; }
    }
    kept.push(point);
  }
  return { kept, dropped };
}

/**
 * Stops: the person stayed within `stop_radius_m` of one place for at least `stop_min_s`. A phone that samples
 * rarely while still (every few minutes) still makes a stop: time between two fixes at the same place counts.
 */
export function detectStops(points: Point[], options: JourneyOptions = DEFAULT_JOURNEY_OPTIONS) {
  const stops: Array<{ from: number; to: number; lat: number; lng: number; radius: number }> = [];
  let i = 0;
  while (i < points.length) {
    let sumLat = points[i]!.lat, sumLng = points[i]!.lng, count = 1;
    let j = i + 1;
    while (j < points.length) {
      const centre = { lat: sumLat / count, lng: sumLng / count };
      const allowance = options.stop_radius_m + Math.min(points[j]!.acc, options.stop_radius_m);
      if (distanceMeters(centre, points[j]!) > allowance) break;
      sumLat += points[j]!.lat; sumLng += points[j]!.lng; count += 1; j += 1;
    }
    const last = j - 1;
    if (last > i && (points[last]!.t - points[i]!.t) / 1000 >= options.stop_min_s) {
      const centre = { lat: sumLat / count, lng: sumLng / count };
      let radius = 0;
      for (let k = i; k <= last; k += 1) radius = Math.max(radius, distanceMeters(centre, points[k]!));
      stops.push({ from: i, to: last, lat: centre.lat, lng: centre.lng, radius: Math.max(25, Math.round(radius)) });
      i = j;
    } else {
      i += 1;
    }
  }
  return stops;
}

/** A weighted moving average: fixes with better accuracy pull harder. Ends stay where they are. */
export function smoothPath(points: Point[], window = DEFAULT_JOURNEY_OPTIONS.smoothing_window): PathPoint[] {
  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1 || window <= 0) return [round(point.lat), round(point.lng), point.t];
    let lat = 0, lng = 0, weight = 0;
    for (let k = Math.max(0, index - window); k <= Math.min(points.length - 1, index + window); k += 1) {
      const neighbour = points[k]!;
      const w = 1 / Math.max(4, neighbour.acc) ** 2 / (1 + Math.abs(k - index));
      lat += neighbour.lat * w; lng += neighbour.lng * w; weight += w;
    }
    return [round(lat / weight), round(lng / weight), point.t];
  });
}

function pathDistance(path: PathPoint[]) {
  let total = 0;
  for (let k = 1; k < path.length; k += 1) total += distanceMeters({ lat: path[k - 1]![0], lng: path[k - 1]![1] }, { lat: path[k]![0], lng: path[k]![1] });
  return total;
}

function movingKind(points: Point[], meters: number, seconds: number): Segment["kind"] {
  const speeds = points.map((p) => Number(p.spd)).filter((s) => Number.isFinite(s) && s >= 0).sort((a, b) => a - b);
  const median = speeds.length ? speeds[Math.floor(speeds.length / 2)]! : seconds > 0 ? meters / seconds : 0;
  if (meters < 40) return "still";
  return median >= 3 ? "drive" : "walk";
}

export type Journey = {
  segments: Segment[]; stops: Stop[];
  distance_m: number; moving_s: number; raw_points: number; kept_points: number;
  dropped: CleanResult["dropped"];
};

/**
 * The journey: stops, the moving stretches between them (smoothed when there are fixes to smooth, straight when
 * the phone gave only the two ends), and gaps where the phone said nothing for longer than `gap_s`.
 */
export function buildJourney(raw: Point[], options: JourneyOptions = DEFAULT_JOURNEY_OPTIONS): Journey {
  const { kept, dropped } = cleanPoints(raw, options);
  const found = detectStops(kept, options);
  const stops: Stop[] = found.map((stop, index) => ({
    id: `stop_${index + 1}_${kept[stop.from]!.t}`,
    lat: round(stop.lat), lng: round(stop.lng), radius_m: stop.radius,
    arrived_at: iso(kept[stop.from]!.t), left_at: iso(kept[stop.to]!.t),
    duration_s: Math.round((kept[stop.to]!.t - kept[stop.from]!.t) / 1000),
    points: stop.to - stop.from + 1,
    place: { kind: "unknown", label: "" }
  }));
  const segments: Segment[] = [];
  const pushMoving = (from: number, to: number) => {
    if (to <= from) return;
    // Split the stretch wherever the phone went quiet for longer than a gap.
    let start = from;
    for (let k = from + 1; k <= to + 1; k += 1) {
      const quiet = k <= to && (kept[k]!.t - kept[k - 1]!.t) / 1000 > options.gap_s;
      if (k <= to && !quiet) continue;
      const end = k - 1;
      if (end > start) {
        const slice = kept.slice(start, end + 1);
        const path = slice.length > 2 ? smoothPath(slice, options.smoothing_window) : slice.map((p) => [round(p.lat), round(p.lng), p.t] as PathPoint);
        const meters = pathDistance(path);
        segments.push({ kind: movingKind(slice, meters, (slice[slice.length - 1]!.t - slice[0]!.t) / 1000), method: slice.length > 2 ? "smoothed" : "straight",
          start: iso(slice[0]!.t), end: iso(slice[slice.length - 1]!.t), distance_m: Math.round(meters), path });
      }
      if (quiet) {
        const a = kept[k - 1]!, b = kept[k]!;
        segments.push({ kind: "gap", method: "straight", start: iso(a.t), end: iso(b.t), distance_m: Math.round(distanceMeters(a, b)),
          path: [[round(a.lat), round(a.lng), a.t], [round(b.lat), round(b.lng), b.t]] });
      }
      start = k;
    }
  };
  let cursor = 0;
  for (const stop of found) {
    // The moving stretch runs from the last fix of the previous stop to the first fix of this one.
    pushMoving(cursor, stop.from);
    cursor = stop.to;
  }
  pushMoving(cursor, kept.length - 1);
  const distance = segments.filter((s) => s.kind !== "gap").reduce((sum, s) => sum + s.distance_m, 0);
  const moving = segments.filter((s) => s.kind === "drive" || s.kind === "walk").reduce((sum, s) => sum + (Date.parse(s.end) - Date.parse(s.start)) / 1000, 0);
  return { segments, stops, distance_m: Math.round(distance), moving_s: Math.round(moving), raw_points: raw.length, kept_points: kept.length, dropped };
}

export type Fence = { project_id: string; lat: number; lng: number; radius_m: number };

/** When the person was inside each project's geofence. Short exits (under `merge_s`) do not end a visit. */
export function geofenceVisits(points: Point[], fences: Fence[], options: { merge_s?: number; min_s?: number } = {}): Visit[] {
  const merge = (options.merge_s ?? 300) * 1000, min = (options.min_s ?? 60) * 1000;
  const visits: Visit[] = [];
  for (const fence of fences) {
    let open: { from: number; to: number } | null = null;
    const close = () => {
      if (open && open.to - open.from >= min) visits.push({ project_id: fence.project_id, arrived_at: iso(open.from), left_at: iso(open.to), duration_s: Math.round((open.to - open.from) / 1000), source: "geofence" });
      open = null;
    };
    for (const point of points) {
      // A fix counts as inside when its centre is within the fence plus half its uncertainty.
      const inside = distanceMeters(fence, point) <= fence.radius_m + Math.min(point.acc, fence.radius_m) / 2;
      if (!inside) continue;
      if (open && point.t - open.to <= merge) open.to = point.t;
      else { close(); open = { from: point.t, to: point.t }; }
    }
    close();
  }
  return visits.sort((a, b) => a.arrived_at.localeCompare(b.arrived_at));
}

/** The stop a receipt belongs to: one the person was at (or had just left) when they bought, nearest in time. */
export function stopForTime(stops: Stop[], atMs: number, options: { before_s?: number; after_s?: number } = {}) {
  const before = (options.before_s ?? 600) * 1000, after = (options.after_s ?? 1800) * 1000;
  let best: Stop | null = null, bestDistance = Infinity;
  for (const stop of stops) {
    const from = Date.parse(stop.arrived_at) - before, to = Date.parse(stop.left_at) + after;
    if (atMs < from || atMs > to) continue;
    const distance = atMs < Date.parse(stop.arrived_at) ? Date.parse(stop.arrived_at) - atMs : atMs > Date.parse(stop.left_at) ? atMs - Date.parse(stop.left_at) : 0;
    if (distance < bestDistance) { best = stop; bestDistance = distance; }
  }
  return best;
}

/** Where a person was at a moment, from the nearest breadcrumb within `within_s`. */
export function locateAt(points: Point[], atMs: number, withinS = 600) {
  let best: Point | null = null, bestGap = withinS * 1000 + 1;
  for (const point of points) {
    const gap = Math.abs(point.t - atMs);
    if (gap < bestGap) { best = point; bestGap = gap; }
  }
  return best ? { lat: best.lat, lng: best.lng, acc: best.acc, offset_s: Math.round((best.t - atMs) / 1000) } : null;
}

// Colours ---------------------------------------------------------------------------------------------------------

/** Distinct, readable on a light map and against each other. */
export const GROUP_PALETTE = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#c026d3", "#ca8a04", "#4f46e5", "#0d9488"];
export const UNGROUPED_PALETTE = ["#475569", "#78716c", "#57534e", "#64748b", "#334155"];

export function validColor(value: unknown) {
  const text = String(value ?? "").trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(text) ? text : "";
}

function hashString(text: string) {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

/** A group's colour: its stored colour, else one from the palette that no other group has taken, stable by id. */
export function groupColors(groups: Array<{ id: string; color?: string }>) {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const group of groups) { const stored = validColor(group.color); if (stored) { out.set(group.id, stored); taken.add(stored); } }
  for (const group of [...groups].sort((a, b) => a.id.localeCompare(b.id))) {
    if (out.has(group.id)) continue;
    const start = hashString(group.id) % GROUP_PALETTE.length;
    let pick = GROUP_PALETTE[start]!;
    for (let k = 0; k < GROUP_PALETTE.length; k += 1) {
      const candidate = GROUP_PALETTE[(start + k) % GROUP_PALETTE.length]!;
      if (!taken.has(candidate)) { pick = candidate; break; }
    }
    out.set(group.id, pick); taken.add(pick);
  }
  return out;
}

function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToHex(h: number, s: number, l: number) {
  const f = (n: number) => {
    const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/**
 * Close shades of the group's colour, one per member: the first member keeps the colour, the rest step lighter and
 * darker in turn with a small hue shift, so a group reads as one family and each member is still told apart.
 */
export function memberShades(base: string, count: number) {
  const [h, s, l] = hexToHsl(validColor(base) || GROUP_PALETTE[0]!);
  const shades: string[] = [];
  for (let k = 0; k < count; k += 1) {
    if (k === 0) { shades.push(validColor(base) || GROUP_PALETTE[0]!); continue; }
    const step = Math.ceil(k / 2), sign = k % 2 ? 1 : -1;
    const lightness = Math.max(0.22, Math.min(0.72, l + sign * 0.1 * step));
    const hue = (h + sign * 6 * step + 360) % 360;
    shades.push(hslToHex(hue, Math.min(1, s * (sign > 0 ? 0.92 : 1)), lightness));
  }
  return shades;
}

// Permission ------------------------------------------------------------------------------------------------------

export type PermissionReport = {
  foreground?: string; background?: string; precise?: boolean | null; services_enabled?: boolean | null;
  battery_unrestricted?: boolean | null; low_power_mode?: boolean | null; notifications?: string;
};
export type PermissionState = "ok" | "no_app" | "never_granted" | "foreground_only" | "denied" | "services_off" | "tracking_off" | "not_included";

const PERMISSION_VALUES = new Set(["granted", "denied", "undetermined", "not_applicable"]);
export function cleanPermission(value: unknown): PermissionReport {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const word = (v: unknown) => PERMISSION_VALUES.has(String(v)) ? String(v) : "undetermined";
  const flag = (v: unknown) => typeof v === "boolean" ? v : null;
  return {
    foreground: word(input.foreground), background: word(input.background), precise: flag(input.precise),
    services_enabled: flag(input.services_enabled), battery_unrestricted: flag(input.battery_unrestricted),
    low_power_mode: flag(input.low_power_mode), notifications: word(input.notifications)
  };
}

/** What a report means for tracking, worst first: services off, never asked, refused, only while the app is open. */
export function permissionState(report: PermissionReport, platform = ""): PermissionState {
  if (platform === "web") return "no_app";
  if (report.services_enabled === false) return "services_off";
  if (report.foreground === "undetermined") return "never_granted";
  if (report.foreground === "denied") return "denied";
  if (report.background === "denied" || report.background === "undetermined") return "foreground_only";
  return "ok";
}
