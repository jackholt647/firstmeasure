import { createHash } from "node:crypto";
import { badRequest } from "../platform/errors.js";
import { safeFetch, SafeFetchError } from "../platform/security/safe-fetch.js";
import type { JsonObject } from "../platform/storage.js";

// An `audio` field stores `{media_id}` of a recording in the record's own library. A plain URL written to one
// (a string or `{url}`) is fetched once on the server through safeFetch, kept as library media, and stored as
// that reference: the browser only ever plays our own copy through the media route, never a third-party URL.

export const AUDIO_MAX_BYTES = 60 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = {
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav",
  "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/ogg": "ogg", "audio/webm": "webm", "audio/flac": "flac"
};
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** The URL a value names when it is a URL rather than a library reference; empty otherwise. */
export function audioUrlOf(value: unknown) {
  const raw = typeof value === "string" ? value : !text(object(value).media_id) ? text(object(value).url) : "";
  return /^https?:\/\//i.test(raw.trim()) ? raw.trim() : "";
}

export function audioExtension(contentType: string) {
  return EXTENSIONS[contentType.split(";")[0]!.trim().toLowerCase()] || "audio";
}

/** Library media id for a recording kept from a source: stable, so a retry finds the copy already kept. */
export function audioMediaId(orgId: string, ownerType: string, ownerId: string, source: string) {
  return `media_audio_${createHash("sha256").update(JSON.stringify([orgId, ownerType, ownerId, source])).digest("hex").slice(0, 32)}`;
}

export type KeptAudio = { media: JsonObject; reference: { media_id: string } };

/**
 * Keeps audio bytes in an owner's library (once per `source`). Counted toward storage like any upload.
 */
export async function keepAudio(orgId: string, owner: { type: "project" | "contact"; id: string }, input: { source: string; bytes: Buffer; contentType: string; label?: string; metadata?: JsonObject }): Promise<KeptAudio> {
  const storage = await import("../platform/storage.js");
  const contentType = input.contentType.split(";")[0]!.trim().toLowerCase();
  if (!contentType.startsWith("audio/")) throw badRequest("audio_type", "That file is not audio.");
  if (!input.bytes.length || input.bytes.length > AUDIO_MAX_BYTES) throw badRequest("audio_size", "The recording is empty or too large.");
  const id = audioMediaId(orgId, owner.type, owner.id, input.source);
  const existing = await storage.readMediaMetadata(orgId, id).catch(() => null);
  const media = existing && text(object(existing.owner).id) === owner.id ? existing : await storage.storeMediaUpload(orgId, {
    id, ownerType: owner.type, ownerId: owner.id,
    slot: owner.type === "project" ? "photos" : "media", collection: owner.type === "project" ? "projects" : "customers",
    scope: owner.type === "project" ? "projects" : "contacts",
    fileName: `${(input.label || "recording").replace(/[^a-z0-9 _-]+/gi, "").trim().replace(/\s+/g, "-").toLowerCase() || "recording"}.${audioExtension(contentType)}`,
    contentType, bytes: input.bytes, thumbnails: false, compression: false,
    metadata: { ...object(input.metadata), label: input.label || "Recording", media_type: "audio", ...(owner.type === "project" ? { field: "photos", document_collection: "projects", document_id: owner.id } : {}), uploaded_at: new Date().toISOString() }
  });
  return { media: object(media), reference: { media_id: text(object(media).id) || id } };
}

/** Fetches a public audio URL (safeFetch: public addresses only, size and time limits) and keeps it. */
export async function importAudioUrl(orgId: string, owner: { type: "project" | "contact"; id: string }, url: string, label = "", headers: Record<string, string> = {}) {
  let fetched;
  try { fetched = await safeFetch(url, { accept: ["audio/"], maxBytes: AUDIO_MAX_BYTES, timeoutMs: 30_000, headers }); }
  catch (error) {
    if (error instanceof SafeFetchError) throw badRequest("audio_url", error.code === "content_type_not_allowed" ? "That address is not an audio file." : `The recording could not be fetched: ${error.message}`);
    throw badRequest("audio_url", "The recording could not be fetched.");
  }
  if (fetched.status < 200 || fetched.status >= 300) throw badRequest("audio_url", `The recording address answered ${fetched.status}.`);
  let host = ""; try { host = new URL(url).hostname; } catch { /* checked by safeFetch */ }
  return keepAudio(orgId, owner, { source: `url:${url}`, bytes: fetched.body, contentType: fetched.contentType, label, metadata: { source: "audio_url", source_host: host } });
}
