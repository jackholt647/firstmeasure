/**
 * What weather means here, as data (docs/architecture/weather.md, "Defaults are data"): the hail sizes and their colours,
 * from what size a storm is shown or told about, and the work limits a day is held against. The platform's are the config
 * library entry `weather_defaults/default`; an organization's own work limits and alert size are kept with its settings.
 */
import { z } from "zod";
import { libraryData } from "../config-library/library.js";

export const WEATHER_DEFAULTS_KIND = "weather_defaults";
export const WEATHER_DEFAULTS_ID = "default";

export const hailBandSchema = z.object({
  /** From this size, in inches, up to the next band's. */
  from_in: z.number().min(0.25).max(5),
  /** What people call it: Quarter, Golf ball. */
  name: z.string().trim().min(1).max(24),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/)
}).strict();

/** What a forecast day is held against. A day that reaches one is flagged; nothing is ever moved or refused. */
export const WORK_LIMIT_METRICS = ["rain_chance", "rain_in", "gust_mph", "wind_mph", "high_f", "low_f"] as const;
export const workLimitSchema = z.object({
  id: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(40),
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/),
  metric: z.enum(WORK_LIMIT_METRICS),
  /** Flag from this value up, or from this value down. */
  when: z.enum(["at_least", "at_most"]),
  value: z.number().min(-60).max(200),
  /** What to look at where the forecast does not tell `metric`: outside the United States nobody says how likely rain is, only how much. */
  otherwise: z.object({ metric: z.enum(WORK_LIMIT_METRICS), value: z.number().min(-60).max(200) }).strict().optional(),
  on: z.boolean().default(true)
}).strict();
export type WorkLimit = z.infer<typeof workLimitSchema>;

export const workLimitListSchema = z.array(workLimitSchema).max(20).superRefine((limits, ctx) => {
  if (new Set(limits.map((limit) => limit.id)).size !== limits.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Each work limit has its own id." });
});

export const weatherDefaultsSchema = z.object({
  hail: z.object({
    bands: z.array(hailBandSchema).min(2).max(8),
    /** Smaller hail is not a storm to anybody here. */
    show_from_in: z.number().min(0.5).max(2),
    /** Roofs are damaged from about this size: storms are counted, outlined and told about from here. */
    damage_from_in: z.number().min(0.5).max(3),
    /** Hail moves with the wind while it falls: what fell this close to a house is said beside what fell on it. */
    near_miles: z.number().min(0.5).max(10)
  }).strict(),
  work_limits: workLimitListSchema
}).strict().superRefine((value, ctx) => {
  value.hail.bands.forEach((band, index) => { if (index && band.from_in <= value.hail.bands[index - 1]!.from_in) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Hail bands go from small to large." }); });
});
export type WeatherDefaults = z.infer<typeof weatherDefaultsSchema>;

export function weatherDefaults(): WeatherDefaults {
  return weatherDefaultsSchema.parse(libraryData(WEATHER_DEFAULTS_KIND, WEATHER_DEFAULTS_ID));
}
