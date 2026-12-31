// A picture, video or file on a customer's presentation page. The link is the credential, as for the rest of that page:
// only what this presentation shows is given out (presentation-service.ts, publicPresentationMedia), a picture and a
// played video from storage by a signed address, anything else through here with ranges.
import type { FastifyReply, FastifyRequest } from "fastify";
import { notFound } from "../../platform/errors.js";
import { isDisputeEvidenceMedia, isReceiptMedia } from "../../platform/media_access.js";
import { mediaDirectVideoUrl, mediaFileRedirect } from "../../platform/media_direct.js";
import { sendInlineMediaFile } from "../../platform/media_send.js";
import { mediaVariantEntry } from "../../platform/media_variants.js";
import { readMediaFile, readMediaMetadata, type JsonObject } from "../../platform/storage.js";
import { publicPresentationMedia } from "./presentation-service.js";

const missing = () => notFound("presentation_media_not_found", "This is not part of the presentation.");
/** What may run in a page is only ever downloaded. */
const PLAYS_OR_SHOWS = /^(image\/(jpeg|png|webp|gif|avif)|video\/|audio\/|application\/pdf$)/i;

export async function sendPresentationMedia(request: FastifyRequest, reply: FastifyReply, token: string, mediaId: string) {
  const query = (request.query || {}) as Record<string, unknown>;
  const { organizationId } = await publicPresentationMedia(token, mediaId, String(query.played || "").slice(0, 160));
  const metadata = await readMediaMetadata(organizationId, mediaId).catch(() => null) as JsonObject | null;
  if (!metadata || metadata.deleted_at || isReceiptMedia(metadata) || isDisputeEvidenceMedia(metadata)) throw missing();
  const asked = String(query.variant || "original"), variant = Object.keys(mediaVariantEntry(metadata, asked)).length ? asked : "original";
  const location = mediaFileRedirect(request, organizationId, metadata, variant, null)?.location || mediaDirectVideoUrl(request, organizationId, metadata);
  void reply.header("Referrer-Policy", "no-referrer").header("X-Content-Type-Options", "nosniff");
  if (location) return reply.header("Cache-Control", "private, no-cache").header("Vary", "Sec-Fetch-Dest, Sec-Fetch-Mode").redirect(location, 302);
  const file = await readMediaFile(organizationId, mediaId, variant).catch(() => { throw missing(); });
  void reply.header("Cache-Control", "private, max-age=300");
  if (PLAYS_OR_SHOWS.test(file.contentType)) return sendInlineMediaFile(request, reply, file);
  return reply.header("Content-Type", "application/octet-stream").header("Content-Disposition", `attachment; filename="${String(file.fileName).replace(/[\r\n"\\/]+/g, "_")}"`).send(file.bytes);
}
