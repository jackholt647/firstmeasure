import { seesEveryProject, type PlatformAuthContext } from "../../platform/auth.js";
import { listDocumentFields, listDocumentStamps, readDocumentFieldsStamped, type JsonObject } from "../../platform/storage.js";
import { assignedProjectIdsForUser } from "../../workforce/assignment_scope.js";
import { feedProjectVisible, knowFeedProjects } from "../../channels/feed.js";
import { keptByStamp } from "../kept.js";

/**
 * The projects behind a page of photos or activity: who may see each, what it is called, and which of its photos are in
 * the trash (trash is kept on the project's photo list, not on the photo). Kept between requests by write stamp like the
 * CRM's own projects (crm/kept.ts), and small: nothing here is a whole project.
 */
export type KindProject = { id: string; title: string; address: string; customer: string; access: JsonObject; trash: ReadonlySet<string>; at: { lat: number; lng: number } | null };

const ACCESS = ["organization_id", "branch_id", "branch_ids", "region_id", "department_ids", "department_id", "department_access", "deleted_at", "trashed_at", "in_trash", "merged_into"];
const FIELDS = [...ACCESS, "title", "project_title", "customer_name", "address", "photos", "lat", "lng", "latitude", "longitude", "location", "geo"];
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();

/** Where it is, wherever its record keeps that. */
function placeOf(data: JsonObject) {
  const spots = [data, obj(data.location), obj(data.geo)];
  const first = (...keys: string[]) => { for (const spot of spots) for (const key of keys) if (spot[key] !== undefined && spot[key] !== null && spot[key] !== "") return Number(spot[key]); return NaN; };
  const lat = first("lat", "latitude"), lng = first("lng", "longitude", "lon");
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? { lat, lng } : null;
}
function compact(document: { id: string; data: JsonObject }): KindProject {
  const data = obj(document.data), trash = new Set<string>();
  for (const raw of Array.isArray(data.photos) ? data.photos : []) {
    const photo = obj(raw), meta = obj(photo.metadata);
    if (photo.in_trash || photo.trashed_at || photo.deleted_at || meta.in_trash || meta.trashed_at || meta.deleted_at) for (const id of [photo.media_id, photo.id]) if (str(id)) trash.add(str(id));
  }
  return {
    id: str(document.id), title: str(data.title || data.project_title || data.customer_name || data.address), address: str(data.address), customer: str(data.customer_name),
    access: Object.fromEntries(ACCESS.filter(key => data[key] !== undefined).map(key => [key, data[key]])), trash, at: placeOf(data)
  };
}
const kept = keptByStamp(async (org, ids) => (await readDocumentFieldsStamped(org, "projects", ids, FIELDS)).map(row => ({ id: row.key, stamp: row.stamp, value: compact(row.document as { id: string; data: JsonObject }) })));

const seen = new WeakMap<PlatformAuthContext, Promise<Map<string, KindProject>>>(), every = new WeakMap<PlatformAuthContext, number>();
/** The projects this person sees, by id. Read once a request; every source check of the request uses the same copy. */
export function kindProjects(ctx: PlatformAuthContext) {
  let found = seen.get(ctx);
  if (!found) seen.set(ctx, found = (async () => {
    const stamps = await listDocumentStamps(ctx.orgId, "projects");
    const [all, assigned] = await Promise.all([
      stamps === null ? listDocumentFields(ctx.orgId, "projects", FIELDS).then(rows => rows.map(compact)) : kept(ctx.orgId, stamps),
      seesEveryProject(ctx) ? null : assignedProjectIdsForUser(ctx.orgId, ctx.userId)
    ]);
    every.set(ctx, all.length);
    knowFeedProjects(ctx, new Map(all.map(project => [project.id, project.access])));
    return new Map(all.filter(project => (!assigned || assigned.has(project.id)) && feedProjectVisible(ctx, project.access)).map(project => [project.id, project]));
  })());
  return found;
}
/** Sees at least half of the company's projects: a reader that checks every row anyway asks for all of them, because a query
 *  that lists hundreds of ids gathers and sorts the whole history, and one that does not walks it from the newest. */
export async function seesMostProjects(ctx: PlatformAuthContext) { const mine = (await kindProjects(ctx)).size; return mine * 2 >= (every.get(ctx) || 0); }
/** The ids to keep a query to, or null when this person sees (nearly) all of them and the list would only slow it down. */
export async function kindProjectIds(ctx: PlatformAuthContext, scope: { project_id?: string; contact_id?: string } = {}): Promise<{ ids: string[] | null; only: boolean }> {
  const projects = await kindProjects(ctx);
  if (scope.project_id) return { ids: projects.has(scope.project_id) ? [scope.project_id] : [], only: true };
  if (scope.contact_id) {
    const { listAllContactLinks } = await import("../../contacts/records.js");
    const linked = (await listAllContactLinks(ctx.orgId)).filter(link => str(obj(link).contact_id) === scope.contact_id).map(link => str(obj(link).project_id));
    return { ids: [...new Set(linked)].filter(id => projects.has(id)), only: true };
  }
  return { ids: [...projects.keys()], only: false };
}
