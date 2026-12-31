/** `POST /v1/weather/organizations/:orgId/forecast` (docs/architecture/weather.md, "Forecast"). It only reads. */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../platform/auth.js";
import { requireWeather } from "./access.js";
import { forecastFor, MOST_PLACES } from "./forecast.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
const id = z.string().trim().min(1).max(200);
export const forecastInput = z.object({
  places: z.array(z.union([z.object({ id, project_id: id }).strict(), z.object({ id, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict()])).min(1).max(MOST_PLACES),
  from: day, until: day
}).strict();

export const registerForecastRoutes: FastifyPluginAsync = async (app) => {
  app.post("/organizations/:orgId/forecast", async (request) => {
    const orgId = String((request.params as { orgId?: unknown }).orgId ?? "").trim();
    const ctx = await requirePlatformAuth(request, { orgId });
    await requireWeather(orgId, "forecast");
    const { places, ...range } = forecastInput.parse(request.body ?? {});
    return { ok: true, ...await forecastFor(ctx, places, range) };
  });
};
