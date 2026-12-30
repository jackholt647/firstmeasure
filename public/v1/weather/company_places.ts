/**
 * Where a company's work is, for a storm (docs/architecture/weather.md, "Alerts"): its doors, its territories and the
 * houses of its past customers. The alert and `weather.customers_hit` read the customers here, so both name the same.
 */
import { canvassingStore, territoryFromRow, type Territory } from "../canvassing/store.js";
import { leadState } from "../crm/records.js";
import { keptByStamp } from "../crm/kept.js";
import { listDocumentFields, listDocumentStamps, readDocumentFieldsStamped, type JsonObject } from "../platform/storage.js";
import { projectSatellitePoint } from "../projects/satellite-media.js";
import type { HailTile, LatLng } from "./grid.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** One sold job at a place. `access` is what decides who may see it (crm/records.ts `rowAccess`). */
export type SoldJob = LatLng & { id: string; branch_id: string; contact_id: string; name: string; phone: string; address: string; title: string; sold_at: string; access: JsonObject };

const ACCESS_FIELDS = ["organization_id", "branch_id", "department_ids", "department_id", "region_id", "branch_ids", "department_access"];
const FIELDS = [...ACCESS_FIELDS, "id", "title", "address", "customer_name", "customer_phone", "primary_contact_id", "primary_contact_name", "primary_contact_phone",
  "lifecycle", "won_at", "lost_at", "merged_into", "deleted_at", "lat", "lng", "latitude", "longitude", "pins"];
/** Most projects have their point only here; it is large, so it is read for sold projects alone. */
const MEASUREMENT = ["measurement_project", "measurement"];

const sold = (project: JsonObject) => !text(project.merged_into) && !text(project.deleted_at) && leadState(project) === "won";
function soldJob(id: string, project: JsonObject): SoldJob | null {
  const point = projectSatellitePoint(project);
  if (!point) return null;
  const lifecycle = object(project.lifecycle);
  return {
    ...point, id: text(project.id) || id, branch_id: text(project.branch_id) || "default", contact_id: text(project.primary_contact_id),
    name: text(project.primary_contact_name || project.customer_name), phone: text(project.primary_contact_phone || project.customer_phone),
    address: text(project.address), title: text(project.title), sold_at: text(object(lifecycle.opportunities).won_at || lifecycle.sold_at || project.won_at),
    access: Object.fromEntries(ACCESS_FIELDS.filter((field) => project[field] !== undefined).map((field) => [field, project[field]])) as JsonObject
  };
}

// One small record per project, kept between storms and re-read when the project changes; null for one that is not sold.
const kept = keptByStamp<SoldJob | null>(async (org, ids) => {
  const rows = await readDocumentFieldsStamped(org, "projects", ids, FIELDS);
  const unplaced = rows.filter((row) => sold(row.document.data) && !projectSatellitePoint(row.document.data)).map((row) => row.key);
  const measured = new Map((await readDocumentFieldsStamped(org, "projects", unplaced, MEASUREMENT)).map((row) => [row.key, row.document.data]));
  return rows.map((row) => ({ id: row.key, stamp: row.stamp, value: sold(row.document.data) ? soldJob(row.key, { ...row.document.data, ...measured.get(row.key) }) : null }));
}, 2000);

/** Every sold job of a company whose place is known. */
export async function soldJobs(orgId: string): Promise<SoldJob[]> {
  const stamps = await listDocumentStamps(orgId, "projects");
  if (stamps) return (await kept(orgId, stamps)).filter((job): job is SoldJob => job !== null);
  return (await listDocumentFields(orgId, "projects", [...FIELDS, ...MEASUREMENT])).flatMap((row) => sold(row.data) ? soldJob(row.id, row.data) ?? [] : []);
}

/** One entry a customer's house, its latest job first in line: a house roofed twice is one customer. */
export function customerHouses<T extends SoldJob>(jobs: T[]): (T & { jobs: number })[] {
  const houses = new Map<string, T & { jobs: number }>();
  for (const job of [...jobs].sort((a, b) => b.sold_at.localeCompare(a.sold_at))) {
    const key = `${job.contact_id || job.name.toLowerCase()}|${job.lat.toFixed(4)},${job.lng.toFixed(4)}`, house = houses.get(key);
    if (house) house.jobs += 1; else houses.set(key, { ...job, jobs: 1 });
  }
  return [...houses.values()];
}

/** Whether a storm counts for a customer: what fell before their last job was sold fell on the old roof. */
export const hitSinceSold = (house: Pick<SoldJob, "sold_at">, day: string) => day >= house.sold_at.slice(0, 10);

export type PlacedDoor = LatLng & { branch_id: string; address: string; department_ids: string[] };
type Square = Pick<HailTile, "lat" | "lng">;
const LIVE_DOORS = "archived_at='' AND do_not_knock=0", KNOCKED = "status='active' AND kind<>'no_knock'";
/** One number a square degree, the same in SQL and here, so a storm over a hundred squares is one lookup a door. */
const squareKey = ({ lat, lng }: Square) => (lng + 180) * 1000 + lat;
const inSquares = (squares: Square[]) => `(CAST(floor(lng) AS INTEGER) + 180) * 1000 + CAST(floor(lat) AS INTEGER) IN (${squares.map(() => "?").join(",")})`;

/**
 * The companies with a door in one of these square degrees, and those with a territory: one read each for everybody, so
 * a storm asks for the doors and territories of the few companies that have any.
 */
export async function companiesNear(squares: Square[]) {
  const ids = async (sql: string, ...values: number[]) => new Set((await canvassingStore().prepare(sql).all(...values)).map((row) => text(row.organization_id)));
  const [doors, territories] = await Promise.all([
    squares.length ? ids(`SELECT DISTINCT organization_id FROM canvassing_doors WHERE ${LIVE_DOORS} AND ${inSquares(squares)}`, ...squares.map(squareKey)) : new Set<string>(),
    ids(`SELECT DISTINCT organization_id FROM canvassing_territories WHERE ${KNOCKED}`)
  ]);
  return { doors, territories };
}

/** The doors inside any of these square degrees, or all of them. Homes that asked not to be knocked are left out: nobody is sent there over a storm. */
export async function placedDoors(orgId: string, squares?: Square[]): Promise<PlacedDoor[]> {
  if (squares && !squares.length) return [];
  const rows = await canvassingStore().prepare(`SELECT branch_id, lat, lng, address, department_ids_json FROM canvassing_doors WHERE organization_id=? AND ${LIVE_DOORS}${squares ? ` AND ${inSquares(squares)}` : ""}`)
    .all(orgId, ...(squares || []).map(squareKey));
  return rows.map((row) => ({ branch_id: text(row.branch_id), lat: Number(row.lat), lng: Number(row.lng), address: text(row.address), department_ids: JSON.parse(text(row.department_ids_json) || "[]") }));
}

/** The territories people knock, of every branch. */
export async function knockedTerritories(orgId: string): Promise<Territory[]> {
  return (await canvassingStore().prepare(`SELECT * FROM canvassing_territories WHERE organization_id=? AND ${KNOCKED} ORDER BY name, id`).all(orgId)).map(territoryFromRow);
}
