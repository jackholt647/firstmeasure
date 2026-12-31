/**
 * The hail grid (docs/architecture/weather.md, "The hail grid"): NOAA's national picture cut into one-degree tiles.
 *
 * A tile covers one degree of latitude and longitude, named by its south-west corner. It holds 102 x 102 cells of 0.01
 * degree (about 0.6 mile): its own 100 x 100 and one more around, so a tile can be drawn smoothly and read between
 * cells without its neighbours. Row 0 is the northernmost (the extra row above the tile). A cell is one byte, in steps of
 * 0.02 inch. Everything here is pure: bytes in, bytes out.
 */
import type { MrmsGrid } from "./mrms.js";

export const TILE_INNER = 100;
export const TILE_SIZE = TILE_INNER + 2;
/** Inches per step of a cell. One byte tops out at 5.1", past the largest hail anyone needs to tell apart. */
export const INCHES_PER_STEP = 0.02;
/** Cells below this are not kept: they are drizzle on radar, and only the fade-out of a storm needs any of it. */
export const KEEP_FROM_IN = 0.25;
/** A tile whose largest cell is below this is not stored. */
export const TILE_FROM_IN = 0.5;
export const COARSE_SIZE = 10;

export type HailTile = { lat: number; lng: number; max_in: number; cells: Uint8Array; coarse: Uint8Array };
export type LatLng = { lat: number; lng: number };
export type Bbox = { south: number; west: number; north: number; east: number };

/** A whole-country picture as bytes. `width` x `height` cells, row 0 the northernmost. */
export type HailRaster = { width: number; height: number; north: number; west: number; cells: Uint8Array };

const toStep = (inches: number) => Math.max(0, Math.min(255, Math.round(inches / INCHES_PER_STEP)));
export const toInches = (step: number) => Math.round(step * INCHES_PER_STEP * 100) / 100;

/** The national grid as bytes, or the larger of two of them cell by cell (`into`), for a day read from several frames. */
export function rasterFromGrid(grid: MrmsGrid, into?: HailRaster): HailRaster {
  const { width, height } = grid;
  if (into && (into.width !== width || into.height !== height)) throw new Error("Hail frames of different sizes cannot be combined.");
  const cells = into?.cells ?? new Uint8Array(width * height);
  const values = new Uint16Array(grid.data.buffer, grid.data.byteOffset, width * height);
  const scale = 2 ** grid.binaryScale / 10 ** grid.decimalScale / 25.4, offset = grid.referenceValue / 10 ** grid.decimalScale / 25.4;
  // Everything below the floor is one comparison per cell: there are 24.5 million of them and almost all are dry.
  const floor = Math.ceil((KEEP_FROM_IN - offset) / scale);
  for (let index = 0; index < values.length; index += 1) {
    const packed = values[index]!;
    if (packed < floor) continue;
    const step = toStep(packed * scale + offset);
    if (step > cells[index]!) cells[index] = step;
  }
  return { width, height, north: grid.lat1 + grid.dj / 2, west: grid.lon1 - grid.di / 2, cells };
}

/**
 * Radar mistakes are specks: a few cells, sometimes with a huge value in the middle and nothing around it. Real hail
 * falls in a swath with smaller hail around it, and the larger it is the wider the swath. Removes every patch of at least
 * 0.5" that is too small for its own peak, or small with no smaller hail around it. The same few spots (a mountain, a wind
 * farm, a radar's own echo) make them again and again, mostly in winter.
 */
export function removeSpecks(raster: HailRaster) {
  const { cells, width } = raster, from = toStep(0.5), inch = toStep(1), seen = new Uint8Array(cells.length);
  let removed = 0;
  for (let start = 0; start < cells.length; start += 1) {
    if (cells[start]! < from || seen[start]) continue;
    const patch = [start];
    seen[start] = 1;
    let peak = 0, large = 0;
    for (let at = 0; at < patch.length; at += 1) {
      const index = patch[at]!, x = index % width;
      if (cells[index]! > peak) peak = cells[index]!;
      if (cells[index]! >= inch) large += 1;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width) continue;
        const next = index + dy * width + dx;
        if (next < 0 || next >= cells.length || seen[next] || cells[next]! < from) continue;
        seen[next] = 1;
        patch.push(next);
      }
    }
    if (patch.length >= cellsNeededFor(toInches(peak)) && !(patch.length < 40 && large > patch.length * 0.45)) continue;
    removed += 1;
    for (const index of patch) cells[index] = 0;
  }
  return removed;
}

/** How many cells a patch needs before its peak is believed. */
export function cellsNeededFor(peakIn: number) {
  return peakIn < 1.25 ? 5 : peakIn < 1.5 ? 8 : peakIn < 2 ? 16 : peakIn < 2.5 ? 30 : peakIn < 3.5 ? 45 : 80;
}

/** Every tile with hail in it. */
export function tilesFromRaster(raster: HailRaster): HailTile[] {
  const { width, height, cells } = raster, tiles: HailTile[] = [];
  const north = Math.round(raster.north), west = Math.round(raster.west);
  const least = toStep(TILE_FROM_IN);
  for (let top = 0; top + TILE_INNER <= height; top += TILE_INNER) for (let left = 0; left + TILE_INNER <= width; left += TILE_INNER) {
    let max = 0;
    for (let y = top; y < top + TILE_INNER; y += 1) for (let index = y * width + left, end = index + TILE_INNER; index < end; index += 1) if (cells[index]! > max) max = cells[index]!;
    if (max < least) continue;
    const tile = new Uint8Array(TILE_SIZE * TILE_SIZE), coarse = new Uint8Array(COARSE_SIZE * COARSE_SIZE);
    for (let y = -1; y <= TILE_INNER; y += 1) {
      const row = top + y;
      if (row < 0 || row >= height) continue;
      for (let x = -1; x <= TILE_INNER; x += 1) {
        const column = left + x;
        if (column < 0 || column >= width) continue;
        const value = cells[row * width + column]!;
        if (!value) continue;
        tile[(y + 1) * TILE_SIZE + x + 1] = value;
        if (y < 0 || x < 0 || y >= TILE_INNER || x >= TILE_INNER) continue;
        const block = Math.floor(y / 10) * COARSE_SIZE + Math.floor(x / 10);
        if (value > coarse[block]!) coarse[block] = value;
      }
    }
    tiles.push({ lat: north - top / TILE_INNER - 1, lng: west + left / TILE_INNER, max_in: toInches(max), cells: tile, coarse });
  }
  return tiles;
}

export const tileOf = (point: LatLng) => ({ lat: Math.floor(point.lat), lng: Math.floor(point.lng) });

/** Hail at a point, in inches, read between the four cells around it: the same value the map paints there. */
export function hailAt(tile: Pick<HailTile, "lat" | "lng" | "cells">, point: LatLng) {
  // Cell centres sit half a cell in; index 0 is the extra row and column.
  const x = (point.lng - tile.lng) * TILE_INNER + 0.5, y = (tile.lat + 1 - point.lat) * TILE_INNER + 0.5;
  const left = Math.max(0, Math.min(TILE_SIZE - 2, Math.floor(x))), top = Math.max(0, Math.min(TILE_SIZE - 2, Math.floor(y)));
  const fx = Math.max(0, Math.min(1, x - left)), fy = Math.max(0, Math.min(1, y - top));
  const at = (row: number, column: number) => tile.cells[row * TILE_SIZE + column] || 0;
  const step = (at(top, left) * (1 - fx) + at(top, left + 1) * fx) * (1 - fy) + (at(top + 1, left) * (1 - fx) + at(top + 1, left + 1) * fx) * fy;
  return Math.round(step * INCHES_PER_STEP * 100) / 100;
}

const MILES_PER_DEGREE = 69.05;
export const cellSquareMiles = (lat: number) => (MILES_PER_DEGREE / TILE_INNER) ** 2 * Math.cos(lat * Math.PI / 180);

/** The largest hail inside an area, and how many square miles of it got at least `fromIn`. */
export function hailInBox(tile: Pick<HailTile, "lat" | "lng" | "cells">, box: Bbox, fromIn: number) {
  const clamp = (value: number) => Math.max(0, Math.min(TILE_INNER, value));
  const x0 = clamp(Math.floor((box.west - tile.lng) * TILE_INNER)), x1 = clamp(Math.ceil((box.east - tile.lng) * TILE_INNER));
  const y0 = clamp(Math.floor((tile.lat + 1 - box.north) * TILE_INNER)), y1 = clamp(Math.ceil((tile.lat + 1 - box.south) * TILE_INNER));
  const from = Math.round(fromIn / INCHES_PER_STEP);
  let peak = 0, square_miles = 0;
  for (let y = y0; y < y1; y += 1) {
    let count = 0;
    for (let x = x0; x < x1; x += 1) {
      const value = tile.cells[(y + 1) * TILE_SIZE + x + 1]!;
      if (value > peak) peak = value;
      if (value >= from) count += 1;
    }
    if (count) square_miles += count * cellSquareMiles(tile.lat + 1 - (y + 0.5) / TILE_INNER);
  }
  return { peak_in: toInches(peak), square_miles };
}

/** The larger of several tiles of the same place, cell by cell: every storm of a period in one picture. */
export function combineTiles(tiles: Uint8Array[]) {
  const cells = new Uint8Array(TILE_SIZE * TILE_SIZE);
  for (const tile of tiles) for (let index = 0; index < cells.length; index += 1) if (tile[index]! > cells[index]!) cells[index] = tile[index]!;
  return cells;
}

export type Outline = { polygon: LatLng[]; square_miles: number; peak_in: number };

/**
 * The outline of everything in `box` that got at least `fromIn`, largest first: what a storm becomes when somebody makes
 * a territory of it. Marching squares over the cells, then only the corners that matter. Holes are left out: a territory
 * has none.
 */
export function outlineHail(tiles: Pick<HailTile, "lat" | "lng" | "cells">[], box: Bbox, fromIn: number, maxPoints = 80): Outline[] {
  const west = Math.floor(box.west), east = Math.ceil(box.east), south = Math.floor(box.south), north = Math.ceil(box.north);
  const width = (east - west) * TILE_INNER + 2, height = (north - south) * TILE_INNER + 2;
  if (width * height > 4_000_000 || width <= 2 || height <= 2) return [];
  const field = new Float32Array(width * height), level = fromIn / INCHES_PER_STEP - 0.001;
  for (const tile of tiles) {
    const left = (tile.lng - west) * TILE_INNER, top = (north - tile.lat - 1) * TILE_INNER;
    if (left < 0 || top < 0 || left + TILE_INNER > width - 2 || top + TILE_INNER > height - 2) continue;
    for (let y = 1; y <= TILE_INNER; y += 1) for (let x = 1; x <= TILE_INNER; x += 1) {
      const lng = tile.lng + (x - 0.5) / TILE_INNER, lat = tile.lat + 1 - (y - 0.5) / TILE_INNER;
      if (lng < box.west || lng > box.east || lat < box.south || lat > box.north) continue;
      field[(top + y) * width + left + x] = tile.cells[y * TILE_SIZE + x]!;
    }
  }
  // Each crossed edge of the lattice is named once; a segment joins two of them, always with the hail on its right, so a ring around hail runs clockwise and a hole the other way.
  const next = new Map<number, number[]>(), places = new Map<number, LatLng>();
  const place = (x: number, y: number): LatLng => ({ lng: west + (x - 0.5) / TILE_INNER, lat: north - (y - 0.5) / TILE_INNER });
  const edge = (x: number, y: number, down: boolean) => {
    const id = (y * width + x) * 2 + (down ? 1 : 0);
    if (!places.has(id)) {
      const a = field[y * width + x]!, b = down ? field[(y + 1) * width + x]! : field[y * width + x + 1]!;
      const part = Math.max(0.02, Math.min(0.98, (level - a) / (b - a)));
      places.set(id, place(x + (down ? 0 : part), y + (down ? part : 0)));
    }
    return id;
  };
  const join = (from: number, to: number) => { const list = next.get(from); if (list) list.push(to); else next.set(from, [to]); };
  for (let y = 0; y < height - 1; y += 1) for (let x = 0; x < width - 1; x += 1) {
    const nw = field[y * width + x]! >= level, ne = field[y * width + x + 1]! >= level, sw = field[(y + 1) * width + x]! >= level, se = field[(y + 1) * width + x + 1]! >= level;
    const code = (nw ? 8 : 0) | (ne ? 4 : 0) | (se ? 2 : 0) | (sw ? 1 : 0);
    if (!code || code === 15) continue;
    const top = () => edge(x, y, false), bottom = () => edge(x, y + 1, false), left = () => edge(x, y, true), right = () => edge(x + 1, y, true);
    switch (code) {
      case 1: join(left(), bottom()); break;
      case 2: join(bottom(), right()); break;
      case 3: join(left(), right()); break;
      case 4: join(right(), top()); break;
      case 5: join(left(), top()); join(right(), bottom()); break;
      case 6: join(bottom(), top()); break;
      case 7: join(left(), top()); break;
      case 8: join(top(), left()); break;
      case 9: join(top(), bottom()); break;
      case 10: join(top(), right()); join(bottom(), left()); break;
      case 11: join(top(), right()); break;
      case 12: join(right(), left()); break;
      case 13: join(right(), bottom()); break;
      case 14: join(bottom(), left()); break;
    }
  }
  const outlines: Outline[] = [];
  for (const start of [...next.keys()]) {
    const ring: LatLng[] = [];
    let at: number | undefined = start;
    while (at !== undefined) {
      const following: number[] | undefined = next.get(at);
      if (!following?.length) break;
      ring.push(places.get(at)!);
      at = following.pop();
    }
    if (ring.length < 4) continue;
    const signed = -signedArea(ring);
    if (signed <= 0) continue;
    const square_miles = signed * MILES_PER_DEGREE ** 2 * Math.cos(ring[0]!.lat * Math.PI / 180);
    const bounds = { south: Math.min(...ring.map((p) => p.lat)), north: Math.max(...ring.map((p) => p.lat)), west: Math.min(...ring.map((p) => p.lng)), east: Math.max(...ring.map((p) => p.lng)) };
    let peak = 0;
    for (const tile of tiles) peak = Math.max(peak, hailInBox(tile, bounds, fromIn).peak_in);
    outlines.push({ polygon: simplify(ring, maxPoints), square_miles: Math.round(square_miles * 10) / 10, peak_in: peak });
  }
  return outlines.filter((outline) => outline.polygon.length >= 3).sort((a, b) => b.square_miles - a.square_miles);
}

/** Counter-clockwise rings are positive. */
function signedArea(ring: LatLng[]) {
  let sum = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index]!, b = ring[(index + 1) % ring.length]!;
    sum += a.lng * b.lat - b.lng * a.lat;
  }
  return sum / 2;
}

/** Fewer points for the same shape: the tolerance grows until the ring fits. */
export function simplify(ring: LatLng[], maxPoints: number): LatLng[] {
  const squash = Math.cos(ring[0]!.lat * Math.PI / 180);
  const distance = (p: LatLng, a: LatLng, b: LatLng) => {
    const dx = (b.lng - a.lng) * squash, dy = b.lat - a.lat, px = (p.lng - a.lng) * squash, py = p.lat - a.lat;
    const along = dx || dy ? Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(px - along * dx, py - along * dy);
  };
  const thin = (points: LatLng[], tolerance: number): LatLng[] => {
    const keep = new Uint8Array(points.length), stack: [number, number][] = [[0, points.length - 1]];
    keep[0] = keep[points.length - 1] = 1;
    while (stack.length) {
      const [from, to] = stack.pop()!;
      let far = 0, at = -1;
      for (let index = from + 1; index < to; index += 1) { const d = distance(points[index]!, points[from]!, points[to]!); if (d > far) { far = d; at = index; } }
      if (at > 0 && far > tolerance) { keep[at] = 1; stack.push([from, at], [at, to]); }
    }
    return points.filter((_, index) => keep[index]);
  };
  // A closed ring has no ends: start at one point and split at the one farthest from it.
  const first = ring[0]!;
  let far = 0, split = 0;
  ring.forEach((point, index) => { const d = Math.hypot((point.lng - first.lng) * squash, point.lat - first.lat); if (d > far) { far = d; split = index; } });
  for (let tolerance = 0.0004; ; tolerance *= 1.4) {
    const points = [...thin(ring.slice(0, split + 1), tolerance).slice(0, -1), ...thin([...ring.slice(split), first], tolerance).slice(0, -1)];
    if (points.length <= maxPoints || tolerance > 1) return points.map((point) => ({ lat: Math.round(point.lat * 1e5) / 1e5, lng: Math.round(point.lng * 1e5) / 1e5 }));
  }
}
