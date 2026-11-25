import type { FastifyInstance } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { env } from "../src/config/env.js";
import { closeSignup, readJourney, setSignupVariables } from "./service.js";
import { JOURNEY_VARIABLE_LAYERS, journeyVariables, type JourneyVariableLayer } from "./variables.js";

/**
 * The signup journey (docs/architecture/signup-journey.md), mounted at /v1/signup-journey. Every route acts as the
 * signed-in person in their own organization; reading or writing the organization's journey needs
 * manage_company_settings (the person signing up has it), writes need CSRF. Nothing here grants anything: variables
 * are a record, and flags still change only through their own writers.
 */
const text = (value: unknown) => String(value ?? "").trim();
const orgParam = (request: { params: unknown }) => text((request.params as { orgId?: string }).orgId);
const body = (request: { body: unknown }) => (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;

export async function registerSignupJourneyApi(app: FastifyInstance) {
  // What code declares it reads, by layer: the Signup Suite lists these.
  app.get("/variables", async (request) => {
    await requirePlatformAuth(request, {});
    const layer = text((request.query as { layer?: string } | undefined)?.layer);
    return { ok: true, layers: JOURNEY_VARIABLE_LAYERS, variables: journeyVariables(JOURNEY_VARIABLE_LAYERS.includes(layer as JourneyVariableLayer) ? layer as JourneyVariableLayer : undefined) };
  });
  app.get("/organizations/:orgId", async (request) => {
    const orgId = orgParam(request);
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings" });
    // The browser reads the session's CSRF cookie by this name for the writes below; the token never passes here.
    return { ok: true, csrf_cookie: `${env.platformSessionCookieName}_csrf`, ...(await readJourney(orgId)) };
  });
  // The signup workflow's own variables: { variables: { key: value | null } }.
  app.post("/organizations/:orgId/variables", async (request) => {
    const orgId = orgParam(request);
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_company_settings", csrf: true });
    const result = await setSignupVariables(orgId, body(request).variables, { source: { kind: "person", user_id: ctx.userId } });
    return { ok: true, signup: result.journey.signup, rejected: result.rejected };
  });
  app.post("/organizations/:orgId/close", async (request) => {
    const orgId = orgParam(request);
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_company_settings", csrf: true });
    const result = await closeSignup(orgId, { reason: text(body(request).reason) || "signup_workflow", source: { kind: "person", user_id: ctx.userId } });
    return { ok: true, already_closed: result.already_closed, signup_closed_at: result.journey.signup_closed_at, close_state: result.journey.close_state };
  });
}
