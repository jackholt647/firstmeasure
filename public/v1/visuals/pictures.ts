/**
 * Where a page gets one of the organization's own pictures or videos.
 *
 * A signed-in page asks the media route. A customer's page has no session: there the link is the credential, so every
 * address in what the presentation answers is the presentation's own (`/v1/document-modules/public/presentations/:token/
 * media/:mediaId`), which gives out what that presentation shows and nothing else (documents/modules/presentation-media.ts).
 */
export const organizationMediaUrl = (orgId: string, mediaId: string, variant = "") =>
  `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(mediaId)}/file${variant ? `?variant=${encodeURIComponent(variant)}` : ""}`;

const MEDIA_ID = /^[A-Za-z0-9_-]{1,160}$/, MEDIA_URL = /^(?:https?:\/\/[^/?#]+)?(?:\.\.)?\/v1\/platform\/organizations\/([^/?#]+)\/media\/([^/?#]+)\/file(?:\?([^#]*))?$/;
/** The organization's own media an address points at, or null. */
export function mediaInUrl(value: unknown, orgId: string) {
  const found = typeof value === "string" && value.length < 2000 ? MEDIA_URL.exec(value) : null;
  if (!found || decodeURIComponent(found[1]!) !== orgId || !MEDIA_ID.test(found[2]!)) return null;
  return { id: found[2]!, variant: new URLSearchParams(found[3] || "").get("variant") || "" };
}

/** Every media id in a value: `media_id` fields and the organization's own media addresses. */
export function mediaShown(value: unknown, orgId: string, found = new Set<string>()) {
  if (typeof value === "string") { const media = mediaInUrl(value, orgId); if (media) found.add(media.id); }
  else if (Array.isArray(value)) value.forEach((entry) => mediaShown(entry, orgId, found));
  else if (value && typeof value === "object") for (const [key, entry] of Object.entries(value)) {
    if (key === "media_id" && typeof entry === "string" && MEDIA_ID.test(entry)) found.add(entry);
    else mediaShown(entry, orgId, found);
  }
  return found;
}

/** The value with the organization's own media addresses replaced by `address(id, variant)`. */
export function withMediaAddresses<T>(value: T, orgId: string, address: (id: string, variant: string) => string): T {
  if (typeof value === "string") { const media = mediaInUrl(value, orgId); return (media ? address(media.id, media.variant) : value) as T; }
  if (Array.isArray(value)) return value.map((entry) => withMediaAddresses(entry, orgId, address)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withMediaAddresses(entry, orgId, address)])) as T;
  return value;
}
