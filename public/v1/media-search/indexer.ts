/**
 * Keeps the photo search index current (docs/architecture/media-search.md).
 *
 * The worker runs `indexMediaTick` every few seconds. It walks `platform_media`
 * in write order from a saved cursor, so an upload, a move to another project or
 * a re-upload is picked up on the next tick, and the first run indexes every
 * photo there already is. Each photo is embedded once per version of its file
 * and model: moving it to another project (or renaming, tagging) only updates
 * its row. When the provider cannot be reached the tick stops where it is and
 * tries again later; one photo that cannot be embedded is retried with backoff.
 */
import { mediaEmbedder, EmbedderUnavailableError, type EmbeddingImage, type MediaEmbedder } from "./embedder.js";
import { EPOCH, mediaIndexStore, type IndexCandidate, type IndexEntry, type MediaIndexStore } from "./store.js";
import { withAiUsage } from "../ai-usage/context.js";

type JsonObject = Record<string, unknown>;
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();

/** Kinds of image the provider reads as they are; anything else is converted to JPEG first. */
const SUPPORTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const MAX_SEND_BYTES = 3 * 1024 * 1024;
const BATCH = 16;
const MAX_ATTEMPTS = 5;

/** Media the Photos app shows as a photo: an image in a project's or the organization's photos. */
export function isSearchablePhoto(document: JsonObject) {
  const owner = obj(document.owner), original = obj(obj(document.variants).original);
  if (str(owner.slot) !== "photos" || !["project", "organization"].includes(str(owner.type))) return false;
  const type = str(original.content_type || document.content_type).toLowerCase();
  return type.startsWith("image/") && type !== "image/svg+xml";
}

/** The project a photo is filed under ('' for an unpaired photo), the same reading as the Feed's. */
export function photoProjectId(document: JsonObject) {
  const owner = obj(document.owner);
  return str(obj(document.metadata).project_id || (str(owner.type) === "project" ? owner.id : ""));
}

/** What identifies the photo's pixels: a new file under the same id is embedded again, a new project or tag is not. */
export function photoSourceKey(document: JsonObject) {
  const original = obj(obj(document.variants).original);
  return [str(original.path), str(original.size_bytes), str(original.sha256 || document.sha256 || document.checksum), str(document.created_at)].join("|");
}

export function retryDelayMs(attempts: number) {
  return Math.min(24 * 3600_000, 60_000 * 4 ** Math.max(0, attempts - 1));
}

type Reader = (orgId: string, mediaId: string) => Promise<EmbeddingImage>;

/** The photo as sent to the provider: its 640 px rendition (the original for a small photo), as JPEG when needed. */
export async function readPhotoForEmbedding(orgId: string, mediaId: string): Promise<EmbeddingImage> {
  const { readMediaFile } = await import("../platform/storage.js");
  const file = await readMediaFile(orgId, mediaId, "thumb_640");
  const contentType = str(file.contentType).toLowerCase();
  if (SUPPORTED_TYPES.has(contentType) && file.bytes.length <= MAX_SEND_BYTES) return { bytes: file.bytes, contentType };
  const sharp = (await import("sharp")).default;
  const bytes = await sharp(file.bytes, { failOn: "none" }).rotate().resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return { bytes, contentType: "image/jpeg" };
}

/** After the provider fails as a whole, ticks wait (1 minute, doubling to 15) instead of calling it every few seconds. */
let pause = { until: 0, ms: 0 };
export function resetIndexPauseForTests() { pause = { until: 0, ms: 0 }; }

export type IndexTickResult = { state: "unavailable" | "not_configured" | "provider_unavailable" | "paused" | "idle" | "worked"; examined: number; embedded: number; failed: number; error?: string };

/**
 * Decides and embeds a batch of media. Returns the entries to save, or throws EmbedderUnavailableError (nothing
 * saved: the batch is tried again whole).
 */
export async function indexCandidates(candidates: IndexCandidate[], embedder: MediaEmbedder, read: Reader = readPhotoForEmbedding, now = Date.now()) {
  const entries: IndexEntry[] = [];
  const toEmbed: Array<{ candidate: IndexCandidate; base: IndexEntry }> = [];
  for (const candidate of candidates) {
    const document = candidate.document;
    const base: IndexEntry = {
      organization_id: candidate.organization_id, media_id: candidate.id, project_id: photoProjectId(document), model: embedder.model,
      source_key: photoSourceKey(document), status: "skipped", attempts: 0, next_attempt_at: null, error: "", media_updated_at: candidate.updated_at
    };
    if (!isSearchablePhoto(document)) { entries.push({ ...base, model: candidate.entry?.model || embedder.model, embedding: null }); continue; }
    const previous = candidate.entry;
    // Same pixels and model: keep the vector, take the new project (a move) and version.
    if (previous && previous.status === "indexed" && previous.model === embedder.model && previous.source_key === base.source_key) {
      entries.push({ ...base, status: "indexed" });
      continue;
    }
    toEmbed.push({ candidate, base: { ...base, attempts: previous?.status === "failed" && previous.source_key === base.source_key ? previous.attempts : 0 } });
  }
  for (let start = 0; start < toEmbed.length; start += BATCH) {
    const slice = toEmbed.slice(start, start + BATCH);
    const images = await Promise.all(slice.map(({ candidate }) => read(candidate.organization_id, candidate.id).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)))));
    const readable = slice.map((item, index) => ({ item, image: images[index]! })).filter(({ image }) => !(image instanceof Error)) as Array<{ item: typeof slice[number]; image: EmbeddingImage }>;
    // Each organization's pictures are embedded on their own, so the AI usage ledger charges each its own (docs/architecture/ai-usage.md).
    const byMedia = new Map<string, number[] | Error>();
    for (const organizationId of new Set(readable.map(({ item }) => item.candidate.organization_id))) {
      const own = readable.filter(({ item }) => item.candidate.organization_id === organizationId);
      const vectors = await withAiUsage({ organization_id: organizationId }, () => embedder.embedImages(own.map(({ image }) => image)));
      own.forEach(({ item }, index) => byMedia.set(item.candidate.id, vectors[index] || new Error("No embedding returned.")));
    }
    slice.forEach(({ candidate, base }, index) => {
      const outcome = images[index] instanceof Error ? images[index] as Error : byMedia.get(candidate.id)!;
      if (Array.isArray(outcome)) { entries.push({ ...base, status: "indexed", attempts: 0, embedding: outcome }); return; }
      const attempts = base.attempts + 1;
      entries.push(attempts >= MAX_ATTEMPTS
        ? { ...base, status: "skipped", attempts, error: outcome.message, embedding: null }
        : { ...base, status: "failed", attempts, error: outcome.message, next_attempt_at: new Date(now + retryDelayMs(attempts)).toISOString(), embedding: null });
    });
  }
  return entries;
}

/**
 * One worker tick: index what changed since the cursor (the whole library on the first run), then retry what is due.
 * Runs for at most `budgetMs` so a large first run is spread over ticks.
 */
export async function indexMediaTick(options: { store?: MediaIndexStore; embedder?: MediaEmbedder; read?: Reader; budgetMs?: number; batch?: number; log?: (message: string, detail?: unknown) => void } = {}): Promise<IndexTickResult> {
  const store = options.store || mediaIndexStore();
  const embedder = options.embedder || mediaEmbedder();
  const result: IndexTickResult = { state: "idle", examined: 0, embedded: 0, failed: 0 };
  if (!(await store.ready())) return { ...result, state: "unavailable" };
  if (!embedder.configured()) return { ...result, state: "not_configured" };
  if (Date.now() < pause.until) return { ...result, state: "paused" };
  const started = Date.now(), budget = options.budgetMs ?? 45_000, limit = options.batch ?? 64;
  const tally = (entries: IndexEntry[]) => {
    result.embedded += entries.filter((entry) => entry.status === "indexed" && Array.isArray(entry.embedding)).length;
    result.failed += entries.filter((entry) => entry.status === "failed").length;
  };
  try {
    let state = await store.readState();
    // A new model: walk everything again; rows of the old model are re-embedded as they are reached.
    if (state.model !== embedder.model) { state = { cursor: EPOCH, model: embedder.model }; await store.writeState(state); }
    while (Date.now() - started < budget) {
      const changed = await store.changedMedia(state.cursor, embedder.model, limit);
      if (!changed.length) break;
      const entries = await indexCandidates(changed, embedder, options.read);
      await store.save(entries);
      tally(entries);
      result.examined += changed.length;
      const last = changed.reduce((latest, row) => row.updated_at > latest ? row.updated_at : latest, state.cursor);
      if (last > state.cursor) { state = { ...state, cursor: last }; await store.writeState(state); }
      if (changed.length < limit) break;
    }
    if (Date.now() - started < budget) {
      const due = await store.dueRetries(limit);
      if (due.length) {
        const entries = await indexCandidates(due, embedder, options.read);
        await store.save(entries);
        tally(entries);
        result.examined += due.length;
      }
    }
  } catch (error) {
    if (!(error instanceof EmbedderUnavailableError)) throw error;
    pause = { ms: Math.min(15 * 60_000, Math.max(60_000, pause.ms * 2)), until: 0 };
    pause.until = Date.now() + pause.ms;
    options.log?.("Photo search indexing paused: the embedding provider is unavailable", { message: error.message, status: error.status, retry_in_ms: pause.ms });
    return { ...result, state: "provider_unavailable", error: error.message };
  }
  pause = { until: 0, ms: 0 };
  return { ...result, state: result.examined ? "worked" : "idle" };
}
