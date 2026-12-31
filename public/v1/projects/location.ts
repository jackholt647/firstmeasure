// Where a project is on the map, looked up once on the server and stored on the project.
//
// The projects map (public/libraries/apps/projects/map-view.js) places a project from its own lat/lng or pins. A
// project that only has a street address used to be geocoded in each viewer's browser, one at a time, so a few
// hundred projects took most of a minute to appear and every person and device looked them up again. Here the
// address is looked up once, when the project is saved (`noteProjectSaved`, called by `upsertDocument`), and the
// point is written to the project's `lat`/`lng`, where the map, the project tile and the satellite image already
// read it. Google answers first; Azure Maps and the U.S. Census geocoder stand in while Google's Geocoding API is
// off for the server key (dev, December 2026). The platform worker's `project-locations` task (`sweepProjectLocations`) fills in projects saved before
// this existed and any lookup that failed for a passing reason.
//
// `location_lookup` on the project records which address was looked up and what came back, so an address is looked
// up once: again only when it changes. A point someone else wrote (a FirstMeasure order's pins, an import with
// coordinates) is never replaced; only a point this lookup wrote is, when the address it was for changes.
import { env } from "../src/config/env.js";
import { listDocuments, listOrganizations, type JsonObject } from "../platform/storage.js";
import { updateProjectData } from "../platform/project_document_mutation.js";
import { projectSatellitePoint } from "./satellite-media.js";

export type GeocodeResult = { status: "found"; lat: number; lng: number } | { status: "not_found" } | { status: "error"; error: string };
export type ProjectGeocoder = (address: string) => Promise<GeocodeResult>;

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const clean = (value: unknown) => String(value ?? "").trim();
const CONCURRENCY = 4;
const SWEEP_LIMIT = 2000;

/** The address as it is compared: case and spacing do not make it a different address. */
export function locationAddressKey(address: unknown) {
  return clean(address).toLowerCase().replace(/\s+/g, " ");
}

/** Whether this project's address should be looked up now. */
export function projectNeedsLocation(data: JsonObject) {
  const key = locationAddressKey(data.address);
  if (!key) return false;
  const lookup = obj(data.location_lookup);
  if (clean(lookup.address) === key) return false;
  const point = projectSatellitePoint(data);
  if (!point) return true;
  // A point is replaced only when this lookup wrote it, for another address, and nobody has moved it since.
  return clean(lookup.status) === "found" && Number(lookup.lat) === Number(data.lat) && Number(lookup.lng) === Number(data.lng);
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const validLatLng = (lat: number, lng: number): GeocodeResult | null =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
    ? { status: "found", lat: round6(lat), lng: round6(lng) } : null;
const failure = (error: unknown): GeocodeResult => ({ status: "error", error: error instanceof Error ? error.message : String(error) });

async function googleGeocode(address: string): Promise<GeocodeResult> {
  const key = clean(env.googleMapsApiKey);
  if (!key) return { status: "error", error: "missing_google_api_key" };
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", address);
  url.searchParams.set("key", key);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const body = obj(await response.json().catch(() => ({})));
    const status = clean(body.status);
    if (status === "ZERO_RESULTS") return { status: "not_found" };
    const location = obj(obj(obj(Array.isArray(body.results) ? body.results[0] : null).geometry).location);
    const found = response.ok && status === "OK" ? validLatLng(Number(location.lat), Number(location.lng)) : null;
    // Quota, key and server errors (REQUEST_DENIED when the Geocoding API is off for the key) are not answers.
    return found || { status: "error", error: status || `http_${response.status}` };
  } catch (error) { return failure(error); }
}

// Azure Maps, already the server's alternate geocoder (commerce/property-market.ts).
async function azureGeocode(address: string): Promise<GeocodeResult> {
  const key = clean(env.azureMapsSubscriptionKey);
  if (!key) return { status: "error", error: "missing_azure_maps_key" };
  const url = new URL("https://atlas.microsoft.com/geocode");
  url.searchParams.set("api-version", "2025-01-01");
  url.searchParams.set("query", address);
  try {
    const response = await fetch(url, { headers: { "subscription-key": key }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return { status: "error", error: `http_${response.status}` };
    const features = obj(await response.json().catch(() => ({}))).features;
    if (!Array.isArray(features) || !features.length) return { status: "not_found" };
    const coordinates = obj(obj(features[0]).geometry).coordinates;
    const [lng, lat] = Array.isArray(coordinates) ? coordinates.map(Number) : [];
    return validLatLng(Number(lat), Number(lng)) || { status: "error", error: "azure_bad_coordinates" };
  } catch (error) { return failure(error); }
}

// The U.S. Census geocoder needs no key but knows only U.S. addresses, so its "no match" is never final: the address
// is tried again on a later sweep, when a keyed geocoder may answer.
async function censusGeocode(address: string): Promise<GeocodeResult> {
  const url = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
  url.searchParams.set("address", address);
  url.searchParams.set("benchmark", "Public_AR_Current");
  url.searchParams.set("format", "json");
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return { status: "error", error: `census_http_${response.status}` };
    const matches = obj(obj(await response.json().catch(() => ({}))).result).addressMatches;
    const coordinates = obj(obj(Array.isArray(matches) ? matches[0] : null).coordinates);
    return validLatLng(Number(coordinates.y), Number(coordinates.x)) || { status: "error", error: "census_no_match" };
  } catch (error) { return failure(error); }
}

/** Google, then Azure Maps, then the Census geocoder: the first answer wins; only a keyed geocoder's "none" is final. */
async function serverGeocode(address: string): Promise<GeocodeResult> {
  let last: GeocodeResult = { status: "error", error: "no_geocoder" };
  for (const geocoder of [googleGeocode, azureGeocode, censusGeocode]) {
    last = await geocoder(address);
    if (last.status !== "error") return last;
  }
  return last;
}

let geocoderOverride: ProjectGeocoder | null = null;
/** Tests replace the geocoder; tests never reach Google. Pass null to restore the default. */
export function setProjectGeocoder(geocoder: ProjectGeocoder | null) { geocoderOverride = geocoder; }
function activeGeocoder(): ProjectGeocoder | null {
  if (geocoderOverride) return geocoderOverride;
  if (env.isTest || env.nodeEnv === "test") return null;
  return serverGeocode;
}

/** Where an address is; null when it is not found or nothing can look it up. */
export async function geocodeAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  const found = await activeGeocoder()?.(address);
  return found?.status === "found" ? { lat: found.lat, lng: found.lng } : null;
}

/** Looks up one project's address and stores the point. The project is re-read, so a later edit always wins. */
export async function locateProject(orgId: string, projectId: string): Promise<"found" | "not_found" | "error" | "skipped"> {
  const geocoder = activeGeocoder();
  if (!geocoder) return "skipped";
  const { readDocument } = await import("../platform/storage.js");
  const current = obj((await readDocument(orgId, "projects", projectId).catch(() => null))?.data);
  if (!projectNeedsLocation(current)) return "skipped";
  const address = clean(current.address);
  const key = locationAddressKey(address);
  const result = await geocoder(address);
  if (result.status === "error") return "error";
  let outcome: "found" | "not_found" | "skipped" = "skipped";
  await updateProjectData(orgId, projectId, (data) => {
    // The address changed or someone placed the project while the lookup ran: this answer is for nothing now.
    if (locationAddressKey(data.address) !== key || !projectNeedsLocation(data)) { outcome = "skipped"; return null; }
    outcome = result.status;
    const at = new Date().toISOString();
    if (result.status === "not_found") return { ...data, location_lookup: { address: key, status: "not_found", at } };
    return { ...data, lat: result.lat, lng: result.lng, location_lookup: { address: key, status: "found", source: "google_geocoder", lat: result.lat, lng: result.lng, at } };
  }).catch(() => { outcome = "skipped"; });
  return outcome;
}

const queued = new Set<string>();
const queue: Array<{ orgId: string; projectId: string }> = [];
let running = 0;

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const next = queue.shift()!;
    running += 1;
    locateProject(next.orgId, next.projectId)
      .catch(() => undefined)
      .finally(() => { running -= 1; queued.delete(`${next.orgId}\u0000${next.projectId}`); pump(); });
  }
}

/** Called after every project save: queues a lookup when the saved address has no point yet. Never waits on it. */
export function noteProjectSaved(orgId: string, document: { id?: unknown; data?: unknown } | null | undefined) {
  const projectId = clean(document?.id);
  if (!projectId || !activeGeocoder() || !projectNeedsLocation(obj(document?.data))) return;
  const key = `${orgId}\u0000${projectId}`;
  if (queued.has(key)) return;
  queued.add(key);
  queue.push({ orgId, projectId });
  pump();
}

/** Resolves once every queued lookup has finished (tests). */
export async function projectLocationsIdle() {
  // A save just made reaches `noteProjectSaved` through a dynamic import: let it arrive first.
  await new Promise((resolve) => setTimeout(resolve, 10));
  while (running || queue.length) await new Promise((resolve) => setTimeout(resolve, 5));
}

/**
 * The platform worker's backstop: looks up every project, in every organization, that still needs a point
 * (projects saved before lookups were stored, and lookups that failed for a passing reason). At most `limit`
 * lookups per run; the next run continues. Reads every project of every organization: see
 * docs/optimization-backlog.md, "Project locations sweep reads every project".
 */
export async function sweepProjectLocations(options: { limit?: number; assertLease?: () => Promise<void> } = {}) {
  const totals = { checked: 0, found: 0, not_found: 0, error: 0, skipped: 0 };
  if (!activeGeocoder()) return totals;
  const limit = Math.max(1, options.limit ?? SWEEP_LIMIT);
  const pending: Array<{ orgId: string; projectId: string }> = [];
  for (const org of await listOrganizations()) {
    const orgId = clean(obj(org).id);
    if (!orgId) continue;
    for (const document of await listDocuments(orgId, "projects").catch(() => [])) {
      totals.checked += 1;
      if (projectNeedsLocation(obj(document.data))) pending.push({ orgId, projectId: clean(document.id) });
      if (pending.length >= limit) break;
    }
    if (pending.length >= limit) break;
  }
  let index = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (index < pending.length) {
      const next = pending[index++]!;
      const outcome = await locateProject(next.orgId, next.projectId).catch(() => "error" as const);
      totals[outcome] += 1;
      if (options.assertLease && index % 100 === 0) await options.assertLease();
    }
  }));
  return totals;
}
