import { queryPostgres, withPostgresDirectClient, isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { isSpacesArtifactStorageEnabled } from "../src/storage/project_artifacts.js";
import { listMedia, type JsonObject } from "./storage.js";

/**
 * An organization's photos and videos a page at a time, newest first (docs/architecture/feed-views.md, "Reading a
 * page"). A page is a keyset on (when taken, id), served by `platform_media_taken_idx`; nothing here decides who may see
 * a photo: a caller checks every record it is given (channels/feed.ts resolveFeedSource) and reads on until its page is
 * full. `projectIds` only spares it records it would refuse.
 *
 * What counts as a photo here: an image or a video that belongs to a project (not one of its documents or receipts), or
 * that belongs to the organization's own photos with no project yet.
 */
export type PhotoCursor = { at: string; id: string };
export type PhotoQuery = {
  after?: PhotoCursor | null;
  limit: number;
  /** Only photos of these projects. Null: any project. */
  projectIds?: string[] | null;
  /** Photos with no project yet: with the others (the default), left out, or only those. */
  unassigned?: "with" | "without" | "only";
  people?: string[];
  kinds?: Array<"photo" | "video">;
  tags?: string[];
  satellite?: boolean;
  /** Taken at or after `from`, and before `until` (ISO dates). */
  from?: string; until?: string;
  /** What a search matches: these photos, any photo of these projects, or a name or tag holding the text. */
  match?: { ids: string[]; projectIds: string[]; text: string } | null;
};
export type PhotoFacets = { people: { id: string; name: string; count: number }[]; tags: { value: string; count: number }[]; satellites: number; videos: number; unassigned: number };

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();

export type PhotoKeys = { id: string; at: string; project: string; owner: string; slot: string; person: string; person_name: string; kind: "photo" | "video" | ""; satellite: boolean; tags: string[]; name: string; gone: boolean };
/** The keys a page is filtered and ordered by, from one stored record. The SQL below says the same things. */
export function photoKeys(record: unknown): PhotoKeys {
  const data = obj(record), meta = obj(data.metadata), owner = obj(data.owner), type = str(data.content_type).toLowerCase();
  const source = str(meta.source);
  return {
    id: str(data.id), at: str(meta.uploaded_at) || str(data.created_at),
    project: str(meta.project_id) || (str(owner.type) === "project" ? str(owner.id) : ""),
    owner: str(owner.type), slot: str(owner.slot) || str(data.slot),
    person: str(meta.uploaded_by_user_id), person_name: str(meta.uploaded_by_name),
    kind: type.startsWith("image/") ? "photo" : type.startsWith("video/") ? "video" : "",
    satellite: str(data.id).startsWith("satellite_") || source === "satellite_top_down",
    tags: (Array.isArray(data.tags) ? data.tags : Array.isArray(meta.tags) ? meta.tags : []).map(str).filter(Boolean),
    name: [str(meta.label), str(data.file_name)].filter(Boolean).join(" "),
    gone: !!(str(data.trashed_at) || str(data.deleted_at))
  };
}
const isPhoto = (keys: PhotoKeys) => !!keys.kind && !keys.gone && (keys.owner === "project" ? !["documents", "receipts"].includes(keys.slot) : keys.owner === "organization" && keys.slot === "photos" && !keys.project);
function matches(keys: PhotoKeys, query: PhotoQuery) {
  if (!isPhoto(keys)) return false;
  if (query.after && !(keys.at < query.after.at || (keys.at === query.after.at && keys.id < query.after.id))) return false;
  if (query.unassigned === "without" && !keys.project) return false;
  if (query.unassigned === "only" && keys.project) return false;
  if (query.projectIds && keys.project && !query.projectIds.includes(keys.project)) return false;
  if (query.people?.length && !query.people.includes(keys.person)) return false;
  if (query.kinds?.length && !query.kinds.includes(keys.kind as "photo")) return false;
  if (query.tags?.length && !keys.tags.some(tag => query.tags!.includes(tag))) return false;
  if (query.satellite !== undefined && keys.satellite !== query.satellite) return false;
  if (query.from && keys.at < query.from) return false;
  if (query.until && keys.at >= query.until) return false;
  if (query.match) {
    const needle = query.match.text.toLowerCase();
    if (!query.match.ids.includes(keys.id) && !(keys.project && query.match.projectIds.includes(keys.project))
      && !(needle && `${keys.name} ${keys.tags.join(" ")}`.toLowerCase().includes(needle))) return false;
  }
  return true;
}

// ---- The same in SQL ---------------------------------------------------------
const AT = "COALESCE(NULLIF(document#>>'{metadata,uploaded_at}',''),document->>'created_at','')";
const PROJECT = "COALESCE(NULLIF(document#>>'{metadata,project_id}',''),CASE WHEN document#>>'{owner,type}'='project' THEN document#>>'{owner,id}' END,'')";
const SLOT = "COALESCE(NULLIF(document#>>'{owner,slot}',''),document->>'slot','')";
const PERSON = "COALESCE(document#>>'{metadata,uploaded_by_user_id}','')";
const TAGS = "CASE WHEN jsonb_typeof(document->'tags')='array' THEN document->'tags' WHEN jsonb_typeof(document#>'{metadata,tags}')='array' THEN document#>'{metadata,tags}' ELSE '[]'::jsonb END";
const TYPE = "LOWER(COALESCE(document->>'content_type',''))";
const SATELLITE = "(id LIKE 'satellite\\_%' OR COALESCE(document#>>'{metadata,source}','')='satellite_top_down')";
const IS_PHOTO = `(${TYPE} LIKE 'image/%' OR ${TYPE} LIKE 'video/%') AND ((document#>>'{owner,type}'='project' AND ${SLOT} NOT IN ('documents','receipts'))
  OR (document#>>'{owner,type}'='organization' AND ${SLOT}='photos' AND COALESCE(document#>>'{metadata,project_id}','')=''))`;
// In the trash, or deleted for good. A project's photos say so in the project's own list (crm/kinds/projects.ts).
const GONE = "COALESCE(document->>'trashed_at','')='' AND COALESCE(document->>'deleted_at','')=''";

let indexed: Promise<void> | null = null;
/** The index a page is read from. Made once, beside the table; a page still answers (more slowly) while it is not there. */
function ensureIndex() {
  return indexed ||= (async () => {
    await (await import("./storage_postgres.js")).ensurePostgresPlatformStorage();
    await withPostgresDirectClient(async client => {
      await client.query("SELECT pg_advisory_lock(hashtext($1))", ["firstmate-media-taken-index-v1"]);
      try { await client.query(`CREATE INDEX IF NOT EXISTS platform_media_taken_idx ON platform_media(organization_id, (${AT}) COLLATE "C" DESC, id COLLATE "C" DESC)`); }
      finally { await client.query("SELECT pg_advisory_unlock(hashtext($1))", ["firstmate-media-taken-index-v1"]).catch(() => undefined); }
    });
  })().catch(error => { indexed = null; console.warn(JSON.stringify({ event: "media_taken_index_unavailable", error: String((error as Error)?.message || error) })); });
}

function whereOf(orgId: string, query: Omit<PhotoQuery, "limit">) {
  const values: unknown[] = [orgId], where = ["organization_id=$1", IS_PHOTO, GONE];
  const bind = (value: unknown) => { values.push(value); return `$${values.length}`; };
  if (query.after) { const at = bind(query.after.at), id = bind(query.after.id); where.push(`((${AT}) COLLATE "C", id COLLATE "C") < (${at}, ${id})`); }
  if (query.unassigned === "without") where.push(`${PROJECT}<>''`);
  if (query.unassigned === "only") where.push(`${PROJECT}=''`);
  if (query.projectIds) where.push(`(${PROJECT}='' OR ${PROJECT}=ANY(${bind(query.projectIds)}::text[]))`);
  if (query.people?.length) where.push(`${PERSON}=ANY(${bind(query.people)}::text[])`);
  if (query.kinds?.length) where.push(`(${query.kinds.map(kind => `${TYPE} LIKE '${kind === "video" ? "video" : "image"}/%'`).join(" OR ")})`);
  if (query.tags?.length) where.push(`(${TAGS}) ?| ${bind(query.tags)}::text[]`);
  if (query.satellite !== undefined) where.push(`${query.satellite ? "" : "NOT "}${SATELLITE}`);
  if (query.from) where.push(`(${AT}) COLLATE "C" >= ${bind(query.from)}`);
  if (query.until) where.push(`(${AT}) COLLATE "C" < ${bind(query.until)}`);
  if (query.match) {
    const any = [`id=ANY(${bind(query.match.ids)}::text[])`, `(${PROJECT}<>'' AND ${PROJECT}=ANY(${bind(query.match.projectIds)}::text[]))`];
    if (query.match.text) any.push(`STRPOS(LOWER(COALESCE(document#>>'{metadata,label}','')||' '||COALESCE(document->>'file_name','')||' '||(${TAGS})::text), ${bind(query.match.text.toLowerCase())})>0`);
    where.push(`(${any.join(" OR ")})`);
  }
  return { sql: where.join(" AND "), values };
}

const inPostgres = () => isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled();
/** The next `limit` records of the query, newest first. The caller checks each one before it shows it. */
export async function pagePhotos(orgId: string, query: PhotoQuery): Promise<JsonObject[]> {
  const limit = Math.min(500, Math.max(1, query.limit));
  if (!inPostgres()) return (await listMedia(orgId)).map(record => ({ record: obj(record), keys: photoKeys(record) })).filter(entry => matches(entry.keys, query))
    .sort((a, b) => a.keys.at < b.keys.at ? 1 : a.keys.at > b.keys.at ? -1 : a.keys.id < b.keys.id ? 1 : -1).slice(0, limit).map(entry => entry.record);
  await ensureIndex();
  const { sql, values } = whereOf(orgId, query);
  const found = await queryPostgres<{ document: JsonObject }>(`SELECT document FROM platform_media WHERE ${sql} ORDER BY (${AT}) COLLATE "C" DESC, id COLLATE "C" DESC LIMIT ${limit}`, values);
  return found.rows.map(row => obj(row.document));
}

/** Who took photos, which tags they carry and how many are satellite pictures, videos and unassigned: the one-tap filters. */
export async function photoFacets(orgId: string, projectIds: string[] | null): Promise<PhotoFacets> {
  const out: PhotoFacets = { people: [], tags: [], satellites: 0, videos: 0, unassigned: 0 };
  if (!inPostgres()) {
    const people = new Map<string, { id: string; name: string; count: number }>(), tags = new Map<string, number>();
    for (const record of await listMedia(orgId)) {
      const keys = photoKeys(record);
      if (!matches(keys, { limit: 1, projectIds })) continue;
      if (keys.satellite) { out.satellites++; continue; }
      if (keys.kind === "video") out.videos++;
      if (!keys.project) out.unassigned++;
      if (keys.person) { const entry = people.get(keys.person) || { id: keys.person, name: keys.person_name, count: 0 }; entry.count++; people.set(keys.person, entry); }
      for (const tag of keys.tags) tags.set(tag, (tags.get(tag) || 0) + 1);
    }
    out.people = [...people.values()].sort((a, b) => b.count - a.count).slice(0, 60);
    out.tags = [...tags].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, 60);
    return out;
  }
  const { sql, values } = whereOf(orgId, { projectIds });
  const [totals, people, tags] = await Promise.all([
    queryPostgres<{ satellites: string; videos: string; unassigned: string }>(`SELECT COUNT(*) FILTER (WHERE ${SATELLITE}) satellites, COUNT(*) FILTER (WHERE ${TYPE} LIKE 'video/%') videos, COUNT(*) FILTER (WHERE ${PROJECT}='') unassigned FROM platform_media WHERE ${sql}`, values),
    queryPostgres<{ id: string; name: string; count: string }>(`SELECT ${PERSON} id, MAX(COALESCE(document#>>'{metadata,uploaded_by_name}','')) name, COUNT(*) count FROM platform_media WHERE ${sql} AND NOT ${SATELLITE} AND ${PERSON}<>'' GROUP BY 1 ORDER BY 3 DESC LIMIT 60`, values),
    queryPostgres<{ value: string; count: string }>(`SELECT tag value, COUNT(*) count FROM platform_media, LATERAL jsonb_array_elements_text(${TAGS}) tag WHERE ${sql} AND NOT ${SATELLITE} GROUP BY 1 ORDER BY 2 DESC LIMIT 60`, values)
  ]);
  const total = totals.rows[0];
  return { people: people.rows.map(row => ({ id: row.id, name: row.name, count: Number(row.count) })), tags: tags.rows.map(row => ({ value: row.value, count: Number(row.count) })),
    satellites: Number(total?.satellites || 0), videos: Number(total?.videos || 0), unassigned: Number(total?.unassigned || 0) };
}
