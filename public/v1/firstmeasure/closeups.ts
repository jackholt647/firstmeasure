/**
 * Google's height map and photos close up, for one place: a building that the property's own files show too coarsely or not at all.
 * Saves nothing and never throws. Whoever calls keeps the result, since every call is paid for. See docs/architecture/auto-draft.md.
 */
import { fromArrayBuffer } from "geotiff";

import { env } from "../src/config/env.js";
import { googleSatelliteFromTiles } from "./google_satellite_tiles.js";
import { fetchRequiredSolarDsm, fetchRequiredSolarLayers } from "./solar_imagery.js";
import { fetchSolarWithRetry, isTransientHttpStatus, isTransientProviderFailure } from "./transient_failure.js";

/** Google gives 0.1 m only up to 100 m around the middle. */
const FINEST = 0.1, SMALLEST = 20, LARGEST = 100;
/** List prices in dollars, without the free calls of a month: Solar Data Layers, Maps Static, and Map Tiles for a picture put together from tiles. */
const PRICE = { layers: 0.075, photo: 0.002, tiles: 0.022 };
const OFF_CENTRE_METERS = 3;

export type CloseUpInfo = {
  center: { latitude: number; longitude: number };
  radius_meters: number;
  /** "2013-07-08", or null when Google does not say. */
  imagery_date: string | null;
  imagery_quality: string | null;
  /** Read from the height map itself. Google may give less than 0.1 m where it only has coarse pictures. */
  meters_per_pixel: number | null;
  google: { zoom: 20; scale: 2; center: { latitude: number; longitude: number } } | null;
  cost_usd: number;
  /** Why there are no heights, when only the photo came. */
  heights_missing?: string;
};
export type CloseUp = { dsm: Uint8Array | null; rgb: Uint8Array | null; mask: Uint8Array | null; google: Uint8Array | null; info: CloseUpInfo };
/** retry: Google was busy or did not answer, so this says nothing about the place. */
export type NoCloseUp = { missing: string; retry?: true; cost_usd: number };

type Layers = { dsmUrl?: string; rgbUrl?: string; maskUrl?: string; imageryQuality?: string; imageryDate?: { year?: number; month?: number; day?: number } };
type Heights = { dsm: Uint8Array; rgb: Uint8Array | null; mask: Uint8Array | null; date: string | null; quality: string | null; metersPerPixel: number };
type Lack = { why: string; retry: boolean };
class Unusable extends Error {}

/** photo_only: Google's picture alone, for a building whose heights are there already. The height map is then neither asked for nor paid. */
export async function closeUp(place: { latitude: number; longitude: number; radius_meters: number; photo_only?: boolean }): Promise<CloseUp | NoCloseUp> {
  const latitude = Number(place.latitude), longitude = Number(place.longitude), wanted = Math.ceil(Number(place.radius_meters));
  if (!(Math.abs(latitude) <= 80) || !(Math.abs(longitude) <= 180) || !(wanted > 0)) return { missing: "that is not a place", cost_usd: 0 };
  if (wanted > LARGEST) return { missing: `wider than the ${LARGEST} m around the middle that Google gives close up`, cost_usd: 0 };
  const center = { latitude, longitude }, radius = Math.max(SMALLEST, wanted), paid = { usd: 0, busy: false };
  const [heights, google] = await Promise.all([
    place.photo_only ? null : heightsOf(center, radius, paid).catch((error): Lack => ({ why: reason(error), retry: isTransientProviderFailure(error) || Number((error as { statusCode?: number })?.statusCode) === 503 })),
    photoOf(center, paid).catch(() => null)
  ]);
  const cost_usd = Math.round(paid.usd * 1000) / 1000, got = heights && "dsm" in heights ? heights : null, lack = heights && !("dsm" in heights) ? heights : null;
  if (!heights && !google) return { missing: paid.busy ? "Google did not answer" : "Google has no photo here", ...(paid.busy ? { retry: true as const } : {}), cost_usd };
  if (lack && !google) return { missing: lack.why, ...(lack.retry ? { retry: true as const } : {}), cost_usd };
  return {
    dsm: got?.dsm ?? null, rgb: got?.rgb ?? null, mask: got?.mask ?? null, google,
    info: {
      center, radius_meters: radius, imagery_date: got?.date ?? null, imagery_quality: got?.quality ?? null, meters_per_pixel: got?.metersPerPixel ?? null,
      google: google ? { zoom: 20, scale: 2, center } : null, cost_usd, ...(lack ? { heights_missing: lack.why } : {})
    }
  };
}

async function heightsOf(center: CloseUpInfo["center"], radius: number, paid: { usd: number }): Promise<Heights> {
  const key = String(env.googleSolarApiKey ?? "").trim(); if (!key) throw new Unusable("the server has no key for Google's height maps");
  const url = new URL("https://solar.googleapis.com/v1/dataLayers:get");
  for (const [name, value] of Object.entries({ "location.latitude": center.latitude, "location.longitude": center.longitude, radius_meters: radius, view: "IMAGERY_LAYERS", requiredQuality: "LOW", pixelSizeMeters: FINEST, key })) url.searchParams.set(name, String(value));
  const layers = await fetchRequiredSolarLayers<Layers>(url.toString()); paid.usd += PRICE.layers;
  const picture = async (raw?: string) => raw ? await fetchRequiredSolarDsm(raw, key).catch(() => null) : null; // any of the TIFFs: it checks only that it is one
  const [dsm, rgb, mask] = await Promise.all([fetchRequiredSolarDsm(layers.dsmUrl, key), picture(layers.rgbUrl), picture(layers.maskUrl)]);
  const grid = await gridOf(dsm, true), same = async (bytes: Uint8Array | null) => { const other = bytes && await gridOf(bytes, false).catch(() => null); return other && other.key === grid.key ? bytes : null; };
  if (!grid.heights) throw new Unusable("Google's height map is empty here");
  // The pictures are used as this building's, so they must be of this place.
  const at = utm(center.latitude, center.longitude, grid.zone); if (Math.hypot(at.x - grid.x, at.y - grid.y) > OFF_CENTRE_METERS) throw new Unusable("Google's height map is of another place");
  const d = layers.imageryDate, two = (n: unknown) => String(n).padStart(2, "0");
  return { dsm, rgb: await same(rgb), mask: await same(mask), quality: String(layers.imageryQuality ?? "").trim().toUpperCase() || null, date: d?.year ? [d.year, ...(d.month ? [two(d.month), ...(d.day ? [two(d.day)] : [])] : [])].join("-") : null, metersPerPixel: grid.size };
}

/** Where a GeoTIFF lies: the middle in metres of its UTM zone, and the size of a pixel. */
async function gridOf(bytes: Uint8Array, look: boolean) {
  const image = await (await fromArrayBuffer(bytes.slice().buffer as ArrayBuffer)).getImage(), code = Number((image.getGeoKeys() as { ProjectedCSTypeGeoKey?: number } | null)?.ProjectedCSTypeGeoKey), zone = code % 100;
  if (![326, 327].includes(Math.floor(code / 100)) || zone < 1 || zone > 60) throw new Unusable("Google's height map does not say where it is");
  const [left, bottom, right, top] = image.getBoundingBox() as [number, number, number, number], width = image.getWidth(), height = image.getHeight();
  let heights = !look; if (look) { const [band] = await image.readRasters() as unknown as [ArrayLike<number>]; for (let i = 0; i < band.length && !heights; i++) heights = band[i]! > -1000; } // no data is -9999
  return { key: [code, width, height, left.toFixed(2), top.toFixed(2)].join(), zone, x: (left + right) / 2, y: (bottom + top) / 2, size: Math.round((right - left) / width * 1000) / 1000, heights };
}

/** Metres in a UTM zone (WGS84), good to well under a metre. South of the equator counts from 10,000 km. */
function utm(lat: number, lng: number, zone: number) {
  const a = 6378137, e2 = 0.00669437999014, k = 0.9996, ep = e2 / (1 - e2), p = lat * Math.PI / 180, l = (lng - (zone * 6 - 183)) * Math.PI / 180;
  const n = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2), t = Math.tan(p) ** 2, c = ep * Math.cos(p) ** 2, A = Math.cos(p) * l;
  const m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - 35 * e2 ** 3 / 3072 * Math.sin(6 * p));
  return {
    x: 500000 + k * n * (A + (1 - t + c) * A ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep) * A ** 5 / 120),
    y: (lat < 0 ? 1e7 : 0) + k * (m + n * Math.tan(p) * (A * A / 2 + (5 - t + 9 * c + 4 * c * c) * A ** 4 / 24 + (61 - 58 * t + t * t + 600 * c - 330 * ep) * A ** 6 / 720))
  };
}

/** 1280 px at zoom 20, scale 2: about 77 m across in the middle of the United States. The same picture as a project's google.png, in full colour. */
async function photoOf(center: CloseUpInfo["center"], paid: { usd: number; busy: boolean }) {
  const key = String(env.googleMapsStaticApiKey ?? "").trim(), url = new URL("https://maps.googleapis.com/maps/api/staticmap");
  for (const [name, value] of Object.entries({ center: `${center.latitude},${center.longitude}`, zoom: 20, size: "640x640", scale: 2, maptype: "satellite", format: "png32", key })) url.searchParams.set(name, String(value));
  const answer = key ? await fetchSolarWithRetry(url).catch(() => null) : null; let bytes: Uint8Array | null = null;
  if (answer?.ok && /^image\//.test(answer.headers.get("content-type") ?? "")) { bytes = new Uint8Array(await answer.arrayBuffer()); paid.usd += PRICE.photo; } else await answer?.body?.cancel();
  if (!bytes) { bytes = await googleSatelliteFromTiles({ lat: center.latitude, lng: center.longitude }, env.googleMapTilesApiKey, (why) => console.warn("Close-up: the photo from Map Tiles failed", why)); if (bytes) paid.usd += PRICE.tiles; }
  if (!bytes) { paid.busy = Boolean(key) && (!answer || isTransientHttpStatus(answer.status)); return null; }
  // Where Google has no picture it sends an even grey one that says so.
  const sharp = (await import("sharp")).default, image = sharp(bytes), [about, stats] = await Promise.all([image.metadata(), image.clone().removeAlpha().stats()]);
  return about.width === 1280 && about.height === 1280 && stats.channels.some((c) => c.stdev > 8) ? bytes : null;
}

function reason(error: unknown) {
  if (error instanceof Unusable) return error.message;
  const code = String((error as { code?: string })?.code ?? "");
  return code === "solar_imagery_no_coverage" ? "Google has no height map here" : code === "solar_provider_busy" ? "Google did not answer" : code === "solar_dsm_invalid" ? "Google's height map could not be read" : code ? `Google's height map did not arrive (${code})` : "Google's height map could not be read";
}
