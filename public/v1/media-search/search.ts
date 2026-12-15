/**
 * Searching photos by what is in them (docs/architecture/media-search.md):
 * across an organization (the top bar search, the Feed) or within one project
 * (its Photos tab). The words are embedded once (and remembered for a while,
 * since people type the same searches), compared with the organization's or
 * project's photo vectors in the database, and only photos this person may see
 * in the Photos app come back: the Feed's own source check, the project's photo
 * list (trash) and, for someone limited to their assigned projects, those.
 */
import type { PlatformAuthContext } from "../platform/auth.js";
import { seesEveryProject } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { mediaEmbedder, type MediaEmbedder } from "./embedder.js";
import { mediaIndexStore, type MediaIndexStore, type NearestMedia } from "./store.js";

type JsonObject = Record<string, unknown>;
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();

/**
 * How close a photo must be to count as a match. With Gemini Embedding 2 the photo that shows the words scores about
 * 0.36-0.46 and the rest of a library 0.28-0.35 (GP-260 measurements), so a match clears the floor and is close to
 * the best one. Tune both against real job photos; `tests/media-search.test.ts` pins the rule.
 */
export const MATCH_FLOOR = 0.33;
export const MATCH_WINDOW = 0.035;
const CANDIDATES = 200;
const QUERY_CACHE_MS = 30 * 60_000;
const QUERY_CACHE_SIZE = 1000;

export function relevantMatches<T extends { score: number; keywordMatch?: boolean }>(rows: T[]) {
  const best = rows.reduce((top, row) => Math.max(top, row.score), -1);
  return rows.filter((row) => row.keywordMatch || (row.score >= MATCH_FLOOR && row.score >= best - MATCH_WINDOW));
}

const queryVectors = new Map<string, { at: number; vector: Promise<number[]> }>();
export function normalizeSearchText(value: unknown) {
  return str(value).replace(/\s+/g, " ").toLowerCase().slice(0, 200);
}
async function queryVector(embedder: MediaEmbedder, text: string) {
  const key = `${embedder.model}\n${text}`;
  const cached = queryVectors.get(key);
  if (cached && Date.now() - cached.at < QUERY_CACHE_MS) return cached.vector;
  const vector = embedder.embedText(text);
  queryVectors.set(key, { at: Date.now(), vector });
  vector.catch(() => queryVectors.delete(key));
  if (queryVectors.size > QUERY_CACHE_SIZE) queryVectors.delete(queryVectors.keys().next().value!);
  return vector;
}

export type PhotoSearchResult = {
  media_id: string;
  project_id: string;
  score: number;
  title: string;
  project_title: string;
  project_address: string;
  uploaded_at: string;
  thumb_url: string;
};

export type PhotoSearchAnswer = {
  available: boolean;
  /** Why search cannot run: `unavailable` (no vector store), `not_configured` (no provider key). */
  reason?: "unavailable" | "not_configured";
  query: string;
  project_id: string;
  results: PhotoSearchResult[];
  index: { indexed: number; failed: number; skipped: number };
};

type Access = {
  /** Throws when this person may not see the media in the Photos app (channels/feed.ts resolveFeedSource). */
  checkMedia(ctx: PlatformAuthContext, mediaId: string, projectId: string): Promise<void>;
  readProject(ctx: PlatformAuthContext, projectId: string): Promise<JsonObject>;
  readMedia(orgId: string, mediaId: string): Promise<JsonObject>;
  assignedProjectIds(ctx: PlatformAuthContext): Promise<Set<string> | null>;
};

const platformAccess: Access = {
  async checkMedia(ctx, mediaId, projectId) {
    const { resolveFeedSource } = await import("../channels/feed.js");
    await resolveFeedSource(ctx, { kind: "media", id: mediaId, project_id: projectId });
  },
  async readProject(ctx, projectId) {
    const { readProjectForAccess } = await import("../projects/access.js");
    return (await readProjectForAccess(ctx, projectId, "view_projects")).data;
  },
  async readMedia(orgId, mediaId) {
    return obj(await (await import("../platform/storage.js")).readMediaMetadata(orgId, mediaId));
  },
  async assignedProjectIds(ctx) {
    if (seesEveryProject(ctx)) return null;
    return new Set(await (await import("../workforce/assignment_scope.js")).assignedProjectIdsForUser(ctx.orgId, ctx.userId));
  }
};

function photoEntry(project: JsonObject, mediaId: string) {
  const photos = Array.isArray(project.photos) ? project.photos as JsonObject[] : [];
  return photos.find((photo) => [photo.id, photo.media_id].map(str).includes(mediaId));
}
const trashed = (value: JsonObject) => !!(value.in_trash || value.trashed_at || value.deleted_at);

export async function searchPhotos(ctx: PlatformAuthContext, input: { query: unknown; projectId?: unknown; limit?: unknown },
  deps: { store?: MediaIndexStore; embedder?: MediaEmbedder; access?: Access } = {}): Promise<PhotoSearchAnswer> {
  const store = deps.store || mediaIndexStore(), embedder = deps.embedder || mediaEmbedder(), access = deps.access || platformAccess;
  const query = normalizeSearchText(input.query);
  const projectId = str(input.projectId);
  const limit = Math.max(1, Math.min(100, Number(input.limit) || 40));
  const empty = { indexed: 0, failed: 0, skipped: 0 };
  if (query.length < 2) throw badRequest("search_query_required", "Type at least two letters to search photos.");
  // A project search answers only for a project this person may see.
  const projects = new Map<string, Promise<JsonObject | null>>();
  const project = (id: string) => {
    if (!projects.has(id)) projects.set(id, access.readProject(ctx, id).catch(() => null));
    return projects.get(id)!;
  };
  if (projectId && !(await access.readProject(ctx, projectId))) throw badRequest("project_not_found", "This project is not available.");
  if (!(await store.ready())) return { available: false, reason: "unavailable", query, project_id: projectId, results: [], index: empty };
  const index = await store.counts(ctx.orgId, embedder.model, projectId);
  if (!embedder.configured()) return { available: false, reason: "not_configured", query, project_id: projectId, results: [], index };
  if (!index.indexed) return { available: true, query, project_id: projectId, results: [], index };

  const vector = await queryVector(embedder, query);
  const nearest = relevantMatches(await store.nearest(ctx.orgId, embedder.model, vector, { projectId, limit: CANDIDATES, keyword: query.toLowerCase() }));
  const assigned = await access.assignedProjectIds(ctx);
  const visible = await Promise.all(nearest.map(async (match: NearestMedia): Promise<PhotoSearchResult | null> => {
    try {
      if (assigned && match.project_id && !assigned.has(match.project_id)) return null;
      if (assigned && !match.project_id) return null;
      await access.checkMedia(ctx, match.media_id, match.project_id);
      const media = await access.readMedia(ctx.orgId, match.media_id);
      const metadata = obj(media.metadata);
      let projectData: JsonObject = {}, entry: JsonObject = {};
      if (match.project_id) {
        projectData = (await project(match.project_id)) || {};
        // Trash and "delete forever" are kept on the project's photo list, not on the media.
        entry = photoEntry(projectData, match.media_id) || {};
        if (!Object.keys(entry).length || trashed(entry)) return null;
      } else if (trashed(media) || trashed(metadata)) return null;
      return {
        media_id: match.media_id,
        project_id: match.project_id,
        score: Math.round(match.score * 1000) / 1000,
        title: str(entry.label || metadata.label || media.label || entry.alt || media.file_name || "Photo"),
        project_title: str(projectData.title || projectData.project_title || projectData.customer_name || projectData.address),
        project_address: str(projectData.address),
        uploaded_at: str(metadata.uploaded_at || media.created_at),
        thumb_url: `/v1/platform/organizations/${encodeURIComponent(ctx.orgId)}/media/${encodeURIComponent(match.media_id)}/file?variant=thumb_320`
      };
    } catch {
      return null;
    }
  }));
  return { available: true, query, project_id: projectId, results: visible.filter((row): row is PhotoSearchResult => !!row).slice(0, limit), index };
}

/** Whether the top bar should offer photo results: search can run and this organization has indexed photos. */
export async function photoSearchOffered(orgId: string, deps: { store?: MediaIndexStore; embedder?: MediaEmbedder } = {}) {
  const store = deps.store || mediaIndexStore(), embedder = deps.embedder || mediaEmbedder();
  if (!embedder.configured() || !(await store.ready())) return false;
  return (await store.counts(orgId, embedder.model)).indexed > 0;
}
