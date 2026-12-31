/**
 * The forecast at each job (docs/architecture/weather.md, "Forecast"). Every reader comes through `forecastAt`, so a day
 * is the same in the schedule, a widget and the assistant.
 *
 * A forecast is kept for a square of 0.05 degrees (about three miles, what the weather service itself tells apart), so a
 * hundred jobs in one town are a handful of questions, and every company in that town shares the answers. It names nobody.
 * Hours that are over are kept, so today stays whole while it passes.
 */
import type { PlatformAuthContext } from "../platform/auth.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { readProjectForAccess } from "../projects/access.js";
import { locateProject, projectNeedsLocation } from "../projects/location.js";
import { projectSatellitePoint } from "../projects/satellite-media.js";
import type { WorkLimit } from "./defaults.js";
import { forecastDays, HOUR, localHour, nextDate, type ForecastAlert, type ForecastDay, type ForecastHour } from "./forecast_days.js";
import { workLimits } from "./forecast_limits.js";
import { MET_CREDIT, readMet, readNwsAlerts, readNwsGrid, readNwsPoint, type Place } from "./forecast_sources.js";
import { weatherStore } from "./storm_store.js";

const MINUTE = 60_000;
const HOLDS = HOUR, ALERTS_HOLD = 10 * MINUTE;
/** With an old answer in hand nobody waits long for a new one. Older than a day it is no longer an answer. */
const WAIT_WITH = 4000, WAIT_WITHOUT = 12_000, TOO_OLD = 24 * HOUR;
const FORGET_AFTER = 30 * 24 * HOUR, KEEP_BEHIND = 36 * HOUR, ASK_AGAIN = MINUTE;
export const MOST_PLACES = 100;

type Kept = {
  provider: "" | "nws" | "met";
  place: Place; zone: string; grid: string; modified: string;
  hours: ForecastHour[]; hours_at: number; hours_until: number;
  alerts: ForecastAlert[]; alerts_at: number;
};
const squareOf = ({ lat, lng }: Place) => `${(Math.round(lat * 20) / 20).toFixed(2)},${(Math.round(lng * 20) / 20).toFixed(2)}`;
const twoDecimals = ({ lat, lng }: Place): Place => ({ lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 });

async function keptFor(squares: string[]) {
  const rows = squares.length ? await weatherStore().prepare(`SELECT place, data_json FROM weather_forecasts WHERE place IN (${squares.map(() => "?").join(",")})`).all(...squares) : [];
  return new Map(rows.flatMap((row) => { try { return [[String(row.place), JSON.parse(String(row.data_json)) as Kept] as const]; } catch { return []; } }));
}
async function keep(square: string, kept: Kept, now: number) {
  const iso = (value: number) => new Date(value).toISOString();
  await weatherStore().prepare("INSERT INTO weather_forecasts (place, provider, fetched_at, expires_at, data_json) VALUES (?,?,?,?,?) ON CONFLICT(place) DO UPDATE SET provider=excluded.provider, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at, data_json=excluded.data_json")
    .run(square, kept.provider, iso(kept.hours_at), iso(kept.hours_until), JSON.stringify(kept));
  await weatherStore().prepare("DELETE FROM weather_forecasts WHERE fetched_at<?").run(iso(now - FORGET_AFTER));
}

const due = (kept: Kept | undefined, now: number) => !kept || !kept.hours_at || kept.hours_until <= now || (kept.provider === "nws" && kept.alerts_at + ALERTS_HOLD <= now);
/** Tenths are plenty, and a week of them is a third of the size. */
const tidy = (hour: ForecastHour): ForecastHour => Object.fromEntries(Object.entries(hour).map(([key, value]) => [key, typeof value === "number" && key !== "at" ? Math.round(value * (key === "rain" ? 1e4 : 10)) / (key === "rain" ? 1e4 : 10) : value])) as ForecastHour;

async function readAgain(square: string, place: Place, before: Kept | undefined, now: number): Promise<Kept> {
  const kept: Kept = before ? { ...before } : { provider: "", place, zone: "", grid: "", modified: "", hours: [], hours_at: 0, hours_until: 0, alerts: [], alerts_at: 0 };
  if (!kept.provider) {
    const point = await readNwsPoint(kept.place);
    Object.assign(kept, point ? { provider: "nws", ...point } : { provider: "met" });
  }
  const takeHours = (hours: ForecastHour[], until: number) => {
    if (!hours.length) throw new Error("The forecast had no hours in it.");
    kept.hours = [...kept.hours.filter((one) => one.at < hours[0]!.at && one.at > now - KEEP_BEHIND), ...hours.map(tidy)];
    Object.assign(kept, { hours_at: now, hours_until: until });
  };
  const jobs: Promise<void>[] = [];
  if (kept.hours_until <= now) jobs.push((async () => {
    if (kept.provider === "nws") return takeHours(await readNwsGrid(kept.grid), now + HOLDS);
    const answer = await readMet(kept.place, kept.hours.length ? kept.modified : ""), until = Math.min(Math.max(answer.expires, now + 10 * MINUTE), now + 6 * HOUR);
    if (answer.hours) takeHours(answer.hours, until); else Object.assign(kept, { hours_at: now, hours_until: until });
    kept.modified = answer.modified;
  })());
  if (kept.provider === "nws" && kept.alerts_at + ALERTS_HOLD <= now) jobs.push((async () => { kept.alerts = await readNwsAlerts(kept.place); kept.alerts_at = now; })());
  const done = await Promise.allSettled(jobs), failed = done.find((one): one is PromiseRejectedResult => one.status === "rejected");
  // Half an answer is kept: alerts do not wait for the hours, nor the hours for the alerts.
  if (kept.hours.length && done.some((one) => one.status === "fulfilled")) await keep(square, kept, now);
  if (failed) { rests.set(square, now + ASK_AGAIN); if (!kept.hours.length) throw failed.reason; }
  return kept;
}

const asking = new Map<string, Promise<Kept>>(), rests = new Map<string, number>();
/** Two people opening the same week ask once. A provider that failed is left alone for a minute. */
function readOnce(square: string, place: Place, before: Kept | undefined, now: number) {
  let going = asking.get(square);
  if (!going) {
    going = readAgain(square, place, before, now).catch((error) => { rests.set(square, now + ASK_AGAIN); throw error; }).finally(() => asking.delete(square));
    going.catch(() => undefined);
    asking.set(square, going);
  }
  return going;
}
export const forgetForecastRests = () => rests.clear();
const late = Symbol("late");
const within = <T>(work: Promise<T>, ms: number) => { let timer: NodeJS.Timeout; return Promise.race([work, new Promise<typeof late>((resolve) => { timer = setTimeout(() => resolve(late), ms); })]).finally(() => clearTimeout(timer)); };

/**
 * The clocks of a place MET Norway tells about, which does not say: the company's, when they fit where the place is on
 * the globe; else the hour the sun gives it.
 */
function zoneFor(place: Place, companyZone: string, now: number) {
  const solar = place.lng / 15, parts = new Intl.DateTimeFormat("en-US", { timeZone: companyZone, timeZoneName: "longOffset" }).formatToParts(now).find((part) => part.type === "timeZoneName")?.value || "";
  const [, sign = "+", hours = "0", minutes = "0"] = /GMT(?:([+-])(\d{2}):(\d{2}))?/.exec(parts) || [], offset = (sign === "-" ? -1 : 1) * (Number(hours) + Number(minutes) / 60);
  if (Math.abs(offset - solar) <= 2.25) return companyZone;
  const whole = Math.round(solar);
  return whole ? `Etc/GMT${whole > 0 ? "-" : "+"}${Math.abs(whole)}` : "Etc/GMT";
}

export type ForecastPlace = { id: string; time_zone: string; days: ForecastDay[] };
export type ForecastAnswer = { updated_at: string; attribution: string; partial?: true; places: ForecastPlace[] };

export async function forecastAt(orgId: string, places: (Place & { id: string })[], range: { from?: string; until?: string } = {}, options: { limits?: WorkLimit[]; now?: number } = {}): Promise<ForecastAnswer> {
  const now = options.now ?? Date.now(), companyZone = await resolveOrganizationTimezone(orgId, "default"), limits = options.limits || await workLimits(orgId);
  // A place west of the company may still be on the day before.
  const from = range.from || nextDate(localHour(now, companyZone).date, -1), until = range.until || nextDate(from, 11);
  const squares = new Map<string, Place>();
  for (const place of places) if (!squares.has(squareOf(place))) squares.set(squareOf(place), twoDecimals(place));
  const kept = await keptFor([...squares.keys()]);
  let partial = false;
  await Promise.all([...squares].map(async ([square, place]) => {
    const before = kept.get(square);
    if (!due(before, now) || (rests.get(square) || 0) > now) return;
    const answer = await within(readOnce(square, place, before, now), before ? WAIT_WITH : WAIT_WITHOUT).catch(() => null);
    if (answer === late) partial = true; else if (answer) kept.set(square, answer);
  }));
  const found: ForecastPlace[] = [], read: Kept[] = [];
  for (const place of places) {
    const one = kept.get(squareOf(place));
    // A place nobody could tell about is left out: silence is not good weather.
    if (!one || one.hours_at + TOO_OLD < now) continue;
    const zone = one.zone || zoneFor(place, companyZone, now), days = forecastDays({ hours: one.hours, alerts: one.alerts, zone, from, until, now, limits });
    read.push(one);
    found.push({ id: place.id, time_zone: zone, days });
  }
  return {
    updated_at: new Date(read.length ? Math.min(...read.map((one) => one.hours_at)) : now).toISOString(),
    attribution: read.some((one) => one.provider === "met") ? MET_CREDIT : "", ...(partial ? { partial: true as const } : {}), places: found
  };
}

const lookedUp = new Map<string, number>();
/** Where a project is, if this person may see it. An address nobody has looked up yet is looked up once and kept. */
async function projectPlace(ctx: PlatformAuthContext, projectId: string): Promise<Place | null> {
  const { data } = await readProjectForAccess(ctx, projectId, "view_projects"), point = projectSatellitePoint(data), key = `${ctx.orgId}\u0000${projectId}`;
  if (point || !projectNeedsLocation(data) || (lookedUp.get(key) || 0) > Date.now() - HOUR) return point;
  if (lookedUp.size > 5000) lookedUp.clear();
  lookedUp.set(key, Date.now());
  if (await locateProject(ctx.orgId, projectId) !== "found") return null;
  return projectSatellitePoint((await readProjectForAccess(ctx, projectId, "view_projects")).data);
}

export type AskedPlace = { id: string; project_id?: string; lat?: number; lng?: number };
/** The forecast for what a person asked about. A project they may not see is left out, like one that is nowhere. */
export async function forecastFor(ctx: PlatformAuthContext, asked: AskedPlace[], range: { from?: string; until?: string }, now?: number) {
  const places = await Promise.all(asked.map(async (one) => {
    const point = one.project_id ? await projectPlace(ctx, one.project_id).catch(() => null) : one.lat !== undefined && one.lng !== undefined ? { lat: one.lat, lng: one.lng } : null;
    return point ? [{ id: one.id, lat: point.lat, lng: point.lng }] : [];
  }));
  return forecastAt(ctx.orgId, places.flat(), range, now === undefined ? {} : { now });
}
