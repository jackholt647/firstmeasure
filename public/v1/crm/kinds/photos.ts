import { hasPermission, type PlatformAuthContext } from "../../platform/auth.js";
import { normalizeMediaTags, type JsonObject } from "../../platform/storage.js";
import { withDirectUrls } from "../../platform/media_direct.js";
import { pagePhotos, photoFacets, photoKeys } from "../../platform/media_feed.js";
import { queueMissingMediaDescriptions } from "../../platform/media_descriptions.js";
import { feedPermission, resolveFeedSource } from "../../channels/feed.js";
import { userDirectory } from "../../channels/service.js";
import type { CrmField, CrmRow } from "../records.js";
import type { KindScope, ViewKind } from "./contracts.js";
import { kindProjectIds, kindProjects } from "./projects.js";
import { fillPage, kindMatcher, kindRules, readCursor, viewerOf } from "./rules.js";

// Photos (docs/architecture/feed-views.md, "Photos"): every photo and video of the company's projects, newest first. Who
// may see each is the Feed's own source check (channels/feed.ts), asked for every record before it is sent.

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();
const PAGE = 60, MOST = 200;

/** Tags are stored in their normal form; a rule may hold what a person typed. */
const tagsOf = (values: string[] | undefined) => values && [...new Set([...values, ...normalizeMediaTags(values)])];

const FIELDS: CrmField[] = [
  { key: "at", label: "Taken", type: "date", column: true, sortable: true },
  { key: "person_id", label: "Taken by", type: "user", column: true },
  { key: "project_title", label: "Project", type: "text", column: true, sub: "project_address" },
  { key: "tags", label: "Tags", type: "multi", column: true },
  { key: "kind", label: "Kind", type: "select", options: [{ value: "photo", label: "Photo" }, { value: "video", label: "Video" }] },
  { key: "satellite", label: "Satellite picture", type: "bool" },
  { key: "on_project", label: "On a project", type: "bool" },
  { key: "title", label: "Name", type: "text" }, { key: "project_address", label: "Address", type: "text", filterable: false }
];

async function searchMatch(ctx: PlatformAuthContext, search: string, scopeProject = "") {
  const needle = search.toLowerCase(), projects = await kindProjects(ctx);
  const projectIds = scopeProject ? [] : [...projects.values()].filter(project => `${project.title} ${project.address} ${project.customer}`.toLowerCase().includes(needle)).map(project => project.id);
  // What is in the picture (docs/architecture/media-search.md); where that cannot run, names, tags and projects still match.
  const found = search.length < 2 ? null : await import("../../media-search/search.js").then(module => module.searchPhotos(ctx, { query: search, projectId: scopeProject || undefined, limit: 100 })).catch(() => null);
  return { ids: (found?.results || []).map(result => result.media_id), projectIds, text: needle };
}

async function choices(ctx: PlatformAuthContext, scope: KindScope = {}) {
  const [{ ids }, directory] = await Promise.all([kindProjectIds(ctx, scope), userDirectory(ctx.orgId)]), facets = await photoFacets(ctx.orgId, ids);
  return { people: facets.people.map(person => ({ value: person.id, label: directory.get(person.id)?.name || person.name })).filter(person => person.label), tags: facets.tags.map(tag => ({ value: tag.value, label: tag.value })) };
}

export const photosKind: ViewKind = {
  id: "photos", order: 70, many: { label: "Photos", term: "feed.photos" }, one: { label: "Photo" }, icon: "fa-images",
  home: { app: "portal.photos_feed", capability: "platform.photos_feed" },
  offered: ctx => feedPermission(ctx, "view_feed") && hasPermission(ctx, "view_projects"),
  layouts: ["mosaic", "list"], usual_layouts: ["mosaic", "list"], client: "view-kinds/photos.js",
  own_layouts: [{ id: "mosaic", label: "Photos", icon: "fa-images", sizes: true }, { id: "list", label: "List", icon: "fa-list" }],
  // Satellite pictures are left out by an ordinary rule, so anyone can take it off.
  start: { filter: { match: "all", rules: [{ field: "satellite", operator: "equals", value: false }] }, sort: [{ key: "at", dir: "desc" }] },
  group_by: "", quick: ["person_id", "tags", "kind", "at"], opens: "own",
  about: "Photos and videos taken on projects or added to the company's own photos, newest first. Receipts and documents are not here.",

  async fields(from) {
    const { people, tags } = await choices(viewerOf(from), from.scope);
    return { fields: FIELDS.map(field => field.key === "person_id" ? { ...field, options: people } : field.key === "tags" ? { ...field, options: tags } : field), labels: {} };
  },

  async page(from, input) {
    const ctx = viewerOf(from), rules = kindRules(input), scope = from.scope || {};
    const limit = Math.min(MOST, Math.max(1, Number(input.limit) || PAGE));
    const [projects, { ids, only }, directory] = await Promise.all([kindProjects(ctx), kindProjectIds(ctx, scope), userDirectory(ctx.orgId)]);
    const search = str(input.search || input.definition.search), matches = kindMatcher(FIELDS, input, ctx), onProject = rules.flag("on_project");
    const kinds = rules.oneOf("kind")?.filter((kind): kind is "photo" | "video" => kind === "photo" || kind === "video");
    const query = {
      projectIds: ids, unassigned: only || onProject === true ? "without" as const : onProject === false ? "only" as const : "with" as const,
      people: rules.oneOf("person_id"), kinds, tags: tagsOf(rules.oneOf("tags")), satellite: rules.flag("satellite"), ...rules.between("at"),
      match: search ? await searchMatch(ctx, search, scope.project_id) : null
    };
    const records: JsonObject[] = [];
    const { items, next } = await fillPage<JsonObject, CrmRow>({
      limit, after: readCursor(input.cursor),
      read: (after, size) => pagePhotos(ctx.orgId, { ...query, after, limit: size }),
      key: record => { const keys = photoKeys(record); return { at: keys.at, id: keys.id }; },
      async keep(record) {
        const keys = photoKeys(record), project = projects.get(keys.project);
        if (keys.project && (!project || project.trash.has(keys.id))) return null;
        try { await resolveFeedSource(ctx, { kind: "media", id: keys.id, project_id: keys.project }, record); } catch { return null; }
        const meta = obj(record.metadata), signed = obj(withDirectUrls(ctx.orgId, record, ctx));
        const row: CrmRow = {
          id: keys.id, media_id: keys.id, at: keys.at, kind: keys.kind, project_id: keys.project, project_title: project?.title || "", project_address: project?.address || "", on_project: !!keys.project,
          person_id: keys.person, person_name: directory.get(keys.person)?.name || keys.person_name, title: str(meta.label) || str(record.file_name), tags: keys.tags, satellite: keys.satellite,
          width: Number(record.width) || 0, height: Number(record.height) || 0, content_type: str(record.content_type), duration_ms: Number(meta.duration_ms || record.duration_ms) || 0,
          marked_up: Array.isArray(obj(record.markup).layers) && (obj(record.markup).layers as unknown[]).length > 0, batch_id: str(meta.upload_batch_id || meta.batch_id), revision: str(record.updated_at),
          ...(signed.direct_urls ? { direct_urls: signed.direct_urls, direct_urls_until: signed.direct_urls_until } : {})
        };
        if (!matches(row)) return null;
        records.push(record);
        return row;
      }
    });
    queueMissingMediaDescriptions(ctx.orgId, records);
    return { rows: items, next, total: null };
  }
};
