/* public/v1/routing/travel_legs.ts
 * The one drive-time calculation between two stops, shared by the day-routing
 * optimizer (routing/service.ts) and the crew Today list (workforce/crew_api.ts).
 *
 * Order of preference for a leg:
 *   1. cached  - a live Google Distance Matrix answer the schedulers stored on
 *                project.travel_times (keyed by the frontend travelKey()),
 *   2. estimated - straight-line distance between the projects' map points,
 *                stretched by the road factor at the configured average speed,
 *   3. fallback - the configured default when neither stop has a map point.
 * Every number comes from the branch's scheduling module (shared travel
 * settings, else routing settings, else the defaults below).
 */
import type { JsonObject } from "../platform/storage.js";
import { normalizeSchedulingAvailabilitySettings } from "../appointments/availability.js";
import { haversineKm } from "./optimizer.js";

export type TravelConfig = {
  average_speed_kmh: number;
  road_factor: number;
  min_travel_minutes: number;
  default_travel_minutes: number;
  /* Extra feasibility margin per leg: estimates are optimistic, and live
   * Distance Matrix numbers often come in above them. */
  travel_slack_minutes: number;
  fixed_buffer_minutes: number;
};

export const DEFAULT_TRAVEL_CONFIG: TravelConfig = {
  average_speed_kmh: 40,
  road_factor: 1.35,
  min_travel_minutes: 5,
  default_travel_minutes: 20,
  travel_slack_minutes: 5,
  fixed_buffer_minutes: 0
};

export type TravelStop = { address: string; lat: number | null; lng: number | null };
export type TravelLeg = { minutes: number; source: "cached" | "estimated" | "fallback" };

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

/* Mirrors the frontend addressKey()/travelKey() normalization so cached
 * google_distance_matrix entries on project.travel_times are reusable here. */
export function addressKey(value: unknown) {
  return cleanText(value).toLowerCase().replace(/\s+/g, " ").replace(/[^\w\s#-]/g, "").trim();
}

export function travelCacheKey(origin: unknown, destination: unknown) {
  return `${addressKey(origin)}=>${addressKey(destination)}`;
}

/** The travel settings for a branch, from its scheduling module's data. */
export function travelConfigFromScheduling(schedulingData: JsonObject): TravelConfig {
  const sharedTravel = normalizeSchedulingAvailabilitySettings(schedulingData).travel;
  const routingConfig = asObject(schedulingData.routing);
  return {
    average_speed_kmh: sharedTravel.enabled ? sharedTravel.average_speed_mph * 1.609344 : (Number(routingConfig.average_speed_kmh) > 0 ? Number(routingConfig.average_speed_kmh) : DEFAULT_TRAVEL_CONFIG.average_speed_kmh),
    road_factor: sharedTravel.enabled ? sharedTravel.multiplier : (Number(routingConfig.road_factor) > 0 ? Number(routingConfig.road_factor) : DEFAULT_TRAVEL_CONFIG.road_factor),
    min_travel_minutes: sharedTravel.enabled ? sharedTravel.minimum_minutes : (Number(routingConfig.min_travel_minutes) > 0 ? Number(routingConfig.min_travel_minutes) : DEFAULT_TRAVEL_CONFIG.min_travel_minutes),
    default_travel_minutes: sharedTravel.enabled ? sharedTravel.default_minutes : (Number(routingConfig.default_travel_minutes) > 0 ? Number(routingConfig.default_travel_minutes) : DEFAULT_TRAVEL_CONFIG.default_travel_minutes),
    travel_slack_minutes: sharedTravel.enabled ? sharedTravel.slack_minutes : (Number(routingConfig.travel_slack_minutes) >= 0 && routingConfig.travel_slack_minutes !== undefined
      ? Number(routingConfig.travel_slack_minutes)
      : DEFAULT_TRAVEL_CONFIG.travel_slack_minutes),
    fixed_buffer_minutes: sharedTravel.enabled ? sharedTravel.fixed_buffer_minutes : 0
  };
}

/** Adds one project's stored travel_times (live Distance Matrix answers) to a cache. */
export function addProjectTravelTimes(cache: Map<string, number>, projectData: JsonObject) {
  for (const [key, valueRaw] of Object.entries(asObject(projectData.travel_times))) {
    const minutes = Number(asObject(valueRaw).minutes ?? valueRaw);
    if (key && Number.isFinite(minutes) && minutes > 0) cache.set(key, minutes);
  }
  return cache;
}

/** Drive time from one stop to the next. */
export function travelLegMinutes(from: TravelStop | undefined, to: TravelStop | undefined, config: TravelConfig, cache: Map<string, number>): TravelLeg {
  const cached = from && to ? cache.get(travelCacheKey(from.address, to.address)) : undefined;
  if (cached !== undefined) return { minutes: cached + config.fixed_buffer_minutes, source: "cached" };
  if (from?.lat != null && from?.lng != null && to?.lat != null && to?.lng != null) {
    const km = haversineKm(from.lat, from.lng, to.lat, to.lng) * config.road_factor;
    return {
      minutes: Math.ceil(Math.max(config.min_travel_minutes, (km / config.average_speed_kmh) * 60) + config.fixed_buffer_minutes),
      source: "estimated"
    };
  }
  return { minutes: config.default_travel_minutes + config.fixed_buffer_minutes, source: "fallback" };
}
