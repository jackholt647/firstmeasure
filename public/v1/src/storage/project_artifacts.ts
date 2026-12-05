import { recordStorageOperation } from "./storage_metrics.js";
import { beginArtifactWrite, finishArtifactWrite, catalogState, reconcileArtifactCatalog, catalogReadsEnabled } from "./artifact_catalog.js";
import {
  CopyObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { createReadStream } from "node:fs";

import { env } from "../config/env.js";
import { presignGetUrl } from "./presign.js";

export type ProjectArtifactEntry = {
  name: string;
  size: number;
  updated_at: string;
  etag?: string;
};

export type ProjectArtifactInventoryEntry = ProjectArtifactEntry & {
  project_id: string;
  key: string;
  etag: string;
};

export type ProjectArtifactHead = {
  exists: boolean;
  size: number;
  etag: string;
  checksum_sha256: string;
  metadata: Record<string, string>;
};

export type ProjectArtifactFileOptions = {
  size: number;
  sourceSha256: string;
  sourceMtimeMs: number;
  syncRunId: string;
};

const PROJECT_ARTIFACT_UPLOAD_ATTEMPTS = 6;
const PROJECT_ARTIFACT_UPLOAD_RETRY_BASE_MS = 250;
const PROJECT_ARTIFACT_UPLOAD_RETRY_MAX_MS = 5_000;

let spacesClient: S3Client | null = null;

export function isSpacesArtifactStorageEnabled() {
  return env.firstmeasureArtifactStorage === "spaces";
}

export function validateArtifactStorageConfiguration() {
  if (!isSpacesArtifactStorageEnabled()) return;
  const missing = [
    ["SPACES_ENDPOINT", env.spacesEndpoint],
    ["SPACES_REGION", env.spacesRegion],
    ["SPACES_BUCKET", env.spacesBucket],
    ["SPACES_ACCESS_KEY_ID", env.spacesAccessKeyId],
    ["SPACES_SECRET_ACCESS_KEY", env.spacesSecretAccessKey]
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) {
    throw new Error(`FIRSTMEASURE_ARTIFACT_STORAGE=spaces requires ${missing.join(", ")}.`);
  }
}

function client() {
  validateArtifactStorageConfiguration();
  if (spacesClient) return spacesClient;
  spacesClient = new S3Client({
    endpoint: env.spacesEndpoint,
    region: env.spacesRegion,
    forcePathStyle: env.spacesForcePathStyle,
    maxAttempts: 3,
    retryMode: "standard",
    credentials: {
      accessKeyId: env.spacesAccessKeyId,
      secretAccessKey: env.spacesSecretAccessKey
    }
  });
  spacesClient.middlewareStack.add((next, context) => async (args) => {
    const started = performance.now();
    try { const result = await next(args); recordStorageOperation(context.commandName || 'unknown', performance.now() - started); return result; }
    catch (error) { recordStorageOperation(context.commandName || 'unknown', performance.now() - started, error); throw error; }
  }, { step: 'finalizeRequest', priority: 'low', name: 'firstmeasureStorageMetrics' });
  return spacesClient;
}

function sharedPrefix() {
  return env.spacesPrefix ? `${env.spacesPrefix}/` : "";
}

function fallbackPrefix() {
  return env.spacesReadFallbackPrefix ? `${env.spacesReadFallbackPrefix}/` : "";
}

function overlayEnabled() {
  return Boolean(fallbackPrefix());
}

function objectKeyForPrefix(prefix: string, logicalKey: string) {
  const segments = String(logicalKey).replace(/\\/g, "/").split("/").filter(Boolean);
  if (!segments.length) throw new Error("Invalid shared object key.");
  return `${prefix}${segments.map((segment) => safeSegment(segment, "object key")).join("/")}`;
}

function tombstoneKey(logicalKey: string) {
  return objectKeyForPrefix(`${sharedPrefix()}__overlay_tombstones/`, logicalKey);
}

async function objectExists(key: string) {
  try {
    await client().send(new HeadObjectCommand({ Bucket: env.spacesBucket, Key: key }));
    return true;
  } catch (error) {
    if (isMissingObjectError(error)) return false;
    throw error;
  }
}

async function isTombstoned(logicalKey: string) {
  return overlayEnabled() && await objectExists(tombstoneKey(logicalKey));
}

async function clearTombstone(logicalKey: string) {
  if (!overlayEnabled()) return;
  await client().send(new DeleteObjectCommand({ Bucket: env.spacesBucket, Key: tombstoneKey(logicalKey) }));
}

async function writeTombstone(logicalKey: string) {
  if (!overlayEnabled()) return;
  await client().send(new PutObjectCommand({
    Bucket: env.spacesBucket,
    Key: tombstoneKey(logicalKey),
    Body: Buffer.alloc(0),
    Metadata: { "data-environment": env.dataEnvironment }
  }));
}

function safeSharedObjectKey(value: string) {
  return objectKeyForPrefix(sharedPrefix(), value);
}

async function putSharedObjectRaw(keyValue: string, content: Uint8Array | string, contentType = "application/octet-stream") {
  const key = safeSharedObjectKey(keyValue);
  const response = await client().send(new PutObjectCommand({
    Bucket: env.spacesBucket,
    Key: key,
    Body: typeof content === "string" ? Buffer.from(content, "utf8") : content,
    ContentType: contentType
  }));
  await clearTombstone(keyValue);
  return { etag: response.ETag || "", key, reference: `spaces://${env.spacesBucket}/${key}` };
}

export async function getSharedObject(keyValue: string) {
  const key = safeSharedObjectKey(keyValue);
  try {
    const response = await client().send(new GetObjectCommand({ Bucket: env.spacesBucket, Key: key }));
    if (!response.Body) return null;
    return Buffer.from(await response.Body.transformToByteArray());
  } catch (error) {
    if (isMissingObjectError(error)) {
      if (!overlayEnabled() || await isTombstoned(keyValue)) return null;
      try {
        const response = await client().send(new GetObjectCommand({
          Bucket: env.spacesBucket,
          Key: objectKeyForPrefix(fallbackPrefix(), keyValue)
        }));
        if (!response.Body) return null;
        return Buffer.from(await response.Body.transformToByteArray());
      } catch (fallbackError) {
        if (isMissingObjectError(fallbackError)) return null;
        throw fallbackError;
      }
    }
    throw error;
  }
}

/**
 * A presigned GET for one shared object: the browser reads it from the bucket itself. The caller has already decided
 * that whoever receives the URL may read this object; nothing here checks that. The overlay's fallback prefix is not
 * consulted, so an object that exists only there answers 404 at this URL (the caller keeps a route that reads it).
 */
export function presignSharedObjectGet(keyValue: string, options: { signedAt: Date; expiresSeconds: number; response?: Record<string, string> }) {
  validateArtifactStorageConfiguration();
  return presignGetUrl({
    endpoint: env.spacesEndpoint,
    region: env.spacesRegion,
    bucket: env.spacesBucket,
    key: safeSharedObjectKey(keyValue),
    accessKeyId: env.spacesAccessKeyId,
    secretAccessKey: env.spacesSecretAccessKey,
    forcePathStyle: env.spacesForcePathStyle,
    signedAt: options.signedAt,
    expiresSeconds: options.expiresSeconds,
    response: options.response
  });
}

async function deleteSharedObjectRaw(keyValue: string) {
  await client().send(new DeleteObjectCommand({
    Bucket: env.spacesBucket,
    Key: safeSharedObjectKey(keyValue)
  }));
  await writeTombstone(keyValue);
}

function safeSegment(value: string, label: string, lowercase = false) {
  const raw = lowercase ? String(value).trim().toLowerCase() : String(value).trim();
  if (!raw || raw === "." || raw === ".." || /[\x00-\x1f\x7f]/.test(raw)) throw new Error(`Invalid ${label}.`);
  if (lowercase && !/^[a-z0-9._-]+$/.test(raw)) throw new Error(`Invalid ${label}.`);
  return raw;
}

function safeObjectPath(value: string) {
  const segments = String(value).replace(/\\/g, "/").split("/").filter(Boolean);
  if (!segments.length) throw new Error("Invalid project artifact path.");
  return segments.map((segment) => safeSegment(segment, "artifact path")).join("/");
}

function projectPrefix(projectId: string) {
  return `${sharedPrefix()}projects/${safeSegment(projectId, "project id", true)}/`;
}

function fallbackProjectPrefix(projectId: string) {
  return `${fallbackPrefix()}projects/${safeSegment(projectId, "project id", true)}/`;
}

function logicalProjectArtifactKey(projectId: string, fileName: string) {
  return `projects/${safeSegment(projectId, "project id", true)}/${safeObjectPath(fileName)}`;
}

export function projectArtifactKey(projectId: string, fileName: string) {
  return `${projectPrefix(projectId)}${safeObjectPath(fileName)}`;
}

export function projectArtifactReference(projectId: string, fileName = "") {
  const key = fileName ? projectArtifactKey(projectId, fileName) : projectPrefix(projectId).replace(/\/$/, "");
  return isSpacesArtifactStorageEnabled() ? `spaces://${env.spacesBucket}/${key}` : key;
}

async function putProjectArtifactRaw(projectId: string, fileName: string, content: Uint8Array | string) {
  const key = projectArtifactKey(projectId, fileName);
  const response = await client().send(new PutObjectCommand({
    Bucket: env.spacesBucket,
    Key: key,
    Body: typeof content === "string" ? Buffer.from(content, "utf8") : content,
    ContentType: contentTypeFor(fileName)
  }));
  await clearTombstone(logicalProjectArtifactKey(projectId, fileName));
  return { etag: response.ETag || "", key, reference: `spaces://${env.spacesBucket}/${key}` };
}

async function putProjectArtifactFileRaw(
  projectId: string,
  fileName: string,
  filePath: string,
  options: ProjectArtifactFileOptions
) {
  const key = projectArtifactKey(projectId, fileName);
  let etag = "";
  const checksum = Buffer.from(options.sourceSha256, "hex").toString("base64");
  for (let attempt = 1; attempt <= PROJECT_ARTIFACT_UPLOAD_ATTEMPTS; attempt += 1) {
    // The AWS SDK cannot replay a consumed Node stream. Constructing the
    // command inside this loop gives every retry a fresh file descriptor and
    // stream while preserving the same idempotent object key and checksum.
    const body = createReadStream(filePath);
    try {
      const response = await client().send(new PutObjectCommand({
        Bucket: env.spacesBucket,
        Key: key,
        Body: body,
        ContentLength: options.size,
        ContentType: contentTypeFor(fileName),
        ChecksumSHA256: checksum,
        Metadata: {
          "source-sha256": options.sourceSha256,
          "source-size": String(options.size),
          "source-mtime-ms": String(Math.floor(options.sourceMtimeMs)),
          "sync-run-id": options.syncRunId,
          "data-environment": env.dataEnvironment
        }
      }));
      etag = response.ETag || "";
      await clearTombstone(logicalProjectArtifactKey(projectId, fileName));
      break;
    } catch (error) {
      body.destroy();
      if (attempt >= PROJECT_ARTIFACT_UPLOAD_ATTEMPTS || !isRetryableObjectUploadError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, objectUploadRetryDelayMs(attempt)));
    }
  }
  return { etag, key, reference: `spaces://${env.spacesBucket}/${key}` };
}

function isRetryableObjectUploadError(error: unknown) {
  const value = error as {
    name?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const status = Number(value?.$metadata?.httpStatusCode ?? 0);
  if (status) return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
  const name = String(value?.name ?? value?.code ?? "");
  if (["AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "NoSuchBucket"].includes(name)) return false;
  // Transport failures from a streaming request often surface from the SDK as
  // UnknownError without an HTTP status. Retrying here is safe because PUT to
  // this immutable key is idempotent and the next attempt opens a new stream.
  return true;
}

function objectUploadRetryDelayMs(attempt: number) {
  const exponential = Math.min(
    PROJECT_ARTIFACT_UPLOAD_RETRY_MAX_MS,
    PROJECT_ARTIFACT_UPLOAD_RETRY_BASE_MS * (2 ** Math.max(0, attempt - 1))
  );
  return exponential + Math.floor(Math.random() * Math.max(1, Math.floor(exponential / 4)));
}

async function getProjectArtifactVersion(projectId: string, fileName: string, range?: string) {
  const key = projectArtifactKey(projectId, fileName);
  const read = async (Key: string) => {
    const response = await client().send(new GetObjectCommand({ Bucket: env.spacesBucket, Key, ...(range ? { Range: range } : {}) }));
    if (!response.Body) return null;
    return { content: Buffer.from(await response.Body.transformToByteArray()), etag: response.ETag || "", contentRange: response.ContentRange || "" };
  };
  try {
    return await read(key);
  } catch (error) {
    if (isMissingObjectError(error)) {
      const logicalKey = logicalProjectArtifactKey(projectId, fileName);
      if (!overlayEnabled() || await isTombstoned(logicalKey)) return null;
      try {
        return await read(`${fallbackProjectPrefix(projectId)}${safeObjectPath(fileName)}`);
      } catch (fallbackError) {
        if (isMissingObjectError(fallbackError)) return null;
        throw fallbackError;
      }
    }
    throw error;
  }
}

// One byte range of an artifact, so a video seek reads only what it shows.
// start null asks for the last `end` bytes. Returns null when the artifact is
// missing and content null when the range lies outside it.
export async function getProjectArtifactRange(projectId: string, fileName: string, start: number | null, end: number | null) {
  const range = start === null ? `bytes=-${end}` : `bytes=${start}-${end ?? ""}`;
  try {
    const part = await getProjectArtifactVersion(projectId, fileName, range);
    if (!part) return null;
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(part.contentRange);
    if (!match) return { content: part.content, start: 0, end: part.content.length - 1, size: part.content.length };
    return { content: part.content, start: Number(match[1]), end: Number(match[2]), size: Number(match[3]) };
  } catch (error) {
    const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (value?.name !== "InvalidRange" && value?.$metadata?.httpStatusCode !== 416) throw error;
    const head = await headProjectArtifact(projectId, fileName);
    return head.exists ? { content: null, start: 0, end: 0, size: head.size } : null;
  }
}

export async function getProjectArtifact(projectId: string, fileName: string) {
  return (await getProjectArtifactVersion(projectId, fileName))?.content ?? null;
}

// Used after the authoritative catalog or a fresh LIST supplies the object version. Never
// reuse a body on age alone, and never cache errors or mutable parsed objects.
const detailJsonCache = new Map<string, { etag: string; content: Buffer }>();
const detailJsonPending = new Map<string, Promise<Buffer | null>>();
const DETAIL_JSON_CACHE_BYTES = 128 * 1024 * 1024;
const DETAIL_JSON_CACHE_ENTRIES = 12000;
let detailJsonCacheBytes = 0;

export async function readListedProjectJson(projectId: string, fileName: string, etag?: string) {
  const key = projectArtifactKey(projectId, fileName);
  const cached = detailJsonCache.get(key);
  if (etag && cached?.etag === etag) {
    detailJsonCache.delete(key); detailJsonCache.set(key, cached);
    return JSON.parse(cached.content.toString("utf8"));
  }
  const pendingKey = `${key}\0${etag || ""}`;
  let pending = detailJsonPending.get(pendingKey);
  if (!pending) {
    pending = (async () => {
      const result = await getProjectArtifactVersion(projectId, fileName);
      if (!result) return null;
      // Confirm it is JSON before retaining it. Cache under the GET's actual
      // ETag, not the listing's: a writer may change it between LIST and GET.
      JSON.parse(result.content.toString("utf8"));
      if (result.etag && result.content.length <= DETAIL_JSON_CACHE_BYTES / 4) {
        const old = detailJsonCache.get(key);
        if (old) { detailJsonCacheBytes -= old.content.length; detailJsonCache.delete(key); }
        detailJsonCache.set(key, result); detailJsonCacheBytes += result.content.length;
        while (detailJsonCacheBytes > DETAIL_JSON_CACHE_BYTES || detailJsonCache.size > DETAIL_JSON_CACHE_ENTRIES) {
          const oldestKey = detailJsonCache.keys().next().value!;
          detailJsonCacheBytes -= detailJsonCache.get(oldestKey)!.content.length;
          detailJsonCache.delete(oldestKey);
        }
      }
      return result.content;
    })();
    detailJsonPending.set(pendingKey, pending);
  }
  try {
    const content = await pending;
    return content ? JSON.parse(content.toString("utf8")) : null;
  } finally {
    if (detailJsonPending.get(pendingKey) === pending) detailJsonPending.delete(pendingKey);
  }
}

export async function headProjectArtifact(projectId: string, fileName: string): Promise<ProjectArtifactHead> {
  try {
    const response = await client().send(new HeadObjectCommand({
      Bucket: env.spacesBucket,
      Key: projectArtifactKey(projectId, fileName),
      ChecksumMode: "ENABLED"
    }));
    return {
      exists: true,
      size: Number(response.ContentLength ?? 0),
      etag: String(response.ETag ?? "").replace(/^"|"$/g, ""),
      checksum_sha256: String(response.ChecksumSHA256 ?? ""),
      metadata: Object.fromEntries(Object.entries(response.Metadata ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]))
    };
  } catch (error) {
    if (isMissingObjectError(error)) {
      const logicalKey = logicalProjectArtifactKey(projectId, fileName);
      if (overlayEnabled() && !await isTombstoned(logicalKey)) {
        try {
          const response = await client().send(new HeadObjectCommand({
            Bucket: env.spacesBucket,
            Key: `${fallbackProjectPrefix(projectId)}${safeObjectPath(fileName)}`,
            ChecksumMode: "ENABLED"
          }));
          return {
            exists: true,
            size: Number(response.ContentLength ?? 0),
            etag: String(response.ETag ?? "").replace(/^"|"$/g, ""),
            checksum_sha256: String(response.ChecksumSHA256 ?? ""),
            metadata: Object.fromEntries(Object.entries(response.Metadata ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]))
          };
        } catch (fallbackError) {
          if (!isMissingObjectError(fallbackError)) throw fallbackError;
        }
      }
      return { exists: false, size: 0, etag: "", checksum_sha256: "", metadata: {} };
    }
    throw error;
  }
}

async function deleteProjectArtifactRaw(projectId: string, fileName: string) {
  await client().send(new DeleteObjectCommand({
    Bucket: env.spacesBucket,
    Key: projectArtifactKey(projectId, fileName)
  }));
  await writeTombstone(logicalProjectArtifactKey(projectId, fileName));
}

async function listProjectArtifactsRaw(projectId: string, includeEtags = false): Promise<ProjectArtifactEntry[]> {
  const listAtPrefix = async (prefix: string) => {
    const files: ProjectArtifactEntry[] = [];
    let continuationToken: string | undefined;
    do {
      const response = await client().send(new ListObjectsV2Command({
        Bucket: env.spacesBucket,
        Prefix: prefix,
        ContinuationToken: continuationToken
      }));
      for (const object of response.Contents ?? []) {
        const key = String(object.Key ?? "");
        const name = key.startsWith(prefix) ? key.slice(prefix.length) : "";
        if (!name || name.includes("/")) continue;
        files.push({
          name,
          size: Number(object.Size ?? 0),
          updated_at: object.LastModified?.toISOString() ?? new Date(0).toISOString(),
          ...(includeEtags ? { etag: object.ETag || "" } : {})
        });
      }
      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (continuationToken);
    return files;
  };

  const fallback = overlayEnabled() ? await listAtPrefix(fallbackProjectPrefix(projectId)) : [];
  const primary = await listAtPrefix(projectPrefix(projectId));
  const merged = new Map(fallback.map((entry) => [entry.name, entry]));
  for (const entry of primary) merged.set(entry.name, entry);
  if (overlayEnabled()) {
    for (const name of [...merged.keys()]) {
      if (await isTombstoned(logicalProjectArtifactKey(projectId, name))) merged.delete(name);
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listProjectArtifactInventory(): Promise<ProjectArtifactInventoryEntry[]> {
  const prefix = `${sharedPrefix()}projects/`;
  const files: ProjectArtifactInventoryEntry[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await client().send(new ListObjectsV2Command({
      Bucket: env.spacesBucket,
      Prefix: prefix,
      ContinuationToken: continuationToken
    }));
    for (const object of response.Contents ?? []) {
      const key = String(object.Key ?? "");
      const relative = key.startsWith(prefix) ? key.slice(prefix.length) : "";
      const separator = relative.indexOf("/");
      if (separator <= 0 || separator === relative.length - 1) continue;
      files.push({
        project_id: relative.slice(0, separator),
        name: relative.slice(separator + 1),
        key,
        size: Number(object.Size ?? 0),
        etag: String(object.ETag ?? "").replace(/^"|"$/g, ""),
        updated_at: object.LastModified?.toISOString() ?? new Date(0).toISOString()
      });
    }
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  return files;
}

export async function checkProjectArtifactStorage(timeoutMs = env.readinessDependencyTimeoutMs) {
  if (!isSpacesArtifactStorageEnabled()) return { ok: true, mode: "local" as const };
  validateArtifactStorageConfiguration();
  await client().send(new ListObjectsV2Command({
    Bucket: env.spacesBucket,
    Prefix: env.spacesPrefix ? `${env.spacesPrefix}/` : undefined,
    MaxKeys: 1
  }), { abortSignal: AbortSignal.timeout(Math.max(250, timeoutMs)) });
  if (overlayEnabled()) {
    await client().send(new ListObjectsV2Command({
      Bucket: env.spacesBucket,
      Prefix: fallbackPrefix(),
      MaxKeys: 1
    }), { abortSignal: AbortSignal.timeout(Math.max(250, timeoutMs)) });
  }
  return { ok: true, mode: "spaces" as const };
}

function isMissingObjectError(error: unknown) {
  const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return value?.name === "NoSuchKey" || value?.name === "NotFound" || value?.$metadata?.httpStatusCode === 404;
}

function contentTypeFor(fileName: string) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".tif") || lower.endsWith(".tiff")) return "image/tiff";
  if (lower.endsWith(".xml")) return "application/xml";
  return "application/octet-stream";
}

async function catalogWrite<T>(projectId: string, fileName: string, write: () => Promise<T>, metadata: (result: T) => ProjectArtifactEntry | null) {
  const lease = await beginArtifactWrite(projectId);
  try {
    const result = await write();
    await finishArtifactWrite(lease, fileName, fileName.includes('/') ? undefined : metadata(result));
    return result;
  } catch (error) {
    await finishArtifactWrite(lease, fileName).catch(() => undefined);
    throw error;
  }
}
export async function putProjectArtifact(projectId: string, fileName: string, content: Uint8Array | string) {
  return catalogWrite(projectId, fileName, () => putProjectArtifactRaw(projectId, fileName, content), result => ({
    name: fileName, size: typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength,
    updated_at: new Date().toISOString(), etag: result.etag
  }));
}
export async function putProjectArtifactFile(projectId: string, fileName: string, filePath: string, options: ProjectArtifactFileOptions) {
  return catalogWrite(projectId, fileName, () => putProjectArtifactFileRaw(projectId, fileName, filePath, options), result => ({
    name: fileName, size: options.size, updated_at: new Date().toISOString(), etag: result.etag
  }));
}
export async function deleteProjectArtifact(projectId: string, fileName: string) {
  return catalogWrite(projectId, fileName, () => deleteProjectArtifactRaw(projectId, fileName), () => null);
}
export async function listProjectArtifacts(projectId: string, includeEtags = false, reconcile = false): Promise<ProjectArtifactEntry[]> {
  const state = await catalogState(projectId);
  const files = catalogReadsEnabled() && state?.ready && !reconcile ? state.files : await listProjectArtifactsRaw(projectId, true);
  if (!state?.ready || reconcile) await reconcileArtifactCatalog(projectId, state, files);
  return includeEtags ? files : files.map(({name,size,updated_at}) => ({name,size,updated_at}));
}

export async function putSharedObject(keyValue: string, content: Uint8Array | string, contentType = 'application/octet-stream') {
  const match = /^projects\/([^/]+)\/(.+)$/.exec(keyValue);
  if (!match) return putSharedObjectRaw(keyValue, content, contentType);
  return catalogWrite(match[1]!, match[2]!, () => putSharedObjectRaw(keyValue, content, contentType), result => ({
    name: match[2]!, size: typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength,
    updated_at: new Date().toISOString(), etag: result.etag
  }));
}
export async function deleteSharedObject(keyValue: string) {
  const match = /^projects\/([^/]+)\/(.+)$/.exec(keyValue);
  if (!match) return deleteSharedObjectRaw(keyValue);
  return catalogWrite(match[1]!, match[2]!, () => deleteSharedObjectRaw(keyValue), () => null);
}

/**
 * Every shared object under one logical prefix (`platform/organizations/<org>/media/`, `projects/<order id>/`), copied
 * server-side to another prefix: copying an organization (platform/org-copy). The source objects are only read. A
 * file `rewrite` matches (JSON, XML) is read and written again with its text rewritten; every other object is a
 * server-side copy. Returns how many were copied.
 */
export async function copySharedObjectPrefix(fromPrefix: string, toPrefix: string, concurrency = 24, rewrite?: { test: (key: string) => boolean; apply: (text: string) => string }) {
  const from = objectKeyForPrefix(sharedPrefix(), fromPrefix) + "/";
  const to = objectKeyForPrefix(sharedPrefix(), toPrefix) + "/";
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await client().send(new ListObjectsV2Command({ Bucket: env.spacesBucket, Prefix: from, ContinuationToken: continuationToken }));
    for (const object of response.Contents ?? []) if (object.Key) keys.push(object.Key);
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const key = keys[next++]!;
      const destination = to + key.slice(from.length);
      if (rewrite?.test(key)) {
        const response = await client().send(new GetObjectCommand({ Bucket: env.spacesBucket, Key: key }));
        const text = Buffer.from(await response.Body!.transformToByteArray()).toString("utf8");
        await client().send(new PutObjectCommand({ Bucket: env.spacesBucket, Key: destination, Body: Buffer.from(rewrite.apply(text), "utf8"), ContentType: response.ContentType || "application/octet-stream" }));
      } else {
        await client().send(new CopyObjectCommand({ Bucket: env.spacesBucket, CopySource: `${env.spacesBucket}/${key.split("/").map(encodeURIComponent).join("/")}`, Key: destination }));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, keys.length) }, worker));
  return keys.length;
}

/** Every shared object under one logical prefix, deleted (a copied organization being removed). */
export async function deleteSharedObjectPrefix(prefixValue: string, concurrency = 24) {
  const prefix = objectKeyForPrefix(sharedPrefix(), prefixValue) + "/";
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await client().send(new ListObjectsV2Command({ Bucket: env.spacesBucket, Prefix: prefix, ContinuationToken: continuationToken }));
    for (const object of response.Contents ?? []) if (object.Key) keys.push(object.Key);
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  let next = 0;
  const worker = async () => { while (next < keys.length) await client().send(new DeleteObjectCommand({ Bucket: env.spacesBucket, Key: keys[next++]! })); };
  await Promise.all(Array.from({ length: Math.min(concurrency, keys.length) }, worker));
  return keys.length;
}
