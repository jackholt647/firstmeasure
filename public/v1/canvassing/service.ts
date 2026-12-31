/**
 * Canvassing (docs/architecture/canvassing.md): doors, knocks, outcomes and territories.
 *
 * Every writer here is called with a verified session (`PlatformAuthContext`); nothing takes an actor, organization
 * or role from a request body. The server owns a door's outcome, knock count, project and revision.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { readBranchModule, readDocument, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { libraryData } from "../config-library/library.js";
import { env } from "../src/config/env.js";
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { listSharedDocuments } from "../src/database/shared_documents.js";
import { requireWeather } from "../weather/access.js";
import { canAccessDepartmentResource, matchesDepartmentFilter, relevantDepartmentContext } from "../workforce/department-access.js";
import {
  CANVASSING_OUTCOMES_ID, CANVASSING_OUTCOMES_KIND, canvassingOutcomeListSchema, canvassingOutcomesSchema, sortOutcomes, type CanvassingOutcome
} from "./outcomes.js";
import {
  canvassingStore, doorsAtPlace, importRecorded, insertDoor, insertKnock, insertTerritory, knockByIdempotencyKey,
  knocksForDoor, listTerritoryRows, pendingListEntriesForDoor, queryDoorRows, readDoorRow, readTerritoryRow, recordImport, setDoorListEntryState,
  updateDoor, updateTerritory, type Door, type DoorListEntry, type DoorQuery, type Knock, type Territory
} from "./store.js";

export const CANVASSING_APP = ["portal.canvassing"];
export const CANVASSING_MODULE_ID = "canvassing";
export const DEFAULT_BRANCH_ID = "default";
export const DOOR_LIMIT = 2000;

export function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

export function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

export function nowIso() {
  return new Date().toISOString();
}

export function generatedId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(5).toString("hex")}`;
}

export function derivedId(prefix: string, ...parts: string[]) {
  return `${prefix}_${createHash("sha256").update(parts.join(":")).digest("hex").slice(0, 24)}`;
}

export function branchOf(value: unknown) {
  return cleanText(value) || DEFAULT_BRANCH_ID;
}

// --- Settings and outcomes ----------------------------------------------------------------------------------------

/** The platform's outcomes: the library entry. */
export function libraryOutcomes(): CanvassingOutcome[] {
  const parsed = canvassingOutcomesSchema.safeParse(libraryData(CANVASSING_OUTCOMES_KIND, CANVASSING_OUTCOMES_ID));
  return parsed.success ? sortOutcomes(parsed.data.outcomes) : [];
}

async function readModule(orgId: string, branchId: string) {
  try {
    return asObject((await readBranchModule(orgId, branchId, CANVASSING_MODULE_ID)).data);
  } catch {
    return {};
  }
}

export type CanvassingConfig = { enabled: boolean; outcomes: CanvassingOutcome[]; own_outcomes: boolean; appointment_type_ids: string[] | null };

/** The appointment types (appointment preset ids) a rep may book at a door, as saved; not a list: never saved (GP-661). */
function appointmentTypeIds(value: unknown) {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.map((id) => cleanText(id)).filter((id) => /^[A-Za-z0-9_.:-]{1,120}$/.test(id)))].slice(0, 50);
}

/** The branch's outcomes. Reading never writes. Canvassing is on wherever the organization's app flag is (`enabled`
 * is always true: the old per-branch switch is no longer read, GP-656). `appointment_type_ids` is the saved list, or
 * null while the branch has none (`doorAppointmentTypes` resolves the default). */
export async function readCanvassingConfig(orgId: string, branchId: string): Promise<CanvassingConfig> {
  const data = await readModule(orgId, branchId);
  const own = canvassingOutcomeListSchema.safeParse(data.outcomes);
  return {
    enabled: true,
    outcomes: own.success ? sortOutcomes(own.data) : libraryOutcomes(),
    own_outcomes: own.success,
    appointment_type_ids: appointmentTypeIds(data.appointment_type_ids)
  };
}

/**
 * The appointment types a rep may book at a door (GP-661): the ones picked, as picked (every type picked: every type).
 * A branch that never picked gets its sales appointment types (the same test as the salesperson setup), or every type
 * when it has no sales type, so a door is never left with nothing to book. `default` says the list is not saved.
 */
export async function doorAppointmentTypes(orgId: string, branchId: string, config: CanvassingConfig) {
  if (config.appointment_type_ids) return { ids: config.appointment_type_ids, default: false };
  let presets: { id: string; status?: string; configuration?: { event_type_id?: string } }[] = [];
  try {
    const stored = asObject(asObject((await readBranchModule(orgId, branchId, "scheduling")).data).appointment_catalog);
    if (Array.isArray(stored.presets)) presets = stored.presets as typeof presets;
  } catch { /* no catalog saved: the default one */ }
  if (!presets.length) presets = (await import("../appointments/defaults.js")).defaultAppointmentCatalog().presets;
  const live = presets.filter((preset) => cleanText(preset?.id) && preset.status !== "archived");
  const { isSalesPreset } = await import("../appointments/sales-team.js");
  const sales = live.filter((preset) => isSalesPreset(preset));
  return { ids: (sales.length ? sales : live).map((preset) => cleanText(preset.id)), default: true };
}

/** The settings the browser reads: the types bookable at a door resolved, with whether they are the default. */
export async function canvassingSettings(orgId: string, branchId: string, config: CanvassingConfig) {
  const types = await doorAppointmentTypes(orgId, branchId, config);
  return { enabled: config.enabled, appointment_type_ids: types.ids, appointment_types_default: types.default };
}

/** Saves, when given, the branch's own outcomes (`outcomes: null` goes back to the platform's list). */
export async function saveCanvassingConfig(orgId: string, branchId: string, input: JsonObject) {
  const current = await readModule(orgId, branchId);
  const next: JsonObject = { ...current, schema_version: 2 };
  // The old pin settings (statuses, labels) are not outcomes; they are dropped on the first save.
  // The old per-branch switch (`enabled`) is dropped too: the organization's app flag turns canvassing on and off.
  for (const key of ["statuses", "labels", "default_status_id", "lead_stage_id", "canvasser_role_id", "enabled"]) delete next[key];
  if (input.appointment_type_ids !== undefined) {
    // null goes back to the default (the sales types); a list is kept as given and must name at least one type.
    if (input.appointment_type_ids === null) delete next.appointment_type_ids;
    else {
      const ids = appointmentTypeIds(input.appointment_type_ids);
      if (!ids) throw badRequest("invalid_appointment_types", "appointment_type_ids is a list of appointment type ids.");
      if (!ids.length) throw badRequest("appointment_types_required", "Pick at least one appointment type a rep can book at a door.");
      next.appointment_type_ids = ids;
    }
  }
  if (input.outcomes === null) delete next.outcomes;
  else if (input.outcomes !== undefined) {
    const parsed = canvassingOutcomeListSchema.safeParse(input.outcomes);
    if (!parsed.success) throw badRequest("invalid_outcomes", parsed.error.issues.map((issue) => `${issue.path.join(".") || "outcomes"}: ${issue.message}`).join(" "));
    const used = new Set(parsed.data.map((outcome) => outcome.id));
    for (const outcome of (await readCanvassingConfig(orgId, branchId)).outcomes) {
      if (!used.has(outcome.id) && await outcomeInUse(orgId, branchId, outcome.id)) {
        throw badRequest("outcome_in_use", `Knocks already have the outcome ${outcome.id}: retire it instead of removing it.`);
      }
    }
    next.outcomes = sortOutcomes(parsed.data);
  }
  await saveBranchModule(orgId, branchId, CANVASSING_MODULE_ID, { data: next, metadata: { kind: "branch_canvassing_settings", source: "canvassing_api" } }, { replace: true });
  return readCanvassingConfig(orgId, branchId);
}

async function outcomeInUse(orgId: string, branchId: string, outcomeId: string) {
  return !!(await canvassingStore().prepare("SELECT 1 AS found FROM canvassing_knocks WHERE organization_id=? AND branch_id=? AND outcome_id=? LIMIT 1")
    .get(orgId, branchId, outcomeId));
}

export async function requireCanvassingAppFlag(orgId: string) {
  if (!(await isAppFlagEnabled(orgId, "canvassing", "app"))) throw forbidden("app_flag_disabled", "Canvassing is not enabled for this organization.");
}

/** The organization switch and the old pins read once. Answers the branch's config. */
export async function requireCanvassing(orgId: string, branchId: string) {
  await requireCanvassingAppFlag(orgId);
  const config = await readCanvassingConfig(orgId, branchId);
  await importLegacyPins(orgId, branchId, config);
  return config;
}

export function canManageCanvassing(ctx: PlatformAuthContext) {
  return hasPermission(ctx, "manage_canvassing");
}

export function canConfigureCanvassing(ctx: PlatformAuthContext) {
  return hasPermission(ctx, "manage_company_settings");
}

export function outcomeById(config: CanvassingConfig, id: string) {
  return config.outcomes.find((outcome) => outcome.id === id) || null;
}

// --- Doors --------------------------------------------------------------------------------------------------------

/** One door per address: the lowercased address without punctuation, or the point to about a metre. */
export function addressKey(address: string, lat: number, lng: number) {
  const key = cleanText(address).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  return key || `@${lat.toFixed(5)},${lng.toFixed(5)}`;
}

export function coordinate(value: unknown, name: string, limit: number) {
  const number = Number(value);
  if (!Number.isFinite(number) || Math.abs(number) > limit) throw badRequest("invalid_coordinates", `${name} must be a number between -${limit} and ${limit}.`);
  return number;
}

/** Metres between two points (haversine). */
export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180, earth = 6371008.8;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Whether a point is inside a polygon of [lat, lng] corners (ray casting). */
export function pointInPolygon(point: { lat: number; lng: number }, polygon: Array<[number, number]>) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lngI] = polygon[i]!, [latJ, lngJ] = polygon[j]!;
    if ((lngI > point.lng) !== (lngJ > point.lng) && point.lat < ((latJ - latI) * (point.lng - lngI)) / (lngJ - lngI) + latI) inside = !inside;
  }
  return inside;
}

export function territoryForPoint(territories: Territory[], point: { lat: number; lng: number }) {
  return territories.find((t) => t.kind === "turf" && point.lat >= t.bbox.min_lat && point.lat <= t.bbox.max_lat
    && point.lng >= t.bbox.min_lng && point.lng <= t.bbox.max_lng && pointInPolygon(point, t.polygon)) || null;
}

/** What a page is sent about a door. */
export function publicDoor(door: Door, config?: CanvassingConfig) {
  const outcome = config && door.outcome_id ? outcomeById(config, door.outcome_id) : null;
  const { organization_id: _org, address_key: _key, ...rest } = door;
  return { ...rest, outcome_label: outcome?.label || "", outcome_color: outcome?.color || "" };
}

export function doorVisible(ctx: PlatformAuthContext, door: Door, departmentId = "") {
  const resource = { organization_id: door.organization_id, department_ids: door.department_ids };
  return matchesDepartmentFilter(ctx, resource, departmentId) && canAccessDepartmentResource(ctx, resource);
}

export function parseBbox(value: unknown) {
  const parts = cleanText(value).split(",").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) throw badRequest("invalid_bbox", "bbox is south,west,north,east.");
  const [south, west, north, east] = parts as [number, number, number, number];
  if (south > north || Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) throw badRequest("invalid_bbox", "bbox is south,west,north,east.");
  return { south, west, north, east };
}

export async function listDoors(ctx: PlatformAuthContext, branchId: string, query: Omit<DoorQuery, "branchId" | "limit"> & { limit?: number; departmentId?: string; storm?: string; minHailIn?: number }) {
  const config = await requireCanvassing(ctx.orgId, branchId);
  if (!query.bbox && !query.territoryId && !query.ids?.length) throw badRequest("area_required", "Ask for doors in an area (bbox), a territory or by ids.");
  if (query.includeArchived && !canManageCanvassing(ctx)) query = { ...query, includeArchived: false };
  const limit = Math.max(1, Math.min(DOOR_LIMIT, Number(query.limit) || DOOR_LIMIT));
  const { doors, truncated } = await queryDoorRows(ctx.orgId, { ...query, branchId, limit });
  const seen = doors.filter((door) => doorVisible(ctx, door, query.departmentId)).map((door) => publicDoor(door, config));
  return { doors: query.storm ? await doorsHitBy(ctx.orgId, seen, query.storm, query.minHailIn) : seen, truncated, outcomes: config.outcomes };
}

/**
 * The doors a storm hit, largest hail first, each with `hail_in` and `hail_day` (docs/architecture/weather.md): one day's
 * storm, or `all`, the largest at each door in the last two years. Homes that asked not to be knocked are left out.
 */
async function doorsHitBy<T extends { id: string; lat: number; lng: number; do_not_knock?: boolean }>(orgId: string, doors: T[], storm: string, minIn = 0) {
  await requireWeather(orgId, "storms");
  if (storm !== "all" && !/^\d{4}-\d{2}-\d{2}$/.test(storm)) throw badRequest("invalid_storm", "storm is a day written YYYY-MM-DD, or all.");
  const { hailHistory } = await import("../weather/storms.js");
  const hail = await hailHistory(doors.filter((door) => !door.do_not_knock), { min_in: minIn, ...(storm === "all" ? {} : { from: storm, until: storm }) });
  const worst = new Map(hail.map((place) => [place.id, place.worst]));
  return doors.flatMap((door) => { const hit = worst.get(door.id); return hit ? [{ ...door, hail_in: hit.hail_in, hail_day: hit.day }] : []; }).sort((a, b) => b.hail_in - a.hail_in);
}

async function visibleDoor(ctx: PlatformAuthContext, doorId: string, branchId?: string) {
  const door = await readDoorRow(canvassingStore(), ctx.orgId, cleanText(doorId));
  if (!door || (branchId && door.branch_id !== branchId)) throw notFound("door_not_found", "The requested door was not found.");
  if (!doorVisible(ctx, door)) throw forbidden("canvassing_department_denied", "This door is outside your department view.");
  return door;
}

export async function readDoor(ctx: PlatformAuthContext, doorId: string) {
  const door = await visibleDoor(ctx, doorId);
  const config = await requireCanvassing(ctx.orgId, door.branch_id);
  const knocks = await knocksForDoor(ctx.orgId, door.id);
  return { door: publicDoor(door, config), knocks: knocks.map(publicKnock), appointment: await doorAppointment(ctx.orgId, door, knocks) };
}

/**
 * The door's appointment, for the sheet's shortcut to it (GP-683): the event the newest knock that names one booked,
 * as it stands on the door's project now (it may have been moved or canceled since). Null when no knock names an
 * event or the event is no longer on the project.
 */
async function doorAppointment(orgId: string, door: Door, knocks: Knock[]) {
  const eventId = knocks.find((knock) => knock.event_id)?.event_id || "";
  if (!eventId || !door.project_id) return null;
  const project = await readDocument(orgId, "projects", door.project_id).catch(() => null);
  const events = Array.isArray(project?.data?.events) ? project.data.events as JsonObject[] : [];
  const event = asObject(events.find((entry) => cleanText(asObject(entry).id) === eventId));
  if (!event.id) return null;
  const start = cleanText(event.start_at || event.start);
  return {
    event_id: eventId, project_id: door.project_id, start_at: start, end_at: cleanText(event.end_at || event.end) || start,
    all_day: event.all_day === true, status: cleanText(event.status).toLowerCase(), title: cleanText(event.title)
  };
}

export function publicKnock(knock: Knock) {
  const { organization_id: _org, idempotency_key: _key, ...rest } = knock;
  return rest;
}

export type KnockInput = {
  door_id?: string;
  door?: { lat?: unknown; lng?: unknown; address?: unknown; place_id?: unknown };
  outcome_id?: string;
  note?: string;
  contact?: { name?: unknown; phone?: unknown; email?: unknown };
  device?: { lat?: unknown; lng?: unknown; accuracy_m?: unknown };
  at?: string;
  event_id?: string;
  idempotency_key?: string;
  /** The door-knocking list the rep is working (the door is ticked off on every open list it waits on either way). */
  list_id?: string;
};

function knockTime(value: unknown, now: string) {
  const at = cleanText(value);
  if (!at) return now;
  const time = Date.parse(at);
  // A knock made offline arrives later; one dated in the future is the device's clock, so it is now.
  if (!Number.isFinite(time)) throw badRequest("invalid_knock_time", "at must be a date and time.");
  return time > Date.now() + 5 * 60_000 ? now : new Date(time).toISOString();
}

function addDays(at: string, days: number) {
  return new Date(Date.parse(at) + days * 86_400_000).toISOString();
}

async function contactForKnock(orgId: string, branchId: string, input: KnockInput["contact"]) {
  const contact = asObject(input);
  const name = cleanText(contact.name), phone = cleanText(contact.phone), email = cleanText(contact.email).toLowerCase();
  if (!name && !phone && !email) return "";
  const records = await import("../contacts/records.js");
  const fields: JsonObject = { ...(name ? { name } : {}), ...(phone ? { phone } : {}), ...(email ? { email } : {}) };
  if (phone || email) {
    const match = (await records.findExactMatches(orgId, fields))[0];
    if (match) return cleanText(match.id);
  }
  return cleanText((await records.createContact(orgId, { ...fields, branch_ids: [branchId], source: "canvassing" })).id);
}

/** The id prefix of a door made on a device without a connection (contracts/canvassing.js). Never stored. */
export const LOCAL_DOOR_PREFIX = "door_local_";

/**
 * The schedule event an appointment knock names: an outcome with `appointment: true` is set by booking an appointment
 * (the booking dialog, appointment.js), so its knock must name an event of this organization on the door's project.
 * Any other outcome keeps whatever event id it was sent (none, usually).
 */
async function appointmentEventFor(orgId: string, outcome: CanvassingOutcome, door: Door, eventId: string) {
  if (!outcome.appointment) return eventId;
  if (!eventId) throw badRequest("appointment_event_required", `${outcome.label} is set by booking an appointment: send the booked event's id.`);
  const project = door.project_id ? await readDocument(orgId, "projects", door.project_id).catch(() => null) : null;
  const events = Array.isArray(project?.data?.events) ? project.data.events as JsonObject[] : [];
  if (!events.some((event) => cleanText(asObject(event).id) === eventId)) {
    throw badRequest("appointment_event_mismatch", "That appointment is not on this door's project. Book it from the door.");
  }
  return eventId;
}

/**
 * How close an existing door with the same place or address must be to a tap to be that door. A reverse-geocoded
 * address is often the neighbour's (several houses can share one), so a match further away is a different house: it
 * gets its own door where it was tapped, and no door ever moves to where the address is thought to be (GP-640).
 */
export const SAME_DOOR_METRES = 12;

/** The nearest of the branch's doors with this place or address, if it is within SAME_DOOR_METRES of the point. */
async function sameDoor(db: Parameters<typeof doorsAtPlace>[0], orgId: string, branchId: string, placeId: string, keyed: string, point: { lat: number; lng: number }) {
  let best: Door | null = null, bestDistance = Infinity;
  for (const door of await doorsAtPlace(db, orgId, branchId, placeId, keyed)) {
    const distance = distanceMetres(door, point);
    if (distance <= SAME_DOOR_METRES && distance < bestDistance) { best = door; bestDistance = distance; }
  }
  return best;
}

/**
 * The door at a place (`{ lat, lng, address, place_id }`): the branch's door at that spot (same place or address and
 * within SAME_DOOR_METRES), else a new one at the point given that is not saved yet (`revision: 0`; `saveNewDoor` saves it).
 */
async function doorAtPlace(ctx: PlatformAuthContext, db: ReturnType<typeof canvassingStore>, branchId: string, input: unknown): Promise<Door> {
  const orgId = ctx.orgId;
  const place = asObject(input);
  const lat = coordinate(place.lat, "door.lat", 90), lng = coordinate(place.lng, "door.lng", 180);
  const address = cleanText(place.address).slice(0, 300), placeId = cleanText(place.place_id).slice(0, 200);
  const keyed = addressKey(address, lat, lng);
  const found = await sameDoor(db, orgId, branchId, placeId, keyed, { lat, lng });
  if (found && !doorVisible(ctx, found)) throw forbidden("canvassing_department_denied", "This door is outside your department view.");
  if (found) return found;
  const territory = territoryForPoint(await listTerritoryRows(orgId, branchId), { lat, lng });
  const now = nowIso();
  return {
    id: generatedId("door"), organization_id: orgId, branch_id: branchId, lat, lng, address, address_key: keyed, place_id: placeId,
    territory_id: territory?.id || "", outcome_id: "", outcome_at: "", knock_count: 0, last_knock_user_id: "", revisit_after: "", do_not_knock: false,
    contact_ids: [], project_id: "", department_ids: relevantDepartmentContext(ctx).member_department_ids || [], notes: "", created_by: ctx.userId,
    created_at: now, updated_at: now, archived_at: "", revision: 0
  };
}

/** Saves a door `doorAtPlace` made, inside a transaction. Two reps making the same door at once: the second finds the first's. */
async function saveNewDoor(tx: Parameters<typeof insertDoor>[0], door: Door): Promise<Door> {
  const current = await sameDoor(tx, door.organization_id, door.branch_id, door.place_id, door.address_key, door);
  if (current) return current;
  const saved = { ...door, revision: 1 };
  await insertDoor(tx, saved);
  return saved;
}

/**
 * Finds or makes the door at a place without a knock: a door tapped on the map is saved before an appointment is booked
 * there (the booking needs the door's lead, `promoteDoor`), and the knock follows once the appointment is booked.
 * Answers `created: false` when the branch already had a door there.
 */
export async function ensureDoor(ctx: PlatformAuthContext, branchId: string, input: JsonObject) {
  const config = await requireCanvassing(ctx.orgId, branchId);
  const db = canvassingStore();
  const found = await doorAtPlace(ctx, db, branchId, input.door);
  if (found.revision) return { door: publicDoor(found, config), created: false };
  const saved = await db.transaction(async (tx) => saveNewDoor(tx, found), ctx.orgId);
  const created = saved.id === found.id;
  if (created) noteCanvassingChanged(ctx.orgId, branchId, { doors: [saved.id] });
  return { door: publicDoor(saved, config), created };
}

/**
 * Records a knock at a door, finding or making the door. A knock sent again with the same idempotency key (an
 * offline replay) answers the first one with `duplicate: true` and changes nothing.
 */
export async function recordKnock(ctx: PlatformAuthContext, branchId: string, input: KnockInput) {
  const orgId = ctx.orgId;
  const config = await requireCanvassing(orgId, branchId);
  const key = cleanText(input.idempotency_key);
  if (!key || key.length > 120) throw badRequest("idempotency_key_required", "A knock needs an idempotency_key made on the device (at most 120 characters).");
  const db = canvassingStore();
  const existing = await knockByIdempotencyKey(db, orgId, key);
  if (existing) return { ...(await readDoor(ctx, existing.door_id)), knock: publicKnock(existing), duplicate: true };

  const outcome = outcomeById(config, cleanText(input.outcome_id));
  if (!outcome || outcome.retired) throw badRequest("invalid_outcome", `Unknown canvassing outcome '${cleanText(input.outcome_id)}'.`);
  const now = nowIso(), at = knockTime(input.at, now);
  const deviceInput = asObject(input.device);
  const device = deviceInput.lat !== undefined && deviceInput.lng !== undefined
    ? { lat: coordinate(deviceInput.lat, "device.lat", 90), lng: coordinate(deviceInput.lng, "device.lng", 180), accuracy_m: Number.isFinite(Number(deviceInput.accuracy_m)) ? Number(deviceInput.accuracy_m) : null }
    : null;

  let door: Door | null = null;
  // A door the device made without a connection has no server id yet (`door_local_...`, contracts/canvassing.js): its
  // knock carries the place, and the door is found or made from that.
  const doorId = cleanText(input.door_id);
  if (doorId && !doorId.startsWith(LOCAL_DOOR_PREFIX)) door = await visibleDoor(ctx, doorId, branchId);
  let newDoor: Door | null = null;
  if (!door) {
    door = await doorAtPlace(ctx, db, branchId, input.door);
    if (!door.revision) newDoor = door;
  }

  const eventId = await appointmentEventFor(orgId, outcome, door, cleanText(input.event_id));
  const contactId = await contactForKnock(orgId, branchId, input.contact);
  const knock: Knock = {
    id: derivedId("knock", orgId, key), organization_id: orgId, door_id: door.id, branch_id: branchId, user_id: ctx.userId, at,
    outcome_id: outcome.id, note: cleanText(input.note).slice(0, 4000), contact_id: contactId, event_id: eventId,
    device, distance_m: device ? Math.round(distanceMetres(device, door) * 10) / 10 : null, idempotency_key: key, created_at: now,
    list_id: "", lead_project_id: ""
  };

  let listEntries: DoorListEntry[] = [];
  const saved = await db.transaction(async (tx) => {
    const again = await knockByIdempotencyKey(tx, orgId, key);
    if (again) return { knock: again, door: (await readDoorRow(tx, orgId, again.door_id))!, duplicate: true };
    let current = newDoor ? null : await readDoorRow(tx, orgId, door!.id);
    if (newDoor) {
      // Two reps making the same door at once: the second finds the first's.
      current = await saveNewDoor(tx, newDoor);
      knock.door_id = current.id;
      knock.distance_m = device ? Math.round(distanceMetres(device, current) * 10) / 10 : null;
    }
    if (!current) throw notFound("door_not_found", "The requested door was not found.");
    // The door is ticked off every open door-knocking list it waits on; the knock names the list the rep was working.
    const entries = await pendingListEntriesForDoor(tx, orgId, current.id, knock.at);
    const wanted = cleanText(input.list_id);
    const chosen = entries.find((entry) => entry.list_id === wanted) || entries[0];
    knock.list_id = chosen?.list_id || "";
    // A knock on a lead's house is told apart from a cold knock: the knock keeps the lead it is about, the one the
    // list named (two leads can share an address), else the lead the door already was.
    knock.lead_project_id = chosen?.project_id || current.project_id;
    await insertKnock(tx, knock);
    for (const entry of entries) {
      await setDoorListEntryState(tx, orgId, entry.list_id, entry.door_id, { state: "knocked", knock_id: knock.id, outcome_id: outcome.id, knocked_at: knock.at, knocked_by: knock.user_id });
    }
    listEntries = entries;
    const latest = !current.outcome_at || knock.at >= current.outcome_at;
    const next: Door = {
      ...current,
      knock_count: current.knock_count + 1,
      ...(latest ? {
        outcome_id: outcome.id, outcome_at: knock.at, last_knock_user_id: knock.user_id,
        revisit_after: outcome.revisit_days ? addDays(knock.at, outcome.revisit_days) : "",
        do_not_knock: outcome.do_not_knock ? true : current.do_not_knock
      } : {}),
      contact_ids: contactId && !current.contact_ids.includes(contactId) ? [...current.contact_ids, contactId] : current.contact_ids,
      updated_at: now, revision: current.revision + 1
    };
    if (!(await updateDoor(tx, next, current.revision))) throw conflict("door_changed", "The door changed while the knock was saved; send it again.");
    return { knock, door: next, duplicate: false };
  }, orgId);

  if (!saved.duplicate) {
    const listIds = [...new Set(listEntries.map((entry) => entry.list_id))];
    noteCanvassingChanged(orgId, branchId, { doors: [saved.door.id], lists: listIds });
    const leadDoor = !!saved.knock.lead_project_id;
    // The person the knock is about: the one taken at the door, else the lead's contact the list named, else the door's first.
    const listed = listEntries.find((entry) => entry.list_id === saved.knock.list_id);
    const contactId = saved.knock.contact_id || listed?.contact_id || (leadDoor ? saved.door.contact_ids[0] || "" : "");
    await emitCanvassingEvent(ctx, "canvassing.knock.recorded", saved.door, {
      knock_id: saved.knock.id, user_id: saved.knock.user_id, outcome_id: saved.knock.outcome_id, outcome_label: outcome.label, contact: outcome.contact,
      lead_eligible: outcome.lead_eligible, appointment: outcome.appointment, do_not_knock: outcome.do_not_knock, outcome_tags: outcome.tags || [], contact_id: contactId,
      event_id: saved.knock.event_id, distance_m: saved.knock.distance_m, at: saved.knock.at, new_door: saved.door.knock_count === 1,
      door_kind: leadDoor ? "lead" : "cold", lead_project_id: saved.knock.lead_project_id, list_id: saved.knock.list_id, list_ids: listIds,
      // What the lead's history (the project's and the contact's Activity) reads for an event it has no words of its own for.
      summary: `Door knock: ${outcome.label}`
    }, `canvassing.knock.recorded:${saved.knock.id}`, saved.knock.lead_project_id);
  }
  return { door: publicDoor(saved.door, config), knock: publicKnock(saved.knock), duplicate: saved.duplicate };
}

export type DoorPatch = { address?: unknown; notes?: unknown; do_not_knock?: unknown; revisit_after?: unknown; contact?: unknown; expected_revision?: unknown };

/** The door's own fields. Its creator or a canvassing manager; empty strings clear. */
export async function patchDoor(ctx: PlatformAuthContext, doorId: string, patch: DoorPatch) {
  const current = await visibleDoor(ctx, doorId);
  const config = await requireCanvassing(ctx.orgId, current.branch_id);
  if (current.created_by !== ctx.userId && !canManageCanvassing(ctx)) throw forbidden("canvassing_manager_required", "Only the rep who added this door or a canvassing manager can change it.");
  const expected = patch.expected_revision === undefined ? current.revision : Number(patch.expected_revision);
  if (expected !== current.revision) throw conflict("door_changed", "The door changed since it was read.");
  const now = nowIso();
  const next: Door = { ...current, updated_at: now, revision: current.revision + 1 };
  if (patch.address !== undefined) { next.address = cleanText(patch.address).slice(0, 300); next.address_key = addressKey(next.address, next.lat, next.lng); }
  if (patch.notes !== undefined) next.notes = cleanText(patch.notes).slice(0, 4000);
  if (patch.do_not_knock !== undefined) next.do_not_knock = patch.do_not_knock === true;
  if (patch.revisit_after !== undefined) {
    const value = cleanText(patch.revisit_after);
    if (value && !Number.isFinite(Date.parse(value))) throw badRequest("invalid_revisit_after", "revisit_after must be a date.");
    next.revisit_after = value ? new Date(Date.parse(value)).toISOString() : "";
  }
  // A contact taken after the knock: matched or made, then linked to the door (and to its lead, if it has one, by the next promote).
  const contactId = patch.contact !== undefined ? await contactForKnock(ctx.orgId, current.branch_id, asObject(patch.contact)) : "";
  if (contactId && !next.contact_ids.includes(contactId)) next.contact_ids = [...next.contact_ids, contactId];
  if (!(await updateDoor(canvassingStore(), next, current.revision))) throw conflict("door_changed", "The door changed since it was read.");
  noteCanvassingChanged(ctx.orgId, next.branch_id, { doors: [next.id] });
  return { door: publicDoor(next, config), ...(contactId ? { contact_id: contactId } : {}) };
}

/** Archives a door (managers). Its knocks stay. */
export async function archiveDoor(ctx: PlatformAuthContext, doorId: string) {
  if (!canManageCanvassing(ctx)) throw forbidden("canvassing_manager_required", "Archiving a door needs Manage canvassing.");
  const current = await visibleDoor(ctx, doorId);
  const config = await requireCanvassing(ctx.orgId, current.branch_id);
  if (current.archived_at) return { door: publicDoor(current, config) };
  const next: Door = { ...current, archived_at: nowIso(), updated_at: nowIso(), revision: current.revision + 1 };
  if (!(await updateDoor(canvassingStore(), next, current.revision))) throw conflict("door_changed", "The door changed since it was read.");
  noteCanvassingChanged(ctx.orgId, next.branch_id, { doors: [next.id] });
  return { door: publicDoor(next, config) };
}

/** Who gets the credit for a door's lead: the rep of its latest lead-eligible knock, else whoever added the door. */
async function canvasserFor(orgId: string, door: Door, config: CanvassingConfig) {
  const knocks = await knocksForDoor(orgId, door.id, 200);
  const eligible = knocks.find((knock) => outcomeById(config, knock.outcome_id)?.lead_eligible);
  return cleanText(eligible?.user_id || knocks[0]?.user_id || door.created_by);
}

/** The project custom field naming the rep a canvassed lead came from (docs/architecture/canvassing.md, "Pay"). */
export const CANVASSER_FIELD = "assignments.canvasser";

/**
 * The lead's Canvasser field, written with the project when it is made, so the field's declaration (in the sales
 * scopes, like `assignments.estimator`) finds it filled. Left empty for someone who is no longer an active member:
 * the field allows organization users only, and a value it refuses would stop the scope adding its fields.
 */
async function canvasserFieldValues(orgId: string, userId: string, doorId: string) {
  if (!userId) return {};
  const user = asObject((await readDocument(orgId, "users", userId).catch(() => null))?.data);
  if (!Object.keys(user).length || ["archived", "disabled", "deleted", "inactive", "removed"].includes(cleanText(user.status).toLowerCase())) return {};
  const values = { assignments: { canvasser: { subject_type: "organization_user", subject_id: userId } } };
  return {
    custom_field_values: values, custom_fields: values,
    custom_field_value_meta: { [CANVASSER_FIELD]: { source: "canvassing", source_door_id: doorId, write_mode: "source", set_at: nowIso(), set_by: "system" } }
  };
}

/**
 * The door becomes a lead through `receiveLead` (docs/architecture/opportunities.md): one lead per door, so promoting
 * it again answers the lead it made. The rep credited fills the lead's Canvasser field (`assignments.canvasser`).
 */
export async function promoteDoor(ctx: PlatformAuthContext, doorId: string, input: JsonObject = {}) {
  const door = await visibleDoor(ctx, doorId);
  const config = await requireCanvassing(ctx.orgId, door.branch_id);
  if (door.project_id) {
    const project = await readDocument(ctx.orgId, "projects", door.project_id).catch(() => null);
    if (project) return { door: publicDoor(door, config), project: { id: project.id }, duplicate: true };
  }
  const outcome = door.outcome_id ? outcomeById(config, door.outcome_id) : null;
  if (door.do_not_knock) throw badRequest("door_do_not_knock", "This door is marked do not knock.");
  if (outcome && !outcome.lead_eligible && input.force !== true) throw badRequest("outcome_not_lead_eligible", `A door whose last outcome is ${outcome.label} does not become a lead.`);
  const extraContact = await contactForKnock(ctx.orgId, door.branch_id, asObject(input.contact));
  const contactIds = [...new Set([...door.contact_ids, ...(extraContact ? [extraContact] : [])])];
  const canvasser = await canvasserFor(ctx.orgId, door, config);
  const leadId = `lead_door_${createHash("sha256").update(`${ctx.orgId}:${door.id}`).digest("hex").slice(0, 32)}`;
  // A lead made before the door could record it (a retry after a failure) is the door's lead.
  const made = await readDocument(ctx.orgId, "projects", leadId).catch(() => null);
  const { receiveLead } = await import("../leads/receive.js");
  const lead = made ? { project: { id: made.id }, contacts: [] } : await receiveLead(ctx.orgId, {
    branch_id: door.branch_id,
    project_id: leadId,
    source: {
      kind: "canvassing", provider: "Canvassing", confidence: 1, raw: { door_id: door.id, outcome_id: door.outcome_id },
      door_id: door.id, coordinates: { lat: door.lat, lng: door.lng }, outcome_id: door.outcome_id, outcome_label: outcome?.label || "",
      canvasser: { user_id: canvasser }, promoted_by: { user_id: ctx.userId }
    },
    address: door.address,
    title: cleanText(input.title) || door.address || "Canvassing lead",
    summary: cleanText(input.summary) || door.notes || "Created from a canvassed door.",
    contacts: contactIds.map((id) => ({ contact_id: id })),
    project_data: await canvasserFieldValues(ctx.orgId, canvasser, door.id),
    notification: { source: "canvassing_lead_import", title: "New canvassing lead", context: { door_id: door.id } }
  } as Parameters<typeof receiveLead>[1]);
  const projectId = cleanText(asObject(lead.project).id);
  const saved = await canvassingStore().transaction(async (tx) => {
    const current = await readDoorRow(tx, ctx.orgId, door.id);
    if (!current) throw notFound("door_not_found", "The requested door was not found.");
    const next: Door = { ...current, project_id: projectId, contact_ids: [...new Set([...current.contact_ids, ...contactIds])], updated_at: nowIso(), revision: current.revision + 1 };
    if (!(await updateDoor(tx, next, current.revision))) throw conflict("door_changed", "The door changed while the lead was made; try again.");
    return next;
  }, ctx.orgId);
  noteCanvassingChanged(ctx.orgId, saved.branch_id, { doors: [saved.id] });
  await emitCanvassingEvent(ctx, "canvassing.door.promoted", saved, { project_id: projectId, canvasser_user_id: canvasser }, `canvassing.door.promoted:${saved.id}`, projectId);
  return { door: publicDoor(saved, config), project: { id: projectId }, contacts: lead.contacts, duplicate: false, canvasser_user_id: canvasser };
}

// --- Territories --------------------------------------------------------------------------------------------------

function polygonOf(value: unknown) {
  if (!Array.isArray(value) || value.length < 3 || value.length > 500) throw badRequest("invalid_polygon", "A territory is a polygon of 3 to 500 [lat, lng] points.");
  return value.map((point, index) => {
    const pair = Array.isArray(point) ? point : [asObject(point).lat, asObject(point).lng];
    return [coordinate(pair[0], `polygon[${index}].lat`, 90), coordinate(pair[1], `polygon[${index}].lng`, 180)] as [number, number];
  });
}

function bboxOf(polygon: Array<[number, number]>) {
  return {
    min_lat: Math.min(...polygon.map((p) => p[0])), max_lat: Math.max(...polygon.map((p) => p[0])),
    min_lng: Math.min(...polygon.map((p) => p[1])), max_lng: Math.max(...polygon.map((p) => p[1]))
  };
}

export function dateOnly(value: unknown, name: string) {
  const text = cleanText(value);
  if (!text) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw badRequest("invalid_date", `${name} is a date (YYYY-MM-DD).`);
  return text;
}

export function assigneeRefs(value: unknown) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200) throw badRequest("invalid_assignees", "assignee_refs is a list of assignee keys (type:id).");
  const keys = value.map((ref) => typeof ref === "string" ? cleanText(ref) : `${cleanText(asObject(ref).type)}:${cleanText(asObject(ref).id)}`);
  return [...new Set(keys.filter((ref) => /^[a-z_]+:[A-Za-z0-9_.:-]+$/.test(ref)))];
}

export function publicTerritory(territory: Territory) {
  const { organization_id: _org, ...rest } = territory;
  return rest;
}

export async function listTerritories(ctx: PlatformAuthContext, branchId: string, includeArchived = false) {
  await requireCanvassing(ctx.orgId, branchId);
  return { territories: (await listTerritoryRows(ctx.orgId, branchId, includeArchived && canManageCanvassing(ctx))).map(publicTerritory) };
}

/** Doors inside the territory's area take its id; doors it no longer covers lose it. */
async function retagDoors(orgId: string, branchId: string) {
  const db = canvassingStore();
  const territories = await listTerritoryRows(orgId, branchId);
  const rows = await db.prepare("SELECT id, lat, lng, territory_id FROM canvassing_doors WHERE organization_id=? AND branch_id=?").all(orgId, branchId);
  const changed: string[] = [];
  for (const row of rows) {
    const id = cleanText(territoryForPoint(territories, { lat: Number(row.lat), lng: Number(row.lng) })?.id);
    if (id === cleanText(row.territory_id)) continue;
    await db.prepare("UPDATE canvassing_doors SET territory_id=?, revision=revision+1, updated_at=? WHERE organization_id=? AND id=?").run(id, nowIso(), orgId, cleanText(row.id));
    changed.push(cleanText(row.id));
  }
  return changed;
}

export async function saveTerritory(ctx: PlatformAuthContext, branchId: string, territoryId: string, input: JsonObject) {
  if (!canManageCanvassing(ctx)) throw forbidden("canvassing_manager_required", "Territories need Manage canvassing.");
  await requireCanvassing(ctx.orgId, branchId);
  const db = canvassingStore();
  const now = nowIso();
  const current = territoryId ? await readTerritoryRow(db, ctx.orgId, territoryId) : null;
  if (territoryId && (!current || current.branch_id !== branchId)) throw notFound("territory_not_found", "The requested territory was not found.");
  const polygon = input.polygon !== undefined ? polygonOf(input.polygon) : current?.polygon;
  if (!polygon) throw badRequest("invalid_polygon", "A territory needs a polygon.");
  const kind = input.kind === undefined ? current?.kind || "turf" : cleanText(input.kind) === "no_knock" ? "no_knock" : cleanText(input.kind) === "turf" ? "turf" : null;
  if (!kind) throw badRequest("invalid_territory_kind", "kind is turf or no_knock.");
  const color = input.color === undefined ? current?.color || "" : cleanText(input.color);
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw badRequest("invalid_color", "color is #rrggbb.");
  const status = input.status === undefined ? current?.status || "active" : cleanText(input.status) === "archived" ? "archived" : "active";
  const next: Territory = {
    id: current?.id || generatedId("territory"), organization_id: ctx.orgId, branch_id: branchId, kind,
    name: (input.name === undefined ? current?.name || "" : cleanText(input.name)).slice(0, 80) || "Territory",
    color, polygon, bbox: bboxOf(polygon), assignee_refs: assigneeRefs(input.assignee_refs) ?? current?.assignee_refs ?? [],
    starts_on: input.starts_on === undefined ? current?.starts_on || "" : dateOnly(input.starts_on, "starts_on"),
    ends_on: input.ends_on === undefined ? current?.ends_on || "" : dateOnly(input.ends_on, "ends_on"),
    status, created_by: current?.created_by || ctx.userId, created_at: current?.created_at || now, updated_at: now, revision: (current?.revision || 0) + 1
  };
  if (current) {
    const expected = input.expected_revision === undefined ? current.revision : Number(input.expected_revision);
    if (!(await updateTerritory(db, next, expected))) throw conflict("territory_changed", "The territory changed since it was read.");
  } else {
    await insertTerritory(db, next);
  }
  const doors = await retagDoors(ctx.orgId, branchId);
  noteCanvassingChanged(ctx.orgId, branchId, { doors, territories: [next.id] });
  if (!current || JSON.stringify(current.assignee_refs) !== JSON.stringify(next.assignee_refs)) {
    await emitCanvassingEvent(ctx, "canvassing.territory.assigned", null, { territory_id: next.id, name: next.name, kind: next.kind, assignee_refs: next.assignee_refs, branch_id: branchId }, `canvassing.territory.assigned:${next.id}:${next.revision}`);
  }
  return { territory: publicTerritory(next) };
}

// --- Team: canvassing/team.ts (GP-663) ----------------------------------------------------------------------------

// --- Realtime and events ------------------------------------------------------------------------------------------

const pending = new Map<string, { branchId: string; doors: Set<string>; territories: Set<string>; lists: Set<string>; timer: NodeJS.Timeout }>();

/** Open maps re-read the doors that changed (`canvassing.changed`, at most once a second per organization and branch). */
export function noteCanvassingChanged(orgId: string, branchId: string, changed: { doors?: string[]; territories?: string[]; lists?: string[] }) {
  const key = `${orgId}\u0000${branchId}`;
  let entry = pending.get(key);
  if (!entry) {
    entry = {
      branchId, doors: new Set(), territories: new Set(), lists: new Set(), timer: setTimeout(() => {
        const current = pending.get(key);
        pending.delete(key);
        if (!current) return;
        void import("../platform/realtime.js").then(({ publishRealtimeEvent }) => publishRealtimeEvent({
          organization_id: orgId, topic: "canvassing.changed",
          payload: { branch_id: current.branchId, door_ids: [...current.doors].slice(0, 500), territory_ids: [...current.territories], list_ids: [...current.lists] }
        })).catch(() => {});
      }, 250)
    };
    entry.timer.unref?.();
    pending.set(key, entry);
  }
  for (const id of changed.doors || []) entry.doors.add(id);
  for (const id of changed.territories || []) entry.territories.add(id);
  for (const id of changed.lists || []) entry.lists.add(id);
}

async function emitCanvassingEvent(ctx: PlatformAuthContext, type: string, door: Door | null, payload: JsonObject, idempotencyKey: string, projectId = "") {
  const { emitWorkEvent } = await import("../work/engine.js");
  await emitWorkEvent({
    organization_id: ctx.orgId,
    branch_id: door?.branch_id || cleanText(payload.branch_id) || DEFAULT_BRANCH_ID,
    ...(projectId || door?.project_id ? { project_id: projectId || door!.project_id } : {}),
    type,
    idempotency_key: idempotencyKey,
    payload: door ? { door_id: door.id, address: door.address, lat: door.lat, lng: door.lng, territory_id: door.territory_id, ...payload } : payload,
    context: { actor_user_id: ctx.userId }
  });
}

// --- The old pins ---------------------------------------------------------------------------------------------------

const LEGACY_OUTCOMES: Record<string, string> = { no_answer: "not_home", not_interested: "not_interested", follow_up: "follow_up", appointment_set: "appointment_set" };

async function legacyPins(orgId: string, branchId: string): Promise<JsonObject[]> {
  const safe = (value: string, fallback: string) => cleanText(value).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || fallback;
  if (isFirstMeasurePostgresEnabled()) {
    return listSharedDocuments<JsonObject>({ namespace: "canvassing", scope: `${safe(orgId, "org")}:${safe(branchId, "branch")}`, collection: "pins" }).catch(() => []);
  }
  const dir = path.join(path.resolve(process.cwd(), env.canvassingStorageRoot), "organizations", safe(orgId, "org"), "branches", safe(branchId, "branch"), "pins");
  const names = await readdir(dir).catch(() => [] as string[]);
  const pins: JsonObject[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try { pins.push(JSON.parse(await readFile(path.join(dir, name), "utf8"))); } catch { /* an unreadable pin is skipped */ }
  }
  return pins;
}

/** The old pin store, read once per branch: each pin becomes a door and its status history knocks (docs, "The old pins"). */
export async function importLegacyPins(orgId: string, branchId: string, config: CanvassingConfig) {
  const db = canvassingStore();
  if (await importRecorded(db, orgId, branchId)) return 0;
  const pins = await legacyPins(orgId, branchId);
  const known = new Set(config.outcomes.map((outcome) => outcome.id));
  let imported = 0;
  await db.transaction(async (tx) => {
    if (await importRecorded(tx, orgId, branchId)) return;
    for (const pin of pins) {
      const coordinates = asObject(pin.coordinates);
      const lat = Number(coordinates.lat), lng = Number(coordinates.lng);
      const pinId = cleanText(pin.id);
      if (!pinId || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const doorId = derivedId("door", orgId, "pin", pinId);
      if (await readDoorRow(tx, orgId, doorId)) continue;
      const created = cleanText(pin.created_at) || nowIso();
      const address = cleanText(pin.address);
      const knocks: Knock[] = [];
      const history = Array.isArray(pin.status_history) ? pin.status_history.map(asObject) : [];
      history.forEach((entry, index) => {
        const outcomeId = LEGACY_OUTCOMES[cleanText(entry.status_id)] || "";
        if (!outcomeId || !known.has(outcomeId)) return;
        const at = cleanText(entry.at) || created;
        knocks.push({
          id: derivedId("knock", orgId, "pin", pinId, String(index)), organization_id: orgId, door_id: doorId, branch_id: branchId,
          user_id: cleanText(asObject(entry.actor).user_id), at, outcome_id: outcomeId, note: cleanText(entry.note), contact_id: "", event_id: "",
          device: null, distance_m: null, idempotency_key: `legacy-pin:${pinId}:${index}`, created_at: at, list_id: "", lead_project_id: ""
        });
      });
      const last = knocks[knocks.length - 1];
      const outcome = last ? config.outcomes.find((item) => item.id === last.outcome_id) : null;
      await insertDoor(tx, {
        id: doorId, organization_id: orgId, branch_id: branchId, lat, lng, address, address_key: addressKey(address, lat, lng), place_id: "",
        territory_id: "", outcome_id: last?.outcome_id || "", outcome_at: last?.at || "", knock_count: knocks.length, last_knock_user_id: last?.user_id || "",
        revisit_after: last && outcome?.revisit_days ? addDays(last.at, outcome.revisit_days) : "", do_not_knock: false, contact_ids: [],
        project_id: cleanText(pin.platform_project_id), department_ids: Array.isArray(pin.department_ids) ? pin.department_ids.map(cleanText).filter(Boolean) : [],
        notes: [cleanText(pin.notes), [cleanText(asObject(pin.contact).name), cleanText(asObject(pin.contact).phone), cleanText(asObject(pin.contact).email)].filter(Boolean).join(" · ")].filter(Boolean).join("\n"),
        created_by: cleanText(asObject(pin.created_by).user_id), created_at: created, updated_at: cleanText(pin.updated_at) || created,
        archived_at: cleanText(pin.status_id) === "deleted" ? cleanText(pin.updated_at) || created : "", revision: 1
      });
      for (const knock of knocks) await insertKnock(tx, knock);
      imported += 1;
    }
    await recordImport(tx, orgId, branchId, imported, nowIso());
  }, orgId);
  return imported;
}

// --- Merges (docs/architecture/contacts.md "References") ------------------------------------------------------------

/**
 * What a contact or project merge repoints in canvassing (contacts/references.ts registers these): a door's
 * `contact_ids` and `project_id`, and a knock's `contact_id`. A door changes through its revision, like every other
 * door write, so a knock saved at the same moment is not lost; open maps hear `canvassing.changed`.
 */
export function canvassingReferenceAdapter(kind: "contact" | "project") {
  return {
    id: `canvassing-${kind}s`,
    tables: kind === "contact" ? ["canvassing_knocks", "canvassing_list_entries"] : ["canvassing_doors", "canvassing_knocks", "canvassing_list_entries"],
    async repoint(orgId: string, fromId: string, toId: string) {
      const from = cleanText(fromId), to = cleanText(toId);
      if (!from || !to || from === to) return 0;
      const db = canvassingStore();
      let moved = 0;
      if (kind === "contact") {
        moved += Number((await db.prepare("UPDATE canvassing_knocks SET contact_id=? WHERE organization_id=? AND contact_id=?").run(to, orgId, from)).changes || 0);
        moved += Number((await db.prepare("UPDATE canvassing_list_entries SET contact_id=? WHERE organization_id=? AND contact_id=?").run(to, orgId, from)).changes || 0);
      } else {
        moved += Number((await db.prepare("UPDATE canvassing_knocks SET lead_project_id=? WHERE organization_id=? AND lead_project_id=?").run(to, orgId, from)).changes || 0);
        moved += Number((await db.prepare("UPDATE canvassing_list_entries SET project_id=? WHERE organization_id=? AND project_id=?").run(to, orgId, from)).changes || 0);
      }
      const where = kind === "contact" ? "contact_ids_json LIKE ?" : "project_id=?";
      const rows = await db.prepare(`SELECT id FROM canvassing_doors WHERE organization_id=? AND ${where}`).all(orgId, kind === "contact" ? `%${JSON.stringify(from)}%` : from);
      for (const row of rows) {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const current = await readDoorRow(db, orgId, cleanText(row.id));
          if (!current) break;
          const next: Door = kind === "contact"
            ? { ...current, contact_ids: [...new Set(current.contact_ids.map((id) => (id === from ? to : id)))] }
            : { ...current, project_id: current.project_id === from ? to : current.project_id };
          if (JSON.stringify(next.contact_ids) === JSON.stringify(current.contact_ids) && next.project_id === current.project_id) break;
          if (await updateDoor(db, { ...next, updated_at: nowIso(), revision: current.revision + 1 }, current.revision)) {
            moved += 1;
            noteCanvassingChanged(orgId, current.branch_id, { doors: [current.id] });
            break;
          }
        }
      }
      return moved;
    }
  };
}
