import type { FastifyInstance, FastifyRequest } from "fastify";
import { publicAuthContext, rememberPlatformAccount, setPlatformAuthCookies, loginPlatformIdentity, loginPlatformVerifiedIdentity } from "../platform/auth.js";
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
export async function resumeStoppedSuiteHistories(only?: string[]) {
  // A copy is a person waiting: nothing resumes while one runs (the next sweep resumes it).
  if ((await (await import("./copies.js")).runningCopies()).length) return [];
  const records = (await sandboxStore.listTestOrgs()).filter((record) => record.suite && record.org_id && (!only || only.includes(String(record.org_id))));
  const byOrg = new Map(records.map((record) => [String(record.org_id), record]));
  const { resumeStoppedDemoHistories } = await import("../development/demo-history/index.js");
  return resumeStoppedDemoHistories([...byOrg.keys()], async (orgId) => {
    const record = byOrg.get(orgId)!;
    return loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: orgId, metadata: { source: "signup_suite_demo_history_auto_resume", sandbox_instance_id: record.id } });
  });
}

function scheduleStoppedHistoryResume(app: FastifyInstance) {
  if (env.isProduction || env.isTest) return;
  // Then each master demo company is kept current, one build at a time (master.ts).
  const sweep = () => { void resumeStoppedSuiteHistories().then((resumed) => { if (resumed.length) app.log.info({ resumed }, "Demo histories resumed after a restart"); }, (error) => app.log.warn(error, "Demo history resume sweep failed; it runs again"))
    .then(() => import("./master.js")).then((masters) => masters.ensureMasters()).then((result) => { if (result && (result.started || result.removed.length || result.error)) app.log.info({ result }, "Signup Suite master companies"); }, (error) => app.log.warn(error, "Signup Suite master sweep failed; it runs again")); };
  // A worker stopped by this restart is judged gone once its heartbeat is stale (90 s), so the first look waits for that.
  const first = setTimeout(sweep, 100_000), every = setInterval(sweep, 120_000);
  // A copy is a person waiting: one whose process went away (its lock is free) is resumed from its checkpoints as soon
  // as this process is up, and looked for every 30 s.
  const copies = () => { void import("./service.js").then((service) => service.resumeStoppedCopies()).then((resumed) => { if (resumed.length) app.log.info({ resumed }, "Copies resumed from their checkpoints"); }, (error) => app.log.warn(error, "Copy resume sweep failed; it runs again")); };
  const copiesFirst = setTimeout(copies, 3_000), copiesEvery = setInterval(copies, 30_000);
  first.unref(); every.unref(); copiesFirst.unref(); copiesEvery.unref();
  app.addHook("onClose", async () => { clearTimeout(first); clearInterval(every); clearTimeout(copiesFirst); clearInterval(copiesEvery); });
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
      masters: await import("./master.js").then((masters) => masters.masterSummary()).catch(() => null),
      csrf_cookie: `${env.platformSessionCookieName}_csrf`
    };
  });
  app.get("/presets", async () => ({ ok: true, presets: await listPresets() }));
  // What a launch would do, without doing it (the preset chain with the launch's own data laid over it).
  app.post("/launch/plan", async (request) => ({ ok: true, ...(await planLaunch(body(request))) }));
  // { layer: "signup" | "org" | "configured", preset_id?, workflow_id?, incoming?, signup?, setup?, label?, organization? }
  // A logo comes in the body (base64, at most 4 MB), hence the larger limit.
  app.post("/launch", { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    // Answers once the launch is recorded; a Fully set up setup, or a copy of a master company, goes on in the background
    // and its progress is read from /instances/:id/demo-history. A copy signs in through /instances/:id/open when done.
    const result = await launch(body(request), { background: true });
    if (result.authContext) {
      setPlatformAuthCookies(request, reply, result.authContext.sessionId, result.authContext.csrfToken);
      await rememberPlatformAccount(request, reply, result.authContext);
    }
    const { password: _password, ...instance } = result.testOrg as Record<string, unknown>;
    return { ok: true, instance, redirect: result.redirect, setup_report: result.setup_report, copied: result.copied === true, ...(result.setup ? { setup: result.setup } : {}), ...(result.org_name ? { org_name: result.org_name, name_suffixed: result.name_suffixed } : {}), ...(result.authContext ? { auth: publicAuthContext(result.authContext) } : {}) };
  });
  app.get("/instances", async () => ({ ok: true, instances: await listInstances() }));
  app.get("/instances/:id", async (request) => ({ ok: true, ...(await readInstance(param(request, "id"))) }));
  // A Fully set up launch's demo history: progress while its worker writes it, then what it wrote. Polled by the
  // instance view; read only. Guarded like every Suite route (404 in production, the admin login where gated).
  app.get("/instances/:id/demo-history", { config: { access: { public: "Signup Suite, development only: the plugin hooks answer 404 in production and require the admin login where gated" } } }, async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    // While the launch's setup runs in the background (the demo company before its history starts, or a copy of the
    // master), say so; a copy's history is the master's, read once the copy is done.
    const suite = record.suite as Record<string, any>;
    const setup = suite.setup || {};
    const copying = suite.copy && setup.status !== "complete";
    const history = copying ? { status: "idle", done: 0, total: 0, started_at: "", finished_at: "" } : await (await import("../development/demo-history/index.js")).demoHistoryStatus(String(record.org_id));
    // A copy's progress: rows written of the rows planned, the table it is on, then its files (platform/org-copy).
    const copy = suite.copy ? await (await import("./service.js")).copyState(String(record.id)) : null;
    // A copy waiting for a master of newer demo code still building: how far that build is.
    const awaited = suite.copy && setup.waiting_for ? await (await import("./master.js")).masterById(String(setup.waiting_for)).catch(() => null) : null;
    return { ok: true, history, ...(setup.status ? { setup: { status: setup.status, started_at: setup.started_at || "", ...(setup.finished_at ? { finished_at: setup.finished_at } : {}), ...(setup.error ? { error: setup.error } : {}), ...(suite.copy ? { copy: true, seconds: suite.copy.seconds || 0, ...(copy?.progress ? { progress: copy.progress } : {}), ...(setup.waiting_for ? { waiting: { done: awaited?.done || 0, total: awaited?.total || 0 } } : {}) } : {}) } } : {}) };
  });
  // The master demo companies (master.ts): the one each launch copies, the one building, and Rebuild. Rebuild answers
  // with what the sweep did (started, waiting for another build, busy) so the Suite can say why nothing builds.
  app.get("/master", async () => ({ ok: true, masters: await (await import("./master.js")).masterSummary() }));
  // A dry run of copying a master (master.ts checkMasterCopy): every key, rule or row the copy would refuse, found at
  // once and rolled back. Writes nothing; { instance_id } picks a master, else the one a default launch copies. It runs
  // in the background (a full company outlasts a request); its findings are `last_check` in GET /master.
  app.post("/master/check", async (request) => ({ ok: true, check: await (await import("./master.js")).checkMasterCopy(String((body(request) as Record<string, unknown>).instance_id || "")) }));
  app.post("/master/rebuild", async () => {
    const masters = await import("./master.js");
    const result = await masters.ensureMasters({ force: true });
    return { ok: true, result, masters: await masters.masterSummary() };
  });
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
  // Stop a copy of the master between chunks (it keeps what it wrote), or continue a stopped one from where it stopped.
  app.post("/instances/:id/copy/stop", { config: { access: { public: "Signup Suite, development only: the plugin hooks answer 404 in production and require the admin login where gated" } } }, async (request) => ({ ok: true, copy: await (await import("./service.js")).stopCopy(param(request, "id")) }));
  app.post("/instances/:id/copy/resume", { config: { access: { public: "Signup Suite, development only: the plugin hooks answer 404 in production and require the admin login where gated" } } }, async (request) => ({ ok: true, copy: await (await import("./service.js")).continueCopy(param(request, "id")) }));
  app.delete("/instances/:id", async (request) => ({ ok: true, ...(await deleteInstance(param(request, "id"))) }));
  // Open a launched organization again (sign in as its owner).
  app.post("/instances/:id/open", async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    // A master is only ever copied; a copy still being made has nothing to open yet.
    if ((record.suite as Record<string, any>).master) return reply.code(409).send({ ok: false, error: "The master company is never opened; launch a copy of it." });
    if ((record.suite as Record<string, any>).copy && (record.suite as Record<string, any>).setup?.status !== "complete") return reply.code(409).send({ ok: false, error: "This company is still being copied." });
    // { user_id } signs in as that person instead of the owner (giving them a login the first time; people.ts).
    const userId = String((body(request) as Record<string, unknown>).user_id || "").trim();
    const metadata = { source: "signup_suite_open", sandbox_instance_id: record.id, ...(userId ? { signed_in_as: userId } : {}) };
    const ctx = userId
      ? await loginPlatformVerifiedIdentity({ identity: await (await import("./people.js")).loginForPerson(String(record.org_id), userId), organizationId: String(record.org_id), metadata })
      : await loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: String(record.org_id), metadata });
    setPlatformAuthCookies(request, reply, ctx.sessionId, ctx.csrfToken);
    await rememberPlatformAccount(request, reply, ctx);
    return { ok: true, redirect: "/portal/" };
  });
  // The control panel for a launched company (suite.js "Controls"): demo mode and issuing leads, for running a demo from
  // a window that is not shared. Each acts as the company's owner, as Resume does; nothing here signs this browser in.
  const suiteRecord = async (request: FastifyRequest) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite || !record.org_id) throw Object.assign(new Error("That Signup Suite organization was not found."), { statusCode: 404, code: "not_found" });
    if ((record.suite as Record<string, any>).master) throw Object.assign(new Error("The master company is never used directly; launch a copy of it."), { statusCode: 409, code: "master_company" });
    return record;
  };
  const asOwner = (record: Record<string, unknown>, source: string) => loginPlatformIdentity({ email: String(record.email), password: String(record.password), organizationId: String(record.org_id), metadata: { source, sandbox_instance_id: record.id } });
  app.get("/instances/:id/controls", async (request) => {
    const record = await suiteRecord(request);
    const ctx = await asOwner(record, "signup_suite_controls");
    const { syntheticLeadOptions } = await import("../development/synthetic-leads.js");
    const { organizationDemoMode } = await import("../guided-experiences/dev.js");
    return { ok: true, organization_id: String(record.org_id), demo_mode: await organizationDemoMode(ctx), leads: await syntheticLeadOptions(ctx) };
  });
  // { demo: boolean }: demo mode hides the development tools in the company (guided-experiences/dev.ts guidedDevAccess).
  app.post("/instances/:id/demo-mode", async (request) => {
    const record = await suiteRecord(request);
    const demo = (body(request) as Record<string, unknown>).demo === true;
    const { patchOrganization } = await import("../platform/storage.js");
    await patchOrganization(String(record.org_id), { metadata: { demo_mode: demo } });
    return { ok: true, demo_mode: demo };
  });
  // Leads, as the dev console's Leads section adds them (development/synthetic-leads.ts): { count, fields, source_id,
  // custom?, request_id? }. Each arrives through receiveLead, so routing and the company's new-lead rules run.
  app.post("/instances/:id/leads", async (request) => {
    const record = await suiteRecord(request);
    const ctx = await asOwner(record, "signup_suite_leads");
    return { ok: true, ...(await (await import("../development/synthetic-leads.js")).generateSyntheticLeads(ctx, body(request))) };
  });
  // Everyone in a launched company who can sign in, for Sign in as.
  app.get("/instances/:id/people", async (request, reply) => {
    const record = await sandboxStore.readTestOrg(param(request, "id"));
    if (!record || !record.suite) return reply.code(404).send({ ok: false, error: "That Signup Suite organization was not found." });
    return { ok: true, people: await (await import("./people.js")).listSuitePeople(String(record.org_id)) };
  });
  // Save what an organization went through as a preset at a layer: { layer, id, title?, description? }.
  app.post("/instances/:id/snapshot", async (request) => {
    const { requireLibraryEditor } = await import("../config-library/access.js");
    const caller = await requireLibraryEditor(request, { csrf: true });
    return { ok: true, preset: await snapshotPreset(param(request, "id"), body(request), caller.author) };
  });
}
