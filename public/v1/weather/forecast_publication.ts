/**
 * The forecast as published data, and the work limits as data and an action (docs/architecture/weather.md, "Forecast",
 * "Work limits"). `forecastExports` are the forecast's part of the `weather` provider (publication.ts).
 */
import { badRequest, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { DataExport } from "../platform/publication/providers.js";
import { requireWeather } from "./access.js";
import { forecastInput } from "./forecast_api.js";
import { forecastFor, MOST_PLACES } from "./forecast.js";
import { CONDITIONS } from "./forecast_days.js";
import { checkWorkLimits, readWorkLimits, saveWorkLimits } from "./forecast_limits.js";

const str = { type: "string" } as const, maybe = { type: ["number", "null"] } as const, bool = { type: "boolean" } as const, num = { type: "number" } as const;
const condition = { type: ["string", "null"], enum: [...CONDITIONS, null] } as const;
const object = (properties: Record<string, unknown>, required = Object.keys(properties)): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const list = (items: unknown): JsonSchema => ({ type: "array", items });
const access = (scopes: AccessPolicy["scopes"]): AccessPolicy => ({ scopes, permissions: [], capabilities: ["weather.forecast"], authorize: (ctx) => requireWeather(ctx.organizationId, "forecast") });
const person = (ctx: PublicationContext) => { if (!ctx.auth) throw forbidden("weather_user_required", "The forecast is read as a person."); return ctx.auth; };

const DAY = object({
  date: str, condition, high_f: maybe, low_f: maybe, rain_chance: maybe, rain_in: maybe, wind_mph: maybe, gust_mph: maybe,
  night: object({ condition, rain_chance: maybe }),
  alerts: list(object({ id: str, event: str, severity: str, starts_at: str, ends_at: str })),
  limits: list(object({ id: str, reason: str, metric: str, value: num })),
  hours: list(object({ at: str, hour: num, temp_f: maybe, rain_chance: maybe, gust_mph: maybe, condition }))
}, ["date", "condition", "high_f", "low_f", "rain_chance", "rain_in", "wind_mph", "gust_mph", "night", "alerts", "limits"]);
const LIMIT = object({ id: str, label: str, icon: str, metric: str, when: { type: "string", enum: ["at_least", "at_most"] }, value: num, on: bool, min: num, max: num, step: num, default: object({ on: bool, value: num }), changed: bool });
const LIMITS = object({ limits: list(LIMIT) });

export const forecastExports: Record<string, DataExport> = {
  forecast: {
    description: `The weather forecast where jobs are, day by day: args.project_ids (up to ${MOST_PLACES}; or a project target for one), or args.lat and args.lng for any place; args.from and args.until as YYYY-MM-DD (default: today and the next ten days); args.hours true adds the hours of today and tomorrow. Each place has its days: \`condition\`, high and low, \`rain_chance\` in percent and gusts in working hours (6 to 18, the job's own time), \`rain_in\` for the whole day, the \`night\` after it, official weather \`alerts\`, and \`limits\`: the company's work limits that day reaches, each with a \`reason\`. A limit warns; nothing is moved. About 7 days ahead in the United States, 9 elsewhere, where rain_chance is often null (say how much rain instead). For the work on the schedule take the project ids from schedule.items without \`kinds\`: booked work is a job or a visit. A day or a place that is missing has no forecast: say so, never that the weather is good. Say \`attribution\` when it is not empty. To show it, use platform_show_widget weather.forecast with { project_id } or { lat, lng, label }, and days; never a table of your own.`,
    schema: object({ updated_at: str, attribution: str, partial: bool, places: list(object({ id: str, time_zone: str, days: list(DAY) })) }, ["updated_at", "attribution", "places"]), schemaVersion: "1", access: access(["organization", "project"]),
    units: { high_f: "Fahrenheit", low_f: "Fahrenheit", temp_f: "Fahrenheit", rain_in: "inches", wind_mph: "miles per hour", gust_mph: "miles per hour", rain_chance: "percent" },
    argsSchema: { type: "object", properties: { project_ids: { type: "array", items: str, maxItems: MOST_PLACES }, lat: num, lng: num, from: str, until: str, hours: bool }, additionalProperties: false },
    read: async (ctx, ref) => {
      const auth = person(ctx), args = (ref.args || {}) as { project_ids?: string[]; lat?: number; lng?: number; from?: string; until?: string; hours?: boolean };
      const projects = ref.target.projectId ? [ref.target.projectId] : args.project_ids || [], here = args.lat !== undefined && args.lng !== undefined ? [{ id: "place", lat: args.lat, lng: args.lng }] : [];
      if (!projects.length && !here.length) throw badRequest("forecast_place_required", "Name projects with project_ids, or a place with lat and lng.");
      const input = forecastInput.parse({ places: [...projects.map((id) => ({ id, project_id: id })), ...here], from: args.from, until: args.until });
      const answer = await forecastFor(auth, input.places, { from: input.from, until: input.until });
      return { value: args.hours ? answer : { ...answer, places: answer.places.map((place) => ({ ...place, days: place.days.map(({ hours: _hours, ...day }) => day) })) } };
    }
  },
  work_limits: {
    description: "The weather this company stops work for: each limit with what it measures (`metric`), from what value it warns (`when` at_least or at_most `value`), whether it is `on`, FirstMate's own values (`default`) and the least and most it may be. Changed with weather.work_limits.save.",
    schema: LIMITS, schemaVersion: "1", access: access(["organization"]),
    read: async (ctx) => ({ value: await readWorkLimits(ctx.organizationId) })
  }
};

export function registerForecastActions() {
  registerAction({
    id: "weather.work_limits.save", version: "1", implementation: backendImplementationDigest(), domain: "weather",
    description: "Change from what weather days are marked as bad for work: `limits` names each one to change by its id from weather.work_limits (rain, wind, cold, heat), as { \"wind\": { \"value\": 25 } } or { \"cold\": { \"on\": false } }; null puts that one back to FirstMate's, and `reset: true` puts all of them back. Rain is a chance in percent, gusts are in miles per hour, cold and heat are the day's high in Fahrenheit. Limits not named stay as they are. A limit only marks days in Scheduling; nothing is moved or cancelled.",
    inputSchema: { type: "object", additionalProperties: false, properties: { limits: { type: "object", additionalProperties: { type: ["object", "null"], properties: { on: bool, value: num }, additionalProperties: false } }, reset: bool } }, outputSchema: LIMITS,
    effect: "write", executionKinds: ["api", "agent"], idempotency: "required",
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["weather.forecast"], authorize: (ctx) => requireWeather(ctx.organizationId, "forecast") },
    validateInput: (value) => { checkWorkLimits(value); },
    execute: async (ctx, _target, value) => saveWorkLimits(ctx.organizationId, value)
  });
}
