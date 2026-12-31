/**
 * Storms as published data (docs/architecture/weather.md, "Published data"): the storms that hit the company or an area,
 * what fell on one house, and which past customers were hit. `stormExports` are the storms' part of the `weather`
 * provider (publication.ts). They only read, and answer from the same place as the map, a door and an alert.
 */
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import type { AccessPolicy, JsonSchema, PublicationContext, SourceRef } from "../platform/publication/contracts.js";
import type { DataExport } from "../platform/publication/providers.js";
import { readDocument } from "../platform/storage.js";
import { rowAccess } from "../crm/records.js";
import { geocodeAddress } from "../projects/location.js";
import { projectSatellitePoint } from "../projects/satellite-media.js";
import { canAccessDepartmentResource } from "../workforce/department-access.js";
import { branchScope } from "../workforce/branch-scope.js";
import { requireWeather, weatherOn } from "./access.js";
import { branchHits, tilesByPlace } from "./alerts.js";
import { customerHouses, hitSinceSold, knockedTerritories, placedDoors, soldJobs } from "./company_places.js";
import { weatherDefaults } from "./defaults.js";
import { tileOf, type Bbox, type LatLng } from "./grid.js";
import { addDays, stormDayOf } from "./ingest.js";
import { hailHistory, stormCoverage, stormOutline, stormsInArea, stormWindow } from "./storms.js";
import { listStormDays, readTileHistory, REPORT_KINDS, type ReportKind } from "./storm_store.js";

type Obj = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const str = { type: "string" } as const, num = { type: "number" } as const, bool = { type: "boolean" } as const, maybe = { type: ["number", "null"] } as const;
const shape = (properties: Record<string, unknown>, required = Object.keys(properties)): JsonSchema => ({ type: "object", properties, required, additionalProperties: false }) as JsonSchema;
const list = (items: unknown): JsonSchema => ({ type: "array", items }) as JsonSchema;

const STORMS_LISTED = 60, CUSTOMERS_LISTED = 200, PLACES_LISTED = 25, COMPANY_TILES = 60;
const access = (scopes: AccessPolicy["scopes"], permissions: string[] = []): AccessPolicy => ({ scopes, permissions, capabilities: ["weather.storms"], authorize: (ctx) => requireWeather(ctx.organizationId, "storms") });
function person(ctx: PublicationContext): PlatformAuthContext {
  if (!ctx.auth) throw forbidden("weather_user_required", "Storms are read as a person.");
  return ctx.auth;
}
const window = { from: { ...str, description: "First storm day, YYYY-MM-DD." }, until: { ...str, description: "Last storm day, YYYY-MM-DD; today without it." } };
/** One day, or a stretch of them. */
const windowOf = (args: Obj, days = 730) => text(args.day) ? { from: text(args.day), until: text(args.day) } : { from: text(args.from) || addDays(stormDayOf(Date.now()), -days), until: text(args.until) || undefined };
const minOf = (args: Obj, fallback: number) => Math.max(weatherDefaults().hail.show_from_in, Number(args.min_in) || fallback);

/** A branch named, or every branch this person sees. */
const namedBranch = (ref: SourceRef, args: Obj) => text(args.branch_id) || text(ref.target.branchId);
function branchesOf(auth: PlatformAuthContext, named: string) {
  const scope = branchScope(auth);
  return (branchId: string) => (!named || branchId === named) && (!scope.restricted_view || scope.visible_branch_ids.includes(branchId));
}

/** The company's own places this person may see. Customers only for someone who may see projects. */
async function companyPlaces(auth: PlatformAuthContext, branchId: string) {
  const mine = branchesOf(auth, branchId), may = rowAccess(auth);
  const [doors, territories, jobs] = await Promise.all([placedDoors(auth.orgId), knockedTerritories(auth.orgId), hasPermission(auth, "view_projects") ? soldJobs(auth.orgId) : []]);
  return {
    doors: doors.filter((door) => mine(door.branch_id) && canAccessDepartmentResource(auth, { organization_id: auth.orgId, department_ids: door.department_ids })),
    territories: territories.filter((territory) => mine(territory.branch_id)),
    jobs: jobs.filter((job) => mine(job.branch_id) && may.project(job.access))
  };
}

/** Every storm that did damage at the company's own places, worked out as an alert works one out. */
async function companyStorms(auth: PlatformAuthContext, branchId: string, args: Obj) {
  const places = await companyPlaces(auth, branchId), { from, until } = stormWindow(windowOf(args)), minIn = minOf(args, weatherDefaults().hail.damage_from_in);
  const wanted = new Map<string, { point: LatLng; count: number }>();
  const want = (point: LatLng, weight = 1) => { const { lat, lng } = tileOf(point), key = `${lat},${lng}`, own = wanted.get(key); if (own) own.count += weight; else wanted.set(key, { point: { lat, lng }, count: weight }); };
  for (const place of [...places.doors, ...places.jobs]) want(place);
  for (const { bbox } of places.territories) for (let lat = Math.floor(bbox.min_lat); lat <= Math.floor(bbox.max_lat); lat += 1) for (let lng = Math.floor(bbox.min_lng); lng <= Math.floor(bbox.max_lng); lng += 1) want({ lat, lng }, 50);
  const tiles = [...wanted.values()].sort((a, b) => b.count - a.count).slice(0, COMPANY_TILES), byDay = new Map<string, Awaited<ReturnType<typeof readTileHistory>>>();
  for (const history of await Promise.all(tiles.map((tile) => readTileHistory(tile.point, from, until, minIn)))) for (const tile of history) { const day = byDay.get(tile.day); if (day) day.push(tile); else byDay.set(tile.day, [tile]); }
  // One row a storm: which branch a place belongs to does not matter here.
  const together = { doors: places.doors.map((door) => ({ ...door, branch_id: "" })), territories: places.territories.map((territory) => ({ ...territory, branch_id: "" })), jobs: places.jobs.map((job) => ({ ...job, branch_id: "" })) };
  const live = new Set((await listStormDays(addDays(until, -1), until)).filter((day) => day.hail_state === "live").map((day) => day.day));
  const storms = [...byDay].flatMap(([day, dayTiles]) => branchHits(day, tilesByPlace(dayTiles), minIn, together).map((hit) => ({
    day, live: live.has(day), peak_in: hit.peak_in, doors_hit: hit.doors_hit, customers_hit: hit.customers_hit, territories: hit.territories, place: hit.place, area: hit.area
  }))).sort((a, b) => b.day.localeCompare(a.day));
  return { storms, nothing: !places.doors.length && !places.territories.length && !places.jobs.length };
}

const around = (point: LatLng, miles: number): Bbox => { const dy = miles / 69, dx = dy / Math.max(0.2, Math.cos(point.lat * Math.PI / 180)); return { south: point.lat - dy, north: point.lat + dy, west: point.lng - dx, east: point.lng + dx }; };
const wider = (box: Bbox, by: number): Bbox => ({ south: box.south - by, north: box.north + by, west: box.west - by, east: box.east + by });

async function projectPlace(ctx: PublicationContext, projectId: string) {
  const document = await readDocument(ctx.organizationId, "projects", projectId).catch(() => null), project = object(document?.data);
  if (!document || !rowAccess(person(ctx)).project(project as never)) throw notFound("project_not_found", "That project is not available to this person.");
  return { address: text(project.address), point: projectSatellitePoint(project as never) };
}

/** The area a question names: a box, a territory, a project or a point. Null when it names none. */
async function areaOf(ctx: PublicationContext, ref: SourceRef, args: Obj): Promise<Bbox | null> {
  const miles = Math.max(1, Math.min(60, Number(args.miles) || 10));
  if (text(args.bbox)) return await (async () => { const { south, west, north, east } = (await import("../canvassing/service.js")).parseBbox(args.bbox); return { south, west, north, east }; })();
  if (text(args.territory_id)) {
    const mine = branchesOf(person(ctx), namedBranch(ref, args)), territory = (await knockedTerritories(ctx.organizationId)).find((row) => row.id === text(args.territory_id) && mine(row.branch_id));
    if (!territory) throw notFound("territory_not_found", "That territory is not available to this person.");
    return { south: territory.bbox.min_lat, north: territory.bbox.max_lat, west: territory.bbox.min_lng, east: territory.bbox.max_lng };
  }
  const projectId = text(args.project_id) || text(ref.target.projectId);
  if (projectId) {
    const { point } = await projectPlace(ctx, projectId);
    if (!point) throw badRequest("place_unknown", "It is not known where that project is.");
    return around(point, miles);
  }
  if (args.lat !== undefined && args.lng !== undefined) return around({ lat: Number(args.lat), lng: Number(args.lng) }, miles);
  return null;
}

async function outlines(box: Bbox, day: string, minIn: number) {
  return (await stormOutline({ box, day, min_in: minIn })).slice(0, 5).map((outline) => ({ polygon: outline.polygon.map((point) => [point.lat, point.lng]), square_miles: Math.round(outline.square_miles * 10) / 10, peak_in: outline.peak_in }));
}

/** More than this is more than a team can knock. */
const KNOCKABLE_SQUARE_MILES = 10;
/**
 * The shape of a storm's hail, and when that is too large to knock, `to_knock`: the largest patch at the lowest size where
 * every patch is small enough. The same storm and size always give the same patch, so a "yes" to it can read it again.
 */
async function shapes(box: Bbox, day: string, minIn: number) {
  const all = await outlines(box, day, minIn);
  if (!all.length || all[0]!.square_miles <= KNOCKABLE_SQUARE_MILES) return { outlines: all };
  const peak = Math.max(...all.map((outline) => outline.peak_in));
  for (let tenths = Math.floor(minIn * 10) + 1; tenths / 10 < peak; tenths += 1) {
    const [largest] = await outlines(box, day, tenths / 10);
    if (!largest) break;
    if (largest.square_miles <= KNOCKABLE_SQUARE_MILES) return { outlines: all, to_knock: { min_in: tenths / 10, ...largest } };
  }
  return { outlines: all };
}

const OUTLINE = { polygon: list(list(num)), square_miles: num, peak_in: num };
const AREA = shape({ south: num, north: num, west: num, east: num });
const STORM = shape({
  day: str, live: bool, peak_in: num, place: str, doors_hit: num, customers_hit: num, territories: list(shape({ id: str, name: str, peak_in: num })),
  area: AREA, square_miles: maybe, hail_reports: num, wind_reports: num, tornado_reports: num, largest_report_in: maybe, strongest_gust_mph: maybe,
  outlines: list(shape(OUTLINE)), to_knock: shape({ min_in: num, ...OUTLINE })
}, ["day", "live", "peak_in"]);

async function readStorms(ctx: PublicationContext, ref: SourceRef) {
  const args = object(ref.args), box = await areaOf(ctx, ref, args), day = text(args.day), coverage = await stormCoverage();
  if (args.outline === true && !day) throw badRequest("storm_day_required", "Name the storm's day to get its outline.");
  if (!box) {
    if (Array.isArray(args.kinds) && args.kinds.some((kind) => kind !== "hail")) throw badRequest("area_required", "Name an area for wind or tornadoes: a territory, a project, bbox, or lat and lng.");
    const { storms, nothing } = await companyStorms(person(ctx), namedBranch(ref, args), args), listed = storms.slice(0, STORMS_LISTED);
    return {
      known_from: coverage.from, total: storms.length, ...(nothing ? { note: "This person has no doors, territories or past customers with a known place. Name an area instead." } : {}),
      storms: await Promise.all(listed.map(async (storm) => args.outline === true ? { ...storm, ...await shapes(wider(storm.area, 0.1), day, minOf(args, weatherDefaults().hail.damage_from_in)) } : storm))
    };
  }
  const minIn = minOf(args, weatherDefaults().hail.show_from_in), kinds = (Array.isArray(args.kinds) ? args.kinds : ["hail"]) as ReportKind[];
  const storms = await stormsInArea({ box, kinds, min_in: minIn, ...windowOf(args) });
  return {
    known_from: coverage.from, total: storms.length, area: box,
    storms: await Promise.all(storms.slice(0, STORMS_LISTED).map(async (storm) => ({
      day: storm.day, live: storm.live, peak_in: storm.peak_in, square_miles: storm.square_miles, hail_reports: storm.reports.hail, wind_reports: storm.reports.wind, tornado_reports: storm.reports.tornado,
      largest_report_in: storm.largest_report_in, strongest_gust_mph: storm.strongest_gust_mph, ...(args.outline === true ? await shapes(box, day, minOf(args, weatherDefaults().hail.damage_from_in)) : {})
    })))
  };
}

type House = { id: string; address: string } & LatLng;
/** The houses a question names, each only if this person may see what it hangs on. */
async function housesOf(ctx: PublicationContext, ref: SourceRef, args: Obj): Promise<House[]> {
  const auth = person(ctx), projectId = text(args.project_id) || text(ref.target.projectId);
  const known = (id: string, address: string, point: LatLng | null): House[] => {
    if (!point) throw badRequest("place_unknown", "It is not known where that is. Give its address.");
    return [{ id, address, lat: point.lat, lng: point.lng }];
  };
  if (projectId) { const { address, point } = await projectPlace(ctx, projectId); return known(projectId, address, point); }
  if (text(args.door_id)) { const { door } = await (await import("../canvassing/service.js")).readDoor(auth, text(args.door_id)); return known(door.id, door.address, door); }
  if (text(args.contact_id)) {
    if (!hasPermission(auth, "view_contacts")) throw forbidden("permission_denied", "This person cannot see contacts.");
    const { contactProjectIds, readContact } = await import("../contacts/records.js"), contact = await readContact(ctx.organizationId, text(args.contact_id));
    if (!rowAccess(auth).contact(contact.branch_ids)) throw notFound("contact_not_found", "That contact is not available to this person.");
    const houses = new Map<string, House>();
    for (const id of (await contactProjectIds(ctx.organizationId, contact.id)).slice(0, 50)) {
      const place = await projectPlace(ctx, id).catch(() => null);
      if (place?.point) houses.set(`${place.point.lat.toFixed(4)},${place.point.lng.toFixed(4)}`, { id, address: place.address, ...place.point });
    }
    return houses.size ? [...houses.values()].slice(0, PLACES_LISTED) : known(contact.id, contact.address, contact.address ? await geocodeAddress(contact.address) : null);
  }
  if (args.lat !== undefined && args.lng !== undefined) return known("place", "", { lat: Number(args.lat), lng: Number(args.lng) });
  if (text(args.address)) return known("address", text(args.address), await geocodeAddress(text(args.address)));
  throw badRequest("place_required", "Name a project, a contact, a door, an address, or lat and lng.");
}

const HOUSE_STORM = shape({ day: str, live: bool, hail_in: num, near_in: num, report: { anyOf: [{ type: "null" }, shape({ size_in: num, miles: num, at: str, reporter: str })] } });

async function readHouseHistory(ctx: PublicationContext, ref: SourceRef) {
  const args = object(ref.args), houses = await housesOf(ctx, ref, args), coverage = await stormCoverage();
  const history = await hailHistory(houses, { ...windowOf(args), min_in: Number(args.min_in) || 0 });
  return { known_from: coverage.from, places: houses.map((house, index) => ({ ...house, largest: history[index]!.worst, storms: history[index]!.storms.slice(0, STORMS_LISTED) })) };
}

async function customersHit(auth: PlatformAuthContext, branchId: string, args: Obj) {
  const mine = branchesOf(auth, branchId), may = rowAccess(auth), minIn = minOf(args, weatherDefaults().hail.damage_from_in);
  const houses = customerHouses((await soldJobs(auth.orgId)).filter((job) => mine(job.branch_id) && may.project(job.access)));
  const history = await hailHistory(houses, { ...windowOf(args), min_in: minIn });
  const hit = houses.flatMap((house, index) => {
    const storms = history[index]!.storms.filter((storm) => storm.hail_in >= minIn && hitSinceSold(house, storm.day));
    if (!storms.length) return [];
    const worst = storms.reduce((most, storm) => storm.hail_in > most.hail_in ? storm : most);
    return [{ project_id: house.id, contact_id: house.contact_id, name: house.name, has_phone: !!house.phone, address: house.address, lat: house.lat, lng: house.lng, hail_in: worst.hail_in, hail_day: worst.day, storms: storms.length, last_job: house.title, sold_at: house.sold_at.slice(0, 10), jobs: house.jobs }];
  }).sort((a, b) => b.hail_in - a.hail_in || a.name.localeCompare(b.name));
  return { known_from: (await stormCoverage()).from, min_in: minIn, total: hit.length, with_phone: hit.filter((row) => row.has_phone).length, past_customers: houses.length, customers: hit.slice(0, CUSTOMERS_LISTED) };
}

/**
 * What is true of storms here for this person, for the assistant's suggested questions (guided-experiences/sources.ts): a
 * question is offered only when it has an answer. Kept ten minutes a person; nothing while storms are off.
 */
const factsKept = new Map<string, { at: number; facts: Promise<Record<string, number>> }>();
export async function stormFacts(auth: PlatformAuthContext): Promise<Record<string, number>> {
  if (!(await weatherOn(auth.orgId, "storms"))) return {};
  const key = `${auth.orgId}/${auth.userId}`, kept = factsKept.get(key);
  if (kept && Date.now() - kept.at < 600_000) return kept.facts;
  const month = `${stormDayOf(Date.now()).slice(0, 7)}-01`;
  const facts = (async () => {
    const [{ storms }, customers] = await Promise.all([companyStorms(auth, "", {}), hasPermission(auth, "view_projects") ? customersHit(auth, "", { min_in: 1.5 }) : null]);
    return { storms: storms.length, doors_this_month: storms.filter((storm) => storm.day >= month).reduce((sum, storm) => sum + storm.doors_hit, 0), customers_hit_hard: customers?.total || 0 };
  })();
  factsKept.delete(key);
  factsKept.set(key, { at: Date.now(), facts });
  facts.catch(() => factsKept.delete(key));
  while (factsKept.size > 500) factsKept.delete(factsKept.keys().next().value!);
  return facts;
}

const area = {
  bbox: { ...str, description: "\"south,west,north,east\" in degrees." }, territory_id: str, project_id: str, lat: num, lng: num, miles: { ...num, description: "How far around a project or a point: 10 without it, 60 at most." }
};
const ESTIMATE = "Sizes are inches, estimated from radar: say \"about 1.4 in\", never that a roof is damaged.";

export const stormExports: Record<string, DataExport> = {
  storms: {
    description: `The storms that hit the company, newest first: each storm's \`day\`, the largest hail on any of its places (\`peak_in\`), and how many doors (\`doors_hit\`), past customers' houses (\`customers_hit\`) and which \`territories\` got at least args.min_in (1 in without it). Or the storms over one area, whatever is there: args.territory_id, args.project_id or a project target (with args.miles around it), args.lat and args.lng, or args.bbox; then with \`square_miles\` of damaging hail and what people reported, and args.kinds may add wind and tornado. args.day is one storm; args.from and args.until a period (two years without them). args.outline with args.day adds \`outlines\`: the shape of the hail of at least args.min_in, largest first, whose \`polygon\` is ready to be a canvassing territory's; when the largest is over ${KNOCKABLE_SQUARE_MILES} square miles, more than a team can knock, \`to_knock\` is the hardest-hit part that is not: use that one for a territory. \`area\` is the box the storm's places lie in, or the box that was asked about. The first ${STORMS_LISTED} are listed, \`total\` counts all; \`known_from\` is how far back storms are known. Whether one house was hit is not here: read weather.house_history. ${ESTIMATE}`,
    schema: shape({ known_from: str, total: num, note: str, area: AREA, storms: list(STORM) }, ["known_from", "total", "storms"]), schemaVersion: "1",
    access: access(["organization", "project"]), units: { peak_in: "inches", largest_report_in: "inches", strongest_gust_mph: "miles per hour" },
    argsSchema: { type: "object", properties: { ...area, day: str, ...window, min_in: num, kinds: { type: "array", items: { type: "string", enum: [...REPORT_KINDS] }, minItems: 1 }, outline: bool, branch_id: str }, additionalProperties: false },
    read: async (ctx, ref) => ({ value: await readStorms(ctx, ref) })
  },
  house_history: {
    description: `Every hail storm at one house, newest first: name it with args.project_id (or a project target), args.contact_id (every house of theirs), args.door_id, args.address, or args.lat and args.lng. Each storm has \`hail_in\` on the house itself, \`near_in\` the largest within a mile and a half, and the largest \`report\` somebody made nearby; \`largest\` is the worst on the house. Two years without args.from; \`known_from\` is how far back storms are known. To show it, use platform_show_widget weather.house_storms with { project_id }, { contact_id }, { address } or { lat, lng, label }. ${ESTIMATE}`,
    schema: shape({ known_from: str, places: list(shape({ id: str, address: str, lat: num, lng: num, largest: { anyOf: [{ type: "null" }, HOUSE_STORM] }, storms: list(HOUSE_STORM) })) }), schemaVersion: "1",
    access: access(["organization", "project"]), units: { hail_in: "inches", near_in: "inches", size_in: "inches", miles: "miles" },
    argsSchema: { type: "object", properties: { project_id: str, contact_id: str, door_id: str, address: str, lat: num, lng: num, ...window, min_in: num }, additionalProperties: false },
    read: async (ctx, ref) => ({ value: await readHouseHistory(ctx, ref) })
  },
  customers_hit: {
    description: `Past customers (a sold job at a known place) whose house got hail of at least args.min_in (1 in without it) since their last job was sold, largest hail first: args.day for one storm, or args.from and args.until (two years without them). Each has \`hail_in\` and \`hail_day\` of the worst, how many \`storms\`, \`has_phone\`, \`last_job\` and when it was \`sold_at\`, and its \`project_id\` and \`contact_id\`. Say \`total\` and \`with_phone\` from here, never by counting; ${CUSTOMERS_LISTED} are listed. ${ESTIMATE}`,
    schema: shape({ known_from: str, min_in: num, total: num, with_phone: num, past_customers: num, customers: list(shape({ project_id: str, contact_id: str, name: str, has_phone: bool, address: str, lat: num, lng: num, hail_in: num, hail_day: str, storms: num, last_job: str, sold_at: str, jobs: num })) }), schemaVersion: "1",
    access: access(["organization"], ["view_projects"]), units: { hail_in: "inches", min_in: "inches" },
    argsSchema: { type: "object", properties: { day: str, ...window, min_in: num, branch_id: str }, additionalProperties: false },
    read: async (ctx, ref) => { const args = object(ref.args); return { value: await customersHit(person(ctx), namedBranch(ref, args), args) }; }
  }
};
