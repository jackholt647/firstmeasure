/**
 * Storm routes (docs/architecture/weather.md, "Routes"), mounted at `/v1/weather`. Public NOAA data, behind a signed-in
 * session of the organization in the path and its `weather.storms` switch. They only read.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { requirePlatformAuth } from "../platform/auth.js";
import { requireWeather } from "./access.js";
import { weatherDefaults } from "./defaults.js";
import { COARSE_SIZE, INCHES_PER_STEP, TILE_SIZE } from "./grid.js";
import { hailHistory, parseBox, stormCoverage, stormOutline, stormReports, stormsInArea, stormTiles } from "./storms.js";
import { REPORT_KINDS } from "./storm_store.js";

const kinds = z.string().trim().default("").transform((value) => REPORT_KINDS.filter((kind) => value.split(",").includes(kind)));
const day = z.string().regex(/^(\d{4}-\d{2}-\d{2}|all)$/);
const oneDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const window = { from: oneDay.optional(), until: oneDay.optional() };
const minIn = z.coerce.number().min(0).max(5).optional();
const point = z.object({ id: z.string().trim().min(1).max(200), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

export const registerStormRoutes: FastifyPluginAsync = async (app) => {
  const session = async (request: FastifyRequest) => {
    const orgId = String((request.params as { orgId?: unknown }).orgId ?? "").trim();
    const ctx = await requirePlatformAuth(request, { orgId });
    await requireWeather(orgId, "storms");
    return ctx;
  };

  app.get("/organizations/:orgId/storms", async (request) => {
    await session(request);
    const query = z.object({ bbox: z.string(), kinds, min_in: minIn, ...window }).parse(request.query);
    const [storms, coverage] = await Promise.all([stormsInArea({ ...query, box: parseBox(query.bbox) }), stormCoverage()]);
    return { ok: true, storms, coverage, hail: weatherDefaults().hail };
  });

  app.get("/organizations/:orgId/storms/tiles", async (request, reply) => {
    await session(request);
    const query = z.object({ bbox: z.string(), day, v: z.string().max(20).optional(), ...window }).parse(request.query);
    const { detail, tiles } = await stormTiles({ ...query, box: parseBox(query.bbox) });
    // The page names the version it wants, so the answer to the same address never changes.
    reply.header("Cache-Control", query.v && query.day !== "all" ? "private, max-age=86400" : "private, max-age=300");
    return { ok: true, day: query.day, detail, size: detail === "fine" ? TILE_SIZE : COARSE_SIZE, inches_per_step: INCHES_PER_STEP, tiles: tiles.map((tile) => ({ lat: tile.lat, lng: tile.lng, max_in: tile.max_in, cells: gzipSync(tile.cells).toString("base64") })) };
  });

  app.get("/organizations/:orgId/storms/outline", async (request) => {
    await session(request);
    const query = z.object({ bbox: z.string(), day, min_in: minIn, ...window }).parse(request.query);
    return { ok: true, outlines: (await stormOutline({ ...query, box: parseBox(query.bbox) })).slice(0, 12) };
  });

  app.get("/organizations/:orgId/storms/reports", async (request) => {
    await session(request);
    const query = z.object({ bbox: z.string(), day: oneDay, kinds }).parse(request.query);
    return { ok: true, ...(await stormReports({ ...query, box: parseBox(query.bbox) })) };
  });

  app.post("/organizations/:orgId/storms/history", async (request) => {
    await session(request);
    const body = z.object({ points: z.array(point).min(1).max(1000), min_in: minIn, ...window }).parse(request.body ?? {});
    return { ok: true, places: await hailHistory(body.points, body), hail: weatherDefaults().hail };
  });
};
