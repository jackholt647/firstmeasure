import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import { authContextFromRequest, requirePlatformAuth, publicAuthContext, rememberPlatformAccount, setPlatformAuthCookies } from "../platform/auth.js";
import { gatedAccounts, experimentalAdmin, loginExperimentalAdmin, logoutExperimentalAdmin, requireAdminOrigin } from "./admin.js";
import { loginPlatformIdentity } from "../platform/auth.js";
import { env } from "../src/config/env.js";
import {
  applyStageEffects,
  completeStage,
  computeSettingsProjection,
  findInstanceByOrg,
  instanceRunState,
  createPage,
  createPageVariant,
  createTestInstance,
  addTestOrgUser,
  listTestOrgUsers,
  loginAsTestOrgUser,
  createWorkflow,
  deletePage,
  deleteTestOrg,
  deleteWorkflow,
  duplicateWorkflow,
  ensureSeedData,
  exportLibraryBundle,
  exportWorkflowBundle,
  importBundle,
  resolveWorkflowRunContext,
  updatePage,
  updateWorkflow
} from "./service.js";
import { sandboxStore, type JsonObject } from "./storage.js";

function body(request: FastifyRequest): JsonObject {
  return (request.body ?? {}) as JsonObject;
}

function param(request: FastifyRequest, key: string): string {
  return String(((request.params ?? {}) as Record<string, unknown>)[key] ?? "");
}

// The signup sandbox is a development-only tool: it mints pre-authenticated
// test organizations with a fixed password, so it must never ship live.
export const registerSignupSandboxApi: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", async (request, reply) => {
    if (env.isProduction) {
      return reply.code(404).send({ ok: false, error: "Not found." });
    }
  });

  app.addHook("preHandler", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!gatedAccounts()) return;
    requireAdminOrigin(request);
    if (request.routeOptions.url?.endsWith("/admin/login")) return;
    await experimentalAdmin(request);
  });
  app.post("/admin/login", loginExperimentalAdmin);
  app.get("/admin/session", async (request) => ({ ok: true, ...(await experimentalAdmin(request)) }));
  app.post("/admin/logout", async (_request, reply) => logoutExperimentalAdmin(reply));
  app.post("/test-orgs/:id/login", async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record) return reply.code(404).send({ ok: false, error: "Test organization not found." });
    const ctx = await loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: String(record.org_id), metadata: { source: "signup_sandbox_admin_jump", sandbox_instance_id: record.id } });
    setPlatformAuthCookies(request, reply, ctx.sessionId, ctx.csrfToken);
    await rememberPlatformAccount(request, reply, ctx);
    return { ok: true, redirect: "/portal/" };
  });

  app.setErrorHandler((error, _request, reply) => {
    const err = error as { statusCode?: number; code?: string; message?: string };
    const statusCode = Number(err.statusCode) || 500;
    void reply.code(statusCode >= 400 && statusCode < 600 ? statusCode : 500).send({
      ok: false,
      code: err.code || "sandbox_error",
      error: err.message || "Signup sandbox request failed."
    });
  });

  // Session-scoped development tools: no caller-supplied organization or instance.
  app.get("/development", async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings" });
    const tools = await import("../development/synthetic-data.js");
    await tools.requireDevelopmentOrganization(ctx);
    return { ok: true, organization_id: ctx.orgId, companies: tools.COMPANIES, categories: tools.CATEGORIES };
  });
  app.post("/development/synthetic-data", async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings", csrf: true });
    const tools = await import("../development/synthetic-data.js");
    return { ok: true, ...(await tools.generateSyntheticData(ctx, request.body)) };
  });
  // The demo history's progress for the signed-in sandbox organization (development/demo-history), polled by the dev
  // console while a Fully set up launch is still writing it. Read only; the caller's own organization.
  app.get("/development/demo-history", { config: { access: "customer" } }, async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings" });
    await (await import("../development/synthetic-data.js")).requireDevelopmentOrganization(ctx);
    // An organization in demo mode shows no development notices: the page's notice reads nothing running.
    if (await (await import("../guided-experiences/dev.js")).organizationDemoMode(ctx)) return { ok: true, history: { status: "idle", done: 0, total: 0, started_at: "", finished_at: "" } };
    return { ok: true, history: await (await import("../development/demo-history/index.js")).demoHistoryStatus(ctx.orgId) };
  });
  // Resume a demo history that stopped (a dev release restarts the web service and its worker with it).
  app.post("/development/demo-history/resume", { config: { access: "customer" } }, async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings", csrf: true });
    await (await import("../development/synthetic-data.js")).requireDevelopmentOrganization(ctx);
    return { ok: true, history: await (await import("../development/demo-history/index.js")).resumeDemoHistory(ctx) };
  });
  // The dev console's Leads section: made-up leads sent through receiveLead, as real ones arrive.
  app.get("/development/synthetic-leads", async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings" });
    return { ok: true, ...(await (await import("../development/synthetic-leads.js")).syntheticLeadOptions(ctx)) };
  });
  app.post("/development/synthetic-leads", async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings", csrf: true });
    return { ok: true, ...(await (await import("../development/synthetic-leads.js")).generateSyntheticLeads(ctx, request.body)) };
  });
  // The dev console tray (libraries/dev-console): who sees it, which sections apply, the live layer's files and setup state.
  app.get("/development/console", async (request) => {
    const ctx = await requirePlatformAuth(request);
    return (await import("../development/console.js")).devConsoleAccess(ctx);
  });
  app.get("/development/console/live", async (request) => {
    const ctx = await requirePlatformAuth(request);
    return (await import("../development/console.js")).devConsoleLive(ctx);
  });
  // The Financing section: its offers, projects and loans. The steps are POST /v1/financing/simulate.
  app.get("/development/console/financing", async (request) => {
    const ctx = await requirePlatformAuth(request);
    return (await import("../development/financing.js")).devFinancing(ctx, String((request.query as { project_id?: string } | undefined)?.project_id || ""));
  });
  app.get("/development/console/setup", async (request) => {
    const ctx = await requirePlatformAuth(request);
    return (await import("../development/console.js")).devConsoleSetup(ctx);
  });
  // What drives what in setup (GP-16): the Setup section's diagram, for this organization or a company type picked there.
  app.get("/development/console/setup/drivers", async (request) => {
    const ctx = await requirePlatformAuth(request);
    return (await import("../development/console.js")).devConsoleSetupDrivers(ctx, String((request.query as { company_type?: string } | undefined)?.company_type || ""));
  });
  // A setup step tested from the Setup section: play it (answered or not), end the test, roll it back.
  for (const [suffix, what] of [["test", "start"], ["test/end", "end"], ["rollback", "rollback"]] as const) {
    app.post(`/development/console/setup/steps/:stepId/${suffix}`, async (request) => {
      const ctx = await requirePlatformAuth(request, { csrf: true });
      return (await import("../development/console.js")).devConsoleSetupTest(ctx, String((request.params as { stepId?: string }).stepId || ""), what);
    });
  }
  app.get("/development/software-layers", async (request) => {
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings" });
    return (await import("../development/software-layers.js")).softwareLayers(ctx, request.query);
  });

  app.get("/state", async () => {
    await ensureSeedData();
    return {
      ok: true,
      workflows: await sandboxStore.listWorkflows(),
      pages: await sandboxStore.listPages(),
      test_orgs: await sandboxStore.listTestOrgs()
    };
  });

  // Workflows
  app.post("/workflows", async (request) => ({ ok: true, workflow: await createWorkflow(body(request)) }));
  app.patch("/workflows/:id", async (request) => ({ ok: true, workflow: await updateWorkflow(param(request, "id"), body(request)) }));
  app.delete("/workflows/:id", async (request) => ({ ok: true, ...(await deleteWorkflow(param(request, "id"))) }));
  app.post("/workflows/:id/duplicate", async (request) => ({ ok: true, workflow: await duplicateWorkflow(param(request, "id"), body(request)) }));
  app.get("/workflows/:id/export", async (request) => ({ ok: true, bundle: await exportWorkflowBundle(param(request, "id")) }));
  app.get("/workflows/:id/run-context", async (request) => ({ ok: true, ...(await resolveWorkflowRunContext(param(request, "id"))) }));
  app.get("/workflows/:id/projection", async (request) => ({ ok: true, projection: await computeSettingsProjection(param(request, "id")) }));

  // The Apps tab: every app's starting state in a configuration, read from its library entry and written back to it
  // (signup-sandbox/apps.ts). Writing is the config library's own editor check, never the sandbox's.
  app.get("/workflows/:id/apps", async (request) => (await import("./apps-api.js")).readConfigurationApps(param(request, "id")));
  app.put("/workflows/:id/apps/:appId", async (request) => {
    const { requireLibraryEditor } = await import("../config-library/access.js");
    const caller = await requireLibraryEditor(request, { csrf: true });
    return (await import("./apps-api.js")).writeConfigurationApp(param(request, "id"), param(request, "appId"), request.body, caller.author);
  });

  // Pages
  app.post("/pages", async (request) => ({ ok: true, page: await createPage(body(request)) }));
  app.post("/pages/:id/variant", async (request) => ({ ok: true, page: await createPageVariant(param(request, "id"), body(request)) }));
  app.patch("/pages/:id", async (request) => ({ ok: true, page: await updatePage(param(request, "id"), body(request)) }));
  app.delete("/pages/:id", async (request) => ({
    ok: true,
    ...(await deletePage(param(request, "id"), { force: String((request.query as JsonObject)?.force ?? "") === "true" }))
  }));

  // Library export / import
  app.get("/export", async () => ({ ok: true, bundle: await exportLibraryBundle() }));
  app.post("/import", async (request) => {
    const input = body(request);
    const bundle = (input.bundle ?? input) as JsonObject;
    return { ok: true, summary: await importBundle(bundle, { overwrite: input.overwrite === true }) };
  });

  // Test instances: creates a fresh org and logs the browser in as it.
  app.post("/workflows/:id/instances", async (request: FastifyRequest, reply: FastifyReply) => {
    // A configuration whose revision went up since the last seed replaces its saved workflow first,
    // so the new organization gets the configuration as it is now.
    await ensureSeedData();
    const result = await createTestInstance(param(request, "id"), body(request));
    setPlatformAuthCookies(request, reply, result.authContext.sessionId, result.authContext.csrfToken);
    await rememberPlatformAccount(request, reply, result.authContext);
    return {
      ok: true,
      test_org: result.testOrg,
      redirect: result.redirect,
      auth: publicAuthContext(result.authContext)
    };
  });

  // Powers the dev bar injected into the real portal: resolves the session's
  // org to a sandbox instance (null for non-test orgs, so the bar no-ops).
  app.get("/current-instance", async (request) => {
    const ctx = await authContextFromRequest(request).catch(() => null);
    if (!ctx) return { ok: true, instance: null };
    const record = await findInstanceByOrg(String(ctx.orgId));
    if (!record) return { ok: true, instance: null };
    return { ok: true, instance: await instanceRunState(String(record.id)) };
  });

  app.get("/test-orgs/:id/run-state", async (request) => ({ ok: true, instance: await instanceRunState(param(request, "id")) }));
  app.post("/test-orgs/:id/complete-stage/:stageId", async (request) => ({
    ok: true,
    ...(await completeStage(param(request, "id"), param(request, "stageId"), body(request)))
  }));
  app.post("/test-orgs/:id/apply-stage/:stageId", async (request) => ({
    ok: true,
    ...(await applyStageEffects(param(request, "id"), param(request, "stageId")))
  }));
  app.get("/test-orgs", async () => ({ ok: true, test_orgs: await sandboxStore.listTestOrgs() }));
  app.post("/test-orgs/:id/sample-data", async (request) => ({ ok: true, samples: await (await import("./sample-data.js")).addTestOrgSampleData(param(request, "id"), body(request)) }));
  app.get("/test-orgs/:id/users", async (request) => ({ ok: true, users: await listTestOrgUsers(param(request, "id")) }));
  app.post("/test-orgs/:id/users", async (request) => ({ ok: true, user: await addTestOrgUser(param(request, "id"), body(request)) }));
  app.post("/test-orgs/:id/users/:userId/login", async (request, reply) => {
    const ctx = await loginAsTestOrgUser(param(request, "id"), param(request, "userId"));
    setPlatformAuthCookies(request, reply, ctx.sessionId, ctx.csrfToken);
    await rememberPlatformAccount(request, reply, ctx);
    return { ok: true, redirect: "/portal/", auth: publicAuthContext(ctx) };
  });
  app.delete("/test-orgs/:id", async (request) => ({ ok: true, ...(await deleteTestOrg(param(request, "id"))) }));
};
