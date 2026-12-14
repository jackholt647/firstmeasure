import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { MapInput } from "../crm/map.js";
import type { AutomationEntry } from "../automations/inventory.js";

// The CRM overview's pipeline map (docs/architecture/crm-overview.md): columns as the engine readies stages,
// counts over the view's rows, automation counts per stage and automatic edges from the inventory's moves.

const stage = (id: string, depends_on?: string[], extra: Record<string, unknown> = {}) => ({ id, title: id.replace(/_/g, " "), terminology_key: "work.stage", ...(depends_on ? { depends_on } : {}), children: [{ id: `${id}_task`, terminology_key: "work.task" }], ...extra });
const template = (id: string, stages: unknown[]) => ({ id, name: id, definition: { work_plan: { root_nodes: [{ id: "phase", terminology_key: "work.phase", children: stages }] } } });
const entry = (ref: string, group: Partial<AutomationEntry["group"]>, extra: Partial<AutomationEntry> = {}): AutomationEntry => ({
  ref, source: "scope_trigger", source_key: ref, title: `T ${ref}`, description: "", explainer: "", description_source: "", missing: [],
  words: { when: "", then: [], only_if: "", summary: `S ${ref}` }, trigger: { kind: "event", event: "x", label: "" }, actions: [],
  group: { id: "", kind: "pipeline", label: "", ...group } as AutomationEntry["group"], topic: "pipeline", origin: "unknown", enabled: true, active: true, inactive_reason: "",
  edit: { where: "project_scopes" }, revision: 1, ...extra
});
const base = (over: Partial<MapInput>): MapInput => ({
  collection: "opportunities", result: { rows: [], fields: [], labels: {} }, rows: [], definition: { group_by: "", filter: {} },
  templates: [], salesTemplateIds: [], entries: [], automationsVisible: true, ...over
});

// Modules load after before() points storage at a temporary folder: views.ts reads the storage root when imported.
const mapModule = () => import("../crm/map.js");
let buildCrmMap: typeof import("../crm/map.js").buildCrmMap;
let stageColumns: typeof import("../crm/map.js").stageColumns;
let viewDefinitionSchema: typeof import("../crm/views.js").viewDefinitionSchema;

test("columns follow depends_on the way the engine readies stages", async () => {
  ({ buildCrmMap, stageColumns } = await mapModule());
  ({ viewDefinitionSchema } = await import("../crm/views.js"));
  const { column } = stageColumns([stage("a"), stage("b", ["a"]), stage("c", ["a"]), stage("d", ["b", "c"]), stage("e")]);
  assert.deepEqual(["a", "b", "c", "d", "e"].map(column), [0, 1, 1, 2, 0]);
});

test("a scope pipeline counts the view's rows and draws order and automatic edges", () => {
  const sale = template("sale", [stage("new", undefined), stage("visit", ["new"]), stage("close", ["visit"])]);
  const rows = [
    { id: "p1", scope_template_id: "sale", stage_id: "sale:new", value_cents: 100, days_in_stage: 2, state: "open" },
    { id: "p2", scope_template_id: "sale", stage_id: "sale:new", value_cents: 300, days_in_stage: 4, state: "open" },
    { id: "p3", scope_template_id: "sale", stage_id: "sale:close", value_cents: 50, days_in_stage: null, state: "open" },
    { id: "p4", scope_template_id: "", stage_id: "", state: "new_lead" }
  ];
  const entries = [
    entry("A-1", { id: "pipeline:sale", stage_id: "new" }, { moves: [{ from_stage_id: "new", to: { kind: "next_stage", template_id: "sale", label: "Moves to visit" } }] }),
    entry("A-2", { id: "pipeline:sale", stage_id: "new" }, { topic: "messages" }),
    entry("A-3", { id: "pipeline:sale", stage_id: "close" }, { moves: [{ from_stage_id: "close", to: { kind: "won", label: "Won" } }] }),
    entry("A-4", { id: "new_leads", kind: "new_leads" }),
    entry("A-5", { id: "pipeline:other", stage_id: "new" })
  ];
  const map = buildCrmMap(base({ rows, templates: [sale], entries }));
  assert.equal(map.pipelines.length, 1);
  const [pipeline] = map.pipelines;
  assert.equal(pipeline!.id, "pipeline:sale");
  assert.deepEqual(pipeline!.stages.map(s => [s.id, s.column, s.count, s.value_cents, s.avg_days_in_stage]), [["sale:new", 0, 2, 400, 3], ["sale:visit", 1, 0, 0, null], ["sale:close", 2, 1, 50, null]]);
  assert.deepEqual(pipeline!.stages[0]!.automations, { total: 2, by_topic: { pipeline: 1, messages: 1 } });
  assert.deepEqual(pipeline!.stages[1]!.depends_on, ["sale:new"]);
  assert.deepEqual(pipeline!.edges.filter(e => e.kind === "order").map(e => `${e.from}>${e.to}`), ["sale:new>sale:visit", "sale:visit>sale:close"]);
  const automatic = pipeline!.edges.filter(e => e.kind === "automatic");
  assert.deepEqual(automatic.map(e => [e.from, e.to, e.refs, e.label]), [["sale:new", "sale:visit", ["A-1"], "T A-1"]]);
  assert.deepEqual(pipeline!.exits.map(e => [e.from, e.to.kind, e.refs]), [["sale:close", "won", ["A-3"]]]);
  assert.deepEqual(pipeline!.entry, { count: 1, automations: 1, label: "New leads" });

  // Without the inventory, counts stay and refs do not.
  const hidden = buildCrmMap(base({ rows, templates: [sale], entries, automationsVisible: false }));
  assert.equal(hidden.automations_visible, false);
  assert.deepEqual(hidden.pipelines[0]!.edges.find(e => e.kind === "automatic")!.refs, []);
  assert.equal(hidden.pipelines[0]!.stages[0]!.automations.total, 2);
});

test("a sales pipeline gets a Lost lane by stage; other pipelines get none", async () => {
  const { lostStage } = await import("../crm/lost.js");
  const node = (template_node_id: string, status: string, from?: string, extra: Record<string, unknown> = {}) => ({
    template_node_id, terminology_key: "work.stage", status, metadata: from ? { history: [{ from, to: "canceled" }] } : {}, ...extra
  });
  // The stage the loss canceled while active wins over one it canceled while ready; a manual stage wins over both.
  assert.equal(lostStage({}, [node("new", "completed"), node("visit", "canceled", "active"), node("close", "canceled", "blocked")]), "visit");
  assert.equal(lostStage({}, [node("new", "canceled", "ready"), node("visit", "canceled", "blocked")]), "new");
  assert.equal(lostStage({ metadata: { manual_stage_override: { stage_id: "close" } } }, [node("new", "canceled", "active")]), "close");
  // Lost after its last stage finished: the last finished stage. Nothing ran: unknown.
  assert.equal(lostStage({}, [node("new", "completed"), node("visit", "skipped")]), "visit");
  assert.equal(lostStage({}, [node("new", "canceled", "blocked")]), null);

  const sale = template("sale", [stage("new"), stage("visit", ["new"])]), other = template("other", [stage("s1")]);
  const loss = (template_id: string, stage_id: string | null, reason = "", value_cents = 100) => ({ plan_id: `p${Math.random()}`, project_id: "x", template_id, stage_id, reason, value_cents, at: "" });
  const losses = [
    loss("sale", "visit", "price"), loss("sale", "visit", "price", 300), loss("sale", "new", "not_interested"), loss("sale", null),
    loss("sale", "gone_stage", "price"), loss("other", "s1", "price")
  ];
  const entries = [
    entry("L-1", { id: "pipeline:sale", stage_id: "visit" }, { moves: [{ from_stage_id: "visit", to: { kind: "lost", label: "Lost" } }] }),
    entry("L-2", { id: "pipeline:other", stage_id: "s1" }, { moves: [{ from_stage_id: "s1", to: { kind: "lost", label: "Lost" } }] })
  ];
  const map = buildCrmMap(base({ templates: [sale, other], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], losses, entries,
    definition: { group_by: "", filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["sale", "other"] }] } } }));
  const lane = map.pipelines.find(p => p.template_id === "sale")!.lost!;
  assert.deepEqual(lane, {
    window_days: 30, total: 5, value_cents: 700,
    by_stage: [{ stage_id: "sale:new", count: 1, value_cents: 100 }, { stage_id: "sale:visit", count: 2, value_cents: 400 }, { stage_id: null, count: 2, value_cents: 200 }],
    reasons: [{ reason: "price", label: "Price", count: 3 }, { reason: "not_interested", label: "Not interested", count: 1 }],
    refs: ["L-1"]
  });
  // The automated lost exit stays as it was.
  assert.deepEqual(map.pipelines.find(p => p.template_id === "sale")!.exits.map(e => [e.from, e.to.kind, e.refs]), [["sale:visit", "lost", ["L-1"]]]);
  // Not a sales pipeline: no lane. No losses read (a contacts map): no lane either.
  assert.equal("lost" in map.pipelines.find(p => p.template_id === "other")!, false);
  assert.equal("lost" in buildCrmMap(base({ templates: [sale], rows: [{ id: "r", scope_template_id: "sale", stage_id: "sale:new" }], salesCategoryIds: ["sale"] })).pipelines[0]!, false);
  // Refs hide with the inventory; counts stay.
  const hidden = buildCrmMap(base({ templates: [sale], salesTemplateIds: ["sale"], salesCategoryIds: ["sale"], losses, entries, automationsVisible: false })).pipelines[0]!.lost!;
  assert.deepEqual([hidden.total, hidden.refs], [5, []]);
});

test("which pipelines: the filter's, else the rows', else the sales pipelines", () => {
  const a = template("a", [stage("s1")]), b = template("b", [stage("s1")]), c = template("c", [stage("s1")]);
  const rows = [{ id: "p", scope_template_id: "b", stage_id: "b:s1" }];
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows })).pipelines.map(p => p.template_id), ["b"]);
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows: [], salesTemplateIds: ["c", "a"] })).pipelines.map(p => p.template_id), ["a", "c"]);
  const filter = { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["c"] }] };
  assert.deepEqual(buildCrmMap(base({ templates: [a, b, c], rows: [], definition: { group_by: "stage_id", filter } })).pipelines.map(p => p.template_id), ["c"]);
});

test("the pipelines a view's pipelines hand off to are linked, once each, without an entry", () => {
  const sale = template("sale", [stage("new"), stage("signed", ["new"])]);
  const roof = template("roof", [stage("order"), stage("install", ["order"])]);
  const entries = [
    entry("H-1", { id: "pipeline:sale", stage_id: "signed" }, { moves: [{ from_stage_id: "signed", to: { kind: "pipeline", template_id: "roof", label: "Starts roof" } }] }),
    entry("H-2", { id: "pipeline:sale", stage_id: "new" }, { moves: [{ from_stage_id: "new", to: { kind: "stage", template_id: "roof", stage_id: "order", label: "Starts roof" } }] }),
    entry("H-3", { id: "pipeline:sale", stage_id: "new" }, { moves: [{ from_stage_id: "new", to: { kind: "pipeline", template_id: "gone", label: "Starts gone" } }] })
  ];
  const map = buildCrmMap(base({ templates: [sale, roof], salesTemplateIds: ["sale"], entries }));
  assert.deepEqual(map.pipelines.map(p => p.template_id), ["sale"]);
  assert.deepEqual(map.pipelines[0]!.exits.filter(e => e.to.kind === "pipeline").map(e => [e.from, e.to.id]), [["sale:signed", "roof"], ["sale:new", "roof"], ["sale:new", "gone"]]);
  assert.deepEqual(map.linked.map(p => [p.id, p.stages.map(s => s.id), p.entry]), [["pipeline:roof", ["roof:order", "roof:install"], undefined]]);
  // A target already shown is not linked again.
  assert.equal(buildCrmMap(base({ templates: [sale, roof], salesTemplateIds: ["sale", "roof"], entries })).linked.length, 0);
});

test("linked pipelines follow hand-offs at any depth, breadth first, none twice, at most six", () => {
  const sale = template("sale", [stage("new"), stage("signed", ["new"])]);
  // sale → roof → warranty → sale (a cycle), and from roof a long chain p1 → p2 → … → p6.
  const chain = ["p1", "p2", "p3", "p4", "p5", "p6"];
  const templates = [sale, template("roof", [stage("order")]), template("warranty", [stage("claim")]), ...chain.map(id => template(id, [stage("a")]))];
  const hand = (ref: string, from: string, stageId: string, to: string) => entry(ref, { id: `pipeline:${from}`, stage_id: stageId }, { moves: [{ from_stage_id: stageId, to: { kind: "pipeline", template_id: to, label: `Starts ${to}` } }] });
  const entries = [
    hand("H-1", "sale", "signed", "roof"), hand("H-2", "roof", "order", "warranty"), hand("H-3", "warranty", "claim", "sale"), hand("H-4", "roof", "order", "p1"),
    ...chain.slice(0, -1).map((id, i) => hand(`C-${i}`, id, "a", chain[i + 1]!))
  ];
  const map = buildCrmMap(base({ templates, salesTemplateIds: ["sale"], entries }));
  assert.deepEqual(map.linked.map(p => p.template_id), ["roof", "warranty", "p1", "p2", "p3", "p4"]);
  // The way back to the shown pipeline stays an exit of warranty; sale is never linked.
  assert.deepEqual(map.linked.find(p => p.template_id === "warranty")!.exits.map(e => e.to.id), ["sale"]);
});

test("a contacts view grouped by a select field is a field pipeline; contact rules setting the field are its transitions", () => {
  const field = { key: "cf.partner_stage", label: "Partner stage", type: "select" as const, options: [{ value: "new", label: "New partner" }, { value: "introduced", label: "Introduced" }, { value: "referring", label: "Referring" }] };
  const rows = [{ id: "c1", "cf.partner_stage": "new" }, { id: "c2", "cf.partner_stage": "introduced" }, { id: "c3" }];
  const contactRules = [
    { id: "contact_rule_tagged", conditions: { match: "all", rules: [{ field: "payload.tag", operator: "equals", value: "Referral partner" }] } },
    { id: "contact_rule_followup", conditions: { match: "all", rules: [{ field: "contact.cf.partner_stage", operator: "equals", value: "introduced" }] } }
  ];
  const pinned = (conditions: unknown, key: string) => JSON.stringify(conditions).includes(`contact.cf.${key}`) && JSON.stringify(conditions).includes("introduced") ? "introduced" : "";
  const entries = [
    entry("A-T", { id: "contacts", kind: "contacts" }, { source: "org_rule", edit: { where: "contact_automations", rule_id: "contact_rule_tagged" }, moves: [{ to: { kind: "field", field_key: "partner_stage", value: "new", label: "Sets" } }] }),
    entry("A-F", { id: "contacts", kind: "contacts" }, { source: "org_rule", topic: "messages", edit: { where: "contact_automations", rule_id: "contact_rule_followup" }, moves: [{ from_stage_id: "introduced", to: { kind: "field", field_key: "partner_stage", value: "referring", label: "Sets" } }] })
  ];
  const map = buildCrmMap(base({ collection: "contacts", result: { rows, fields: [field], labels: {} }, rows, definition: { group_by: "cf.partner_stage", filter: {} }, entries, contactRules, pinnedFieldValue: pinned }));
  const [pipeline] = map.pipelines;
  assert.equal(pipeline!.id, "field:contacts:cf.partner_stage");
  assert.equal(pipeline!.kind, "field");
  assert.deepEqual(pipeline!.stages.map(s => [s.id, s.column, s.count, s.automations.total]), [["new", 0, 1, 0], ["introduced", 1, 1, 1], ["referring", 2, 0, 0]]);
  assert.deepEqual(pipeline!.edges.filter(e => e.kind === "automatic").map(e => [e.from, e.to, e.refs]), [["", "new", ["A-T"]], ["introduced", "referring", ["A-F"]]]);
  assert.deepEqual(pipeline!.entry, { count: 1, automations: 1, label: "Not set" });
  // Not grouped by a select field: no pipeline.
  assert.equal(buildCrmMap(base({ collection: "contacts", result: { rows, fields: [field], labels: {} }, rows, definition: { group_by: "", filter: {} } })).pipelines.length, 0);
});

test("views accept the overview layout and its widgets; old views parse unchanged", () => {
  const old = viewDefinitionSchema.parse({ layout: "board", group_by: "stage_id" });
  assert.equal(old.layout, "board");
  assert.deepEqual(old.overview, { widgets: [] });
  const view = viewDefinitionSchema.parse({ layout: "overview", overview: { widgets: [{ id: "w1", kind: "pipeline", style: "flowchart", span: "full" }, { id: "w2", kind: "summary", span: "half", options: { stats: ["count"] } }] } });
  assert.equal(view.overview.widgets[1]!.style, "");
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: [{ id: "w1", kind: "chart" }] } }));
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: [{ id: "w1", kind: "list" }, { id: "w1", kind: "summary" }] } }));
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, kind: "list" })) } }));
  assert.throws(() => viewDefinitionSchema.parse({ overview: { widgets: [], extra: 1 } }));
});

// ---- Through the server: the inventory's moves, the route, the preset and writing a contact field ----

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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-map-"));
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
    name: "Owner User", company: "CRM Map Test Co", organization_id: `org_crmmap_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "crm.views": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

/** A sales pipeline in the shapes real templates use: one-child stages finished by an event, a stage whose two
 * children both finish on one event, a stage an event finishes only partly, a won binding and a finishItem timer. */
function salesTemplate() {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, terminology_key: "work.task", ...extra });
  return {
    id: "map_sale", name: "Map Sale", category_ids: ["sales"],
    work_plan: { title: "Map Sale", root_nodes: [{ id: "phase", title: "Sales", terminology_key: "work.phase", children: [
      { id: "lead", title: "New lead", terminology_key: "work.stage", children: [task("contact", { external_triggers: [{ event: "project.event_scheduled", transition: "completed" }] })] },
      { id: "visit", title: "Visit", terminology_key: "work.stage", depends_on: ["lead"], children: [
        task("hold", { external_triggers: [{ event: "proposal.sent", transition: "completed" }] }),
        task("done", { external_triggers: [{ event: "project.event.completed", transition: "completed" }, { event: "proposal.sent", transition: "skipped" }] })
      ] },
      { id: "claim", title: "Claim", terminology_key: "work.stage", depends_on: ["visit"], children: [
        task("sign", { external_triggers: [{ event: "document.signed", transition: "completed" }] }), task("file", { depends_on: ["sign"] })
      ] },
      { id: "close", title: "Closing", terminology_key: "work.stage", depends_on: ["claim"], children: [
        task("signed", { external_triggers: [{ event: "proposal.signed", transition: "completed" }], automation_bindings: { onCompleted: [{ id: "won", automation: "sales.markWon.v1", input: {}, title: "Count the sale won" }] } })
      ] },
      { id: "window", title: "Window", terminology_key: "work.stage", depends_on: ["close"], children: [
        task("wait", { timers: [{ id: "closed", anchor: "ready", offset_minutes: 4320 }], automation_bindings: { onTimer: [{ id: "finish", automation: "work.finishItem.v1", input: { transition: "completed" } }] } })
      ] }
    ] }] }
  };
}

test("the inventory derives stage transitions, and /map draws them", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", salesTemplate() as any, { publicationAuthorId: userId });

  const inventory = await client.request("GET", `/v1/automations/organizations/${orgId}/inventory?template_id=map_sale`);
  const moves = (node: string, event?: string) => inventory.entries.filter((e: any) => e.edit.node_id === node && (!event || e.trigger.event === event)).flatMap((e: any) => e.moves || []);
  // One child finished by the event: the stage moves on.
  assert.deepEqual(moves("contact", "project.event_scheduled"), [{ from_stage_id: "lead", to: { kind: "next_stage", template_id: "map_sale", label: "Moves to “Visit”" } }]);
  // proposal.sent finishes both children (one completed, one skipped): it moves on; the appointment alone does not.
  assert.equal(moves("hold", "proposal.sent").length, 1);
  assert.equal(moves("done", "proposal.sent").length, 1);
  assert.equal(moves("done", "project.event.completed").length, 0);
  // Signing finishes one child; the other waits for it and has no trigger: no move.
  assert.equal(moves("sign").length, 0);
  assert.deepEqual(moves("signed").map((m: any) => m.to.kind).sort(), ["next_stage", "won"]);
  // A timer's finishItem on the window's only child moves the lead out of the last stage.
  assert.deepEqual(moves("wait").map((m: any) => [m.from_stage_id, m.to.kind, m.to.label]), [["window", "next_stage", "Moves to the end of the pipeline"]]);

  const map = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["map_sale"] }] }, layout: "overview" } });
  assert.equal(map.automations_visible, true);
  const pipeline = map.pipelines.find((p: any) => p.template_id === "map_sale");
  assert.ok(pipeline, JSON.stringify(map));
  assert.deepEqual(pipeline.stages.map((s: any) => [s.id, s.column]), [["map_sale:lead", 0], ["map_sale:visit", 1], ["map_sale:claim", 2], ["map_sale:close", 3], ["map_sale:window", 4]]);
  const automatic = pipeline.edges.filter((e: any) => e.kind === "automatic").map((e: any) => `${e.from}>${e.to}:${e.refs.length}`);
  assert.deepEqual(automatic, ["map_sale:lead>map_sale:visit:1", "map_sale:visit>map_sale:claim:2", "map_sale:close>map_sale:window:1"]);
  assert.deepEqual(pipeline.exits.map((e: any) => [e.from, e.to.kind]), [["map_sale:close", "won"]]);
  assert.ok(pipeline.stages.find((s: any) => s.id === "map_sale:close").automations.total >= 2);
  assert.deepEqual(pipeline.lost, { window_days: 30, total: 0, value_cents: 0, by_stage: [], reasons: [], refs: [] });

  // Two leads lost: one from its first stage, one after it moved on to Visit. Read from the work events.
  const { createProject } = await import("../projects/create.js");
  const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
  const { transitionWorkNode } = await import("../work/service.js");
  const { setOpportunityOutcome } = await import("../work/opportunities.js");
  const planOf = async (title: string) => {
    const project = await createProject(orgId, { data: { title, scope_template_id: "map_sale" } });
    const [plan] = await listPlanRecords(orgId, { project_id: project.id, sales: true });
    assert.ok(plan, `no sales plan for ${title}`);
    return plan!;
  };
  const first = await planOf("Lost early"), second = await planOf("Lost at the visit");
  const contact = (await listNodeRecords(orgId, { plan_id: String(second.id) })).find(n => n.template_node_id === "contact")!;
  await transitionWorkNode(orgId, String(contact.id), "completed", {});
  assert.equal((await listNodeRecords(orgId, { plan_id: String(second.id) })).find(n => n.template_node_id === "visit")!.status, "active");
  await setOpportunityOutcome(orgId, { plan_id: String(first.id), outcome: "lost", reason: "not_interested" });
  await setOpportunityOutcome(orgId, { plan_id: String(second.id), outcome: "lost" });
  const after = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "scope_template_id", operator: "in", value: ["map_sale"] }] }, layout: "overview" } });
  const lost = after.pipelines.find((p: any) => p.template_id === "map_sale").lost;
  assert.equal(lost.total, 2);
  assert.deepEqual(lost.by_stage.map((s: any) => [s.stage_id, s.count]), [["map_sale:lead", 1], ["map_sale:visit", 1]]);
  assert.deepEqual(lost.reasons, [{ reason: "not_interested", label: "Not interested", count: 1 }]);
});

test("the referral partners preset: a contact board, its automations, writing a field from the board and from a rule", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { installReferralPartners, PARTNER_TAG } = await import("../crm/presets.js");
  assert.deepEqual(await installReferralPartners(orgId, userId), { field: true, rules: 3, views: 1 });
  assert.deepEqual(await installReferralPartners(orgId, userId), { field: false, rules: 0, views: 0 }, "applying again adds nothing");

  const { createContact, readContact } = await import("../contacts/records.js");
  const partner = await createContact(orgId, { name: "Dana Realtor", phone: nextTestPhone(), tags: [PARTNER_TAG], custom_field_values: { partner_stage: "introduced" } });
  await createContact(orgId, { name: "Not a partner", phone: nextTestPhone() });

  const views = await client.request("GET", `/v1/crm/organizations/${orgId}/views`);
  const board = views.views.find((v: any) => v.preset_key === "referral_partner_board");
  assert.equal(board.name, "Referral partners");
  assert.equal(board.definition.layout, "overview");
  assert.equal(board.pinned, true);

  const query = await client.request("POST", `/v1/crm/organizations/${orgId}/query`, { view_id: board.id });
  assert.deepEqual(query.rows.map((r: any) => r.id), [partner.id]);
  const field = query.fields.find((f: any) => f.key === "cf.partner_stage");
  assert.equal(field.type, "select");
  assert.equal(field.writable, true);
  assert.equal(field.groupable, true);
  assert.equal(query.rows[0].revision, partner.revision);
  assert.equal(query.rows[0]["cf.partner_stage"], "introduced");

  const map = await client.request("POST", `/v1/crm/organizations/${orgId}/map`, { view_id: board.id });
  const [pipeline] = map.pipelines;
  assert.equal(pipeline.id, "field:contacts:cf.partner_stage");
  assert.deepEqual(pipeline.stages.map((s: any) => [s.id, s.count]), [["new_partner", 0], ["introduced", 1], ["referring", 0], ["top_partner", 0], ["dormant", 0]]);
  assert.equal(pipeline.stages.find((s: any) => s.id === "introduced").automations.total, 1);
  assert.equal(pipeline.stages.find((s: any) => s.id === "dormant").automations.total, 1);
  assert.deepEqual(pipeline.edges.filter((e: any) => e.kind === "automatic").map((e: any) => `${e.from}>${e.to}`), [">new_partner"]);

  // The board writes the field through the published contact field writer, with the row's revision.
  const write = (revision: number, value: string) => client.raw("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, {
    action: "custom-fields.contact.write", version: "1", target: { scope: "organization", organizationId: orgId, id: partner.id },
    input: { values: { partner_stage: value }, expectedRevision: revision }, idempotencyKey: `move-${revision}-${value}`
  });
  const moved = await write(partner.revision, "referring");
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal((await readContact(orgId, partner.id)).custom_field_values.partner_stage, "referring");
  assert.ok((await write(partner.revision, "top_partner")).statusCode >= 400, "a stale revision is refused");

  // contacts.setField.v1 sets the field on the event's contact.
  const { registerBuiltinWorkAutomations } = await import("../work/automations/builtins.js");
  try { registerBuiltinWorkAutomations(); } catch { /* registered by the app */ }
  const { workAutomation } = await import("../work/registry.js");
  const setField = workAutomation("contacts.setField.v1")!;
  await setField({ event: { organization_id: orgId, type: "contact.updated" }, contact: { id: partner.id }, project: {}, plan: {}, node: {}, idempotencyKey: "k1" } as any, { field: "cf.partner_stage", value: "dormant" });
  assert.equal((await readContact(orgId, partner.id)).custom_field_values.partner_stage, "dormant");
  await assert.rejects(async () => await setField({ event: { organization_id: orgId }, contact: { id: partner.id }, project: {}, plan: {}, node: {}, idempotencyKey: "k2" } as any, { field: "no_such_field", value: "x" }));

  // The contact automations' moves: the tag rule enters New partner from no stage.
  const inventory = await client.request("GET", `/v1/automations/organizations/${orgId}/inventory?group=contacts`);
  const tagged = inventory.entries.find((e: any) => e.title === "Start new referral partners");
  assert.deepEqual(tagged.moves, [{ to: { kind: "field", field_key: "partner_stage", value: "new_partner", label: "Sets partner stage to “new_partner”" } }]);
  assert.ok(inventory.entries.filter((e: any) => e.group.kind === "contacts").every((e: any) => e.title && e.description));
});

test("collections built from the CRM's project fields equal those built from whole projects; counts equal /query totals", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const { saveScopeTemplate } = await import("../scopes/storage.js");
  await saveScopeTemplate(orgId, "default", salesTemplate() as any, { publicationAuthorId: userId });
  const { createProject } = await import("../projects/create.js");
  const { upsertDocument, readDocument, listDocuments } = await import("../platform/storage.js");
  const records = await import("../crm/records.js");
  // Projects with the fields rows read, and others they do not (a report), some won, lost, merged or in departments.
  for (let i = 0; i < 6; i++) {
    const project = await createProject(orgId, { data: { title: `Lead ${i}`, scope_template_id: "map_sale" } });
    const data = (await readDocument(orgId, "projects", project.id)).data as Record<string, unknown>;
    await upsertDocument(orgId, "projects", { id: project.id, data: {
      ...data, address: `${i} Elm St`, customer_name: `Customer ${i}`, customer_phone: `+1513555010${i}`, tags: ["hail", `t${i}`],
      department_ids: i % 2 ? ["dept_a"] : [], lead_source: { kind: "web_form", source_id: "src_web", referrer_contact_id: i === 1 ? "contact_x" : "" },
      events: [{ id: `ev${i}`, title: "Inspection", event_type_default_id: "sales_appointment", start_at: new Date(Date.now() + (i - 3) * 86_400_000).toISOString(), status: "scheduled" }],
      proposals: i === 2 ? [{ id: "pr1", status: "signed", total_cents: 1234500 }] : [], won_at: i === 2 ? new Date().toISOString() : "",
      lost_at: i === 3 ? new Date().toISOString() : "", lost_reason: i === 3 ? "price" : "", merged_into: i === 5 ? "project_other" : "",
      custom_field_values: { roof: { layers: i } }, custom_field_schema: { fields: [{ path: "roof.layers", label: "Layers", type: "number" }] },
      feedback: i === 4 ? { rating: 5 } : {}, firstmeasure: { report: Array.from({ length: 50 }, (_, n) => ({ n })) }
    } });
  }
  const src = await records.crmSources(orgId);
  const whole = { ...src, projects: (await listDocuments(orgId, "projects")).map(d => ({ id: String(d.id), ...(d.data as object) })) };
  assert.ok(JSON.stringify(src.projects).length < JSON.stringify(whole.projects).length, "only the CRM's fields are read");
  for (const build of ["opportunityRows", "contactRows", "followUpRows", "appointmentRows"] as const) {
    assert.deepEqual(await records[build](src, null), await records[build](whole, null), build);
  }

  const views = (await client.request("GET", `/v1/crm/organizations/${orgId}/views`)).views as any[];
  const pinned = views.filter(v => v.pinned);
  assert.ok(pinned.length >= 2);
  const { counts } = await client.request("POST", `/v1/crm/organizations/${orgId}/counts`, { view_ids: [...pinned.map(v => v.id), "view_missing"] });
  for (const view of pinned) {
    const { total } = await client.request("POST", `/v1/crm/organizations/${orgId}/query`, { view_id: view.id, limit: 1, definition: { group_by: "" } });
    assert.equal(counts[view.id], total, view.name);
  }
  assert.equal("view_missing" in counts, false);

  // Built twice with nothing written: the same rows. After a write: the write shows (on PostgreSQL the project list is
  // reused while its fingerprint is unchanged).
  const query = () => client.request("POST", `/v1/crm/organizations/${orgId}/query`, { collection: "opportunities", limit: 100 });
  const first = await query();
  assert.deepEqual((await query()).rows, first.rows);
  const target = first.rows.find((row: any) => row.title === "Lead 0");
  const data = (await readDocument(orgId, "projects", target.project_id)).data as Record<string, unknown>;
  await upsertDocument(orgId, "projects", { id: target.project_id, data: { ...data, title: "Lead 0 renamed" } });
  assert.equal((await query()).rows.find((row: any) => row.project_id === target.project_id).title, "Lead 0 renamed");
  const { deleteDocument } = await import("../platform/storage.js");
  await deleteDocument(orgId, "projects", target.project_id);
  assert.equal((await query()).rows.some((row: any) => row.project_id === target.project_id), false);
});
