import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { authContextFromRequest, requirePlatformAuth } from "../../platform/auth.js";
import { userPublicationContext } from "../../platform/publication/context.js";
import { readDocument } from "../../platform/storage.js";
import { activityBatchSchema } from "./presentation-activity.js";
import { presentationActivityDefaults } from "./presentation-activity-defaults.js";
import { deckNames } from "./presentation-activity-names.js";
import { presentationCsv, summaryCsv } from "./presentation-activity-csv.js";
import { readActivityPresentation, readActivitySummary, readActivityVisits, reportArgs } from "./presentation-activity-reports.js";
import { linkMayCall, readActivitySettings, recordActivity, saveActivitySettings } from "./presentation-activity-service.js";
import { presentationCompany } from "./presentation-picture.js";
import { linkForActivity, presentationForActivity, projectForActivity } from "./presentation-service.js";
import { notFound } from "../../platform/errors.js";

const params = (request: FastifyRequest) => request.params as Record<string, string>;
export const activitySettingsSchema = z.object({ on: z.boolean() }).strict();
const branchOf = async (orgId: string, projectId: unknown) => String((await readDocument(orgId, "projects", String(projectId || "")).catch(() => null))?.data?.branch_id || "default");

/** Mounted by the presentation routes, under /v1/document-modules. */
export function registerPresentationActivityRoutes(app: FastifyInstance) {
  const base = "/organizations/:orgId/presentation-activity";
  const staff = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "view_projects", csrf: !["GET", "HEAD"].includes(request.method), capability: "platform.documents" });
  const sheet = (reply: FastifyReply, name: string, body: string) => reply.header("Content-Type", "text/csv; charset=utf-8").header("Cache-Control", "private, no-store").header("Content-Disposition", `attachment; filename="${name}.csv"`).send(body);

  app.get(base, async (request) => readActivitySummary(await staff(request), reportArgs.parse(request.query)));
  app.get(`${base}/export`, async (request, reply) => {
    const { of, ...args } = reportArgs.extend({ of: z.enum(["presentations", "people", "days"]).default("presentations") }).parse(request.query);
    return sheet(reply, `presentations-${of}`, summaryCsv(await readActivitySummary(await staff(request), args), of));
  });
  app.get(`${base}/presentations/:moduleId`, async (request) => readActivityPresentation(await staff(request), params(request).moduleId!, reportArgs.parse(request.query)));
  app.get(`${base}/presentations/:moduleId/export`, async (request, reply) => {
    const { of, ...args } = reportArgs.extend({ of: z.enum(["slides", "used", "choices"]).default("slides") }).parse(request.query);
    return sheet(reply, `presentation-${of}`, presentationCsv(await readActivityPresentation(await staff(request), params(request).moduleId!, args), of));
  });
  // The slides themselves, which the page draws with the time on them: as published, in the company's own look.
  app.get(`${base}/presentations/:moduleId/slides`, async (request) => {
    const auth = await staff(request), [deck, { org, customer, theme, theme_vars }] = await Promise.all([deckNames(auth.orgId, params(request).moduleId!), presentationCompany(auth.orgId, "interactive")]);
    if (!deck) throw notFound("presentation_not_found", "Presentation not found.");
    return { layout: deck.layout, version: deck.version, company: { org, customer, theme, theme_vars } };
  });
  app.get(`${base}/settings`, async (request) => ({ settings: await readActivitySettings((await staff(request)).orgId), events_days: presentationActivityDefaults().keep.events_days }));
  app.put(`${base}/settings`, async (request) => {
    const auth = await requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "manage_company_settings", csrf: true, capability: "platform.documents" });
    return { settings: await saveActivitySettings(auth.orgId, auth.userId, activitySettingsSchema.parse(request.body)) };
  });
  app.get("/organizations/:orgId/projects/:projectId/presentation-activity", async (request) => {
    const auth = await staff(request), projectId = params(request).projectId!;
    await projectForActivity(userPublicationContext(auth, { executionKind: "module" }), projectId);
    return readActivityVisits(auth, projectId);
  });

  // What happened while one was shown. Ours, with the customer beside us: whoever is signed in is who presented.
  const { body_kb } = presentationActivityDefaults().limits;
  app.post("/organizations/:orgId/presentations/:presentationId/activity", { bodyLimit: 256 * 1024 }, async (request) => {
    const auth = await staff(request), batch = activityBatchSchema.parse(request.body);
    const instance = await presentationForActivity(userPublicationContext(auth, { executionKind: "module" }), params(request).presentationId!);
    return recordActivity({ orgId: auth.orgId, instance, how: "in_person", personId: auth.userId, branchId: await branchOf(auth.orgId, instance.projectId) }, batch);
  });
  // The customer's own page. The link is the credential and says which presentation; nothing the page sends can name another.
  const tooLarge = (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (error.code !== "FST_ERR_CTP_BODY_TOO_LARGE") throw error;
    return reply.code(413).send({ ok: false, error: "presentation_activity_size", message: "Too much at once." });
  };
  app.post("/public/presentations/:token/activity", { bodyLimit: body_kb * 1024, errorHandler: tooLarge }, async (request, reply) => {
    void reply.header("Cache-Control", "no-store"); void reply.header("Referrer-Policy", "no-referrer");
    const found = await linkForActivity(params(request).token!);
    if (!linkMayCall(found.shareId)) return reply.code(429).send({ ok: false, error: "presentation_activity_limit", message: "Too many at once." });
    const batch = activityBatchSchema.parse(request.body);
    // Somebody of the company trying the link they sent is not the customer looking at it.
    const own = await authContextFromRequest(request).catch(() => null);
    if (own?.orgId === found.orgId) return { recorded: false };
    return recordActivity({ orgId: found.orgId, instance: found.instance, how: "link", personId: found.personId, shareId: found.shareId, branchId: await branchOf(found.orgId, found.instance.projectId) }, batch);
  });
}
