/**
 * The weather a company stops work for (docs/architecture/weather.md, "Work limits"). FirstMate's are data
 * (`weather_defaults`); a company stores only what it changed, so a limit it never touched follows FirstMate's, and
 * putting one back is forgetting the change.
 *
 * Stored in the organization's `weather` module:
 *   { work_limits: { <limit id>: { on?, value? } }, limit_sets: [{ id, name, work_limits: { ... } }] }
 * `limit_sets` is for kinds of work: a scope template or an appointment type will name one by id, and what the set
 * changes is put on top of the company's. No screen writes them yet.
 */
import { z } from "zod";
import { withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { PlatformError, badRequest } from "../platform/errors.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { WORK_LIMIT_METRICS, weatherDefaults, type WorkLimit } from "./defaults.js";

const MODULE = "weather";
/** The values that mean something, by what they measure. */
export const LIMIT_RANGE: Record<typeof WORK_LIMIT_METRICS[number], { min: number; max: number; step: number }> = {
  rain_chance: { min: 5, max: 100, step: 5 }, rain_in: { min: 0.01, max: 10, step: 0.05 },
  gust_mph: { min: 5, max: 120, step: 1 }, wind_mph: { min: 5, max: 120, step: 1 },
  high_f: { min: -40, max: 130, step: 1 }, low_f: { min: -40, max: 130, step: 1 }
};

const changeSchema = z.object({ on: z.boolean().optional(), value: z.number().finite().optional() }).strict();
const changesSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), changeSchema);
const settingsSchema = z.object({
  work_limits: changesSchema.default({}),
  limit_sets: z.array(z.object({ id: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/), name: z.string().trim().min(1).max(60), work_limits: changesSchema.default({}) }).strict()).max(40).default([])
});
export type WeatherSettings = z.infer<typeof settingsSchema>;
type Changes = z.infer<typeof changesSchema>;

async function stored(orgId: string): Promise<JsonObject> {
  try { return (await readBranchModule(orgId, "default", MODULE)).data as JsonObject || {}; }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return {}; throw error; }
}
export async function weatherSettings(orgId: string): Promise<WeatherSettings> {
  const read = settingsSchema.safeParse(await stored(orgId));
  return read.success ? read.data : { work_limits: {}, limit_sets: [] };
}

const withChanges = (limits: WorkLimit[], changes: Changes) => limits.map((limit) => ({ ...limit, ...(changes[limit.id]?.on === undefined ? {} : { on: changes[limit.id]!.on! }), ...(changes[limit.id]?.value === undefined ? {} : { value: changes[limit.id]!.value! }) }));
export function limitsWith(settings: WeatherSettings, setId = ""): WorkLimit[] {
  const company = withChanges(weatherDefaults().work_limits, settings.work_limits), set = settings.limit_sets.find((one) => one.id === setId);
  return set ? withChanges(company, set.work_limits) : company;
}
/** What a day is held against: the company's, and what one kind of work changes when `setId` names it. */
export const workLimits = async (orgId: string, setId = "") => limitsWith(await weatherSettings(orgId), setId);

/** For the settings page and the assistant: each limit as it is, FirstMate's beside it, and what it may be. */
export async function readWorkLimits(orgId: string) {
  const settings = await weatherSettings(orgId), defaults = weatherDefaults().work_limits;
  return { limits: limitsWith(settings).map((limit, index) => {
    const given = defaults[index]!;
    return { id: limit.id, label: limit.label, icon: limit.icon, metric: limit.metric, when: limit.when, value: limit.value, on: limit.on, ...LIMIT_RANGE[limit.metric], default: { on: given.on, value: given.value }, changed: limit.on !== given.on || limit.value !== given.value };
  }) };
}

export const workLimitsInput = z.object({
  limits: z.record(z.string(), z.object({ on: z.boolean(), value: z.number().finite() }).partial().strict().nullable()).optional(),
  reset: z.boolean().optional()
}).strict().refine((input) => input.reset === true || (input.limits && Object.keys(input.limits).length > 0), "Name a limit to change, or reset them.");

export function checkWorkLimits(value: unknown) {
  const input = workLimitsInput.parse(value), limits = weatherDefaults().work_limits;
  for (const [id, change] of Object.entries(input.limits || {})) {
    const limit = limits.find((one) => one.id === id);
    if (!limit) throw badRequest("work_limit_unknown", `There is no work limit "${id}". There are: ${limits.map((one) => one.id).join(", ")}.`);
    const { min, max } = LIMIT_RANGE[limit.metric];
    if (change?.value !== undefined && (change.value < min || change.value > max)) throw badRequest("work_limit_value", `${limit.label} is from ${min} to ${max}.`);
  }
  return input;
}

/** Changes the limits named and no other; `null` for one, or `reset`, goes back to FirstMate's. */
export async function saveWorkLimits(orgId: string, value: unknown) {
  const input = checkWorkLimits(value);
  await withProjectDocumentLock(orgId, "\u0000weather_settings", async () => {
    const before = await stored(orgId), settings = await weatherSettings(orgId), defaults = weatherDefaults().work_limits, changes: Changes = input.reset ? {} : { ...settings.work_limits };
    for (const [id, change] of Object.entries(input.limits || {})) {
      const given = defaults.find((one) => one.id === id)!, next = change && { ...changes[id], ...change };
      if (!next) { delete changes[id]; continue; }
      const kept = { ...(next.on === undefined || next.on === given.on ? {} : { on: next.on }), ...(next.value === undefined || next.value === given.value ? {} : { value: next.value }) };
      if (Object.keys(kept).length) changes[id] = kept; else delete changes[id];
    }
    await saveBranchModule(orgId, "default", MODULE, { data: { ...before, work_limits: changes } }, { replace: true });
  });
  return readWorkLimits(orgId);
}
