/**
 * A job's photos for a marketing piece (docs/architecture/marketing-suite.md, "Photos"): which may be offered, and which
 * are chosen by themselves. Nothing here reads anything of the job but its photos.
 */
import type { PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { list, obj, text, type PhotoRef, type PhotoSlot } from "./public-data.js";
import { mediaPrefix } from "./images.js";

export type ProjectPhoto = { media_id: string; label: string; taken_at: string; tags: string[]; thumb_url: string };

/** Maps, aerials, plans and paperwork say where a home is or whose it is; they are never offered. */
const NOT_A_PICTURE = /satellite|top.?down|aerial.?map|street.?view|street.?map|diagram|blueprint|measurement|receipt|invoice|document|scan|signature|map\b/i;

export function projectPhotos(orgId: string, project: JsonObject): ProjectPhoto[] {
  const seen = new Set<string>(), out: ProjectPhoto[] = [];
  for (const photo of list(project.photos).map(obj)) {
    const id = text(photo.media_id || photo.id), metadata = obj(photo.metadata), type = text(photo.content_type || photo.mime_type || metadata.mime_type);
    if (!id || seen.has(id) || photo.in_trash || photo.trashed_at || photo.deleted_at) continue;
    if (type && !/^image\//.test(type) || text(photo.media_type) && text(photo.media_type) !== "image" || /svg/.test(type)) continue;
    if (NOT_A_PICTURE.test([id, photo.source, metadata.source, metadata.category, photo.label, photo.file_name].map(text).join(" "))) continue;
    seen.add(id);
    out.push({ media_id: id, label: text(photo.label) || "Photo", taken_at: text(photo.taken_at || metadata.taken_at || photo.uploaded_at || metadata.uploaded_at), tags: [...list(photo.tags), ...list(metadata.tags)].map(text).filter(Boolean),
      thumb_url: `${mediaPrefix(orgId)}${encodeURIComponent(id)}/file?variant=thumb_320` });
  }
  return out;
}

const LOOKS: Record<string, { words: RegExp; search: string }> = {
  exterior: { words: /\b(front|exterior|outside|house|home|elevation|finished|complete[d]?|after|drone)\b/i, search: "the outside of a house from the front with its whole roof" },
  after: { words: /\b(after|finished|complete[d]?|final|new roof|done)\b/i, search: "a house with a finished new roof" },
  before: { words: /\b(before|old|damage[d]?|existing|worn|leak|missing)\b/i, search: "an old worn or damaged roof on a house" },
  detail: { words: /\b(detail|close.?up|shingles?|ridge|flashing|gutter)\b/i, search: "a close view of new roof shingles" }
};
const INSIDE = /\b(inside|interior|attic|ceiling|permit|paperwork|truck|plate|crew|person|selfie)\b/i;

/** Whether a before and an after are of two different homes: one the job's, the other the library's. */
/** Before and after pictures say "we did this roof": ours never show a roof the company did. */
export const stockAsFinished = (slots: PhotoSlot[], photos: Record<string, PhotoRef>) => slots.some((slot) => (slot.role === "before" || slot.role === "after") && !photos[slot.key]?.media_id);
export const mixedPair = (slots: PhotoSlot[], photos: Record<string, PhotoRef>) => {
  const own = (role: string) => { const slot = slots.find((entry) => entry.role === role); return slot ? !!photos[slot.key]?.media_id : null; };
  const before = own("before"), after = own("after");
  return before !== null && after !== null && before !== after;
};

/**
 * The best photo for each place, each used once: what it is labelled and tagged, what is in it (photo search, where it
 * is set up), and for a before and after, which was taken first. A place with nothing suitable keeps the library photo.
 */
export async function choosePhotos(ctx: PlatformAuthContext, projectId: string, photos: ProjectPhoto[], slots: PhotoSlot[]): Promise<Record<string, PhotoRef>> {
  const chosen: Record<string, PhotoRef> = {}, used = new Set<string>();
  if (!photos.length) return chosen;
  const { searchPhotos } = await import("../../media-search/search.js");
  const order = [...photos].sort((a, b) => a.taken_at.localeCompare(b.taken_at)), place = new Map(order.map((photo, index) => [photo.media_id, order.length > 1 ? index / (order.length - 1) : 0.5]));
  for (const slot of slots) {
    const look = LOOKS[slot.role] || LOOKS.exterior!;
    const found = await searchPhotos(ctx, { query: look.search, projectId, limit: 40 }).catch(() => null);
    const rank = new Map((found?.results || []).map((row, index, all) => [row.media_id, 1 - index / Math.max(1, all.length)]));
    const score = (photo: ProjectPhoto) => {
      const said = [photo.label.replace(/_/g, " "), ...photo.tags].join(" "), when = place.get(photo.media_id)!;
      return (look.words.test(said) ? 2 : 0) - (INSIDE.test(said) ? 3 : 0) + (rank.get(photo.media_id) || 0) * 1.5 + (slot.role === "before" ? 1 - when : slot.role === "after" || slot.role === "exterior" ? when : 0.5) * 0.8;
    };
    // An old roof, said to be one, stands only where the old roof goes.
    const fits = (photo: ProjectPhoto) => !used.has(photo.media_id) && (slot.role === "before" || !LOOKS.before!.words.test([photo.label.replace(/_/g, " "), ...photo.tags].join(" ")) || /\b(after|finished|new)\b/i.test(photo.label));
    const best = photos.filter(fits).map((photo) => ({ photo, score: score(photo) })).sort((a, b) => b.score - a.score)[0];
    // One photo of a job is not a before and an after.
    if (!best || best.score < 0 || (slot.role === "before" && photos.length < 2)) continue;
    used.add(best.photo.media_id);
    chosen[slot.key] = { media_id: best.photo.media_id };
  }
  // The library's "before" is another house: beside this job's "after" it would say something untrue.
  if (mixedPair(slots, chosen)) for (const slot of slots) if (slot.role === "after" || slot.role === "before") delete chosen[slot.key];
  return chosen;
}
