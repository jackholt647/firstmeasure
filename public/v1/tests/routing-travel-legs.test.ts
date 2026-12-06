import assert from "node:assert/strict";
import test from "node:test";

import { addProjectTravelTimes, DEFAULT_TRAVEL_CONFIG, travelCacheKey, travelConfigFromScheduling, travelLegMinutes } from "../routing/travel_legs.js";

const downtown = { address: "100 Main St, Cincinnati, OH", lat: 39.1031, lng: -84.512 };
const north = { address: "5066 Bluemeadow Ln, Cincinnati, OH", lat: 39.2, lng: -84.4 };

test("a stored Google drive time wins over the map estimate", () => {
  const cache = addProjectTravelTimes(new Map(), { travel_times: { [travelCacheKey(downtown.address, north.address)]: { minutes: 23, source: "google_distance_matrix" } } });
  assert.deepEqual(travelLegMinutes(downtown, north, DEFAULT_TRAVEL_CONFIG, cache), { minutes: 23, source: "cached" });
});

test("map points give an estimate from the configured speed and road factor", () => {
  const leg = travelLegMinutes(downtown, north, DEFAULT_TRAVEL_CONFIG, new Map());
  assert.equal(leg.source, "estimated");
  assert.ok(leg.minutes >= DEFAULT_TRAVEL_CONFIG.min_travel_minutes && leg.minutes < 60);
});

test("no stored time and no map points falls back to the configured default", () => {
  const leg = travelLegMinutes({ address: "a", lat: null, lng: null }, { address: "b", lat: null, lng: null }, DEFAULT_TRAVEL_CONFIG, new Map());
  assert.deepEqual(leg, { minutes: DEFAULT_TRAVEL_CONFIG.default_travel_minutes, source: "fallback" });
});

test("routing settings in the scheduling module shape the estimate", () => {
  const config = travelConfigFromScheduling({ routing: { average_speed_kmh: 80, default_travel_minutes: 12 } });
  assert.equal(config.average_speed_kmh, 80);
  assert.equal(config.default_travel_minutes, 12);
  assert.ok(travelLegMinutes(downtown, north, config, new Map()).minutes < travelLegMinutes(downtown, north, DEFAULT_TRAVEL_CONFIG, new Map()).minutes);
});
