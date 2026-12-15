import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Removing a stage with choices (crm/stage-removal.ts) and version history with restore (crm/pipeline-history.ts,
// work/config-versions.ts). docs/architecture/crm-overview.md, "Removing a stage" and "Version history".

let app: any = null;
let storageRoot = "";
function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) } });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-stage-removal-"));
  // Runs on SQLite by default and on PostgreSQL through tests/run-embedded-postgres.mjs, which sets TEST_POSTGRES_URL
  // (there the CRM's project list is reused while unchanged: crm/project-source.ts).
  const postgresUrl = String(process.env.TEST_POSTGRES_URL || "");
  if (postgresUrl) {
    const pg = (await import("pg")).default;
    const db = new pg.Client({ connectionString: postgresUrl });
    await db.connect(); await db.query("DROP SCHEMA IF EXISTS public CASCADE"); await db.query("CREATE SCHEMA public"); await db.end();
  }
  Object.assign(process.env, {
    FIRSTMEASURE_DATABASE_MODE: postgresUrl ? "postgres" : "local", DATABASE_URL: postgresUrl, POSTGRES_POOL_MAX: "4", POSTGRES_AUTO_MIGRATE: "false",
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  if (process.env.TEST_POSTGRES_URL) await (await import("../src/database/postgres.js")).closePostgresPools().catch(() => undefined);
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Stage Removal Co", organization_id: `org_crmrm_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "crm.views": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}


const node = (id: string, deps: string[] = [], extra: Record<string, unknown> = {}) => ({ id, title: id[0]!.toUpperCase() + id.slice(1), terminology_key: "work.stage", completion_mode: "manual", ...(deps.length ? { depends_on: deps } : {}), ...extra });
const todo = (id: string) => ({ id, automation: "work.createTodo.v1", input: { title: id, key: id }, title: `To-do ${id}`, description: "A to-do" });
/** call → visit → quote → signed, with a to-do on the quote and its own timer. */
const sale = () => ({ id: "rm_sale", name: "Sale", category_ids: ["sales"], work_plan: { root_nodes: [{ id: "phase", title: "Sale", terminology_key: "work.phase", completion_mode: "all_children", children: [
  node("call"), node("visit", ["call"]),
  node("quote", ["visit"], { timers: [{ id: "quote_wait", anchor: "ready", offset_minutes: 60 }], automation_bindings: { onReady: [todo("send_quote")], onTimer: [{ ...todo("chase_quote"), conditions: { match: "all", rules: [{ field: "payload.timer_id", operator: "equals", value: "quote_wait" }] } }] } }),
  node("signed", ["quote"])
] }] } });
/** Another pipeline with an automation that moves leads into the sale's quote stage. */
const other = () => ({ id: "rm_other", name: "Other", work_plan: { root_nodes: [{ id: "o_phase", title: "Other", terminology_key: "work.phase", completion_mode: "all_children", children: [
  node("o_one", [], { automation_bindings: { onCompleted: [{ ...todo("o_send"), title: "Send back to the quote", moves_to: { template_id: "rm_sale", stage_id: "quote" } }] } })
] }] } });

async function setup() {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  for (const template of [sale(), other()]) await saveScopeTemplate(orgId, "default", template as any, { publicationAuthorId: userId });
  const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, "default");
  await saveIntakeRouting(orgId, "default", { expected_revision: routing.revision, data: { ...routing, routing_mode: "formula", default_template_id: "rm_sale", rules: [
    { id: "to_quote", title: "Quotes first", entry: "scope", template_id: "rm_sale", stage_id: "quote", formula: { match: "all", conditions: [{ field: "lead_source.form_name", operator: "equals", value: "Quote" }] } }] } });
  const view = await client.request("POST", `/v1/crm/organizations/${orgId}/views`, { name: "Quotes", collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "stage_id", operator: "equals", value: "rm_sale:quote" }] } } });
  const { createProject } = await import("../projects/create.js");
  const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
  const { transitionWorkNode } = await import("../work/service.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  const leads: string[] = [];
  for (const title of ["Alpha", "Beta"]) {
    const project = await createProject(orgId, { data: { title, scope_template_id: "rm_sale" } });
    const [plan] = await listPlanRecords(orgId, { project_id: project.id, sales: true });
    for (const stage of ["call", "visit"]) {
      const row = (await listNodeRecords(orgId, { plan_id: String(plan!.id) })).find(n => n.template_node_id === stage)!;
      await transitionWorkNode(orgId, String(row.id), "completed", {});
      await drainWorkEvents();
    }
    leads.push(String(plan!.id));
  }
  const base = `/v1/crm/organizations/${orgId}/pipelines/rm_sale`;
  return { client, orgId, userId, base, view: view.view || view, leads };
}

test("removing a stage: the impact lists what it holds, and a remove without the choices it needs is refused", async () => {
  const { client, base } = await setup();
  const { impact } = await client.request("GET", `${base}/stages/quote/impact`);
  assert.equal(impact.leads.count, 2, "two leads are in the quote stage");
  assert.deepEqual(impact.leads.options, ["move", "leave", "lost"]);
  assert.deepEqual(impact.automations.items.map((a: any) => [a.kind, a.id]).sort(), [["automation", "chase_quote"], ["automation", "send_quote"], ["timer", "quote_wait"]]);
  assert.deepEqual(impact.arrows, { into: [{ stage_id: "visit", title: "Visit" }], out: [{ stage_id: "signed", title: "Signed" }], reconnect: [{ stage_id: "signed", depends_on: ["visit"] }], options: ["reconnect", "pick"] });
  assert.deepEqual(impact.inbound.items.map((i: any) => [i.where, i.template_id || i.rule_id]).sort(), [["intake_rule", "to_quote"], ["other_pipeline", "rm_other"]]);
  assert.deepEqual(impact.references.items.map((r: any) => [r.kind, r.fixable]), [["view", true]]);
  assert.deepEqual(impact.needs_choices, ["leads", "automations", "inbound"]);

  const refused = await client.raw("POST", `${base}/stages`, { op: "remove", stage_id: "quote", expected_revision: impact.revision, choices: { leads: { action: "leave" } } });
  assert.equal(refused.statusCode, 400);
  const body = JSON.parse(refused.body);
  assert.equal(body.code, "choices_required");
  assert.deepEqual(body.details?.missing ?? body.missing, ["automations", "inbound"], refused.body.slice(0, 400));
  // Nothing changed.
  assert.equal((await client.request("GET", `${base}/stages/quote/impact`)).impact.revision, impact.revision);
});

test("removing a stage: move its leads and automations, retarget what sends leads there, fix the view", async () => {
  const { client, orgId, base, view, leads } = await setup();
  const { impact } = await client.request("GET", `${base}/stages/quote/impact`);
  const done = await client.request("POST", `${base}/stages`, { op: "remove", stage_id: "rm_sale:quote", expected_revision: impact.revision, choices: {
    leads: { action: "move", to_stage_id: "signed" }, automations: { action: "move", to_stage_id: "rm_sale:signed" }, inbound: { action: "retarget" }, references: { fix: true } } });
  assert.deepEqual(done.leads.map((l: any) => [l.plan_id, l.ok]).sort(), leads.map(id => [id, true]).sort());
  const { readScopeTemplate } = await import("../scopes/storage.js");
  const stages = (await readScopeTemplate(orgId, "default", "rm_sale") as any).definition.work_plan.root_nodes[0].children;
  assert.deepEqual(stages.map((s: any) => [s.id, s.depends_on || []]), [["call", []], ["visit", ["call"]], ["signed", ["visit"]]], "reconnected");
  const signed = stages.at(-1);
  assert.deepEqual([signed.automation_bindings.onReady.map((b: any) => b.id), signed.automation_bindings.onTimer.map((b: any) => b.id), signed.timers.map((t: any) => t.id)], [["send_quote"], ["chase_quote"], ["quote_wait"]]);
  const moved = (await readScopeTemplate(orgId, "default", "rm_other") as any).definition.work_plan.root_nodes[0].children[0].automation_bindings.onCompleted[0];
  assert.deepEqual(moved.moves_to, { template_id: "rm_sale", stage_id: "signed" });
  const { readIntakeRouting } = await import("../scopes/router.js");
  assert.equal((await readIntakeRouting(orgId, "default")).rules[0]!.stage_id, "signed");
  const views = await client.request("GET", `/v1/crm/organizations/${orgId}/views`);
  const fixed = (views.views || views).find((v: any) => v.id === view.id);
  assert.equal(fixed.definition.filter.rules[0].value, "rm_sale:signed");
  // Each move is in the lead's project history, as a stage move.
  const { listProjectChanges } = await import("../history/storage.js");
  const { listPlanRecords } = await import("../work/storage.js");
  const plan = (await listPlanRecords(orgId, {})).find(p => String(p.id) === leads[0])!;
  const history = await listProjectChanges(orgId, { project_id: String(plan.project_id), domain: "scope" });
  assert.ok(history.some((change: any) => change.op === "stage_moved" && change.source?.tool === "crm_pipeline"), "moved, by the pipeline editor");
});

test("removing a stage: leave its leads on the old version, delete its automations and what sends leads there; or mark them lost", async () => {
  const { client, orgId, base, leads } = await setup();
  let { impact } = await client.request("GET", `${base}/stages/quote/impact`);
  const left = await client.request("POST", `${base}/stages`, { op: "remove", stage_id: "quote", expected_revision: impact.revision, apply_to_instances: "open",
    choices: { leads: { action: "leave" }, automations: { action: "delete" }, inbound: { action: "delete" }, arrows: { action: "pick", depends_on: { signed: ["call"] } } } });
  assert.equal(left.leads.length, 0);
  const { readScopeTemplate } = await import("../scopes/storage.js");
  const stages = (await readScopeTemplate(orgId, "default", "rm_sale") as any).definition.work_plan.root_nodes[0].children;
  assert.deepEqual(stages.map((s: any) => [s.id, s.depends_on || [], Object.keys(s.automation_bindings || {})]), [["call", [], []], ["visit", ["call"], []], ["signed", ["call"], []]], "picked arrow; automations gone");
  assert.deepEqual((await readScopeTemplate(orgId, "default", "rm_other") as any).definition.work_plan.root_nodes[0].children[0].automation_bindings.onCompleted, []);
  const { readIntakeRouting } = await import("../scopes/router.js");
  const rule = (await readIntakeRouting(orgId, "default")).rules[0]!;
  assert.equal(rule.id, "to_quote");
  assert.equal(rule.stage_id, undefined, "the rule's leads start at the beginning now");
  // Left: both leads still have the quote stage on the version they run.
  const { listNodeRecords } = await import("../work/storage.js");
  for (const planId of leads) assert.ok((await listNodeRecords(orgId, { plan_id: planId })).some(n => n.template_node_id === "quote" && ["ready", "active"].includes(String(n.status))));
  assert.deepEqual(left.instances?.results ?? [], [], "pushed to no lead: both were left");

  // Lost: on a fresh pipeline.
  const second = await setup();
  ({ impact } = await second.client.request("GET", `${second.base}/stages/quote/impact`));
  const lost = await second.client.request("POST", `${second.base}/stages`, { op: "remove", stage_id: "quote", expected_revision: impact.revision,
    choices: { leads: { action: "lost", reason: "Stage retired" }, automations: { action: "delete" }, inbound: { action: "delete" } } });
  assert.deepEqual(lost.leads.map((l: any) => l.ok), [true, true]);
  const { readPlanRecord } = await import("../work/storage.js");
  for (const planId of second.leads) assert.equal((await readPlanRecord(second.orgId, planId))!.outcome, "lost");
});

test("a pipeline's history: who, when and what changed in words; restore is a new version; history only grows", async () => {
  const { client, orgId, userId, base } = await setup();
  let versions = (await client.request("GET", `${base}/versions`));
  const first = versions.current;
  const renamed = await client.request("POST", `${base}/stages`, { op: "rename", stage_id: "visit", title: "Site visit", expected_revision: first });
  const removed = await client.request("POST", `${base}/stages`, { op: "remove", stage_id: "call", expected_revision: renamed.revision, choices: {} });
  versions = await client.request("GET", `${base}/versions`);
  assert.equal(versions.current, removed.revision);
  assert.deepEqual(versions.versions.slice(0, 2).map((v: any) => [v.version, v.changes, v.author_user_id, v.author_name]), [
    [removed.revision, ["Removed stage “Call”", "Changed the arrows into “Site visit”"], userId, "Owner User"],
    [renamed.revision, ["Renamed stage “Visit” to “Site visit”"], userId, "Owner User"]]);

  // Restore the first version: a new version, the same stages as then, the automations back.
  const stale = await client.raw("POST", `${base}/restore`, { version: first, expected_revision: renamed.revision });
  assert.equal(stale.statusCode, 409);
  const restored = await client.request("POST", `${base}/restore`, { version: first, expected_revision: removed.revision });
  assert.equal(restored.revision, removed.revision + 1);
  const { readScopeTemplate } = await import("../scopes/storage.js");
  const stages = (await readScopeTemplate(orgId, "default", "rm_sale") as any).definition.work_plan.root_nodes[0].children;
  assert.deepEqual(stages.map((s: any) => s.title), ["Call", "Visit", "Quote", "Signed"]);
  assert.deepEqual(stages[2].automation_bindings.onReady.map((b: any) => b.id), ["send_quote"]);
  const after = await client.request("GET", `${base}/versions`);
  assert.deepEqual(after.versions.map((v: any) => v.version), [restored.revision, ...versions.versions.map((v: any) => v.version)], "append-only: every earlier version is still there");
  assert.equal(after.versions[0].changes[0], `Restored version ${first}`);
  // Redo with the edit's answer about running leads: restored, then pushed to open leads.
  const redo = await client.request("POST", `${base}/restore`, { version: removed.revision, expected_revision: restored.revision, apply_to_instances: "open" });
  assert.equal(redo.revision, restored.revision + 1);
  assert.deepEqual([redo.instances.mode, redo.instances.open_instances, redo.instances.updated], ["apply", 2, 2], JSON.stringify(redo));
  assert.equal(restored.instances, undefined, "no push unless asked");
});

test("routing, sources and organization rules keep versions too, and restore through their own writers", async () => {
  const { client, orgId } = await setup();
  const api = `/v1/crm/organizations/${orgId}`;
  // Routing: setup saved it once (baseline before it, then the save). Change it through the route, then restore.
  let routing = await client.request("GET", `${api}/config/routing/versions`);
  const before = routing.current;
  const { readIntakeRouting } = await import("../scopes/router.js");
  const current = await readIntakeRouting(orgId, "default");
  await client.request("PUT", `/v1/scopes/organizations/${orgId}/branches/default/intake-routing`, { expected_revision: current.revision, data: { ...current, rules: [] } });
  routing = await client.request("GET", `${api}/config/routing/versions`);
  assert.equal(routing.current, before + 1);
  assert.deepEqual(routing.versions[0].changes, ["Removed routing rule “Quotes first”"]);
  assert.ok(routing.versions[0].author_user_id, "the person is recorded");
  const restored = await client.request("POST", `${api}/config/routing/restore`, { version: before, expected_version: routing.current });
  assert.equal(restored.version, before + 2);
  assert.equal((await readIntakeRouting(orgId, "default")).rules[0]!.stage_id, "quote");
  assert.equal((await client.request("GET", `${api}/config/routing/versions`)).versions[0].changes[0], `Restored version ${before}`);
  assert.equal((await client.raw("POST", `${api}/config/routing/restore`, { version: before, expected_version: before })).statusCode, 409, "a stale version is refused");

  // Sources: add one, restore the catalog without it.
  const sources = (await client.request("GET", `${api}/sources`)).sources;
  await client.request("PUT", `${api}/sources`, { sources: [...sources, { id: "mailer", label: "Mailer", channel: "other", parent_id: "", active: true }] });
  let history = await client.request("GET", `${api}/config/sources/versions`);
  assert.deepEqual(history.versions[0].changes, ["Added source “Mailer”"]);
  const baseline = history.versions.at(-1).version;
  await client.request("POST", `${api}/config/sources/restore`, { version: history.versions[1]?.version ?? baseline, expected_version: history.current });
  assert.ok(!(await client.request("GET", `${api}/sources`)).sources.some((s: any) => s.id === "mailer"));

  // Organization rules: a save is a version.
  const { readAutomationRules, saveAutomationRules } = await import("../work/rules.js");
  const rules = await readAutomationRules(orgId, "default");
  await saveAutomationRules(orgId, "default", { expected_revision: rules.revision, rules: [...rules.rules, { id: "rm_new_lead", title: "Welcome", description: "Tell the team", event: "lead.received", automation: "work.createTodo.v1", input: { title: "Call the new lead", key: "welcome" } }] });
  history = await client.request("GET", `${api}/config/rules/versions`);
  assert.ok(history.versions[0].changes.includes("Added rule “Welcome”"), JSON.stringify(history.versions[0]));
});
