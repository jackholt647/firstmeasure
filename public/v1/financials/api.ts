import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z, ZodError } from "zod";

import { requirePlatformAuth } from "../platform/auth.js";
import { PlatformError } from "../platform/errors.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { registerCompanySettings } from "./company_settings.js";
import { jobsCsv, recordsCsv } from "./csv.js";
import {
  attentionArgs, cashFlowArgs, jobsArgs, readAttentionList, readCashFlow, readJobs, readRecordDetail, readRecords, readSummary, readViews, recordDetailArgs, recordsArgs, summaryArgs, viewsArgs
} from "./reads.js";
import { registerReports } from "./reports.js";
import { cashSettingsSchema, readCashSettings, saveCashSettings } from "./settings.js";
import { dayIn, text } from "./values.js";

/** A file holds the whole list, not a page of it. */
const WHOLE_LIST = { limit: 50_000, cursor: "" };
const format = { format: z.enum(["json", "csv"]).optional() };

const param = (request: FastifyRequest, key: string) => text((request.params as Record<string, unknown> | null)?.[key]);
const reader = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: param(request, "orgId"), permission: "view_financials", allowScopedPermission: true });
const sendFile = (reply: FastifyReply, name: string, body: string) =>
  reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}.csv"`).header("cache-control", "no-store").send(body);

/** The Financials routes: each parses its question and calls the read of the same name (reads.ts). */
export const registerFinancialsApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.code(400);
      return reply.send({ ok: false, error: "validation_error", issues: error.issues });
    }
    if (error instanceof PlatformError) {
      reply.code(error.statusCode);
      return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null });
    }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected financial reporting error occurred." });
  });

  registerCompanySettings(app);
  registerReports(app);

  app.get("/", async () => ({
    ok: true, api: "financials",
    endpoints: Object.fromEntries(["records", "records/:recordId", "views", "summary", "attention", "jobs", "cash-flow", "reports/:kind", "company-settings", "settings"].map((name) => [name, `/organizations/:orgId/${name}`]))
  }));

  app.get("/organizations/:orgId/records", async (request, reply) => {
    const auth = await reader(request), { format: as, ...args } = recordsArgs.extend(format).parse(request.query ?? {});
    if (as !== "csv") return { ok: true, ...await readRecords(auth, args) };
    const { records, today } = await readRecords(auth, { ...args, ...WHOLE_LIST });
    return sendFile(reply, `financials-${today}`, recordsCsv(records));
  });
  app.get("/organizations/:orgId/records/:recordId", async (request) => ({ ok: true, ...await readRecordDetail(await reader(request), param(request, "recordId"), recordDetailArgs.parse(request.query ?? {})) }));
  app.get("/organizations/:orgId/views", async (request) => ({ ok: true, ...await readViews(await reader(request), viewsArgs.parse(request.query ?? {})) }));
  app.get("/organizations/:orgId/summary", async (request) => ({ ok: true, ...await readSummary(await reader(request), summaryArgs.parse(request.query ?? {})) }));
  app.get("/organizations/:orgId/attention", async (request) => ({ ok: true, ...await readAttentionList(await reader(request), attentionArgs.parse(request.query ?? {})) }));
  app.get("/organizations/:orgId/jobs", async (request, reply) => {
    const auth = await reader(request), { format: as, ...args } = jobsArgs.extend(format).parse(request.query ?? {});
    if (as !== "csv") return { ok: true, ...await readJobs(auth, args) };
    const { items, today } = await readJobs(auth, { ...args, ...WHOLE_LIST });
    return sendFile(reply, `jobs-${today}`, jobsCsv(items));
  });
  app.get("/organizations/:orgId/cash-flow", async (request) => ({ ok: true, ...await readCashFlow(await reader(request), cashFlowArgs.parse(request.query ?? {})) }));

  app.get("/organizations/:orgId/settings", async (request) => ({ ok: true, settings: await readCashSettings((await reader(request)).orgId) }));
  app.patch("/organizations/:orgId/settings", async (request) => {
    const { orgId } = await requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: true, permission: "manage_company_settings" });
    return { ok: true, settings: await saveCashSettings(orgId, cashSettingsSchema.parse(request.body ?? {}), dayIn(new Date().toISOString(), await resolveOrganizationTimezone(orgId, "default"))) };
  });
};
