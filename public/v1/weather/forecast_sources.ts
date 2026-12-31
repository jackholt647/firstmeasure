/**
 * Who tells the weather (docs/architecture/weather.md, "Forecast"): the National Weather Service in the United States,
 * MET Norway everywhere else. Both are free and need no key. They are told a place rounded to two decimals and nothing
 * about us, the company or its customer. Each answer becomes plain hours, so nothing after this file knows who said it.
 */
import { HOUR, type ForecastAlert, type ForecastHour, type Wet } from "./forecast_days.js";

export type Place = { lat: number; lng: number };
type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim();
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

const TIMEOUT_MS = 8000, AT_ONCE = 6;
/** Shown wherever its forecast is (CC BY 4.0). The weather service asks for nothing. */
export const MET_CREDIT = "Forecast: MET Norway (CC BY 4.0)";

export class ForecastSourceError extends Error {
  constructor(readonly status: number, message: string, readonly kind = "") { super(message); }
}
type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
let send: Fetch = (url, init) => fetch(url, init);
/** Tests answer for the providers; pass null to restore the network. */
export function setForecastFetch(next: Fetch | null) { send = next || ((url, init) => fetch(url, init)); }

let running = 0;
const waiting: (() => void)[] = [];
async function ask(url: string, headers: Record<string, string> = {}) {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve)); else running += 1;
  try {
    const response = await send(url, { headers: { "User-Agent": "FirstMateWeather/1.0", Accept: "application/geo+json, application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = response.status === 304 ? {} : object(await response.json().catch(() => ({})));
    if (!response.ok && response.status !== 304) throw new ForecastSourceError(response.status, `HTTP ${response.status}`, text(body.type).split("/").at(-1));
    return { status: response.status, headers: response.headers, body };
  } finally {
    const next = waiting.shift();
    if (next) next(); else running -= 1;
  }
}
const at = (place: Place) => `${place.lat.toFixed(2)},${place.lng.toFixed(2)}`;

// ---- National Weather Service ---------------------------------------------------------------------------------------

/** The office and square a place is in, or null outside the United States. */
export async function readNwsPoint(place: Place): Promise<{ grid: string; zone: string } | null> {
  try {
    const found = object((await ask(`https://api.weather.gov/points/${at(place)}`)).body.properties), grid = text(found.forecastGridData);
    if (!grid.startsWith("https://api.weather.gov/")) throw new ForecastSourceError(502, "No forecast grid for this place");
    return { grid, zone: text(found.timeZone) };
  } catch (error) {
    if (error instanceof ForecastSourceError && error.status === 404 && error.kind === "InvalidPoint") return null;
    throw error;
  }
}

/** "2026-12-30T12:00:00+00:00/PT6H" as the hours it covers. */
function hoursOf(validTime: unknown) {
  const [start = "", length = ""] = text(validTime).split("/"), parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/.exec(length), from = Date.parse(start);
  const count = Math.max(1, Number(parts?.[1] || 0) * 24 + Number(parts?.[2] || 0));
  return Number.isFinite(from) ? Array.from({ length: Math.min(count, 400) }, (_, index) => Math.floor(from / HOUR) * HOUR + index * HOUR) : [];
}
const fahrenheit = (celsius: number) => celsius * 9 / 5 + 32;
const UNLIKELY = new Set(["slight_chance", "isolated", "patchy"]);
const NWS_WET: Record<string, Wet> = {
  thunderstorms: "storms", rain: "rain", rain_showers: "rain", drizzle: "rain", snow: "snow", snow_showers: "snow", blowing_snow: "snow",
  freezing_rain: "ice", freezing_drizzle: "ice", sleet: "ice", freezing_spray: "ice"
};
const WORST: Wet[] = ["ice", "storms", "snow", "rain"];

export function nwsHours(grid: unknown): ForecastHour[] {
  const layers = object(object(grid).properties), found = new Map<number, ForecastHour>();
  const hour = (when: number) => { let one = found.get(when); if (!one) found.set(when, one = { at: when, temp: null, rain_chance: null, rain: null, wind: null, gust: null, sky: null }); return one; };
  /** `spread`: an amount for the whole block, so each of its hours has its share. */
  const layer = (name: string, put: (one: ForecastHour, value: number) => void, spread = false) => {
    for (const entry of array(object(layers[name]).values)) {
      const value = number(object(entry).value), hours = hoursOf(object(entry).validTime);
      if (value !== null) for (const when of hours) put(hour(when), spread ? value / hours.length : value);
    }
  };
  const speed = /m_s|m\/s/.test(text(object(layers.windSpeed).uom)) ? 2.23694 : 0.621371;
  layer("temperature", (one, value) => { one.temp = fahrenheit(value); });
  layer("probabilityOfPrecipitation", (one, value) => { one.rain_chance = value; });
  layer("quantitativePrecipitation", (one, value) => { one.rain = value / 25.4; }, true);
  layer("windSpeed", (one, value) => { one.wind = value * speed; });
  layer("windGust", (one, value) => { one.gust = value * speed; });
  layer("skyCover", (one, value) => { one.sky = value <= 31 ? 0 : value <= 69 ? 1 : 2; });
  for (const entry of array(object(layers.weather).values)) {
    const said = array(object(entry).value).map(object).filter((one) => text(one.weather) && !UNLIKELY.has(text(one.coverage)));
    const wet = WORST.find((kind) => said.some((one) => NWS_WET[text(one.weather)] === kind)), fog = said.some((one) => /fog/.test(text(one.weather)));
    if (wet || fog) for (const when of hoursOf(object(entry).validTime)) Object.assign(hour(when), { ...(wet ? { wet } : {}), ...(fog ? { fog } : {}) });
  }
  // Layers do not all end together: an hour with no temperature is past the forecast.
  return [...found.values()].filter((one) => one.temp !== null).sort((a, b) => a.at - b.at);
}

/** Said for a point on the coast, and about the water. */
const AT_SEA = /surf|rip current|beach hazards|marine|small craft|gale|hazardous seas|freezing spray|low water|^storm (warning|watch)$|hurricane force/i;

export function nwsAlerts(answer: unknown): ForecastAlert[] {
  const found = array(object(answer).features).map((feature) => object(object(feature).properties)).filter((one) => text(one.status || "Actual") === "Actual" && text(one.messageType) !== "Cancel");
  return found.flatMap((one) => {
    const starts = Date.parse(text(one.onset || one.effective || one.sent)), ends = Date.parse(text(one.ends || one.expires));
    return text(one.event) && !AT_SEA.test(text(one.event)) && Number.isFinite(starts) && Number.isFinite(ends) ? [{ id: text(one.id), event: text(one.event), severity: text(one.severity).toLowerCase() || "unknown", starts_at: new Date(starts).toISOString(), ends_at: new Date(ends).toISOString() }] : [];
  }).sort((a, b) => a.starts_at < b.starts_at ? -1 : 1);
}

export const readNwsGrid = async (grid: string) => nwsHours((await ask(grid)).body);
export const readNwsAlerts = async (place: Place) => nwsAlerts((await ask(`https://api.weather.gov/alerts/active?point=${at(place)}`)).body);

// ---- MET Norway -------------------------------------------------------------------------------------------------------

function metSymbol(code: string): { wet?: Wet; fog?: boolean } {
  if (/thunder/.test(code)) return { wet: "storms" };
  // Their sleet is wet snow; ice that forms on the ground is not told.
  if (/snow|sleet/.test(code)) return { wet: "snow" };
  if (/rain/.test(code)) return { wet: "rain" };
  return code.startsWith("fog") ? { fog: true } : {};
}

export function metHours(answer: unknown): ForecastHour[] {
  const series = array(object(object(answer).properties).timeseries).map((entry) => ({ at: Date.parse(text(object(entry).time)), data: object(object(entry).data) })).filter((one) => Number.isFinite(one.at));
  return series.flatMap(({ at: start, data }, index) => {
    const now = object(object(data.instant).details), hourly = object(data.next_1_hours), block = Object.keys(hourly).length ? hourly : object(data.next_6_hours), length = block === hourly ? 1 : 6;
    if (!Object.keys(block).length) return [];
    const details = object(block.details), rain = number(details.precipitation_amount), chance = number(details.probability_of_precipitation), temp = number(now.air_temperature);
    const next = series[index + 1], after = next && next.at - start === length * HOUR ? number(object(object(next.data.instant).details).air_temperature) : null;
    const clouds = number(now.cloud_area_fraction), wind = number(now.wind_speed), gust = number(now.wind_speed_of_gust), high = number(details.air_temperature_max), low = number(details.air_temperature_min);
    return Array.from({ length }, (_, step): ForecastHour => ({
      at: start + step * HOUR,
      temp: temp === null ? null : fahrenheit(after === null ? temp : temp + (after - temp) * step / length),
      ...(length > 1 && step === 3 && high !== null && low !== null ? { high: fahrenheit(high), low: fahrenheit(low) } : {}),
      rain_chance: chance, rain: rain === null ? null : rain / 25.4 / length,
      wind: wind === null ? null : wind * 2.23694, gust: gust === null ? null : gust * 2.23694,
      sky: clouds === null ? null : clouds <= 31 ? 0 : clouds <= 69 ? 1 : 2, ...metSymbol(text(object(block.summary).symbol_code))
    }));
  });
}

/** `hours` is null when nothing changed since `since`. MET Norway says how long its answer holds, and asks to be believed. */
export async function readMet(place: Place, since = ""): Promise<{ hours: ForecastHour[] | null; expires: number; modified: string }> {
  const answer = await ask(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${place.lat.toFixed(2)}&lon=${place.lng.toFixed(2)}`, since ? { "If-Modified-Since": since } : {});
  return { hours: answer.status === 304 ? null : metHours(answer.body), expires: Date.parse(text(answer.headers.get("expires"))) || 0, modified: text(answer.headers.get("last-modified")) || since };
}
