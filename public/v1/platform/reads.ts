import type { FastifyInstance, FastifyRequest } from "fastify";
import { requirePlatformAuth } from "./auth.js";
import { badRequest } from "./errors.js";
import { requestPrincipal } from "./security/principal.js";
import { isCoveredUrl } from "./security/route-access.js";
import { serviceInject } from "./security/service.js";

/**
 * Several reads in one request (docs/architecture/shared-reads.md).
 *
 * `GET /v1/platform/reads?paths=[...]` answers a list of GET paths the page would otherwise ask for one by one: what a
 * portal document reads when it starts, or one card per project in a list. Each part is made by calling that path's
 * own route in this process with the caller's own credentials, so a part is exactly what its route returns and each
 * route's own authorization decides it: a part the caller may not read is returned as that route's refusal.
 *
 * Only the read routes listed here are accepted. A route belongs on the list when it is a plain JSON GET that a page
 * asks for many of at once; never a stream, a file, or a route that signs anyone in or out.
 */
export const READS_MAX_PATHS = 40;
const MAX_PATH_LENGTH = 600;
const MAX_PART_BYTES = 4 * 1024 * 1024;
const AT_ONCE = 6;

const ORG = "/v1/platform/organizations/:id";
const READ_ROUTES = [
  // What a portal document asks for when it starts.
  "/v1/platform/me",
  "/v1/platform/me/localization",
  "/v1/platform/me/preferences",
  "/v1/platform/statsig/bootstrap",
  `${ORG}/capabilities`,
  `${ORG}/app-flags`,
  `${ORG}/app-groups`,
  `${ORG}/slots`,
  `${ORG}/credits`,
  `${ORG}/attention`,
  `${ORG}/branch/:id`,
  `${ORG}/branch/:id/modules`,
  `${ORG}/branch/:id/terminology`,
  "/v1/config-library/read/tab_promo",
  "/v1/forms/organizations/:id/staff-forms",
  "/v1/flows/organizations/:id/flows/new-menu",
  // One card per project in a list (firstmeasure/api.ts; only its `view=portal-card` form, checked below).
  "/v1/firstmeasure/projects/:id"
] as const;

const compiled = READ_ROUTES.map((route) => new RegExp(`^${route.split("/").map((part) => (part === ":id" ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}$`));

/** The path and query to call, or null when `path` is not a read this route answers. */
export function acceptedRead(path: string): string | null {
  if (typeof path !== "string" || !path.startsWith("/v1/") || path.length > MAX_PATH_LENGTH || /[\s#\\]/.test(path)) return null;
  let url: URL;
  try { url = new URL(path, "http://reads.invalid"); } catch { return null; }
  if (url.host !== "reads.invalid" || url.pathname.includes("//") || /%2f|%5c|\/\.\.?(\/|$)/i.test(url.pathname)) return null;
  if (!compiled.some((pattern) => pattern.test(url.pathname))) return null;
  if (url.pathname.startsWith("/v1/firstmeasure/") && url.searchParams.get("view") !== "portal-card") return null;
  return url.pathname + url.search;
}

// Headers that describe the outer request's own body, connection or cache, not the caller.
const NOT_FORWARDED = new Set(["content-length", "content-type", "transfer-encoding", "connection", "keep-alive", "upgrade", "expect",
  "accept-encoding", "if-none-match", "if-modified-since", "if-match", "if-range", "range", "x-fm-process-token", "x-fm-process-principal"]);

function callerHeaders(request: FastifyRequest) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || NOT_FORWARDED.has(name.toLowerCase())) continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  headers.accept = "application/json";
  return headers;
}

export type ReadPart = { path: string; status: number; type: string; body?: unknown; text?: string };

export async function registerReadsApi(app: FastifyInstance) {
  app.get("/reads", { config: { access: "customer_or_staff" as const } }, async (request, reply) => {
    await requirePlatformAuth(request);
    let paths: unknown;
    try { paths = JSON.parse(String((request.query as Record<string, unknown> | undefined)?.paths ?? "")); } catch { paths = null; }
    if (!Array.isArray(paths) || !paths.length || paths.length > READS_MAX_PATHS || paths.some((path) => typeof path !== "string")) {
      throw badRequest("reads_paths_invalid", `paths must be a JSON list of 1 to ${READS_MAX_PATHS} paths.`);
    }
    const wanted = [...new Set(paths as string[])];
    const headers = callerHeaders(request);
    const remoteAddress = request.socket?.remoteAddress;
    const principal = await requestPrincipal(request);
    const parts: (ReadPart | null)[] = new Array(wanted.length).fill(null);
    const skipped: string[] = [];
    let next = 0;
    const work = async () => {
      for (let index = next++; index < wanted.length; index = next++) {
        const path = wanted[index]!;
        const url = acceptedRead(path);
        if (!url) { skipped.push(path); continue; }
        try {
          const options = { method: "GET" as const, url, headers, ...(remoteAddress ? { remoteAddress } : {}) };
          // A covered route is reached as the caller's own verified principal (docs/architecture/request-security.md).
          const answer = isCoveredUrl(url) ? await serviceInject(app, principal, options) : await app.inject(options);
          const type = String(answer.headers["content-type"] ?? "");
          // Left for the page to ask itself: a failure (the page's own attempt may succeed), an answer that sets a
          // cookie (only a real response can), and anything that is not a JSON answer of ordinary size.
          if (answer.statusCode >= 500 || answer.headers["set-cookie"] || answer.rawPayload.length > MAX_PART_BYTES || (answer.payload && !/json/i.test(type))) { skipped.push(path); continue; }
          const part: ReadPart = { path, status: answer.statusCode, type };
          if (answer.payload) { try { part.body = JSON.parse(answer.payload); } catch { part.text = answer.payload; } }
          parts[index] = part;
        } catch {
          skipped.push(path);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, wanted.length) }, work));
    reply.header("cache-control", "private, no-store");
    return { ok: true, parts: parts.filter(Boolean), skipped };
  });
}
