/**
 * Images read straight from storage (docs/architecture/media-direct.md).
 *
 * A media record that has just been authorized for someone can carry short-lived signed URLs for its image variants,
 * so the browser reads the bytes from the bucket and not through this process. Nothing here decides who may see a
 * record: every caller mints only after the same check its route already makes, for the organization that check
 * was made in.
 *
 * - URLs are signed at the start of a time window, so every read inside the window returns the same URL and the
 *   browser keeps what it fetched. A URL works for two windows from its start, so one handed out at the end of a
 *   window still has a whole window left.
 * - Only raster images, and for a `<video>` element on a customer's presentation its video. Anything a browser could run (SVG, HTML) or that is served as a download keeps its route.
 * - Receipts keep their route (never kept by a browser), and so does everything while the person's organization has
 *   offline on: the service worker saves pictures by reading them from the API, which it cannot do across origins
 *   until the bucket allows it.
 */
import type { FastifyRequest } from "fastify";
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { isSpacesArtifactStorageEnabled, presignSharedObjectGet } from "../src/storage/project_artifacts.js";
import { isReceiptMedia } from "./media_access.js";
import { mediaFileCaching, mediaVariantEntry } from "./media_variants.js";
import { offlineHostEnabled, OFFLINE_FLAG } from "./offline/switch.js";

type JsonObject = Record<string, unknown>;
const asObject = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

/** Variants a record's `direct_urls` names. `display` is the screen-sized copy, or the original when there is none. */
export const DIRECT_URL_VARIANTS = ["thumb_160", "thumb_320", "thumb_640", "display", "original"];
const RASTER_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

type Signer = (key: string, options: { signedAt: Date; expiresSeconds: number; response: Record<string, string> }) => string;
let signerOverride: Signer | null = null;
/** Tests only: stands in for the bucket's signer (file storage has no bucket). Null restores the real one. */
export function setMediaDirectSignerForTests(signer: Signer | null) { signerOverride = signer; }

/** `MEDIA_DIRECT_URLS=off` turns direct URLs and redirects off on a host; `on` forces them where a read fallback prefix is set. Otherwise on wherever media lives in the bucket. */
export function directMediaEnabled() {
  if (["off", "0", "false"].includes(text(process.env.MEDIA_DIRECT_URLS).toLowerCase())) return false;
  if (signerOverride) return true;
  // A host that also reads objects from a fallback prefix (dev's overlay) has media a signed URL for the main prefix
  // cannot reach: the picture would answer 404 at storage. Such a host keeps the file route unless it says "on".
  if (text(process.env.SPACES_READ_FALLBACK_PREFIX) && text(process.env.MEDIA_DIRECT_URLS).toLowerCase() !== "on") return false;
  return isFirstMeasurePostgresEnabled() && isSpacesArtifactStorageEnabled();
}

/** The signing window in seconds (`MEDIA_DIRECT_URL_WINDOW_SECONDS`, 5 minutes to 1 day, default 1 hour). */
export function directUrlWindowSeconds() {
  const value = Number(process.env.MEDIA_DIRECT_URL_WINDOW_SECONDS);
  return Number.isFinite(value) && value > 0 ? Math.max(300, Math.min(86400, Math.floor(value))) : 3600;
}

/** The window `now` falls in: when it started, how long its URLs work, and how long until the next one starts. */
export function directUrlWindow(now = Date.now()) {
  const seconds = directUrlWindowSeconds();
  const start = Math.floor(now / 1000 / seconds) * seconds;
  return { signedAt: new Date(start * 1000), expiresSeconds: seconds * 2, secondsLeft: Math.max(1, start + seconds - Math.floor(now / 1000)) };
}

/**
 * Whether this caller is given direct URLs at all. `ctx` is the session's auth context, or null for a caller without
 * one (a customer portal link, public branding). Off while the person's organization has offline on.
 */
export function directMediaFor(ctx: { capabilities?: { effectiveByKey?: Record<string, unknown> } } | null | undefined) {
  if (!directMediaEnabled()) return false;
  if (ctx && offlineHostEnabled() && ctx.capabilities?.effectiveByKey?.[OFFLINE_FLAG] === true) return false;
  return true;
}

function mediaKey(orgId: string, mediaId: string, relativePath: string) {
  const safe = (value: string) => /^[A-Za-z0-9_-]+$/.test(value);
  if (!safe(orgId) || !safe(mediaId)) return "";
  if (!relativePath || relativePath.includes("..") || relativePath.startsWith("/") || relativePath.includes("\\")) return "";
  return `platform/organizations/${orgId}/media/${mediaId}/${relativePath}`;
}

/**
 * A signed URL for one variant of a record the caller has already been allowed to read in `orgId`, or "" when this
 * variant is not served directly. The key is built from `orgId` and the record's own id and path, and a record that
 * names another organization is refused, so a URL can only ever point inside the organization that was checked.
 */
export function mediaDirectUrl(orgId: string, metadataValue: unknown, variant = "original", options: { urlRevision?: string; now?: number } = {}) {
  if (!directMediaEnabled()) return "";
  const metadata = asObject(metadataValue);
  const organizationId = text(orgId);
  if (!organizationId || (text(metadata.organization_id) && text(metadata.organization_id) !== organizationId)) return "";
  if (isReceiptMedia(metadata)) return "";
  const entry = mediaVariantEntry(metadata, variant);
  const contentType = text(entry.content_type || metadata.content_type).toLowerCase();
  if (!RASTER_TYPES.has(contentType)) return "";
  const caching = mediaFileCaching(metadata, variant, text(options.urlRevision));
  const key = mediaKey(organizationId, text(metadata.id), text(entry.path));
  if (!caching || !key) return "";
  const window = directUrlWindow(options.now);
  const sign = signerOverride || presignSharedObjectGet;
  try {
    return sign(key, { signedAt: window.signedAt, expiresSeconds: window.expiresSeconds, response: { "response-cache-control": caching.cacheControl, "response-content-type": contentType } });
  } catch {
    return "";
  }
}

const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
/**
 * A signed URL for a video a `<video>` element on a customer's presentation plays, or "": the bucket answers the many
 * small ranges a phone asks for, where this process would read the whole file for each. Same rules as a picture's: the
 * caller has checked the record for this organization, nothing is stored, and the type is fixed, so it can only play.
 */
export function mediaDirectVideoUrl(request: FastifyRequest, orgId: string, metadataValue: unknown, options: { now?: number } = {}) {
  const headers = (request.headers || {}) as Record<string, unknown>, metadata = asObject(metadataValue), organizationId = text(orgId);
  if (!directMediaFor(null) || text(headers["sec-fetch-dest"]).toLowerCase() !== "video" || text(headers["sec-fetch-mode"]).toLowerCase() !== "no-cors") return "";
  if (!organizationId || (text(metadata.organization_id) && text(metadata.organization_id) !== organizationId) || isReceiptMedia(metadata)) return "";
  const entry = mediaVariantEntry(metadata, "original"), contentType = text(entry.content_type || metadata.content_type).toLowerCase().split(";")[0]!, key = mediaKey(organizationId, text(metadata.id), text(entry.path));
  if (!VIDEO_TYPES.has(contentType) || !key) return "";
  const window = directUrlWindow(options.now);
  try { return (signerOverride || presignSharedObjectGet)(key, { signedAt: window.signedAt, expiresSeconds: window.expiresSeconds, response: { "response-content-type": contentType } }); } catch { return ""; }
}

/** `{ thumb_320: url, ... }` for the variants served directly; empty when none are. */
export function mediaDirectUrls(orgId: string, metadata: unknown, options: { now?: number } = {}) {
  const urls: Record<string, string> = {};
  if (!directMediaEnabled()) return urls;
  for (const variant of DIRECT_URL_VARIANTS) {
    const url = mediaDirectUrl(orgId, metadata, variant, options);
    if (url) urls[variant] = url;
  }
  return urls;
}

/**
 * The record with `direct_urls` added, for a caller the route has already allowed to read it. Records whose file
 * route makes a check of its own that a list does not (a post's attachment, which follows the post) get none.
 */
export function withDirectUrls<T>(orgId: string, record: T, ctx: Parameters<typeof directMediaFor>[0], options: { now?: number } = {}): T {
  if (!directMediaFor(ctx)) return record;
  const metadata = asObject(record);
  if (text(asObject(metadata.metadata).feed_root_id) && text(asObject(metadata.owner).type).toLowerCase() === "channel") return record;
  const urls = mediaDirectUrls(orgId, metadata, options);
  if (!Object.keys(urls).length) return record;
  const window = directUrlWindow(options.now);
  // `direct_urls_until`: when they stop working (seconds since 1970), the same for every read in the window.
  return { ...(record as object), direct_urls: urls, direct_urls_until: Math.floor(window.signedAt.getTime() / 1000) + window.expiresSeconds } as T;
}

/**
 * Whether a file request is a plain picture in a page: `<img src>` or a CSS image, which never reads the bytes.
 * Only those are redirected. A `fetch`, an `<img crossorigin>` (a canvas), a video, a range read and any client that
 * does not say what it is doing keep getting the bytes from this route, because the bucket answers no CORS headers.
 */
export function isPlainImageRequest(request: FastifyRequest) {
  const headers = request.headers as Record<string, unknown>;
  return text(headers["sec-fetch-dest"]).toLowerCase() === "image" && text(headers["sec-fetch-mode"]).toLowerCase() === "no-cors" && !text(headers.range);
}

/**
 * Where to send a plain picture request for a record whose access the route has finished checking, or null to
 * answer with the bytes. The redirect itself is kept until the window turns only where the variant can never mean
 * other bytes (mediaFileCaching); otherwise the browser asks this route again each time and gets the current file.
 */
export function mediaFileRedirect(request: FastifyRequest, orgId: string, metadata: unknown, variant: string, ctx: Parameters<typeof directMediaFor>[0], urlRevision = "") {
  if (!isPlainImageRequest(request) || !directMediaFor(ctx)) return null;
  const location = mediaDirectUrl(orgId, metadata, variant, { urlRevision });
  if (!location) return null;
  const caching = mediaFileCaching(metadata, variant, urlRevision);
  const kept = !!caching && /immutable/.test(caching.cacheControl);
  return { location, cacheControl: kept ? `private, max-age=${directUrlWindow().secondsLeft}` : "private, no-cache" };
}
