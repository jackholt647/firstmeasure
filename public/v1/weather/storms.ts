/**
 * Reading storms (docs/architecture/weather.md): the storms over an area, the picture of one, its outline, and what fell
 * on a house. Every place that shows a storm (the map, a door, the assistant, an alert, a widget) reads it here, so the
 * same house always has the same hail.
 */
import { badRequest } from "../platform/errors.js";
import { weatherDefaults } from "./defaults.js";
import { type Bbox, combineTiles, hailAt, hailInBox, type LatLng, outlineHail, TILE_INNER, tileOf, toInches } from "./grid.js";
import { addDays, HISTORY_START, stormDayOf } from "./ingest.js";
import { distanceMiles } from "./math.js";
import { listHailTiles, listStormDays, listStormReports, listStormWarnings, readHailTiles, readTileHistory, type ReportKind, type StormReport, type StormWarning } from "./storm_store.js";

export type StormSummary = {
  day: string; live: boolean; version: number;
  /** The largest hail in the area. */
  peak_in: number;
  /** How much of the area got damaging hail; null when the area is too large to count cell by cell. */
  square_miles: number | null;
  reports: { hail: number; wind: number; tornado: number }; largest_report_in: number | null; strongest_gust_mph: number | null;
};
export type StormWindow = { from?: string; until?: string };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Up to this many tiles are read cell by cell for a list of storms; a larger view reads the summaries. */
const EXACT_TILES = 6, FINE_TILES = 36, ALL_FINE_TILES = 12, MAX_TILES = 2600;

export function stormWindow({ from, until }: StormWindow = {}) {
  const today = stormDayOf(Date.now());
  for (const day of [from, until]) if (day && (!DATE.test(day) || Number.isNaN(Date.parse(day)))) throw badRequest("invalid_day", "A storm day is written YYYY-MM-DD.");
  const last = until && until < today ? until : today, first = from || addDays(today, -730);
  return { from: first < HISTORY_START ? HISTORY_START : first, until: last };
}

export function parseBox(value: unknown): Bbox {
  const [west, south, east, north] = (Array.isArray(value) ? value : String(value ?? "").split(",")).map((part) => Number(part));
  if (![west, south, east, north].every((part) => Number.isFinite(part)) || west! >= east! || south! >= north! || Math.abs(west!) > 180 || Math.abs(east!) > 180 || Math.abs(south!) > 90 || Math.abs(north!) > 90) {
    throw badRequest("invalid_bbox", "bbox is west,south,east,north in degrees.");
  }
  return { west: west!, south: south!, east: east!, north: north! };
}
const tilesIn = (box: Bbox) => (Math.ceil(box.north) - Math.floor(box.south)) * (Math.ceil(box.east) - Math.floor(box.west));

/** A small memory of answers that cost many tiles. Storms change at most every half hour. */
const memory = new Map<string, { at: number; value: Promise<unknown> }>();
function remembered<T>(key: string, ms: number, read: () => Promise<T>): Promise<T> {
  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as Promise<T>;
  const value = read();
  memory.delete(key);
  memory.set(key, { at: Date.now(), value });
  value.catch(() => memory.delete(key));
  while (memory.size > 200) memory.delete(memory.keys().next().value!);
  return value;
}
export const forgetStorms = () => memory.clear();

/** How far back storms are known without a gap, and whether older ones are still being read. */
export async function stormCoverage() {
  return await remembered("coverage", 60_000, async () => {
    const today = stormDayOf(Date.now()), days = new Map((await listStormDays(HISTORY_START, today)).map((day) => [day.day, day]));
    let from = today;
    for (let day = addDays(today, -1); day >= HISTORY_START; day = addDays(day, -1)) {
      const state = days.get(day)?.hail_state;
      if (state !== "final" && state !== "missing" && state !== "live") break;
      from = day;
    }
    return { from, until: today, complete: from <= HISTORY_START, updated_at: days.get(today)?.hail_at || days.get(addDays(today, -1))?.hail_at || "" };
  });
}

/** Every storm over an area, newest first. Hail from the radar grid; wind and tornadoes from people's reports. */
export async function stormsInArea(input: { box: Bbox; kinds?: readonly ReportKind[]; min_in?: number } & StormWindow): Promise<StormSummary[]> {
  const { from, until } = stormWindow(input), { hail } = weatherDefaults(), box = input.box;
  const minIn = Math.max(hail.show_from_in, Number(input.min_in) || 0), kinds = input.kinds?.length ? input.kinds : ["hail"] as const;
  if (tilesIn(box) > MAX_TILES) throw badRequest("area_too_large", "Ask for a smaller area.");
  const storms = new Map<string, StormSummary>();
  const storm = (day: string) => {
    let row = storms.get(day);
    if (!row) storms.set(day, row = { day, live: false, version: 0, peak_in: 0, square_miles: null, reports: { hail: 0, wind: 0, tornado: 0 }, largest_report_in: null, strongest_gust_mph: null });
    return row;
  };
  const [days, reports] = await Promise.all([listStormDays(from, until), listStormReports(box, from, until, ["hail", "wind", "tornado"], 20_000)]);
  if (tilesIn(box) <= EXACT_TILES) {
    for (const tile of await readHailTiles(box, from, until, minIn)) {
      const part = hailInBox(tile, box, hail.damage_from_in);
      if (!part.peak_in) continue;
      const row = storm(tile.day);
      row.peak_in = Math.max(row.peak_in, part.peak_in);
      row.square_miles = (row.square_miles || 0) + part.square_miles;
    }
  } else for (const tile of await listHailTiles(box, from, until, minIn)) { const row = storm(tile.day); row.peak_in = Math.max(row.peak_in, tile.max_in); }
  for (const report of reports) {
    const row = storm(report.day);
    row.reports[report.kind] += 1;
    if (report.kind === "hail" && report.magnitude) row.largest_report_in = Math.max(row.largest_report_in || 0, report.magnitude);
    if (report.kind === "wind" && report.magnitude) row.strongest_gust_mph = Math.max(row.strongest_gust_mph || 0, report.magnitude);
  }
  const known = new Map(days.map((day) => [day.day, day]));
  const wanted = (row: StormSummary) => (kinds as readonly string[]).includes("hail") && row.peak_in >= minIn
    || (kinds as readonly string[]).includes("wind") && row.reports.wind > 0 || (kinds as readonly string[]).includes("tornado") && row.reports.tornado > 0;
  return [...storms.values()].filter(wanted).map((row) => ({
    ...row, live: known.get(row.day)?.hail_state === "live", version: known.get(row.day)?.version || 0,
    square_miles: row.square_miles === null ? null : Math.round(row.square_miles * 10) / 10
  })).sort((a, b) => b.day.localeCompare(a.day));
}

export type StormTile = { lat: number; lng: number; max_in: number; cells: Uint8Array };

/** One storm's picture over an area (`day`), or every storm of the window in one (`day: "all"`). */
export async function stormTiles(input: { box: Bbox; day: string } & StormWindow): Promise<{ detail: "fine" | "coarse"; tiles: StormTile[] }> {
  const { box } = input, count = tilesIn(box), show = weatherDefaults().hail.show_from_in;
  if (count > MAX_TILES) throw badRequest("area_too_large", "Ask for a smaller area.");
  if (input.day !== "all") {
    const { until: day } = stormWindow({ until: input.day }), coarse = count > FINE_TILES;
    return { detail: coarse ? "coarse" : "fine", tiles: (await readHailTiles(box, day, day, 0, coarse)).map(({ lat, lng, max_in, cells }) => ({ lat, lng, max_in, cells })) };
  }
  const { from, until } = stormWindow(input);
  if (count > ALL_FINE_TILES) {
    const places = new Map<string, StormTile>();
    for (const tile of await readHailTiles(box, from, until, show, true)) {
      const key = `${tile.lat},${tile.lng}`, into = places.get(key);
      if (!into) { places.set(key, { lat: tile.lat, lng: tile.lng, max_in: tile.max_in, cells: tile.cells }); continue; }
      into.max_in = Math.max(into.max_in, tile.max_in);
      for (let index = 0; index < into.cells.length; index += 1) if (tile.cells[index]! > into.cells[index]!) into.cells[index] = tile.cells[index]!;
    }
    return { detail: "coarse", tiles: [...places.values()] };
  }
  const reads: Promise<StormTile | null>[] = [];
  for (let lat = Math.floor(box.south); lat < Math.ceil(box.north); lat += 1) for (let lng = Math.floor(box.west); lng < Math.ceil(box.east); lng += 1) {
    reads.push(remembered(`all:${lat},${lng}:${from}:${until}`, 10 * 60_000, async () => {
      const history = await readTileHistory({ lat, lng }, from, until, show);
      return history.length ? { lat, lng, max_in: Math.max(...history.map((tile) => tile.max_in)), cells: combineTiles(history.map((tile) => tile.cells)) } : null;
    }));
  }
  return { detail: "fine", tiles: (await Promise.all(reads)).filter((tile): tile is StormTile => tile !== null) };
}

/** The outline of a storm where it did damage, largest piece first: ready to be a territory. */
export async function stormOutline(input: { box: Bbox; day: string; min_in?: number } & StormWindow) {
  const minIn = Math.max(0.5, Number(input.min_in) || weatherDefaults().hail.damage_from_in);
  if (tilesIn(input.box) > ALL_FINE_TILES) throw badRequest("area_too_large", "Zoom in to outline a storm.");
  const { tiles } = await stormTiles(input);
  return outlineHail(tiles, input.box, minIn);
}

export type HouseStorm = {
  day: string; live: boolean;
  /** Hail on the house itself, and the largest within `near_miles` of it. */
  hail_in: number; near_in: number;
  /** The largest hail somebody reported within `near_miles` that day. */
  report: { size_in: number; miles: number; at: string; reporter: string } | null;
};
export type HouseHistory = { id: string; storms: HouseStorm[]; worst: HouseStorm | null };

/** The largest cell within some miles of a point, inside its tile. */
function hailNear(tile: { lat: number; lng: number; cells: Uint8Array }, point: LatLng, miles: number) {
  const dy = Math.ceil(miles / 0.69), dx = Math.ceil(miles / (0.69 * Math.cos(point.lat * Math.PI / 180)));
  const x = Math.floor((point.lng - tile.lng) * TILE_INNER) + 1, y = Math.floor((tile.lat + 1 - point.lat) * TILE_INNER) + 1, size = TILE_INNER + 2;
  let most = 0;
  for (let row = Math.max(0, y - dy); row <= Math.min(size - 1, y + dy); row += 1) for (let column = Math.max(0, x - dx); column <= Math.min(size - 1, x + dx); column += 1) {
    if (((row - y) / dy) ** 2 + ((column - x) / dx) ** 2 > 1) continue;
    most = Math.max(most, tile.cells[row * size + column]!);
  }
  return toInches(most);
}

/**
 * What fell on each of many houses, newest storm first. Houses in the same square degree share their tiles, so a street
 * of five hundred doors costs what one costs. A storm counts when at least `min_in` fell on the house or beside it.
 */
export async function hailHistory(points: ({ id: string } & LatLng)[], input: StormWindow & { min_in?: number } = {}): Promise<HouseHistory[]> {
  const { from, until } = stormWindow(input), { hail } = weatherDefaults(), minIn = Math.max(hail.show_from_in, Number(input.min_in) || 0);
  const groups = new Map<string, ({ id: string } & LatLng)[]>();
  for (const point of points) { const { lat, lng } = tileOf(point), key = `${lat},${lng}`; const group = groups.get(key); if (group) group.push(point); else groups.set(key, [point]); }
  const live = new Set((await listStormDays(addDays(until, -1), until)).filter((day) => day.hail_state === "live").map((day) => day.day));
  const answers = new Map<string, HouseHistory>();
  for (const group of groups.values()) {
    const reach = hail.near_miles / 60;
    const box = { south: Math.min(...group.map((p) => p.lat)) - reach, north: Math.max(...group.map((p) => p.lat)) + reach, west: Math.min(...group.map((p) => p.lng)) - reach * 1.5, east: Math.max(...group.map((p) => p.lng)) + reach * 1.5 };
    const [tiles, reports] = await Promise.all([readTileHistory(group[0]!, from, until, minIn), listStormReports(box, from, until, ["hail"], 20_000)]);
    const byDay = new Map<string, StormReport[]>();
    for (const report of reports) { const list = byDay.get(report.day); if (list) list.push(report); else byDay.set(report.day, [report]); }
    for (const point of group) {
      const storms: HouseStorm[] = [];
      for (const tile of tiles) {
        const near = hailNear(tile, point, hail.near_miles);
        if (near < minIn) continue;
        let report: HouseStorm["report"] = null;
        for (const row of byDay.get(tile.day) || []) {
          const miles = distanceMiles({ lat: point.lat, lon: point.lng }, { lat: row.lat, lon: row.lng });
          if (row.magnitude && miles <= hail.near_miles && row.magnitude > (report?.size_in || 0)) report = { size_in: row.magnitude, miles: Math.round(miles * 10) / 10, at: row.at, reporter: row.reporter };
        }
        storms.push({ day: tile.day, live: live.has(tile.day), hail_in: hailAt(tile, point), near_in: near, report });
      }
      const worst = storms.reduce<HouseStorm | null>((most, storm) => storm.hail_in >= minIn && storm.hail_in > (most?.hail_in || 0) ? storm : most, null);
      answers.set(point.id, { id: point.id, storms, worst });
    }
  }
  return points.map((point) => answers.get(point.id)!);
}

/** One storm's reports and warned areas, for the pins on the map. */
export async function stormReports(input: { box: Bbox; day: string; kinds?: readonly ReportKind[] }): Promise<{ reports: StormReport[]; warnings: StormWarning[] }> {
  const { until: day } = stormWindow({ until: input.day });
  const [reports, warnings] = await Promise.all([listStormReports(input.box, day, day, input.kinds?.length ? input.kinds : undefined, 2000), listStormWarnings(input.box, day)]);
  return { reports, warnings };
}
