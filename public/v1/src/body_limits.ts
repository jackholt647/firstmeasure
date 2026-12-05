/**
 * Per-route request body limits (scaling audit 2026-12-04, request-path finding 8).
 *
 * Every route used to accept a 128 MB JSON, text or form body: one caller could make a process parse and hold
 * hundreds of megabytes on any address. The default is now `API_BODY_LIMIT_BYTES` (16 MB), and the 128 MB limit
 * (`API_UPLOAD_BODY_LIMIT_BYTES`) is kept only on the routes below, which receive files or whole projects inside the
 * body. A route that sets its own `bodyLimit` keeps it. Multipart uploads are not affected by either limit
 * (`@fastify/multipart` has its own 128 MB per-file limit), and neither is a JSON body the legacy proxy streams through.
 *
 * Adding a route that receives a file in its JSON body: give it its own `bodyLimit`, sized to what it accepts. Add
 * it here only if it truly needs the full upload limit.
 */
import type { FastifyInstance, RouteOptions } from "fastify";

import { env } from "./config/env.js";

/** Route patterns as registered (`:param` segments match `[^/]+`), each with what makes its body large. */
export const UPLOAD_BODY_ROUTES: ReadonlyArray<{ pattern: RegExp; why: string }> = [
  // Platform
  { pattern: /^\/v1\/platform\/organizations\/[^/]+\/media$/, why: "media as base64 when not multipart, videos included" },
  { pattern: /^\/v1\/platform\/organizations\/[^/]+\/projects\/[^/]+\/documents$/, why: "project files as base64" },
  { pattern: /^\/v1\/platform\/portal-action$/, why: "legacy portal actions: reference videos to 120 MB, logos, rework photos" },
  { pattern: /^\/v1\/platform\/organizations\/[^/]+\/contact-imports\/(preview|[^/]+\/commit)$/, why: "import file content to 64 MB; per-row decisions" },
  { pattern: /^\/v1\/platform\/pricebook\/.*(\/assets|\/catalog)$/, why: "price book assets as base64; whole catalogs" },
  { pattern: /^\/v1\/platform\/pricebook\/pricebooks$/, why: "a new price book may carry its catalog" },
  // FirstMeasure
  { pattern: /^\/v1\/firstmeasure\/projects\/[^/]+\/(artifacts|editor\/save|app-metadata|branding-defaults)$/, why: "artifacts and undo history as base64; the whole measurement project; logo" },
  { pattern: /^\/v1\/firstmeasure\/render\/(report|pdf|page)$/, why: "a whole inline project to render" },
  { pattern: /^\/v1\/firstmeasure\/projects\/[^/]+\/(render\/(report|pdf|pages|page)|pdf\/assemble|pdfs\/report\/assemble)$/, why: "report render input" },
  // Legacy internal tools and the compatibility proxy (form posts are parsed here before they are forwarded)
  { pattern: /^\/v1\/internal(\/|$)/, why: "legacy editor saves, tutorial state, and proxied form posts" },
  { pattern: /^\/v1\/communications(\/|$)/, why: "proxied form posts to the compatibility host" },
  // Documents
  { pattern: /^\/v1\/documents\/organizations\/[^/]+\/(templates\/from-examples|documents\/ingest|templates\/upload-intake\/draft)$/, why: "example and intake files as base64" },
  { pattern: /^\/v1\/publication\/organizations\/[^/]+\/actions\/invoke$/, why: "estimate files as base64, three of 28 MB" },
  // Others that carry files or images inside JSON
  { pattern: /^\/v1\/websites\/organizations\/[^/]+\/sites\/[^/]+\/pages(\/[^/]+(\/draft)?)?$/, why: "page designs with embedded images" },
  { pattern: /^\/v1\/email\/inbound\/postmark$/, why: "inbound email with attachments as base64" },
  { pattern: /^\/v1\/app-studio\/organizations\/[^/]+\/apps\/(import|[^/]+\/commits)$/, why: "app packages and file changes as base64" },
  { pattern: /^\/v1\/signup-sandbox\/import$/, why: "a whole library bundle" }
];

const kept = new Set<string>();
/** Registered routes that keep the upload limit, as "METHOD /url" (tests read this). */
export function uploadBodyLimitRoutes() {
  return [...kept].sort();
}

export function uploadBodyRule(url: string) {
  return UPLOAD_BODY_ROUTES.find((rule) => rule.pattern.test(url)) ?? null;
}

export function installBodyLimits(app: FastifyInstance, uploadLimit = env.apiUploadBodyLimitBytes) {
  app.addHook("onRoute", (route: RouteOptions) => {
    if (route.bodyLimit !== undefined || !uploadBodyRule(route.url)) return;
    route.bodyLimit = uploadLimit;
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) kept.add(`${method} ${route.url}`);
  });
}
