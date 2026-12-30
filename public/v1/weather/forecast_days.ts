/**
 * A forecast as working days (docs/architecture/weather.md, "Forecast"). A provider's answer is first made into plain
 * hours (forecast_sources.ts); here hours become the local days of a place, in the words and numbers every screen uses,
 * and each day is held against the work limits. Pure: no clock, no network, no storage.
 */
import type { WorkLimit } from "./defaults.js";

export const CONDITIONS = ["clear", "partly_cloudy", "cloudy", "fog", "rain", "storms", "snow", "ice", "wind"] as const;
export type Condition = typeof CONDITIONS[number];
export type Wet = "rain" | "storms" | "snow" | "ice";

/** One hour at a place, in F, inches and mph. What a provider does not say is null. */
export type ForecastHour = {
  /** When the hour starts, in milliseconds. */
  at: number;
  temp: number | null;
  /** The highest and lowest of a longer block, put on its middle hour, when that is all a provider says. */
  high?: number; low?: number;
  rain_chance: number | null;
  /** Rain, or melted snow, that falls in this hour. */
  rain: number | null;
  wind: number | null;
  gust: number | null;
  /** 0 clear, 1 partly cloudy, 2 cloudy. */
  sky: number | null;
  wet?: Wet;
  fog?: boolean;
};
export type ForecastAlert = { id: string; event: string; severity: string; starts_at: string; ends_at: string };
export type LimitReached = { id: string; reason: string; metric: WorkLimit["metric"]; value: number };
export type ForecastDay = {
  date: string; condition: Condition | null; high_f: number | null; low_f: number | null; rain_chance: number | null; rain_in: number | null;
  wind_mph: number | null; gust_mph: number | null; night: { condition: Condition | null; rain_chance: number | null };
  alerts: ForecastAlert[]; limits: LimitReached[];
  /** `hour` is the hour of the day at the place, 0 to 23. */
  hours?: { at: string; hour: number; temp_f: number | null; rain_chance: number | null; gust_mph: number | null; condition: Condition | null }[];
};

export const HOUR = 3_600_000;
/** People work, and are asked about, six to six. */
const DAY_STARTS = 6, DAY_ENDS = 18;
/** A day the forecast reaches only the morning of is not a forecast of that day. */
const HOURS_FOR_A_DAY = 10;
/** The weather service calls 25 mph windy; gusts that strong are what is noticed. */
const WINDY = 25, GUSTY = 35;

const known = (values: (number | null | undefined)[]) => values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
const most = (values: (number | null | undefined)[]) => { const list = known(values); return list.length ? Math.max(...list) : null; };
const whole = (value: number | null) => value === null ? null : Math.round(value);

const clocks = new Map<string, Intl.DateTimeFormat>();
/** The local date and hour of a moment at a place, whatever its clocks do that day. */
export function localHour(at: number, zone: string) {
  let clock = clocks.get(zone);
  if (!clock) clocks.set(zone, clock = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }));
  const parts = Object.fromEntries(clock.formatToParts(at).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
export const nextDate = (date: string, days = 1) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10);

function hourCondition(hour: ForecastHour): Condition | null {
  if (hour.wet) return hour.wet;
  if (hour.fog) return "fog";
  if ((hour.wind ?? 0) >= WINDY || (hour.gust ?? 0) >= GUSTY) return "wind";
  return hour.sky === null ? null : (["clear", "partly_cloudy", "cloudy"] as const)[hour.sky]!;
}

/** What somebody would call those hours: what falls, then wind or fog that lasts, then the sky. */
function condition(hours: ForecastHour[]): Condition | null {
  const each = hours.map(hourCondition), count = (name: Condition) => each.filter((one) => one === name).length;
  // One stormy or icy hour is what the day is remembered by; a single shower is not.
  if (count("ice")) return "ice";
  if (count("storms")) return "storms";
  if (count("snow") > 1 || (count("snow") && count("rain"))) return "snow";
  if (count("rain") > 1 || (hours.length < 4 && count("rain"))) return "rain";
  if (count("wind") >= 3) return "wind";
  if (count("fog") > hours.length / 2) return "fog";
  const sky = known(hours.map((hour) => hour.sky));
  return sky.length ? (["clear", "partly_cloudy", "cloudy"] as const)[Math.round(sky.reduce((sum, value) => sum + value, 0) / sky.length)]! : null;
}

const UNIT: Record<WorkLimit["metric"], (value: number, falls: string) => string> = {
  rain_chance: (value, falls) => `${falls} ${value}%`,
  rain_in: (value, falls) => `${falls} ${value} in`,
  gust_mph: (value) => `Gusts ${value} mph`,
  wind_mph: (value) => `Wind ${value} mph`,
  high_f: (value) => `High ${value}°`,
  low_f: (value) => `Low ${value}°`
};

/** The limits a day reaches. A value nobody gave reaches nothing, unless the limit names what to look at instead. */
export function limitsReached(day: Pick<ForecastDay, "condition" | WorkLimit["metric"]>, limits: WorkLimit[]): LimitReached[] {
  const falls = day.condition === "snow" ? "Snow" : day.condition === "ice" ? "Ice" : "Rain";
  return limits.flatMap((limit) => {
    if (!limit.on) return [];
    const stand = limit.otherwise && day[limit.metric] === null ? limit.otherwise : limit, value = day[stand.metric];
    if (value === null || (limit.when === "at_least" ? value < stand.value : value > stand.value)) return [];
    return [{ id: limit.id, reason: UNIT[stand.metric](value, falls), metric: stand.metric, value }];
  });
}

/**
 * The days from `from` through `until` a place has a forecast for. Yesterday is not a forecast, and a day the forecast
 * does not reach is left out. The night of a day is the one that follows it, to six the next morning.
 */
export function forecastDays(input: { hours: ForecastHour[]; alerts: ForecastAlert[]; zone: string; from: string; until: string; now: number; limits: WorkLimit[] }): ForecastDay[] {
  const days = new Map<string, (ForecastHour & { hour: number })[]>();
  for (const one of input.hours) {
    const { date, hour } = localHour(one.at, input.zone);
    const list = days.get(date) || [];
    list.push({ ...one, hour });
    days.set(date, list);
  }
  const today = localHour(input.now, input.zone).date, tomorrow = nextDate(today), found: ForecastDay[] = [];
  for (const [date, hours] of [...days].sort(([a], [b]) => a < b ? -1 : 1)) {
    if (date < input.from || date > input.until || date < today) continue;
    const daytime = hours.filter((one) => one.hour >= DAY_STARTS && one.hour < DAY_ENDS);
    if (date === today ? !hours.some((one) => one.at + HOUR > input.now) : daytime.length < HOURS_FOR_A_DAY) continue;
    const night = [...hours.filter((one) => one.hour >= DAY_ENDS), ...(days.get(nextDate(date)) || []).filter((one) => one.hour < DAY_STARTS)];
    // First read in the evening, today has no daytime left to tell about: its night is all there is.
    const temps = daytime.length ? known(hours.flatMap((one) => [one.temp, one.high])) : [], lows = daytime.length ? known(hours.flatMap((one) => [one.temp, one.low])) : [];
    // Amounts are told for fewer days than chances: part of a day is not its amount.
    const rain = known(hours.map((one) => one.rain)), starts = hours[0]!.at, ends = hours.at(-1)!.at + HOUR;
    const day = {
      date, condition: condition(daytime.length ? daytime : hours),
      high_f: temps.length ? Math.round(Math.max(...temps)) : null, low_f: lows.length ? Math.round(Math.min(...lows)) : null,
      rain_chance: whole(most(daytime.map((one) => one.rain_chance))), rain_in: rain.length >= Math.min(hours.length, 18) ? Math.round(rain.reduce((sum, value) => sum + value, 0) * 100) / 100 : null,
      wind_mph: whole(most(daytime.map((one) => one.wind))), gust_mph: whole(most(daytime.map((one) => one.gust))),
      night: { condition: night.length ? condition(night) : null, rain_chance: whole(most(night.map((one) => one.rain_chance))) }
    };
    found.push({
      ...day,
      alerts: input.alerts.filter((alert) => Date.parse(alert.starts_at) < ends && Date.parse(alert.ends_at) > Math.max(starts, date === today ? input.now : 0)),
      limits: limitsReached(day, input.limits),
      ...(date === today || date === tomorrow ? { hours: hours.map((one) => ({ at: new Date(one.at).toISOString(), hour: one.hour, temp_f: whole(one.temp), rain_chance: whole(one.rain_chance), gust_mph: whole(one.gust), condition: hourCondition(one) })) } : {})
    });
  }
  return found;
}
