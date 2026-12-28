// A picture a person puts in an email they write (libraries/message-editor): kept as their own file, and given an
// address a customer's mail program can open without signing in. The address is signed for that one picture.

import { createHmac, timingSafeEqual } from "node:crypto";

import { env } from "../src/config/env.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { readMediaFile, readMediaMetadata } from "../platform/storage.js";

const RASTER = /^image\/(jpeg|png|gif)$/;
const MAX_BYTES = 5 * 1024 * 1024;

const signature = (orgId: string, mediaId: string) => createHmac("sha256", env.platformSessionSecret).update(`${orgId}:${mediaId}:email-image`).digest("base64url");

/** The address of a picture this person has just added to an email. */
export async function emailImageUrl(orgId: string, mediaId: string, userId: string) {
  const media = await readMediaMetadata(orgId, mediaId);
  const owner = media.owner && typeof media.owner === "object" ? media.owner as Record<string, unknown> : {};
  if (owner.type !== "user" || owner.id !== userId || owner.slot !== "email_image") throw forbidden("email_image_owner", "Choose a picture you added to this email.");
  if (!RASTER.test(String(media.content_type)) || Number(media.size_bytes) > MAX_BYTES) throw badRequest("invalid_email_image", "Choose a JPG, PNG or GIF under 5 MB.");
  return `${env.publicBaseUrl.replace(/\/+$/, "")}/v1/comms/public/email-images/${encodeURIComponent(orgId)}/${encodeURIComponent(mediaId)}/${signature(orgId, mediaId)}`;
}

/** The picture behind such an address, for anyone who holds it. */
export async function readEmailImage(orgId: string, mediaId: string, token: string) {
  const expected = Buffer.from(signature(orgId, mediaId)), actual = Buffer.from(token);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw forbidden("invalid_email_image_link", "This picture link is not valid.");
  const file = await readMediaFile(orgId, mediaId);
  if (!RASTER.test(file.contentType)) throw forbidden("invalid_email_image", "This is not a picture.");
  return file;
}
