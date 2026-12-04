import type { FastifyInstance, FastifyRequest } from "fastify";
import { publicAuthContext, rememberPlatformAccount, setPlatformAuthCookies, loginPlatformIdentity } from "../platform/auth.js";
import { env } from "../src/config/env.js";
import { gatedAccounts, experimentalAdmin, requireAdminOrigin } from "../signup-sandbox/admin.js";
import { sandboxStore } from "../signup-sandbox/storage.js";
import { SUITE_LAYERS } from "../config-library/kinds/signup_suite_preset.js";
import { JOURNEY_VARIABLE_LAYERS, journeyVariables } from "../signup-journey/variables.js";
import { COMPANY_PROFILES, TRADES } from "./company-profiles.js";
import { deleteInstance, LAUNCH_LAYERS, LOGO_MAX_BYTES, launch, listInstances, listPresets, planLaunch, readInstance, snapshotPreset } from "./service.js";

/**
 * The Signup Suite (docs/architecture/signup-journey.md), mounted at /v1/signup-suite. Development only, guarded like
 * the signup sandbox it is forked from (signup-sandbox/api.ts): it answers 404 in production and, where account
 * creation is gated, needs the experimental admin login. Launching signs the browser in as the new organization's
 * owner. Saving a preset is a config library write and needs a library editor.
 */
const param = (request: FastifyRequest, key: string) => String(((request.params ?? {}) as Record<string, unknown>)[key] ?? "");
const body = (request: FastifyRequest) => (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;

/**
 * A Fully set up launch's demo history runs in a worker this web process forked, so a release that restarts the web
 * service stops it part-way. Once this process is up, and every two minutes after, any Suite organization's run that
 * stopped that way is resumed from its checkpoints by itself, as the organization's owner (as the Resume button does).
 * Exactly one node takes each (claimStoppedDemoHistory). Development only; never in tests.
 */
export async function resumeStoppedSuiteHistories() {
  const records = (await sandboxStore.listTestOrgs()).filter((record) => record.suite && record.org_id);
  const byOrg = new Map(records.map((record) => [String(record.org_id), record]));
  const { resumeStoppedDemoHistories } = await import("../development/demo-history/index.js");
  return resumeStoppedDemoHistories([...byOrg.keys()], async (orgId) => {
    const record = byOrg.get(orgId)!;
    return loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: orgId, metadata: { source: "signup_suite_demo_history_auto_resume", sandbox_instance_id: record.id } });
  });
}

function scheduleStoppedHistoryResume(app: FastifyInstance) {
  if (env.isProduction || env.isTest) return;
  // Then the pool of ready demo companies is kept full, one build at a time (pool.ts).
  const sweep = () => { void resumeStoppedSuiteHistories().then((resumed) => { if (resumed.length) app.log.info({ resumed }, "Demo histories resumed after a restart"); }, (error) => app.log.warn(error, "Demo history resume sweep failed; it runs again"))
    .then(() => import("./pool.js")).then((pool) => pool.refillPool()).then((refill) => { if (refill && (refill.started || refill.removed.length)) app.log.info({ refill }, "Signup Suite demo pool refilled"); }, (error) => app.log.warn(error, "Signup Suite demo pool refill failed; it runs again")); };
  // A worker stopped by this restart is judged gone once its heartbeat is stale (90 s), so the first look waits for that.
  const first = setTimeout(sweep, 100_000), every = setInterval(sweep, 120_000);
  first.unref(); every.unref();
  app.addHook("onClose", async () => { clearTimeout(first); clearInterval(every); });
}

export async function registerSignupSuiteApi(app: FastifyInstance) {
  scheduleStoppedHistoryResume(app);
  app.addHook("onRequest", async (_request, reply) => {
    if (env.isProduction) return reply.code(404).send({ ok: false, error: "Not found." });
  });
  app.addHook("preHandler", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!gatedAccounts()) return;
    requireAdminOrigin(request);
    await experimentalAdmin(request);
  });
  app.setErrorHandler((error, _request, reply) => {
    const err = error as { statusCode?: number; code?: string; message?: string; details?: unknown };
    const statusCode = Number(err.statusCode) || 500;
    void reply.code(statusCode >= 400 && statusCode < 600 ? statusCode : 500).send({ ok: false, code: err.code || "signup_suite_error", error: err.message || "Signup Suite request failed.", ...(err.details ? { details: err.details } : {}) });
  });

  // Everything the Suite draws from: what can be launched, the presets, the launched organizations, and what code
  // publishes (declared journey variables, app flags, guided setups, sandbox configurations).
  app.get("/state", async () => {
    await import("../platform/capability_defs.js");
    const { valueCapabilities } = await import("../platform/capabilities.js");
    const { listExperiences } = await import("../guided-experiences/registry.js");
    const { ensureGuidedDefinitions } = await import("../guided-experiences/service.js");
    ensureGuidedDefinitions();
    const { ensureSeedData } = await import("../signup-sandbox/service.js");
    await ensureSeedData();
    const workflows = (await sandboxStore.listWorkflows()).map((workflow) => ({ id: workflow.id, title: workflow.title, entry_mode: workflow.entry_mode, stages: Array.isArray(workflow.stages) ? workflow.stages.length : 0, library: workflow.library ? true : false }));
    return {
      ok: true,
      preset_layers: SUITE_LAYERS,
      launch_layers: LAUNCH_LAYERS,
      variable_layers: JOURNEY_VARIABLE_LAYERS,
      variables: journeyVariables(),
      flags: valueCapabilities().map((node) => ({ key: node.key, label: node.label, description: node.description, type: node.type, default: node.default, options: node.options, category: node.category, group: node.group })),
      setups: listExperiences().filter((definition) => definition.scope === "organization" && definition.kind !== "announcement").map((definition) => ({ id: definition.id, title: definition.title.text, tab: definition.tab || null })),
      workflows,
      presets: await listPresets(),
      // The Fully set up launch's company profiles and trade toggles (company-profiles.ts), and the logo limit.
      company_profiles: COMPANY_PROFILES.map(({ id, label, description, trades, default: isDefault }) => ({ id, label, description, trades, default: isDefault === true })),
      trades: TRADES,
      logo_max_bytes: LOGO_MAX_BYTES,
      instances: await listInstances(),
      pool: await import("./pool.js").then((pool) => pool.poolSummary()).catch(() => null),
      csrf_cookie: `${env.platformSessionCookieName}_csrf`
    };
  });
  app.get("/presets", async () => ({ ok: true, presets: await listPresets() }));
  // What a launch would do, without doing it (the preset chain with the launch's own data laid over it).
  app.post("/launch/plan", async (request) => ({ ok: true, ...(await planLaunch(body(request))) }));
  // { layer: "signup" | "org" | "configured", preset_id?, workflow_id?, incoming?, signup?, setup?, label?, organization? }
  // A logo comes in the body (base64, at most 4 MB), hence the larger limit.
  app.post("/launch", { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    // Answers once the organization exists (or a ready demo company is claimed); a Fully set up setup goes on in the
    // background and its progress is read from /instances/:id/demo-history.
    const result = await launch(body(request), { background: true });
    setPlatformAuthCookies(request, reply, result.authContext.sessionId, result.authContext.csrfToken);
    await rememberPlatformAccount(request, reply, result.authContext);
    const { password: _password, ...instance } = result.testOrg;
    return { ok: true, instance, redirect: result.redirect, setup_report: result.setup_report, claimed: result.claimed === true, ...(result.setup ? { setup: result.setup } : {}), ...(result.org_name ? { org_name: result.org_name, name_suffixed: result.name_suffixed } : {}), auth: publicAuthContext(result.authContext) };
  });
  app.get("/instances", async () => ({ ok: true, instances: await listInstances() }));
  app.get("/instances/:id", async (request) => ({ ok: true, ...(await readInstance(param(request, "id"))) }));
  // A Fully set up launch's demo history: progress while its worker writes it, then what it wrote. Polled by the
  // instance view; read only. Guarded like every Suite route (404 in production, the admin login where gated).
  app.get("/instances/:id/demo-history", { config: { access: { public: "Signup Suite, development only: the plugin hooks answer 404 in production and require the admin login where gated" } } }, async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    // While the launch's setup runs in the background (the demo company, before its history starts), say so.
    const setup = (record.suite as Record<string, any>).setup || {};
    return { ok: true, history: await (await import("../development/demo-history/index.js")).demoHistoryStatus(String(record.org_id)), ...(setup.status ? { setup: { status: setup.status, started_at: setup.started_at || "", ...(setup.error ? { error: setup.error } : {}) } } : {}) };
  });
  // The pool of ready demo companies (pool.ts): how many are ready and building, Refill, and its size.
  app.get("/pool", async () => ({ ok: true, pool: await (await import("./pool.js")).poolSummary() }));
  app.post("/pool/refill", async () => {
    const pool = await import("./pool.js");
    // Starting a build creates an organization (seconds): it goes on after the answer.
    void pool.refillPool().catch(() => null);
    return { ok: true, pool: await pool.poolSummary() };
  });
  app.post("/pool/size", async (request) => ({ ok: true, pool: await (await import("./pool.js")).setPoolSize(body(request).size) }));
  // Resume a Fully set up launch's demo history that stopped, as the organization's owner.
  app.post("/instances/:id/demo-history/resume", { config: { access: { public: "Signup Suite, development only: the plugin hooks answer 404 in production and require the admin login where gated" } } }, async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    const ctx = await loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: String(record.org_id), metadata: { source: "signup_suite_demo_history_resume", sandbox_instance_id: record.id } });
    return { ok: true, history: await (await import("../development/demo-history/index.js")).resumeDemoHistory(ctx) };
  });
  // Stop a Fully set up launch's running demo history (it keeps what it made; Resume continues it).
  app.post("/instances/:id/demo-history/stop", { config: { access: { public: "Signup Suite, development only: the plugin hooks answer 404 in production and require the admin login where gated" } } }, async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    return { ok: true, history: await (await import("../development/demo-history/index.js")).stopDemoHistory(String(record.org_id)) };
  });
  app.delete("/instances/:id", async (request) => ({ ok: true, ...(await deleteInstance(param(request, "id"))) }));
  // Open a launched organization again (sign in as its owner).
  app.post("/instances/:id/open", async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    const ctx = await loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: String(record.org_id), metadata: { source: "signup_suite_open", sandbox_instance_id: record.id } });
    setPlatformAuthCookies(request, reply, ctx.sessionId, ctx.csrfToken);
    await rememberPlatformAccount(request, reply, ctx);
    return { ok: true, redirect: "/portal/" };
  });
  // Save what an organization went through as a preset at a layer: { layer, id, title?, description? }.
  app.post("/instances/:id/snapshot", async (request) => {
    const { requireLibraryEditor } = await import("../config-library/access.js");
    const caller = await requireLibraryEditor(request, { csrf: true });
    return { ok: true, preset: await snapshotPreset(param(request, "id"), body(request), caller.author) };
  });
}
