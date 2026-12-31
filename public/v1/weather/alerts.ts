/**
 * Telling companies about a storm (docs/architecture/weather.md, "Alerts"). When a storm day's hail is stored,
 * `tellStorms` works out whose doors, territories or past customers got damaging hail and sends each branch one work
 * event, `weather.storm.hit`. Who is told, how, and from what size is an ordinary organization rule on that event.
 *
 * Only the storm days of the last 48 hours are looked at, so loading history tells nobody. A branch hears about a day
 * once, and once more when a day still going grows by half again.
 */
import { isCapabilityEnabled, listExpandedPlatformOrgIds } from "../platform/capabilities.js";
import { backgroundAuthContext, hasPermission } from "../platform/auth.js";
import { branchScope } from "../workforce/branch-scope.js";
import { companyLocalization } from "../platform/localization/settings.js";
import { listDocuments } from "../platform/storage.js";
import { emitWorkEvent } from "../work/engine.js";
import { pointInPolygon } from "../canvassing/service.js";
import type { Territory } from "../canvassing/store.js";
import { companiesNear, customerHouses, hitSinceSold, placedDoors, knockedTerritories, soldJobs, type PlacedDoor, type SoldJob } from "./company_places.js";
import { weatherDefaults } from "./defaults.js";
import { hailAt, TILE_INNER, TILE_SIZE, tileOf, toInches, type Bbox, type LatLng } from "./grid.js";
import { addDays, dayStart, stormDayOf } from "./ingest.js";
import { distanceMiles } from "./math.js";
import { listStormAlerts, listStormDays, listStormReports, markDayTold, readHailTiles, saveStormAlert, type StormAlert, type StormDay, type StormReport } from "./storm_store.js";

export const STORM_HIT_EVENT = "weather.storm.hit";
const RECENT_MS = 48 * 3_600_000, GROWN = 1.5, TRIES = 3, AT_ONCE = 4, REPORT_MILES = 25;
const COUNTRY: Bbox = { south: 15, north: 72, west: -180, east: -50 };

type Tile = { lat: number; lng: number; max_in: number; cells: Uint8Array };
export type StormTiles = Map<string, Tile>;
const at = (tiles: StormTiles, lat: number, lng: number) => tiles.get(`${lat},${lng}`);
export const tilesByPlace = (tiles: Tile[]): StormTiles => new Map(tiles.map((tile) => [`${tile.lat},${tile.lng}`, tile]));
/** Hail at a point, 0 where no tile has any: the same value a door's own history gives. */
export function hailOn(tiles: StormTiles, point: LatLng) {
  const { lat, lng } = tileOf(point), tile = at(tiles, lat, lng);
  return tile ? hailAt(tile, point) : 0;
}

/** The largest hail inside a territory: every cell whose middle is in it, and its corners when it is smaller than a cell. */
export function hailOnTerritory(tiles: StormTiles, territory: Pick<Territory, "polygon" | "bbox">) {
  const { min_lat, max_lat, min_lng, max_lng } = territory.bbox;
  let most = 0, touched = false;
  for (let lat = Math.floor(min_lat); lat <= Math.floor(max_lat); lat += 1) for (let lng = Math.floor(min_lng); lng <= Math.floor(max_lng); lng += 1) {
    const tile = at(tiles, lat, lng);
    if (!tile) continue;
    touched = true;
    const clamp = (value: number) => Math.max(0, Math.min(TILE_INNER - 1, value));
    for (let y = clamp(Math.floor((lat + 1 - max_lat) * TILE_INNER)); y <= clamp(Math.floor((lat + 1 - min_lat) * TILE_INNER)); y += 1) {
      for (let x = clamp(Math.floor((min_lng - lng) * TILE_INNER)); x <= clamp(Math.floor((max_lng - lng) * TILE_INNER)); x += 1) {
        const inches = toInches(tile.cells[(y + 1) * TILE_SIZE + x + 1]!);
        if (inches > most && pointInPolygon({ lat: lat + 1 - (y + 0.5) / TILE_INNER, lng: lng + (x + 0.5) / TILE_INNER }, territory.polygon)) most = inches;
      }
    }
  }
  if (touched) for (const [lat, lng] of territory.polygon) most = Math.max(most, hailOn(tiles, { lat, lng }));
  return most;
}

/** "Fort Worth, TX" out of "4402 Lisbon St, Fort Worth, TX 76107, USA"; empty when the address is written another way. */
export function townOf(address: string) {
  const match = address.match(/(?:^|,)\s*([^,\d][^,]*),\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:,\s*(?:USA|US|United States))?\s*$/);
  return match ? `${match[1]!.trim()}, ${match[2]}` : "";
}
const mostCommon = (values: string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || "";
};
function reportedTown(reports: StormReport[], point: LatLng) {
  let best = "", least = REPORT_MILES;
  for (const report of reports) {
    if (!report.place) continue;
    const miles = distanceMiles({ lat: point.lat, lon: point.lng }, { lat: report.lat, lon: report.lng });
    if (miles < least) { least = miles; best = report.place; }
  }
  return best;
}

const boxOf = ({ lat, lng }: LatLng): Bbox => ({ south: lat, north: lat, west: lng, east: lng });
export type BranchHit = { branch_id: string; peak_in: number; doors_hit: number; customers_hit: number; territories: { id: string; name: string; peak_in: number }[]; place: string; area: Bbox };
/** What the storm of `day` did to each branch of a company: only branches with damaging hail on something of theirs. */
export function branchHits(day: string, tiles: StormTiles, fromIn: number, places: { doors: PlacedDoor[]; territories: Territory[]; jobs: SoldJob[] }, reports: StormReport[] = []): BranchHit[] {
  const branches = new Map<string, BranchHit & { towns: string[]; worst: LatLng }>();
  const hit = (branch_id: string, inches: number, point: LatLng) => {
    let branch = branches.get(branch_id);
    if (!branch) branches.set(branch_id, branch = { branch_id, peak_in: 0, doors_hit: 0, customers_hit: 0, territories: [], place: "", area: boxOf(point), towns: [], worst: point });
    const { south, north, west, east } = branch.area;
    branch.area = { south: Math.min(south, point.lat), north: Math.max(north, point.lat), west: Math.min(west, point.lng), east: Math.max(east, point.lng) };
    if (inches > branch.peak_in) { branch.peak_in = inches; branch.worst = point; }
    return branch;
  };
  for (const door of places.doors) {
    const inches = hailOn(tiles, door);
    if (inches >= fromIn) { const branch = hit(door.branch_id, inches, door); branch.doors_hit += 1; branch.towns.push(townOf(door.address)); }
  }
  // Branches first: a customer two branches worked for is each branch's own.
  const jobs = new Map<string, SoldJob[]>();
  for (const job of places.jobs) if (hailOn(tiles, job) >= fromIn) { const own = jobs.get(job.branch_id); if (own) own.push(job); else jobs.set(job.branch_id, [job]); }
  for (const [branch_id, own] of jobs) for (const house of customerHouses(own)) {
    if (!hitSinceSold(house, day)) continue;
    const branch = hit(branch_id, hailOn(tiles, house), house);
    branch.customers_hit += 1;
    branch.towns.push(townOf(house.address));
  }
  for (const territory of places.territories) {
    const inches = hailOnTerritory(tiles, territory);
    if (inches < fromIn) continue;
    const { min_lat, max_lat, min_lng, max_lng } = territory.bbox;
    hit(territory.branch_id, 0, { lat: min_lat, lng: min_lng });
    hit(territory.branch_id, 0, { lat: max_lat, lng: max_lng });
    hit(territory.branch_id, inches, { lat: (min_lat + max_lat) / 2, lng: (min_lng + max_lng) / 2 }).territories.push({ id: territory.id, name: territory.name, peak_in: inches });
  }
  return [...branches.values()].map(({ towns, worst, ...branch }) => ({ ...branch, territories: branch.territories.sort((a, b) => b.peak_in - a.peak_in), place: mostCommon(towns) || reportedTown(reports, worst) }));
}

/** Which telling this is: the first, one more for a storm still growing, or none. */
export function telling(before: Pick<StormAlert, "peak_in" | "times"> | undefined, peakIn: number, live: boolean): 0 | 1 | 2 {
  if (!before) return 1;
  return live && before.times < 2 && peakIn >= before.peak_in * GROWN ? 2 : 0;
}

const count = (value: number, one: string, many: string) => value ? `${value.toLocaleString("en-US")} ${value === 1 ? one : many}` : "";
/** The words a notice is made of. Hail on a house is an estimate, and is said as one. */
export function stormWords(branch: BranchHit, grew: boolean, metric: boolean) {
  const size = metric ? `${(branch.peak_in * 2.54).toFixed(1)} cm` : `${branch.peak_in.toFixed(1)} in`, [first, ...more] = branch.territories;
  const hits = [
    count(branch.doors_hit, "door", "doors"), count(branch.customers_hit, "past customer", "past customers"),
    first ? more.length ? `${first.name || "a territory"} and ${count(more.length, "more territory", "more territories")}` : first.name || "a territory" : ""
  ].filter(Boolean).join(", ");
  return {
    size: `about ${size}`,
    headline: `${branch.place ? `${branch.place}: hail` : "Hail"} ${grew ? "now " : ""}about ${size}`,
    summary: `${hits[0]!.toUpperCase()}${hits.slice(1)}`
  };
}

/** Who may manage canvassing, whatever their role is called: for a branch, the people whose branches include it. */
async function canvassingManagers(orgId: string) {
  const managers: { id: string; sees: (branchId: string) => boolean }[] = [];
  for (const { id, data } of await listDocuments(orgId, "users") as { id: string; data: Record<string, unknown> }[]) {
    if (data?.disabled === true || data?.deleted === true) continue;
    const auth = await backgroundAuthContext(orgId, id).catch(() => null);
    if (!auth || !hasPermission(auth, "manage_canvassing")) continue;
    const scope = branchScope(auth);
    managers.push({ id, sees: (branchId) => !scope.restricted_view || scope.visible_branch_ids.includes(branchId) });
  }
  return managers;
}

type Storm = { day: StormDay; tiles: StormTiles; fromIn: number; before: Map<string, StormAlert>; reports: StormReport[]; near: Awaited<ReturnType<typeof companiesNear>> };
async function tellCompany(orgId: string, { day: storm, tiles, fromIn, before, reports, near }: Storm, now: number) {
  const [doors, territories, jobs] = await Promise.all([near.doors.has(orgId) ? placedDoors(orgId, [...tiles.values()]) : [], near.territories.has(orgId) ? knockedTerritories(orgId) : [], soldJobs(orgId)]);
  const live = storm.hail_state === "live";
  let told = 0, managers: Awaited<ReturnType<typeof canvassingManagers>> | undefined;
  for (const branch of branchHits(storm.day, tiles, fromIn, { doors, territories, jobs }, reports)) {
    const last = before.get(`${orgId}/${branch.branch_id}`), time = telling(last, branch.peak_in, live);
    if (!time) continue;
    managers ??= await canvassingManagers(orgId);
    const { context } = await companyLocalization(orgId, branch.branch_id);
    await emitWorkEvent({
      organization_id: orgId, branch_id: branch.branch_id, type: STORM_HIT_EVENT, idempotency_key: `${STORM_HIT_EVENT}:${branch.branch_id}:${storm.day}:${time}`,
      payload: {
        day: storm.day, live, peak_in: branch.peak_in, doors_hit: branch.doors_hit, customers_hit: branch.customers_hit,
        territories: branch.territories.map(({ id, name }) => ({ id, name })), place: branch.place, branch_id: branch.branch_id,
        manager_ids: managers.filter((person) => person.sees(branch.branch_id)).map((person) => person.id),
        times_told: time, before_in: last?.peak_in ?? null, ...stormWords(branch, time > 1, context.measurement_system === "metric")
      }
    });
    await saveStormAlert(storm.day, { organization_id: orgId, branch_id: branch.branch_id, peak_in: branch.peak_in, times: time }, new Date(now).toISOString());
    told += 1;
  }
  return told;
}

async function each<T>(items: T[], run: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => { while (next < items.length) await run(items[next++]!); }));
}

/** How often a day that could not be told to everyone was tried: after `TRIES` it waits for the storm's next picture. */
const tries = new Map<string, number>();
type Log = (message: string, detail?: unknown) => void;

/** Tells every company a new picture of a recent storm matters to. Nothing to do is one small read. */
export async function tellStorms({ now = Date.now(), log = () => undefined }: { now?: number; log?: Log } = {}) {
  const today = stormDayOf(now), days = await listStormDays(addDays(today, -2), today);
  const fromIn = weatherDefaults().hail.damage_from_in, result = { days: 0, companies: 0, told: 0 };
  for (const storm of days) {
    if ((storm.hail_state !== "live" && storm.hail_state !== "final") || now - dayStart(storm.day) >= RECENT_MS || storm.told_version >= storm.version) continue;
    let failed = 0;
    if (storm.max_in >= fromIn) {
      const tiles = tilesByPlace(await readHailTiles(COUNTRY, storm.day, storm.day, fromIn));
      const [orgIds, near, alerts, reports] = await Promise.all([listExpandedPlatformOrgIds(), companiesNear([...tiles.values()]), listStormAlerts(storm.day), listStormReports(COUNTRY, storm.day, storm.day, ["hail"], 20_000)]);
      const before = new Map(alerts.map((alert) => [`${alert.organization_id}/${alert.branch_id}`, alert]));
      await each(orgIds, async (orgId) => {
        try {
          if (!(await isCapabilityEnabled(orgId, "weather.storms"))) return;
          result.companies += 1;
          // Read the total after the wait: other companies are told meanwhile.
          const told = await tellCompany(orgId, { day: storm, tiles, fromIn, before, reports, near }, now);
          result.told += told;
        } catch (error) {
          failed += 1;
          log("A company could not be told about a storm", { organization_id: orgId, day: storm.day, error: error instanceof Error ? error.message : String(error) });
        }
      });
    }
    const key = `${storm.day}:${storm.version}`, tried = (tries.get(key) || 0) + 1;
    if (failed && tried < TRIES) { tries.set(key, tried); continue; }
    tries.delete(key);
    await markDayTold(storm.day, storm.version);
    result.days += 1;
  }
  return result;
}
