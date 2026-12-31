import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// A lead source's routing read and written as one automation (crm/source-routing.ts; docs/architecture/crm-overview.md,
// "Routing by source").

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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-source-routing-"));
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
    name: "Owner User", company: "Source Routing Co", organization_id: `org_crmsr_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "crm.views": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}



const node = (id: string, deps: string[] = []) => ({ id, title: id[0]!.toUpperCase() + id.slice(1), terminology_key: "work.stage", completion_mode: "manual", ...(deps.length ? { depends_on: deps } : {}) });
const pipeline = (id: string, stages: unknown[]) => ({ id, name: id === "sr_sale" ? "Sale" : "Fix", work_plan: { root_nodes: [{ id: `${id}_phase`, title: id, terminology_key: "work.phase", completion_mode: "all_children", children: stages }] } });
const clause = (field: string, operator: string, value: unknown) => ({ field, operator, value });
const ROUTING_RULES = [
  { id: "r_shared", title: "Leaks go to a repair", entry: "scope", template_id: "sr_fix", formula: { match: "all", conditions: [clause("lead_source.source_id", "in", ["inspect", "mailer"]), clause("form_submission.answers.leak", "equals", "yes")] } },
  { id: "r_inspect", title: "Google inspections skip the call", entry: "scope", template_id: "sr_sale", stage_id: "visit", formula: { match: "all", conditions: [clause("lead_source.source_id", "equals", "inspect"), clause("lead_source.utm_source", "equals", "google")] } },
  { id: "r_inspect_default", title: "Other inspections", entry: "scope", template_id: "sr_sale", stage_id: "call", formula: { match: "all", conditions: [clause("lead_source.source_id", "equals", "inspect")] } },
  { id: "r_calls", title: "Missed calls", entry: "unscoped", formula: { match: "all", conditions: [clause("lead_source.kind", "in", "missed_call")] } }
];

async function setup() {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", pipeline("sr_sale", [node("call"), node("visit", ["call"])]) as any, { publicationAuthorId: userId });
  await saveScopeTemplate(orgId, "default", pipeline("sr_fix", [node("scheduled"), node("paid", ["scheduled"])]) as any, { publicationAuthorId: userId });
  const api = `/v1/crm/organizations/${orgId}`;
  await (await import("../crm/sources.js")).saveSourceCatalog(orgId, { sources: [
    { id: "inspect", label: "Free inspection", channel: "web", parent_id: "", active: true, rules: { match: "all", rules: [{ field: "lead_source.form_name", operator: "equals", value: "Free roof inspection" }] } },
    { id: "mailer", label: "Mailer", channel: "other", parent_id: "", active: true }
  ] });
  const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, "default");
  await saveIntakeRouting(orgId, "default", { expected_revision: routing.revision, data: { ...routing, routing_mode: "formula", default_entry: "scope", default_template_id: "sr_sale", rules: ROUTING_RULES } });
  return { client, orgId, userId, api };
}
const asInput = (read: any) => ({
  branches: read.branches.map((b: any) => ({ rule_id: b.rule_id, title: b.title, ...(b.description ? { description: b.description } : {}), enabled: b.enabled, when: b.when, then: { entry: b.then.entry, ...(b.then.template_id ? { template_id: b.then.template_id } : {}), ...(b.then.stage_id ? { stage_id: b.then.stage_id } : {}) } })),
  default: read.default.from === "source" ? { then: { entry: read.default.then.entry, template_id: read.default.then.template_id, ...(read.default.then.stage_id ? { stage_id: read.default.then.stage_id } : {}) } } : null,
  expected_revision: read.revision
});
const shape = (rules: any[]) => rules.map(r => [r.id, r.entry, r.template_id || "", r.stage_id || "", JSON.stringify(r.formula.conditions.map((c: any) => [c.field, c.operator, c.value]))]);

test("a source's routing reads as one automation: ordered branches, shared rules flagged, its own default, in English", async () => {
  const { client, api } = await setup();
  const { routing } = await client.request("GET", `${api}/sources/inspect/routing`);
  assert.equal(routing.trigger.label, "A new lead arrives from “Free inspection”");
  assert.deepEqual(routing.branches.map((b: any) => [b.rule_id, b.shared, (b.other_sources || []).map((s: any) => s.id), b.then.template_id, b.then.stage_id || ""]), [
    ["r_shared", true, ["mailer"], "sr_fix", ""],
    ["r_inspect", false, [], "sr_sale", "visit"]
  ], "the missed-calls rule never runs for this source: its own default comes first");
  assert.deepEqual(routing.branches[0].when, { match: "all", rules: [{ field: "form_submission.answers.leak", operator: "equals", value: "yes" }] });
  assert.deepEqual([routing.default.from, routing.default.rule_id, routing.default.then.stage_title], ["source", "r_inspect_default", "Call"]);
  assert.match(routing.english, /^When a new lead arrives from “Free inspection”: If .+, it starts “Fix” at “Scheduled”\. If .+, it starts “Sale” at “Visit”\. Otherwise it starts “Sale” at “Call”\.$/);
  // A source with no rules of its own: the shared rule, the organization's rule for every source, then the organization's default.
  const mailer = (await client.request("GET", `${api}/sources/mailer/routing`)).routing;
  assert.deepEqual(mailer.branches.map((b: any) => [b.rule_id, b.shared]), [["r_shared", true], ["r_calls", true]]);
  assert.deepEqual([mailer.default.from, mailer.default.then.template_id], ["organization", "sr_sale"]);
});

test("what happens next: the lead.received organization rules for this source, as inventory entries", async () => {
  const { client, orgId, userId, api } = await setup();
  const { readAutomationRules, saveAutomationRules } = await import("../work/rules.js");
  const current = await readAutomationRules(orgId, "default");
  const note = (id: string, title: string, conditions?: unknown) => ({ id, enabled: true, title, description: `${title}.`, event: "lead.received", automation: "notification.create.v1", input: { title }, ...(conditions ? { conditions } : {}) });
  await saveAutomationRules(orgId, "default", { expected_revision: current.revision, rules: [...current.rules as any[],
    note("n_all", "Tell the office"),
    note("n_inspect", "Tell the inspector", { match: "all", rules: [{ field: "lead_source.source_id", operator: "equals", value: "inspect" }, { field: "lead_source.utm_source", operator: "equals", value: "google" }] }),
    note("n_mailer", "Tell marketing", { "lead_source.source_id": "mailer" }),
    { id: "n_other_event", enabled: true, title: "Not new leads", description: "x.", event: "project.created", automation: "notification.create.v1", input: { title: "x" } }
  ] }, { authorUserId: userId });
  const { routing } = await client.request("GET", `${api}/sources/inspect/routing`);
  const mine = routing.rules.filter((r: any) => ["n_all", "n_inspect", "n_mailer", "n_other_event"].includes(r.edit.rule_id));
  assert.deepEqual(mine.map((r: any) => [r.edit.rule_id, r.match, r.edit.where]).sort(), [["n_all", "every_source", "rules"], ["n_inspect", "this_source", "rules"]]);
  const inspector = mine.find((r: any) => r.edit.rule_id === "n_inspect");
  assert.match(inspector.ref, /^A-/);
  assert.match(inspector.words.summary, /google/i, "its other conditions stay in its words");
  const mailer = (await client.request("GET", `${api}/sources/mailer/routing`)).routing.rules.map((r: any) => r.edit.rule_id);
  assert.ok(mailer.includes("n_mailer") && mailer.includes("n_all") && !mailer.includes("n_inspect"));
});

test("writing a source's routing: round-trip, changes, a stale revision refused, a shared rule split", async () => {
  const { client, orgId, api } = await setup();
  const { readIntakeRouting } = await import("../scopes/router.js");
  const before = shape((await readIntakeRouting(orgId, "default")).rules);
  let { routing } = await client.request("GET", `${api}/sources/inspect/routing`);
  // Saved back unchanged: routing is the same.
  ({ routing } = await client.request("PUT", `${api}/sources/inspect/routing`, asInput(routing)));
  assert.deepEqual(shape((await readIntakeRouting(orgId, "default")).rules), before);

  // A stale revision is refused.
  const stale = await client.raw("PUT", `${api}/sources/inspect/routing`, { ...asInput(routing), expected_revision: routing.revision - 1 });
  assert.equal(stale.statusCode, 409);
  assert.deepEqual([JSON.parse(stale.body).code, JSON.parse(stale.body).details.revision], ["routing_changed", routing.revision]);
  const invalid = await client.raw("PUT", `${api}/sources/inspect/routing`, { ...asInput(routing), branches: [{ when: null, then: { entry: "scope", template_id: "nope" } }] });
  assert.deepEqual([invalid.statusCode, JSON.parse(invalid.body).code, JSON.parse(invalid.body).details.errors.length], [400, "source_routing_invalid", 1]);

  // Change the source's own branch, add one, and drop its own default (the organization's applies).
  const input = asInput(routing);
  input.branches[1].then = { entry: "scope", template_id: "sr_fix" };
  input.branches.push({ title: "Big roofs", when: { match: "all", rules: [{ field: "form_submission.answers.roof_size", operator: "equals", value: "large" }] }, then: { entry: "scope", template_id: "sr_sale", stage_id: "visit" } });
  input.default = null;
  ({ routing } = await client.request("PUT", `${api}/sources/inspect/routing`, input));
  assert.deepEqual(routing.branches.map((b: any) => [b.rule_id, b.then.template_id || "", b.then.stage_id || ""]), [["r_shared", "sr_fix", ""], ["r_inspect", "sr_fix", ""], [routing.branches[2].rule_id, "sr_sale", "visit"], ["r_calls", "", ""]]);
  assert.equal(routing.default.from, "organization");
  // The mailer is untouched.
  assert.deepEqual((await client.request("GET", `${api}/sources/mailer/routing`)).routing.branches.map((b: any) => b.rule_id), ["r_shared", "r_calls"]);

  // A shared rule changed for this source: refused without split; with it, this source gets a copy and the shared rule
  // stops matching it.
  const changed = asInput(routing);
  changed.branches[0].then = { entry: "scope", template_id: "sr_sale" };
  const refused = await client.raw("PUT", `${api}/sources/inspect/routing`, changed);
  assert.equal(refused.statusCode, 409);
  assert.deepEqual([JSON.parse(refused.body).code, JSON.parse(refused.body).details.rule_id], ["routing_rule_shared", "r_shared"]);
  assert.equal((await client.raw("PUT", `${api}/sources/inspect/routing`, { ...changed, split: ["r_other"] })).statusCode, 409, "split names the rules it splits");
  ({ routing } = await client.request("PUT", `${api}/sources/inspect/routing`, { ...changed, split: ["r_shared"] }));
  assert.deepEqual(routing.branches.slice(0, 1).map((b: any) => [b.shared, b.then.template_id]), [[false, "sr_sale"]]);
  const rules = (await readIntakeRouting(orgId, "default")).rules as any[];
  assert.deepEqual(rules.find(r => r.id === "r_shared").formula.conditions[0], { id: "condition_1", field: "lead_source.source_id", operator: "in", value: ["mailer"] });
  const mailer = (await client.request("GET", `${api}/sources/mailer/routing`)).routing;
  assert.deepEqual(mailer.branches.map((b: any) => [b.rule_id, b.shared, b.then.template_id || ""]), [["r_shared", false, "sr_fix"], ["r_calls", true, ""]], "now the mailer's own");
  // Every save is a version of intake routing.
  const versions = await client.request("GET", `${api}/config/routing/versions`);
  assert.ok(versions.versions[0].changes.some((change: string) => /routing rule/.test(change)), JSON.stringify(versions.versions[0]));
});

test("a source's fields: its form's questions from the form definition, lead source fields, tags, with samples", async () => {
  const { client, orgId, api } = await setup();
  const { saveRecord } = await import("../forms/storage.js");
  await saveRecord(orgId, "forms", "form_inspect", { name: "Free roof inspection", branch_id: "default", definition: { steps: [{ id: "s1", title: "", items: [
    { id: "i1", kind: "select", param: "roof_age", label: "How old is the roof?", options: [{ value: "under_10", label: "Under 10 years" }, { value: "over_20", label: "Over 20 years" }] },
    { id: "i2", kind: "boolean", param: "leak", label: "Is it leaking?" },
    { id: "i4", kind: "number", param: "roof_age_years", label: "Roof age", unit: "years" },
    { id: "i3", kind: "content", label: "Thanks" }
  ] }] } });
  const { receiveLead } = await import("../leads/receive.js");
  await receiveLead(orgId, { source: { kind: "web_form", provider: "Web form", form_name: "Free roof inspection", form_id: "form_inspect", utm_source: "google" } as any, address: "1 Elm St",
    contacts: [{ name: "Ada Answer", phone: nextTestPhone() }], project_data: { form_submission: { answers: { roof_age: "over_20", leak: true } } } } as any);
  const fields = await client.request("GET", `${api}/sources/inspect/fields`);
  assert.equal(fields.recent_leads, 1);
  assert.deepEqual(fields.forms, [{ id: "form_inspect", name: "Free roof inspection" }]);
  const byKey = new Map(fields.fields.map((f: any) => [f.key, f]));
  assert.deepEqual(byKey.get("form_submission.answers.roof_age"), { key: "form_submission.answers.roof_age", label: "How old is the roof?", type: "select", group: "form", form_id: "form_inspect",
    options: [{ value: "under_10", label: "Under 10 years" }, { value: "over_20", label: "Over 20 years" }], samples: ["over_20"] });
  assert.deepEqual([(byKey.get("form_submission.answers.leak") as any).type, (byKey.get("form_submission.answers.leak") as any).samples], ["boolean", ["true"]]);
  assert.ok(!byKey.has("form_submission.answers.undefined"), "content blocks are not fields");
  assert.deepEqual([(byKey.get("form_submission.answers.roof_age_years") as any).type, (byKey.get("form_submission.answers.roof_age_years") as any).unit], ["number", "years"]);
  assert.deepEqual((byKey.get("lead_source.utm_source") as any).samples, ["google"]);
  assert.deepEqual((byKey.get("lead_source.form_name") as any).samples, ["Free roof inspection"]);
});

test("the map links each catalog source to its routing; the assistant fills the popover and saves nothing", async () => {
  const { client, orgId, userId, api } = await setup();
  const map = await client.request("POST", `${api}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["sr_sale"] }] } } });
  const sale = map.pipelines.find((p: any) => p.template_id === "sr_sale");
  const inspect = sale.sources.find((s: any) => s.id === "inspect");
  if (inspect) assert.deepEqual(inspect.routing_ref, { source_id: "inspect", rule_id: "r_inspect_default" });

  const { sourceRoutingTools } = await import("../crm/source-routing-agent.js");
  const fill = sourceRoutingTools[0]!;
  const run = (ui: any): any => ({ agentId: "assistant", orgId, branchId: "default", userId, ctx: { orgId, userId }, subjectId: "main", input: { ui_context: ui }, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  assert.match(String(fill.gate!(run({}))), /routing popover/);
  const open = run({ source_routing: { sr_source_id: "inspect" } });
  assert.equal(fill.gate!(open), true);
  const before = (await client.request("GET", `${api}/sources/inspect/routing`)).routing.revision;
  const bad: any = await fill.execute(open, { branches: [{ when: null, then: { entry: "scope", template_id: "nope" } }] });
  assert.ok(bad.error || bad.ok === false, JSON.stringify(bad));
  const good: any = await fill.execute(open, { branches: [{ title: "Everything to a repair", when: null, then: { entry: "scope", template_id: "sr_fix" } }], default: null, note: "All of them." });
  assert.equal(good.ok, true);
  assert.deepEqual(open.renders.map((r: any) => [r.type, r.source_id, r.draft.branches[0].then.template_id, r.note]), [["source_routing_draft", "inspect", "sr_fix", "All of them."]]);
  assert.equal((await client.request("GET", `${api}/sources/inspect/routing`)).routing.revision, before, "nothing saved");
});

test("a source the catalog does not know (raw:<kind>) has routing too: read from the default, written as its own rule that catalog leads never match", async () => {
  const { client, orgId, userId, api } = await setup();
  // A sales pipeline, so its leads are opportunities on the map.
  const { saveScopeTemplate, readScopeTemplate } = await import("../scopes/storage.js");
  const current = await readScopeTemplate(orgId, "default", "sr_sale") as any;
  await saveScopeTemplate(orgId, "default", { ...pipeline("sr_sale", [node("call"), node("visit", ["call"])]), category_ids: ["sales"], expected_version: Number(current.current_version || current.version) } as any, { publicationAuthorId: userId });
  const { receiveLead } = await import("../leads/receive.js");
  await receiveLead(orgId, { branch_id: "default", source: { kind: "referral", label: "Referral" } as never, contacts: [{ name: "Riley Referral", phone: nextTestPhone() }] as never });
  const { drainWorkEvents } = await import("../work/engine.js");
  await drainWorkEvents(); await drainWorkEvents();
  const map = await client.request("POST", `${api}/map`, { collection: "opportunities", definition: {} });
  const sale = map.pipelines.find((p: any) => p.template_id === "sr_sale");
  const board = [...sale.sources, ...sale.sources.flatMap((s: any) => s.members || [])].find((s: any) => s.id === "raw:referral");
  assert.ok(board, JSON.stringify(map.pipelines.map((p: any) => [p.template_id, p.sources.map((s: any) => [s.id, s.count])])));
  assert.deepEqual(board.routing_ref, { source_id: "raw:referral", rule_id: "" });

  const path = `${api}/sources/${encodeURIComponent("raw:referral")}`;
  const read = (await client.request("GET", `${path}/routing`)).routing;
  assert.deepEqual(read.source, { id: "raw:referral", label: "Referral", channel: "" });
  assert.deepEqual(read.branches, [], "rules naming catalog sources or other kinds are not this source's");
  assert.equal(read.default.from, "organization");
  assert.equal(read.english, "When a new lead arrives from “Referral”: it starts “Sale” at “Call”.", "a rule with no stage names the first one");
  assert.deepEqual([read.default.then.stage_id, read.default.then.entry_stage_id, read.default.then.stage_title], [undefined, "call", "Call"]);
  const rawFields = await client.request("GET", `${path}/fields`);
  assert.equal(rawFields.recent_leads, 1);
  assert.equal(rawFields.fields.some((f: any) => ["lead_source.kind", "lead_source.source_id"].includes(f.key)), false, "never the fields that name the source");

  const inspectBefore = (await client.request("GET", `${api}/sources/inspect/routing`)).routing.branches.map((b: any) => b.rule_id);
  const saved = (await client.request("PUT", `${path}/routing`, { branches: [], default: { then: { entry: "scope", template_id: "sr_fix", stage_id: "scheduled" } }, expected_revision: read.revision })).routing;
  assert.equal(saved.default.from, "source");
  assert.equal(saved.english, "When a new lead arrives from “Referral”: it starts “Fix” at “Scheduled”.");
  const { readIntakeRouting, matchIntakeRule } = await import("../scopes/router.js");
  const routing = await readIntakeRouting(orgId, "default") as any;
  const own = routing.rules.find((rule: any) => rule.id === saved.default.rule_id);
  assert.deepEqual(own.formula.conditions.map((c: any) => [c.field, c.operator]), [["lead_source.kind", "equals"], ["lead_source.source_id", "is_missing"]]);
  assert.equal(matchIntakeRule(routing, { lead_source: { kind: "referral" } } as never)?.id, own.id, "a referral with no catalog source goes there");
  assert.notEqual(matchIntakeRule(routing, { lead_source: { kind: "referral", source_id: "mailer" } } as never)?.id, own.id, "a catalog source's referral does not");
  assert.deepEqual((await client.request("GET", `${api}/sources/inspect/routing`)).routing.branches.map((b: any) => b.rule_id), inspectBefore, "a catalog source does not see the raw source's rule");
  // Saved again unchanged: the same rule, nothing added.
  const again = (await client.request("PUT", `${path}/routing`, asInput(saved))).routing;
  assert.equal(again.default.rule_id, own.id);
  assert.equal((await readIntakeRouting(orgId, "default") as any).rules.length, routing.rules.length);
});
