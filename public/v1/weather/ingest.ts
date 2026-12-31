/**
 * Keeping storms up to date (docs/architecture/weather.md, "Daily update"). The platform worker runs `weatherTick` once a
 * minute: the day that is going on is read again every half hour, a finished day is read once, and history fills in
 * backwards from the newest day. One download at a time, and never more than its share of a minute. New hail of the last
 * two days is then told to the companies it matters to (alerts.ts).
 *
 * A storm day runs from 12:00 UTC to 12:00 UTC (early morning in the United States) and is named by the date it starts
 * on, so one evening's storm is one day and not two.
 */
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { parseCsv } from "./csv.js";
import { type HailRaster, rasterFromGrid, removeSpecks, tilesFromRaster } from "./grid.js";
import { fetchText } from "./http.js";
import { fetchMrmsGrid, listMrmsKeys, type MrmsProduct, parseMrmsKeyTime } from "./mrms.js";
import { listStormDays, noteHailFailure, saveHailDay, saveStormReports, saveStormWarnings, type ReportKind, type StormReport, type StormWarning } from "./storm_store.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** The first storm day NOAA's public archive covers from start to end. */
export const HISTORY_START = "2020-10-14";
const TIMEOUT_MS = 90_000;
const HEADERS = { "User-Agent": "FirstMateWeather/1.0" };
/** A finished day's picture appears within the hour; reports keep arriving for days. */
const FINAL_AFTER_MS = 40 * 60_000, LIVE_EVERY_MS = 30 * 60_000, REPORTS_FINAL_AFTER_MS = 5 * DAY, REPORTS_EVERY_MS = HOUR;
const WARNING_DAYS = 14;

export const dayStart = (day: string) => Date.parse(`${day}T12:00:00Z`);
export const stormDayOf = (at: number | Date) => new Date(Number(at) - 12 * HOUR).toISOString().slice(0, 10);
export const addDays = (day: string, count: number) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);

async function frameEndingAt(product: MrmsProduct, at: number, toleranceMs: number) {
  const keys = await listMrmsKeys(product, new Date(at).toISOString().slice(0, 10), TIMEOUT_MS);
  let best: { key: string; at: number } | null = null;
  for (const key of keys) {
    const time = parseMrmsKeyTime(key)?.getTime();
    if (time === undefined || Math.abs(time - at) > toleranceMs || (best && Math.abs(best.at - at) <= Math.abs(time - at))) continue;
    best = { key, at: time };
  }
  return best && { product, key: best.key, observed_at: new Date(best.at).toISOString() };
}

/** The windows that together cover a day so far, none reaching back before it began. */
export function liveWindows(day: string, now: number): { product: MrmsProduct; at: number }[] {
  const start = dayStart(day), elapsed = Math.min(DAY, now - start), windows: { product: MrmsProduct; at: number }[] = [];
  if (elapsed < 6 * HOUR) {
    for (let end = HOUR; end <= elapsed; end += HOUR) windows.push({ product: "MESH_Max_60min_00.50", at: start + end });
    if (elapsed > HOUR && elapsed % HOUR) windows.push({ product: "MESH_Max_60min_00.50", at: start + elapsed });
    return windows;
  }
  for (let end = 6 * HOUR; end <= elapsed; end += 6 * HOUR) windows.push({ product: "MESH_Max_360min_00.50", at: start + end });
  if (elapsed % (6 * HOUR)) windows.push({ product: "MESH_Max_360min_00.50", at: start + elapsed });
  return windows;
}

/** Reads one day's hail from NOAA and stores it. */
export async function ingestHailDay(day: string, now = Date.now()) {
  const at = new Date(now).toISOString(), end = dayStart(day) + DAY, live = now < end + FINAL_AFTER_MS;
  let raster: HailRaster | undefined;
  const used: string[] = [];
  if (!live) {
    const frame = await frameEndingAt("MESH_Max_1440min_00.50", end, 30 * 60_000);
    if (!frame) { await saveHailDay({ day, state: "missing", source: "", tiles: [], at }); return "missing" as const; }
    raster = rasterFromGrid(await fetchMrmsGrid(frame, TIMEOUT_MS));
    used.push(frame.key);
  } else {
    for (const window of liveWindows(day, now)) {
      const frame = await frameEndingAt(window.product, window.at, 14 * 60_000);
      if (!frame) continue;
      raster = rasterFromGrid(await fetchMrmsGrid(frame, TIMEOUT_MS), raster);
      used.push(frame.key.split("/").at(-1) || "");
    }
    if (!raster) return "waiting" as const;
  }
  removeSpecks(raster);
  await saveHailDay({ day, state: live ? "live" : "final", source: used.join(" "), tiles: tilesFromRaster(raster), at });
  return live ? "live" as const : "final" as const;
}

const REPORT_CODES: Record<string, ReportKind> = { HAIL: "hail", TORNADO: "tornado", "TSTM WND GST": "wind", "TSTM WND DMG": "wind" };

export function reportsFromCsv(csv: string): StormReport[] {
  const reports = new Map<string, StormReport>();
  for (const row of parseCsv(csv)) {
    const kind = REPORT_CODES[String(row.TYPETEXT || "").toUpperCase()], valid = String(row.VALID || "");
    const lat = Number(row.LAT), lng = Number(row.LON), size = Number(row.MAG);
    if (!kind || !/^\d{12}$/.test(valid) || !Number.isFinite(lat) || !Number.isFinite(lng) || !row.LAT) continue;
    const at = `${valid.slice(0, 4)}-${valid.slice(4, 6)}-${valid.slice(6, 8)}T${valid.slice(8, 10)}:${valid.slice(10, 12)}:00.000Z`;
    const id = `${valid}_${kind}_${lat.toFixed(2)}_${lng.toFixed(2)}`;
    const report: StormReport = {
      id, day: stormDayOf(Date.parse(at)), at, kind, magnitude: kind !== "tornado" && size > 0 ? size : null, lat, lng,
      // The archive writes a comma as an underscore.
      place: [row.CITY, row.STATE].filter(Boolean).join(", ").slice(0, 120), reporter: String(row.SOURCE || "").slice(0, 60), remark: String(row.REMARK || "").replace(/_(?=\s)/g, ",").slice(0, 400)
    };
    const before = reports.get(id);
    if (!before || (report.magnitude || 0) > (before.magnitude || 0)) reports.set(id, report);
  }
  return [...reports.values()];
}

/** People's reports of hail, wind and tornadoes for a run of days: one request however many there are. */
export async function ingestReports(from: string, until: string, now = Date.now()) {
  const stamp = (at: number) => new Date(at).toISOString().slice(0, 16) + "Z";
  const url = new URL("https://mesonet.agron.iastate.edu/cgi-bin/request/gis/lsr.py");
  for (const [key, value] of Object.entries({ wfo: "ALL", fmt: "csv", sts: stamp(dayStart(from)), ets: stamp(Math.min(now, dayStart(until) + DAY)) })) url.searchParams.set(key, value);
  const csv = await fetchText(url.toString(), TIMEOUT_MS * 2, HEADERS);
  if (!csv.startsWith("VALID")) throw new Error("The storm report archive answered with something else than reports.");
  const days: string[] = [];
  for (let day = from; day <= until; day = addDays(day, 1)) days.push(day);
  const kept = new Set(days);
  const reports = reportsFromCsv(csv).filter((report) => kept.has(report.day));
  await saveStormReports({ days, reports, at: new Date(now).toISOString(), final: now > dayStart(until) + DAY + REPORTS_FINAL_AFTER_MS });
  return reports.length;
}

export function warningsFromGeojson(body: unknown, day: string): StormWarning[] {
  const features = (body as { features?: unknown[] })?.features, warnings = new Map<string, StormWarning>();
  for (const feature of Array.isArray(features) ? features : []) {
    const { properties = {}, geometry } = feature as { properties?: Record<string, unknown>; geometry?: { type?: string; coordinates?: unknown } };
    const kind = properties.phenomena === "TO" ? "tornado" : properties.phenomena === "SV" ? "severe" : null;
    if (!kind || !geometry || (properties.significance && properties.significance !== "W")) continue;
    const shapes = (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as [number, number][][][];
    if (!Array.isArray(shapes)) continue;
    const issued = String(properties.issue || properties.polygon_begin || ""), id = `${properties.wfo}.${properties.phenomena}.${properties.eventid}.${issued}`;
    const polygons = shapes.map((shape) => (shape?.[0] || []).map(([lng, lat]) => ({ lat, lng }))).filter((ring) => ring.length > 3);
    // A warning is sent again as the storm moves, smaller each time: the first one is the whole of it.
    if (!polygons.length || warnings.has(id)) continue;
    const size = (value: unknown) => value === null || value === undefined || !(Number(value) > 0) ? null : Number(value);
    warnings.set(id, { id, day, kind, issued_at: issued, expires_at: String(properties.expire || ""), hail_in: size(properties.max_hailtag ?? properties.hailtag), wind_mph: size(properties.max_windtag ?? properties.windtag), polygons });
  }
  return [...warnings.values()];
}

export async function ingestWarnings(day: string, now = Date.now()) {
  const url = new URL("https://mesonet.agron.iastate.edu/geojson/sbw.geojson"), stamp = (at: number) => new Date(at).toISOString().slice(0, 16) + "Z";
  url.searchParams.set("sts", stamp(dayStart(day)));
  url.searchParams.set("ets", stamp(Math.min(now, dayStart(day) + DAY)));
  const warnings = warningsFromGeojson(JSON.parse(await fetchText(url.toString(), TIMEOUT_MS * 2, HEADERS)), day);
  await saveStormWarnings(day, warnings, new Date(now).toISOString());
  return warnings.length;
}

/** On where the platform has its database (dev, production); a checkout or a test reads nothing by itself. */
const enabled = () => process.env.WEATHER_INGEST ? process.env.WEATHER_INGEST === "on" : isFirstMeasurePostgresEnabled();
const historyStart = () => /^\d{4}-\d{2}-\d{2}$/.test(process.env.WEATHER_HISTORY_START || "") ? process.env.WEATHER_HISTORY_START! : HISTORY_START;

export type Work = { kind: "hail" | "warnings"; day: string } | { kind: "reports"; from: string; until: string };

/** What needs reading now, most wanted first. Pure, so the order can be tested. */
export function dueWork(days: Map<string, { hail_state: string; hail_at: string; attempts: number; reports_at: string; reports_final: boolean; warnings_at: string }>, now: number, start = HISTORY_START): Work[] {
  const today = stormDayOf(now), work: Work[] = [], age = (at: string | undefined) => at ? now - Date.parse(at) : Infinity;
  const hailDue = (day: string) => {
    const row = days.get(day);
    if (row?.hail_state === "final" || (row?.hail_state === "missing" && (now - dayStart(day) > 10 * DAY || age(row.hail_at) < 6 * HOUR))) return false;
    if (row?.attempts && age(row.hail_at) < Math.min(DAY, 5 * 60_000 * 2 ** row.attempts)) return false;
    return now < dayStart(day) + DAY + FINAL_AFTER_MS ? now - dayStart(day) > HOUR && age(row?.hail_at) >= LIVE_EVERY_MS : true;
  };
  const reportsDue = (day: string) => {
    const row = days.get(day);
    if (row?.reports_final) return false;
    return age(row?.reports_at) >= (day >= addDays(today, -1) ? REPORTS_EVERY_MS : DAY);
  };
  for (const day of [today, addDays(today, -1)]) if (hailDue(day)) work.push({ kind: "hail", day });
  const recent: string[] = [];
  for (let day = today; day >= addDays(today, -7); day = addDays(day, -1)) if (reportsDue(day)) recent.push(day);
  if (recent.length) work.push({ kind: "reports", from: recent.at(-1)!, until: recent[0]! });
  for (let day = today; day >= addDays(today, -WARNING_DAYS); day = addDays(day, -1)) {
    const read = days.get(day)?.warnings_at, over = dayStart(day) + DAY;
    if (!read || (Date.parse(read) < over && age(read) >= REPORTS_EVERY_MS)) { work.push({ kind: "warnings", day }); break; }
  }
  for (let day = addDays(today, -2); day >= start; day = addDays(day, -1)) if (hailDue(day)) work.push({ kind: "hail", day });
  // Older reports a month at a time: 30 days cost the archive one request.
  for (let until = addDays(today, -8); until >= start; until = addDays(until, -30)) {
    const from = addDays(until, -29) > start ? addDays(until, -29) : start;
    let missing = false;
    for (let day = from; day <= until && !missing; day = addDays(day, 1)) missing = !days.get(day)?.reports_final && !days.get(day)?.reports_at;
    if (missing) { work.push({ kind: "reports", from, until }); break; }
  }
  return work;
}

type Log = (message: string, detail?: unknown) => void;

/** One turn: hail on one lane and the slow report archive on another, each starting nothing new after `budgetMs`. */
export async function weatherTick({ log = () => undefined, budgetMs = 45_000, now = () => Date.now() }: { log?: Log; budgetMs?: number; now?: () => number } = {}) {
  if (!enabled()) return { done: 0 };
  const started = now(), start = historyStart();
  const days = new Map((await listStormDays(start, "9999")).map((day) => [day.day, day]));
  const work = dueWork(days, started, start);
  let done = 0;
  const lane = async (items: Work[]) => {
    for (const item of items) {
      if (now() - started > budgetMs) return;
      try {
        if (item.kind === "hail") await ingestHailDay(item.day, now());
        else if (item.kind === "reports") await ingestReports(item.from, item.until, now());
        else await ingestWarnings(item.day, now());
        done += 1;
      } catch (error) {
        log("Weather could not be read", { ...item, error: error instanceof Error ? error.message : String(error) });
        if (item.kind === "hail") await noteHailFailure(item.day, new Date(now()).toISOString());
        // The archive is one small public server: when it is busy, leave it alone until the next turn.
        else return;
      }
    }
  };
  // Read when it is needed: alerts.ts reaches the companies' own records, which this file knows nothing of.
  const tell = async () => { await (await import("./alerts.js")).tellStorms({ now: now(), log }); };
  const hail = lane(work.filter((item) => item.kind === "hail")).then(tell).catch((error) => log("Storms could not be told", { error: error instanceof Error ? error.message : String(error) }));
  await Promise.all([hail, lane(work.filter((item) => item.kind !== "hail"))]);
  return { done };
}
