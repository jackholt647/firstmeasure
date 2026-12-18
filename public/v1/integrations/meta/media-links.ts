import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../src/config/env.js";
import { forbidden } from "../../platform/errors.js";

// Meta, Instagram and Threads take a post's photos and video by URL: their servers fetch the file. A social media
// link is that URL: one upload of one organization, signed for one hour, read without a session
// (`GET /v1/integrations/social-media/:orgId/:mediaId`). It is made only for an upload `inspectPost` has just
// checked, for a publisher about to post it, and serves only the three types posts allow.

const TTL_SECONDS = 3600;
export const SOCIAL_MEDIA_TYPES = new Set(["image/jpeg", "image/png", "video/mp4"]);
const SAFE = /^[A-Za-z0-9_-]{1,128}$/;

function key() {
  return createHmac("sha256", env.platformSessionSecret).update("social-media-link-v1").digest();
}
function signature(orgId: string, mediaId: string, expires: number) {
  return createHmac("sha256", key()).update(`${orgId}\n${mediaId}\n${expires}`).digest("base64url");
}

export function publicOrigin() {
  return String(process.env.CONNECTIONS_PUBLIC_ORIGIN || "").trim().replace(/\/$/, "");
}

export function socialMediaUrl(orgId: string, mediaId: string, now = Date.now()) {
  if (!SAFE.test(orgId) || !SAFE.test(mediaId)) throw forbidden("social_media_link", "This upload cannot be shared.");
  const origin = publicOrigin();
  if (!/^https:\/\//.test(origin)) throw forbidden("social_media_link", "Posting media needs this server's public address (CONNECTIONS_PUBLIC_ORIGIN).");
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  return `${origin}/v1/integrations/social-media/${encodeURIComponent(orgId)}/${encodeURIComponent(mediaId)}?exp=${expires}&sig=${signature(orgId, mediaId, expires)}`;
}

export function socialMediaLinkValid(orgId: string, mediaId: string, exp: unknown, sig: unknown, now = Date.now()) {
  const expires = Number(exp), given = String(sig ?? "");
  if (!SAFE.test(orgId) || !SAFE.test(mediaId) || !Number.isInteger(expires) || expires < now / 1000 || expires > now / 1000 + TTL_SECONDS + 60 || !given) return false;
  const expected = signature(orgId, mediaId, expires);
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
