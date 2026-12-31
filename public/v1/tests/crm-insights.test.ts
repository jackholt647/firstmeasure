import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The reads behind the insight widgets (crm/insights.ts; docs/architecture/crm-overview.md, "Insight widgets") and the
// one rule that names a lead's source (crm/lead-source.ts).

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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-insights-"));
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
    name: "Owner User", company: "Insight Co", organization_id: `org_crmin_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id, { "crm.views": true });
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

const DAY = 86_400_000;
const iso = (days: number, hours = 0) => new Date(Date.now() + days * DAY + hours * 3_600_000).toISOString();
/** A project as an arrival leaves it, with what the test says about it. */
async function put(orgId: string, id: string, data: Record<string, unknown>) {
  const { upsertDocument } = await import("../platform/storage.js");
  const created = String(data.created_at || new Date().toISOString());
  await upsertDocument(orgId, "projects", { id, data: { title: id, branch_id: "default", created_at: created, updated_at: created, events: [], ...data }, metadata: { kind: "platform_project", branch_id: "default" } } as any, id as any);
}
const SOURCES = [
  { id: "paid", label: "Paid", channel: "paid" },
  { id: "google", label: "Google", parent_id: "paid", channel: "paid", rules: { match: "all", rules: [{ field: "lead_source.utm_source", operator: "equals", value: "google" }] } },
  { id: "calls", label: "Phone calls", channel: "phone", rules: { match: "all", rules: [{ field: "lead_source.kind", operator: "equals", value: "missed_call" }] } }
];

test("the rule: the catalog's source, else the kind of lead, else none; one name each", async () => {
  const { leadSourceId, leadSourceNames, projectSourceFacts } = await import("../crm/lead-source.js");
  const catalog = new Set(["google"]);
  assert.equal(leadSourceId({ source_id: "google", source_kind: "web_form" }, catalog), "google");
  assert.equal(leadSourceId({ source_id: "deleted", source_kind: "web_form" }, catalog), "raw:web_form", "a source that left the catalog no longer names the lead");
  assert.equal(leadSourceId({ source_provider: "angi" }, catalog), "raw:angi");
  assert.equal(leadSourceId({}, catalog), "");
  assert.equal(leadSourceId({ source_id: "raw:web_form", source_kind: "other" }, catalog), "raw:web_form", "an id it gave out names itself");
  assert.deepEqual(projectSourceFacts({ source: "canvassing", lead_source: { provider: "Door app", label: "Door knocking" } }), { source_id: "", source_kind: "canvassing", source_provider: "Door app", source_label: "Door knocking" });
  const names = leadSourceNames([{ source_kind: "canvassing", source_label: "Doors" }, { source_kind: "canvassing", source_label: "Door knocking" }, { source_kind: "canvassing", source_label: "Door knocking" }, { source_kind: "web_form" }], [{ id: "google", label: "Google", path_label: "Paid \u203a Google" }]);
  assert.deepEqual([...names], [["google", "Paid \u203a Google"], ["raw:canvassing", "Door knocking"], ["raw:web_form", "Web form"]]);
});

test("every way a lead arrives: the rows, the pipeline, routing, the widgets and statistics name one source", async () => {
  const client = createSessionClient(), { orgId } = await register(client), base = `/v1/crm/organizations/${orgId}`;
  const { receiveLead } = await import("../leads/receive.js"), { saveSourceCatalog } = await import("../crm/sources.js"), { drainWorkEvents } = await import("../work/engine.js");
  await saveSourceCatalog(orgId, { sources: SOURCES });
  const arrivals: Record<string, any> = {
    form_google: { kind: "web_form", utm_source: "google" }, form: { kind: "web_form" }, missed: { kind: "missed_call" }, referral: { kind: "referral", label: "Referral" }, door: { kind: "canvassing", label: "Door knocking" },
    email: { kind: "email_lead", provider: "Angi" }, chat: { kind: "website_chat" }, meta: { kind: "meta_lead_ads", provider: "facebook" }, ads: { kind: "google_ads", provider: "google_ads", gclid: "x" }, api: { kind: "api", provider: "Zapier" }
  };
  let phone = 0;
  for (const [id, source] of Object.entries(arrivals)) await receiveLead(orgId, { project_id: id, source, contacts: [{ name: id, phone: `555-071-${2000 + phone++}` }] });
  await drainWorkEvents();
  // By hand, with nothing but a provider, from a source that was deleted since, and with nothing at all.
  await put(orgId, "by_hand", { source: "manual_lead", lead_source: {} });
  await put(orgId, "provider_only", { lead_source: { provider: "networx" } });
  await put(orgId, "deleted_source", { lead_source: { source_id: "radio", source_path: "Radio", kind: "phone_call" } });
  await put(orgId, "nothing", { lead_source: {} });
  for (const id of ["by_hand", "provider_only", "deleted_source", "nothing"]) { const { readDocument, upsertDocument } = await import("../platform/storage.js"); const doc: any = await readDocument(orgId, "projects", id); await upsertDocument(orgId, "projects", { ...doc, data: { ...doc.data, lifecycle: { new_lead: true } } }, id as any); }

  const { rows, fields } = await client.request("POST", `${base}/query`, { collection: "opportunities", limit: 200 });
  const names = Object.fromEntries(fields.find((f: any) => f.key === "source_id").options.map((o: any) => [o.value, o.label]));
  const source = Object.fromEntries(rows.map((r: any) => [r.id, r.source_id]));
  assert.deepEqual([source.form_google, source.form, source.missed, source.referral, source.door, source.by_hand, source.provider_only, source.deleted_source, source.nothing],
    ["google", "raw:web_form", "calls", "raw:referral", "raw:canvassing", "raw:manual_lead", "raw:networx", "raw:phone_call", ""]);
  assert.ok(rows.every((r: any) => !r.source_id || names[r.source_id]), "each has a name to filter and group by");
  const expected: Record<string, number> = {};
  for (const r of rows) expected[r.source_id ? names[r.source_id] : "No source"] = (expected[r.source_id ? names[r.source_id] : "No source"] || 0) + 1;

  const sources = await client.request("POST", `${base}/insights`, { insight: "lead_sources" });
  assert.deepEqual(Object.fromEntries(sources.sources.map((s: any) => [s.label, s.leads])), expected, "the widget");
  const funnel = await client.request("POST", `${base}/insights`, { insight: "lead_funnel", group: "source" });
  assert.deepEqual(Object.fromEntries(funnel.groups.map((g: any) => [g.label, g.steps[0].count])), expected, "the funnel");
  assert.equal(funnel.total.steps[0].count, rows.length);
  // The quick filter and the group are the row's own field, so a tap finds the same leads.
  const doors = await client.request("POST", `${base}/query`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "source_id", operator: "in", value: ["raw:canvassing"] }] } } });
  assert.deepEqual(doors.rows.map((r: any) => r.id), ["door"]);

  // The pipeline's boards, folded ones included, of the leads it counts.
  const { map } = await client.request("POST", `${base}/map`, { collection: "opportunities" }).then((answer: any) => ({ map: answer.map || answer }));
  const boards = (map.pipelines || []).flatMap((p: any) => p.sources || []).flatMap((b: any) => b.members || [b]);
  assert.ok(boards.length > 5);
  for (const board of boards) if (board.kind !== "other") { assert.ok(board.id === "none" ? board.label === "No source" : board.label === names[board.id] || !board.count, `${board.id}: ${board.label}`); }
  // Routing a kind of lead.
  const { routing } = await client.request("GET", `${base}/sources/${encodeURIComponent("raw:canvassing")}/routing`);
  assert.equal(routing.source.label, "Door knocking");
  // Statistics keep the same ids.
  const { refreshProjectFacts } = await import("../stats/sync.js"), { getStatsDatabase } = await import("../stats/storage.js");
  await refreshProjectFacts(orgId, rows.map((r: any) => r.id));
  for (const fact of await getStatsDatabase().prepare("SELECT project_id, lead_source_id FROM stats_projects WHERE organization_id=?").all(orgId)) assert.equal(String(fact.lead_source_id), source[String(fact.project_id)], String(fact.project_id));
});

test("the funnel: who reached each step, and the share of the step before that went on", async () => {
  const { funnelCohorts } = await import("../crm/funnel.js");
  const at = { at: "2026-12-01T00:00:00Z", actor: "", assignees: [] };
  const funnel: any = { milestones: ["lead", "set", "sat", "won"].map(id => ({ id, label: id })) };
  // Four came in; two were booked, nobody is marked as met, one booked and one never booked were won.
  const { total, groups } = funnelCohorts(["a", "b", "c", "d"].map(id => ({ id, side: id < "c" ? "x" : "y" })), new Map([["a", { lead: at, set: at, won: at }], ["b", { set: at }], ["c", { lead: at, won: at }]]) as any, funnel, row => ({ key: String(row.side), label: "" }));
  assert.deepEqual(total.steps.map(step => [step.count, step.went_on]), [[4, null], [2, .5], [0, 0], [2, .5]], "a step nobody reached is passed over, and nothing passes 100%");
  assert.deepEqual(groups.map(group => [group.key, group.steps[0]!.count, group.steps[3]!.ids]), [["x", 2, ["a"]], ["y", 2, ["c"]]]);
});

test("a funnel and the sources count ended leads, whatever the view leaves out", async () => {
  const { withoutOutcomes, periodDays } = await import("../crm/insights.js");
  const open = { field: "state", operator: "in", value: ["open"] }, city = { field: "address", operator: "contains", value: "Oak" };
  assert.equal(withoutOutcomes({ match: "all", rules: [open] }), null);
  assert.deepEqual(withoutOutcomes({ match: "all", rules: [open, { match: "all", rules: [city, open] }] }), { match: "all", rules: [{ match: "all", rules: [city] }] });
  assert.equal(withoutOutcomes({ match: "any", rules: [open, city] }), null, "either way true: the rest no longer narrows it");
  assert.deepEqual(periodDays("this_week", "2026-12-30"), { from: "2026-12-28", to: "2026-12-30" });
  assert.deepEqual(periodDays("this_week", "2026-12-30", true), { from: "2026-12-28", to: "2027-01-03" }, "a week of work runs to its end");
  assert.deepEqual(periodDays({ from: "2026-12-01", through: "2026-12-02" }, "2026-12-30"), { from: "2026-12-01", to: "2026-12-02" });
  assert.equal(periodDays("all_time", "2026-12-30"), null);
  assert.throws(() => periodDays("someday", "2026-12-30"));
});

test("needs attention and workload: what each lead and each person has, and the rows behind every number", async () => {
  const client = createSessionClient(), { orgId, userId } = await register(client), base = `/v1/crm/organizations/${orgId}`;
  const { createPlanRecord, createNodeRecord, getWorkDatabase } = await import("../work/storage.js");
  const schema = { fields: [{ path: "crm.owner", label: "Owner", type: "organization_user" }] }, mine = { crm: { owner: { subject_type: "organization_user", subject_id: userId } } };
  const lead = { lead_source: { kind: "referral" }, custom_field_schema: schema }, open = { lifecycle: { opportunities: { open: 1 } } };
  const visit = (id: string, days: number, more: Record<string, unknown> = {}) => ({ id, type: "appointment", title: "Estimate", start_at: iso(days), end_at: iso(days, 1), status: "scheduled", ...more });
  const staged = (id: string, days: number) => ({ ...lead, ...open, custom_field_values: mine, created_at: iso(-days), work_projection: { instances: [{ plan_id: `plan_${id}`, stage_id: "quote", stage_title: "Quote", stage_entered_at: iso(-days) }] } });
  await put(orgId, "fine", { ...lead, ...open, custom_field_values: mine, events: [visit("e1", 1, { confirmation: { status: "confirmed" }, assigned_user_ids: [userId] })] });
  await put(orgId, "nobody", { ...lead, ...open, created_at: iso(-9), events: [visit("e2", 30)] });
  await put(orgId, "unconfirmed", { ...lead, ...open, custom_field_values: mine, events: [visit("e3", 1, { confirmation: { status: "pending" } })] });
  await put(orgId, "stuck", staged("stuck", 20)); await put(orgId, "moving", staged("moving", 2));
  await put(orgId, "won", { ...lead, lifecycle: { opportunities: { won: 1, won_at: iso(-1) } }, proposals: [{ id: "p", status: "signed", total_cents: 500000 }] });
  for (const id of ["stuck", "moving", "past1", "past2", "past3", "past4", "past5"]) {
    await createPlanRecord({ id: `plan_${id}`, organization_id: orgId, project_id: id, template_id: "sales", title: "Sales", status: "active", sales: true });
    if (!id.startsWith("past")) continue;
    const { id: nodeId } = await createNodeRecord({ organization_id: orgId, plan_id: `plan_${id}`, project_id: id, template_node_id: "quote", terminology_key: "work.stage", title: "Quote", status: "completed", completion_mode: "manual" }) as any;
    await getWorkDatabase().prepare("UPDATE work_nodes SET started_at=?,completed_at=? WHERE id=?").run(iso(-40), iso(-37), nodeId);
  }
  const answer = await client.request("POST", `${base}/insights`, { insight: "attention" });
  const by = Object.fromEntries(answer.reasons.map((r: any) => [r.id, r.rows.map((row: any) => row.id)]));
  assert.deepEqual(by, { unconfirmed: ["unconfirmed"], no_next_step: ["stuck", "moving"], stuck: ["stuck"], unassigned: ["nobody"] });
  assert.deepEqual([answer.open, answer.total], [5, 4], "each lead counts once");
  assert.equal(answer.reasons.find((r: any) => r.id === "stuck").rows[0].usual_days, 3, "against that stage's own usual time");
  const picked = await client.request("POST", `${base}/insights`, { insight: "attention", pick: { key: "no_next_step" }, limit: 1 });
  assert.deepEqual([picked.total, picked.rows.length], [2, 1]);
  // It follows a view, and what is tapped over it.
  const narrowed = await client.request("POST", `${base}/insights`, { insight: "attention", collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "title", operator: "equals", value: "stuck" }] } } });
  assert.deepEqual([narrowed.open, narrowed.total], [1, 1]);
  // Won leads count for the sources though the view shows only open ones.
  const sources = await client.request("POST", `${base}/insights`, { insight: "lead_sources", collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "state", operator: "equals", value: "open" }] } } });
  assert.deepEqual([sources.total.leads, sources.total.won, sources.total.value_cents], [6, 1, 500000]);

  const { createResourceGroup } = await import("../workforce/storage.js");
  const crew = String((await createResourceGroup(orgId, { name: "Crew A", member_user_ids: [userId] })).id);
  await put(orgId, "job", { events: [visit("j1", 1, { type: "production", title: "Install", resource_refs: [{ kind: "resource_group", id: crew }] }), visit("j2", 2, { type: "production", title: "Install", resource_refs: [{ kind: "resource_group", id: crew }] })] });
  const { createTodo } = await import("../work/todos.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  for (const [id, due] of [["t1", iso(-3)], ["t2", iso(1)], ["t3", iso(60)]] as const) await createTodo(orgId, { id, title: id, due_at: due, assigned_user_ids: [userId] }, ctx);
  const today = iso(0).slice(0, 10), period = { from: iso(-1).slice(0, 10), through: iso(4).slice(0, 10) };
  const work = await client.request("POST", `${base}/insights`, { insight: "workload", period }), me = work.rows.find((r: any) => r.id === `organization_user:${userId}`);
  assert.deepEqual([me.leads, me.todos, me.overdue, me.appointments, me.jobs], [4, 1, 1, 1, 1], "a crew's job is its people's; a job of two visits is one job");
  assert.ok(me.days.filter((d: any) => d.count).length >= 2 && me.days.some((d: any) => d.date === today));
  const crews = await client.request("POST", `${base}/insights`, { insight: "workload", period, group: "crew" });
  assert.deepEqual(crews.rows.filter((r: any) => r.jobs).map((r: any) => [r.name, r.jobs, r.leads]), [["Crew A", 1, 4]]);
  const jobs = await client.request("POST", `${base}/insights`, { insight: "workload", period, pick: { key: me.id, column: "overdue" } });
  assert.deepEqual(jobs.rows.map((r: any) => r.title), ["t1"]);

  // Published: the assistant reads the figures the widget draws.
  const { readPublishedData } = await import("../platform/publication/providers.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const read = (name: string, args = {}) => readPublishedData(userPublicationContext(ctx, { executionKind: "agent", mode: "evaluate" }), { provider: "crm", export: name, target: { scope: "organization", organizationId: orgId }, args } as any) as Promise<any>;
  assert.equal((await read("attention")).value.total, 4);
  assert.equal((await read("workload", { period })).value.rows.find((r: any) => r.id === me.id).leads, 4);
  assert.equal((await read("lead_sources", { period: "someday" })).status, "error");
  const { dashboardTools } = await import("../platform/dashboards/tools.js");
  const run: any = { agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] };
  const shown: any = await dashboardTools().find(tool => tool.name === "dashboard_show_widget")!.execute(run, { widget: JSON.stringify({ kind: "lead_sources", options: { period: "last_30_days" } }) });
  assert.equal(shown.figures?.total.leads, 6, JSON.stringify(shown).slice(0, 300));
});
