import type { FastifyReply, FastifyRequest } from "fastify";

const cleanText = (value: unknown) => String(value ?? "").trim();

/* Serves stored media inline with HTTP range support.
 *
 * Without ranges a browser reports an empty `seekable` range for <video>, so
 * scrubbing snaps back to zero and canvas-based tools (the video editor) read
 * nothing. Always advertise Accept-Ranges and honour a single byte range. */
export function sendInlineMediaFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: { bytes: Buffer; contentType: string; fileName: unknown }
) {
  const bytes = file.bytes;
  const total = bytes.length;
  reply.header("Content-Type", file.contentType);
  reply.header("Content-Disposition", `inline; filename="${String(file.fileName).replace(/"/g, "")}"`);
  reply.header("Accept-Ranges", "bytes");

  const rangeHeader = cleanText((request.headers as Record<string, unknown>)?.range);
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
  if (!match || !total) {
    reply.header("Content-Length", String(total));
    return reply.send(bytes);
  }

  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  const hasStart = startText !== "";
  const hasEnd = endText !== "";
  if (!hasStart && !hasEnd) {
    reply.header("Content-Length", String(total));
    return reply.send(bytes);
  }

  // "bytes=-N" asks for the trailing N bytes.
  let start = hasStart ? Number.parseInt(startText, 10) : total - Number.parseInt(endText, 10);
  let end = hasStart ? (hasEnd ? Number.parseInt(endText, 10) : total - 1) : total - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    reply.header("Content-Length", String(total));
    return reply.send(bytes);
  }
  start = Math.max(0, start);
  end = Math.min(total - 1, end);
  if (start > end) {
    reply.code(416);
    reply.header("Content-Range", `bytes */${total}`);
    return reply.send();
  }

  reply.code(206);
  reply.header("Content-Range", `bytes ${start}-${end}/${total}`);
  reply.header("Content-Length", String(end - start + 1));
  return reply.send(bytes.subarray(start, end + 1));
}
