import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The shared dashboard widget pool (docs/architecture/dashboards.md, "The pool and scope"): one declaration of every
// kind (platform-dashboard/pool.json), the scope resolver, the picker's filter, and the assistant's dashboard_* tools
// writing any kind onto CRM and Stats dashboards through their own save paths.

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => await (app.inject as any)({
    method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) }
  });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-dashboard-pool-test-"));
  Object.assign(process.env, {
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
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error: any) { if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error; }
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Dashboard Pool Test Co", organization_id: `org_dash_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

test("pool.json declares every kind once, with a valid scope, and the browser's library reads the same file", async () => {
  const pool = await import("../platform/dashboards/pool.js");
  assert.deepEqual(pool.validatePool(), []);
  assert.deepEqual([...pool.SCOPES], ["organization", "branch", "period", "project", "contact", "assignee", "crm_view"]);
  const ids = pool.poolKinds().map((kind) => kind.id);
  for (const id of ["pipeline", "schedule", "summary", "list", "automations", "kpi", "line", "table", "heatmap", "platform_widget"]) assert.ok(ids.includes(id), id);
  // Every family's files exist, and the browser library and the kind files say the same.
  const file = JSON.parse(await readFile(pool.POOL_FILE, "utf8"));
  for (const [name, family] of Object.entries<any>(file.families)) for (const f of family.files) assert.ok((await readFile(path.resolve("..", f), "utf8")).length > 0, `${name}: ${f}`);
  const library = await readFile(path.resolve("../libraries/platform-dashboard/dashboard.js"), "utf8");
  assert.match(library, /const SCOPES = \['organization', 'branch', 'period', 'project', 'contact', 'assignee', 'crm_view'\]/);
  // A malformed declaration is refused.
  assert.ok(pool.validatePool({ ...file, kinds: { Bad: { family: "nope", group: "x", takes: ["weather"], needs: ["period"], own: {} } } }).length >= 4);
  assert.ok(pool.validatePool({ ...file, kinds: { lone: { family: "crm", group: "sales", takes: [], needs: ["period"], own: {} } } }).some((e) => /neither takes it/.test(e)));
});

test("the scope resolver merges the host's scope and the widget's own wins; the picker filters by scope, never by group", async () => {
  const { resolveScope, offers, offeredKinds, poolKind, validatePool } = await import("../platform/dashboards/pool.js");
  const kpi = poolKind("kpi")!, pipeline = poolKind("pipeline")!;
  // A chart follows the dashboard's period…
  assert.deepEqual(resolveScope(kpi, { kind: "kpi" }, { organization: "o1", period: "this_month", crm_view: "v1" }), { scope: { organization: "o1", period: "this_month" }, from: { organization: "host", period: "host" }, missing: [] });
  // …unless it has its own (Stats' time_preset rule), and a day is a range.
  assert.deepEqual(resolveScope(kpi, { kind: "kpi", time_preset: "last_12_months" }, { organization: "o1", period: { from: "2026-12-21", through: "2026-12-21" } }).scope.period, "last_12_months");
  assert.deepEqual(resolveScope(kpi, { kind: "kpi" }, { organization: "o1", period: { from: "2026-12-21", through: "2026-12-21" } }).scope.period, { from: "2026-12-21", through: "2026-12-21" });
  // A pipeline takes the CRM view, or carries its own; with neither it is missing one.
  assert.equal(resolveScope(pipeline, { kind: "pipeline" }, { organization: "o1", crm_view: "v1" }).scope.crm_view, "v1");
  const own = resolveScope(pipeline, { kind: "pipeline", options: { view_id: "v2" } }, { organization: "o1", crm_view: "v1" });
  assert.equal(own.scope.crm_view, "v2"); assert.equal(own.from.crm_view, "own");
  assert.deepEqual(resolveScope(pipeline, { kind: "pipeline" }, { organization: "o1", period: "this_month" }).missing, ["crm_view"]);
  // Something the kind does not take never reaches it.
  assert.equal(resolveScope(pipeline, { kind: "pipeline", options: { view_id: "v2" } }, { organization: "o1", period: "this_month" }).scope.period, undefined);

  // The picker: takes at least one provided scope (organization does not count), needs nothing missing.
  const crm = offeredKinds(["organization", "crm_view"], "crm"), stats = offeredKinds(["organization", "period"], "stats");
  assert.deepEqual(crm.sort(), ["activity", "attention", "automations", "board", "finance_attention", "finance_cash", "finance_financing", "finance_jobs", "finance_owed", "finance_to_pay", "lead_funnel", "lead_sources", "list", "map", "photos", "pipeline", "schedule", "summary", "team_posts", "tiles", "workload"]);
  // Photos, Activity and Team follow a day or a period where there is one (GP-800).
  assert.ok(["photos", "activity", "team_posts"].every((kind) => stats.includes(kind)));
  assert.ok(stats.includes("kpi") && stats.includes("heatmap") && !stats.includes("pipeline"));
  // A platform widget takes a period (a catalog entry may fill its config from it), so a Stats page offers one.
  assert.ok(stats.includes("platform_widget"));
  // Kinds that list hosts draw with what only those hosts give them: other pickers leave them out.
  assert.ok(!stats.some((kind) => kind.startsWith("day_")));
  const day = offeredKinds(["organization", "period"], "schedule_day");
  assert.ok(["platform_widget", "kpi"].every((kind) => day.includes(kind)));
  assert.equal(offers({ takes: ["period"], needs: [], hosts: ["schedule_day"] }, ["organization", "period"]), false);
  assert.ok(validatePool({ scopes: { organization: { label: "", about: "" }, period: { label: "", about: "" } }, groups: { g: { label: "" } }, families: { f: { files: [] } }, kinds: { k: { family: "f", group: "g", title: "", about: "", takes: ["period"], needs: [], own: {}, hosts: ["Bad host"] } } } as any).some((e) => e.includes("hosts")));
  // One about the whole company takes only the organization, so it names the hosts that offer it; naming none, nobody does.
  assert.ok(["payroll_next_run", "payroll_attention", "payroll_timesheets", "payroll_people", "payroll_my_pay"].every((kind) => stats.includes(kind) && !crm.includes(kind) && !day.includes(kind)));
  // The money tiles are also the Views dashboard's (GP-774).
  // Also what could be kept to a branch: Stats gives none, and it belongs there all the same. One job's profit needs its job.
  assert.ok(["finance_owed", "finance_to_pay", "finance_financing", "finance_attention", "finance_cash", "finance_jobs"].every((kind) => stats.includes(kind) && crm.includes(kind) && !day.includes(kind)));
  assert.ok(!stats.includes("finance_project"));
  assert.equal(offers({ takes: ["organization"], needs: [] }, ["organization", "period"], "stats"), false);
  assert.equal(offers({ takes: ["organization"], needs: ["project"], hosts: ["stats"] }, ["organization", "period"], "stats"), false);
  assert.deepEqual(offeredKinds(["organization"]), []);
  assert.ok(offeredKinds(["organization", "project"]).includes("platform_widget"));
  // A day host (period, assignee) offers the charts; groups play no part.
  assert.ok(offers({ takes: ["period"], needs: [] }, ["organization", "period", "assignee"]));
  assert.ok(!offers({ takes: ["period", "crm_view"], needs: ["crm_view"] }, ["organization", "period"]));
});

test("the assistant's dashboard tools list the whole pool and write any kind on CRM and Stats dashboards through their save paths", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  await enableExpandedPlatformFixture(orgId, { "apps.assistant": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { dashboardTools } = await import("../platform/dashboards/tools.js");
  const tools = dashboardTools();
  const tool = (name: string) => tools.find((entry) => entry.name === name)!;
  const newRun = (): any => ({ agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

  // The widgets named in the prompt of the assistant's own view (GP-770): what this person may see, ready to show, no pickers.
  const { widgetMenu } = await import("../agents/platform_tools.js");
  const menu = await widgetMenu(newRun());
  assert.match(menu, /^- todos\.list, organization or project, config \{filter\?: open\|completed\|all\}: To-do list\./m);
  assert.doesNotMatch(menu, /picker|field\.input|schedule\.day_stats|dashboard\.widget/);
  // As a model writes it: no version, or a "v" before it.
  const { authorizePanelWidget } = await import("../agents/platform_tools.js");
  for (const version of [undefined, "1", "v1"]) assert.equal((await authorizePanelWidget(newRun(), { id: "todos.list", ...(version ? { version } : {}), target: { scope: "organization" } }) as any).widget.version, "1");
  await assert.rejects(authorizePanelWidget(newRun(), { id: "todos.list", version: "9", target: { scope: "organization" } }));
  if (process.env.PRINT_MENU) console.log(menu);

  // The whole pool, with each host's picker offer beside it.
  const kinds = await tool("dashboard_kinds").execute(newRun(), {}) as any;
  assert.ok(kinds.kinds.some((kind: any) => kind.kind === "pipeline" && kind.own.crm_view === "options.view_id"));
  assert.ok(kinds.offered_by_host.stats.offered.includes("line") && !kinds.offered_by_host.stats.offered.includes("pipeline"));

  // A CRM view with an overview, and a Stats view.
  const view = (await client.request("POST", `/v1/crm/organizations/${orgId}/views`, { name: "Pipeline board", collection: "opportunities", definition: { layout: "overview" } })).view;
  const statsView = (await client.request("POST", `/v1/stats/organizations/${orgId}/views`, { title: "Sales", definition: { title: "Sales", widgets: [] } })).view;

  const listed = await tool("dashboard_list").execute(newRun(), {}) as any;
  assert.ok(listed.dashboards.some((d: any) => d.host === "crm" && d.dashboard_id === view.id && d.editable));
  assert.ok(listed.dashboards.some((d: any) => d.host === "stats" && d.dashboard_id === statsView.id));

  // A pipeline that names its CRM view sits on the Stats dashboard (the picker would not offer it there).
  const run = newRun();
  const added = await tool("dashboard_add_widget").execute(run, { host: "stats", dashboard_id: statsView.id, widget: JSON.stringify({ kind: "pipeline", style: "flowchart", span: 12, options: { view_id: view.id } }) }) as any;
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.widget.scope_from.crm_view, "own");
  let stats = (await client.request("GET", `/v1/stats/organizations/${orgId}/views/${statsView.id}`)).view;
  assert.deepEqual(stats.definition.widgets.map((w: any) => [w.type, w.options?.view_id]), [["pipeline", view.id]]);
  assert.ok(run.changeLog.length === 1);

  // One without its view is still legal; reading it says what it needs.
  const bare = await tool("dashboard_add_widget").execute(newRun(), { host: "stats", dashboard_id: statsView.id, widget: JSON.stringify({ kind: "summary" }), position: 0 }) as any;
  assert.equal(bare.ok, true);
  assert.deepEqual(bare.widget.needs, ["crm_view"]);
  const read = await tool("dashboard_read").execute(newRun(), { host: "stats", dashboard_id: statsView.id }) as any;
  assert.deepEqual(read.widgets.map((w: any) => w.kind), ["summary", "pipeline"]);

  // A stats chart on the CRM overview keeps its own fields and its own period; the default arrangement comes first.
  const chart = { kind: "line", title: "Leads by week", format: "number", time_preset: "last_12_months", metric: { source: "projects", agg: "count", time: { field: "created_at", bucket: "week" } } };
  const onCrm = await tool("dashboard_add_widget").execute(newRun(), { host: "crm", dashboard_id: view.id, widget: JSON.stringify(chart), after_widget_id: "w1" }) as any;
  assert.equal(onCrm.ok, true, JSON.stringify(onCrm));
  let crmView = (await client.request("GET", `/v1/crm/organizations/${orgId}/views`)).views.find((v: any) => v.id === view.id);
  const widgets = crmView.definition.overview.widgets;
  assert.deepEqual(widgets.map((w: any) => w.kind), ["pipeline", "line", "schedule", "summary", "list"]);
  assert.equal(widgets[1].time_preset, "last_12_months");
  assert.deepEqual(widgets[1].metric, chart.metric);

  // Update merges options and moves; remove takes it off.
  const updated = await tool("dashboard_update_widget").execute(newRun(), { host: "crm", dashboard_id: view.id, widget_id: widgets[1].id, changes: JSON.stringify({ span: 6, time_preset: null }), position: 0 }) as any;
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.widget.scope_from.period, undefined);
  crmView = (await client.request("GET", `/v1/crm/organizations/${orgId}/views`)).views.find((v: any) => v.id === view.id);
  assert.equal(crmView.definition.overview.widgets[0].kind, "line");
  assert.equal(crmView.definition.overview.widgets[0].time_preset, undefined);
  assert.equal((await tool("dashboard_remove_widget").execute(newRun(), { host: "crm", dashboard_id: view.id, widget_id: widgets[1].id }) as any).ok, true);
  crmView = (await client.request("GET", `/v1/crm/organizations/${orgId}/views`)).views.find((v: any) => v.id === view.id);
  assert.ok(!crmView.definition.overview.widgets.some((w: any) => w.kind === "line"));

  // Unknown kinds and bad layouts are refused before anything is saved.
  assert.match(JSON.stringify(await tool("dashboard_add_widget").execute(newRun(), { host: "crm", dashboard_id: view.id, widget: JSON.stringify({ kind: "weather" }) })), /Unknown kind/);
  assert.match(JSON.stringify(await tool("dashboard_add_widget").execute(newRun(), { host: "crm", dashboard_id: view.id, widget: JSON.stringify({ kind: "list", span: 14 }) })), /span/);
  // A bad stats metric is refused on any host.
  const badChart = await tool("dashboard_add_widget").execute(newRun(), { host: "stats", dashboard_id: statsView.id, widget: JSON.stringify({ kind: "kpi", title: "Bad", metric: { source: "projects", agg: "sum", measure: "nope" } }) }) as any;
  assert.equal(badChart.ok, false);
  stats = (await client.request("GET", `/v1/stats/organizations/${orgId}/views/${statsView.id}`)).view;
  assert.equal(stats.definition.widgets.length, 2);

  // The browser saves the same: a CRM view keeps a foreign kind's fields through its own route.
  const saved = await client.request("PUT", `/v1/crm/organizations/${orgId}/views/${view.id}`, { name: crmView.name, collection: "opportunities", expected_revision: crmView.revision, definition: { ...crmView.definition, overview: { widgets: [...crmView.definition.overview.widgets, { id: "k1", kind: "kpi", span: 3, format: "money", metric: { source: "payments", agg: "sum", measure: "amount" } }] } } });
  assert.equal(saved.view.definition.overview.widgets.at(-1).format, "money");
  const refused = await client.raw("PUT", `/v1/crm/organizations/${orgId}/views/${view.id}`, { name: crmView.name, collection: "opportunities", definition: { ...crmView.definition, overview: { widgets: [{ id: "x", kind: "weather" }] } } });
  assert.equal(refused.statusCode, 400);

  // Shown once in the conversation: any non-stats kind as the dashboard.widget platform widget with its scope.
  const showRun = newRun();
  const shown = await tool("dashboard_show_widget").execute(showRun, { widget: JSON.stringify({ kind: "pipeline", options: { view_id: view.id } }) }) as any;
  assert.equal(shown.ok, true, JSON.stringify(shown));
  const panel = showRun.renders[0];
  assert.equal(panel.widgets[0].widget.id, "dashboard.widget");
  assert.equal(panel.widgets[0].widget.config.scope.crm_view, view.id);
  assert.match(JSON.stringify(await tool("dashboard_show_widget").execute(newRun(), { widget: JSON.stringify({ kind: "list" }) })), /needs crm_view/);
});
