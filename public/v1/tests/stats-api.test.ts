import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [
        sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""
      ].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const data = response.body ? JSON.parse(response.body) : null;
    return { statusCode: response.statusCode, data, body: response.body };
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.data;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-stats-test-"));
  process.env.NODE_ENV = "test";
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, {
    FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL,
    DATABASE_ADMIN_URL: process.env.TEST_POSTGRES_URL, POSTGRES_POOL_MAX: "1", POSTGRES_AUTO_MIGRATE: "false"
  });
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.STATS_SCHEDULER_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.V1_LOG_LEVEL = "error";
  process.env.OPENAI_API_KEY = "test-openai-key";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  const { closeWorkDatabase } = await import("../work/storage.js");
  (await closeWorkDatabase());
  const { closeStatsDatabase } = await import("../stats/storage.js");
  (await closeStatsDatabase());
  try {
    await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error: any) {
    if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
  }
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `stats-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Stats Owner",
    company: "Stats Test Org",
    organization_id: `org_stats_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string };
}

async function seedOrganization(orgId: string) {
  const { upsertDocument } = await import("../platform/storage.js");
  const { createPlanRecord, updatePlanRecord, createEventRecord } = await import("../work/storage.js");
  const now = new Date().toISOString();

  const project = (id: string, data: Record<string, unknown>) =>
    upsertDocument(orgId, "projects", { id, data: { title: id, ...data } });

  await project("proj_a", { source: "website", custom_fields: { roof_squares: 30 }, won_at: now });
  await project("proj_b", { source: "website", custom_fields: { roof_squares: 20 }, won_at: now });
  await project("proj_c", { source: "referral", assigned_user_id: "user_rep_1" });
  await project("proj_d", { source: "canvassing", lost_at: now });
  await project("proj_e", { source: "referral" });
  await project("proj_f", { source: "website", branch_id: "north" });

  // proj_a: sold and completed production work.
  const planA = (await createPlanRecord({
    organization_id: orgId, project_id: "proj_a", title: "Roof Replacement", status: "active",
    metadata: { scope_template_kind: "production" }, template_id: "roof_replacement"
  }));
  (await updatePlanRecord(orgId, String(planA.plan?.id), { status: "completed", started_at: now, completed_at: now }));

  // proj_b: sold, still in production.
  const planB = (await createPlanRecord({
    organization_id: orgId, project_id: "proj_b", title: "Roof Replacement", status: "active",
    metadata: { scope_template_kind: "production" }, template_id: "roof_replacement"
  }));
  (await updatePlanRecord(orgId, String(planB.plan?.id), { status: "active", started_at: now }));

  // Money: contract 5000.00 fully collected on proj_a; 3000.00 partly allocated on proj_b.
  await upsertDocument(orgId, "payment_obligations", { data: { project_id: "proj_a", amount_cents: 500_000, allocated_cents: 500_000, status: "active" } });
  await upsertDocument(orgId, "payment_transactions", { data: { project_id: "proj_a", amount_cents: 500_000, direction: "inbound", status: "settled" } });
  await upsertDocument(orgId, "payment_obligations", { data: { project_id: "proj_b", amount_cents: 300_000, allocated_cents: 100_000, status: "active" } });

  for (const projectId of ["proj_a", "proj_b", "proj_c"]) {
    (await createEventRecord({
      organization_id: orgId, project_id: projectId, type: "project.created",
      visibility: "activity", actor_user_id: "user_rep_1", idempotency_key: `seed:${projectId}`
    }));
  }
}

test('stats department attribution follows current credited-user membership and region groups follow branches', async () => {
  const client=createSessionClient(); const {orgId}=await register(client);
  await seedOrganization(orgId);
  const {upsertDocument}=await import('../platform/storage.js');
  await upsertDocument(orgId,'users',{id:'user_rep_1',data:{name:'Sales rep',status:'active'}});
  await upsertDocument(orgId,'branch',{id:'north',data:{name:'North'}});
  const current=await client.request('GET',`/v1/workforce/organizations/${orgId}/departments`);
  const save={revision:current.revision,legacy_token:current.legacy_token,departments:[...current.departments,{id:'inside',label:'Inside Sales',subject_keys:['organization_user:user_rep_1']}]};
  await client.request('PUT',`/v1/workforce/organizations/${orgId}/departments`,save);
  // A region holding the north branch (regions are saved by the branch structure actions; written directly here).
  const {readDocument}=await import('../platform/storage.js');
  const stored=await readDocument(orgId,'organization_departments','catalog');
  const saved=await upsertDocument(orgId,'organization_departments',{id:'catalog',data:{...stored.data,regions:[{id:'region',label:'Region',status:'active',branch_ids:['north']}]},expected_revision:stored.revision},{replace:true});
  await client.request('POST',`/v1/stats/organizations/${orgId}/sync`);
  const query={queries:{departments:{source:'projects',agg:'count',group_by:'owner_department_id'},region:{source:'projects',agg:'count',filters:[{field:'region_id',op:'eq',value:'region'}]}}};
  const first=await client.request('POST',`/v1/stats/organizations/${orgId}/query`,query);
  assert.equal(first.results.departments.rows.find((row:any)=>row.group==='inside')?.value,1);
  assert.equal(first.results.region.rows[0].value,1);
  await client.request('PATCH',`/v1/workforce/organizations/${orgId}/departments/assignments`,{kind:'user',id:'user_rep_1',department_ids:[],revision:saved.revision});
  const after=await client.request('POST',`/v1/stats/organizations/${orgId}/query`,query);
  assert.equal(after.results.departments.rows.find((row:any)=>row.group==='inside')?.value,0);
  assert.equal(after.results.departments.cached,false,'Membership changes invalidate query cache without project mutations.');
});

test("stats warehouse backfills, answers DSL queries, and serves cached results", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);

  const synced = await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);
  assert.equal(synced.sync.backfill_done, true);
  assert.ok(synced.result.projects_refreshed >= 6, `expected >=6 refreshed, got ${synced.result.projects_refreshed}`);

  const schema = await client.request("GET", `/v1/stats/organizations/${orgId}/schema`);
  assert.ok(schema.schema.fields.projects.some((field: any) => field.key === "contract_cents"));
  assert.ok(schema.schema.sources.includes("website"));

  const queried = await client.request("POST", `/v1/stats/organizations/${orgId}/query`, {
    queries: {
      total: { source: "projects", agg: "count" },
      sold: { source: "projects", agg: "count", filters: [{ field: "sold_at", op: "is_set" }] },
      completed: { source: "projects", agg: "count", filters: [{ field: "status", op: "eq", value: "completed" }] },
      lost: { source: "projects", agg: "count", filters: [{ field: "status", op: "eq", value: "lost" }] },
      contract: { source: "projects", agg: "sum", measure: "contract_cents" },
      collected: { source: "projects", agg: "sum", measure: "collected_cents" },
      squares: { source: "projects", agg: "sum", measure: "attr:roof_squares" },
      by_source: { source: "projects", agg: "count", group_by: "source" },
      close_rate: {
        formula: "sold / leads * 100",
        inputs: {
          sold: { source: "projects", agg: "count", filters: [{ field: "sold_at", op: "is_set" }], time: { field: "created_at", preset: "this_month" } },
          leads: { source: "projects", agg: "count", time: { field: "created_at", preset: "this_month" } }
        }
      },
      events_created: { source: "events", agg: "count", filters: [{ field: "type", op: "eq", value: "project.created" }] },
      lead_trend: { source: "projects", agg: "count", time: { field: "created_at", preset: "last_30_days", bucket: "day" } }
    }
  });
  const rows = (key: string) => queried.results[key].rows;
  assert.equal(rows("total")[0].value, 6);
  assert.equal(rows("sold")[0].value, 2);
  assert.equal(rows("completed")[0].value, 1);
  assert.equal(rows("lost")[0].value, 1);
  assert.equal(rows("contract")[0].value, 800_000);
  assert.equal(rows("collected")[0].value, 500_000);
  assert.equal(rows("squares")[0].value, 50);
  const bySource = new Map(rows("by_source").map((row: any) => [row.group, row.value]));
  assert.equal(bySource.get("website"), 3);
  assert.equal(bySource.get("referral"), 2);
  assert.equal(bySource.get("canvassing"), 1);
  assert.ok(Math.abs(Number(rows("close_rate")[0].value) - (2 / 6) * 100) < 0.01);
  assert.equal(rows("events_created")[0].value, 3);
  assert.ok(rows("lead_trend").length >= 1);
  assert.ok(rows("lead_trend").every((row: any) => typeof row.bucket === "string"));

  // Identical query → served from the version-keyed cache.
  const again = await client.request("POST", `/v1/stats/organizations/${orgId}/query`, {
    queries: { total: { source: "projects", agg: "count" } }
  });
  assert.equal(again.results.total.cached, true);
  assert.equal(again.results.total.rows[0].value, 6);

  // Unknown fields are rejected, not silently ignored.
  const bad = await client.raw("POST", `/v1/stats/organizations/${orgId}/query`, {
    queries: { evil: { source: "projects", agg: "sum", measure: "nonexistent_field" } }
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.data.error, "stats_unknown_field");
});

test("incremental sync picks up new projects from the event tail and bumps the cache version", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);

  const first = await client.request("POST", `/v1/stats/organizations/${orgId}/query`, {
    queries: { total: { source: "projects", agg: "count" } }
  });
  assert.equal(first.results.total.rows[0].value, 6);

  const { upsertDocument } = await import("../platform/storage.js");
  const { createEventRecord } = await import("../work/storage.js");
  await upsertDocument(orgId, "projects", { id: "proj_new", data: { title: "proj_new", source: "website" } });
  (await createEventRecord({
    organization_id: orgId, project_id: "proj_new", type: "project.created",
    visibility: "activity", idempotency_key: "seed:proj_new"
  }));

  const synced = await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);
  assert.ok(synced.result.events_processed >= 1);
  const second = await client.request("POST", `/v1/stats/organizations/${orgId}/query`, {
    queries: { total: { source: "projects", agg: "count" } }
  });
  assert.equal(second.results.total.rows[0].value, 7);
  assert.equal(second.results.total.cached, false);
  assert.ok(second.data_version > first.data_version);
});

test("views seed from presets, validate widgets, and support CRUD", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);

  const seeded = await client.request("GET", `/v1/stats/organizations/${orgId}/views`);
  assert.equal(seeded.views.length, 2);
  assert.ok(seeded.views.some((view: any) => view.preset_id === "sales_overview"));

  // Blank views are allowed (the agent fills them in later).
  const created = await client.request("POST", `/v1/stats/organizations/${orgId}/views`, {
    title: "My Custom View", icon: "fa-star", color: "#175cd3",
    definition: { title: "My Custom View", time_default: "this_month", widgets: [] }
  });
  const viewId = created.view.id as string;
  assert.ok(viewId);

  const updated = await client.request("PUT", `/v1/stats/organizations/${orgId}/views/${viewId}`, {
    title: "My Custom View",
    definition: {
      title: "My Custom View",
      time_default: "this_month",
      widgets: [{ id: "sold_kpi", type: "kpi", title: "Sold", format: "number", metric: { source: "projects", agg: "count", filters: [{ field: "sold_at", op: "is_set" }], time: { field: "sold_at" } } }]
    }
  });
  assert.equal(updated.view.definition.widgets.length, 1);

  // A widget's own period (GP-487) is saved with the view; an unknown one is refused.
  const ownPeriod = { id: "sold_year", type: "line", title: "Sold by month", format: "money", time_preset: "last_12_months", metric: { source: "projects", agg: "sum", measure: "contract_cents", time: { field: "sold_at", bucket: "month" } } };
  const withPeriod = await client.request("PUT", `/v1/stats/organizations/${orgId}/views/${viewId}`, { title: "My Custom View", definition: { title: "My Custom View", widgets: [ownPeriod] } });
  assert.equal(withPeriod.view.definition.widgets[0].time_preset, "last_12_months");
  // The assistant sets one widget's period, or makes it follow the view's again, without resending the widget.
  const { statsTools } = await import("../stats/assistant.js");
  const setPeriod = statsTools().find((tool) => tool.name === "set_widget_period")!;
  const run = { orgId, agentId: "stats", subjectId: viewId, userId: "", scratch: {}, changeLog: [] as string[] } as any;
  assert.equal((await setPeriod.execute(run, { widget_id: "sold_year", time_preset: "this_week" }) as any).time_preset, "this_week");
  assert.equal((await client.request("GET", `/v1/stats/organizations/${orgId}/views/${viewId}`)).view.definition.widgets[0].time_preset, "this_week");
  await setPeriod.execute(run, { widget_id: "sold_year", time_preset: "view" });
  const following = (await client.request("GET", `/v1/stats/organizations/${orgId}/views/${viewId}`)).view.definition.widgets[0];
  assert.equal(following.time_preset, undefined);
  assert.equal(following.metric.measure, "contract_cents", "the rest of the widget is kept");
  assert.match(JSON.stringify(await setPeriod.execute(run, { widget_id: "nope", time_preset: "this_week" })), /No widget 'nope'/);
  const badPeriod = await client.raw("PUT", `/v1/stats/organizations/${orgId}/views/${viewId}`, { title: "My Custom View", definition: { title: "My Custom View", widgets: [{ ...ownPeriod, time_preset: "fortnight" }] } });
  assert.equal(badPeriod.statusCode, 400);
  assert.ok(badPeriod.data.details.errors.some((message: string) => message.includes("time_preset 'fortnight'")));

  const invalid = await client.raw("PUT", `/v1/stats/organizations/${orgId}/views/${viewId}`, {
    title: "My Custom View",
    definition: {
      title: "My Custom View",
      widgets: [{ id: "bad", type: "kpi", title: "Bad", metric: { source: "projects", agg: "sum", measure: "not_a_field" } }]
    }
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.data.error, "stats_view_invalid");
  assert.ok(invalid.data.details.errors.some((message: string) => message.includes("not_a_field")));

  const fromPreset = await client.request("POST", `/v1/stats/organizations/${orgId}/views`, { preset_id: "financial_snapshot" });
  assert.equal(fromPreset.view.preset_id, "financial_snapshot");

  await client.request("DELETE", `/v1/stats/organizations/${orgId}/views/${viewId}`);
  const afterDelete = await client.request("GET", `/v1/stats/organizations/${orgId}/views`);
  assert.ok(!afterDelete.views.some((view: any) => view.id === viewId));
});

// The shared dashboard grid (docs/architecture/dashboards.md): widgets take a 12-column span (legacy sizes still read),
// can be minimized, can be added unbound by hand, and the assistant binds, resizes and moves them by id.
test("views keep a 12-column layout, save unbound widgets, and the assistant binds, resizes and moves a widget by id", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);

  // Presets and old views with `size` read as spans; saves write span and drop size.
  const seeded = await client.request("GET", `/v1/stats/organizations/${orgId}/views`);
  const sales = seeded.views.find((view: any) => view.preset_id === "sales_overview");
  const byId = (view: any, id: string) => view.definition.widgets.find((widget: any) => widget.id === id);
  assert.equal(byId(sales, "leads").span, 3);
  assert.equal(byId(sales, "lead_trend").span, 12);
  assert.equal(byId(sales, "reps").span, 6);
  assert.ok(sales.definition.widgets.every((widget: any) => widget.size === undefined));

  const sold = { source: "projects", agg: "count", filters: [{ field: "sold_at", op: "is_set" }], time: { field: "sold_at" } };
  const created = await client.request("POST", `/v1/stats/organizations/${orgId}/views`, {
    title: "Layout", definition: { title: "Layout", widgets: [
      { id: "old", type: "kpi", title: "Old size", size: "sm", metric: sold },
      { id: "wide", type: "bar", title: "Wide", span: 8, minimized: true, metric: { ...sold, group_by: "source" } },
      // Added by hand from the library: a type and no metric yet.
      { id: "table_1", type: "table", title: "", span: 4 }
    ] }
  });
  const viewId = created.view.id as string;
  assert.deepEqual(created.view.definition.widgets.map((widget: any) => [widget.id, widget.span, widget.size, widget.minimized]), [["old", 3, undefined, undefined], ["wide", 8, undefined, true], ["table_1", 4, undefined, undefined]]);
  assert.equal(created.view.definition.widgets[2].metric, undefined);

  for (const [bad, message] of [[{ span: 13 }, /span is a whole number/], [{ span: 2.5 }, /span is a whole number/], [{ minimized: "yes" }, /minimized is true or false/], [{ size: "huge" }, /unknown size/]] as const) {
    const refused = await client.raw("PUT", `/v1/stats/organizations/${orgId}/views/${viewId}`, { title: "Layout", definition: { title: "Layout", widgets: [{ id: "x", type: "kpi", title: "X", metric: sold, ...bad }] } });
    assert.equal(refused.statusCode, 400);
    assert.ok(refused.data.details.errors.some((text: string) => message.test(text)), JSON.stringify(refused.data.details.errors));
  }

  const { statsTools, describeWidgetLayout } = await import("../stats/assistant.js");
  const tool = (name: string) => statsTools().find((entry) => entry.name === name)!;
  const run = { orgId, agentId: "stats", subjectId: viewId, userId: "", scratch: {}, changeLog: [] as string[], renders: [] } as any;
  assert.match(describeWidgetLayout(created.view.definition.widgets[2]), /table_1.*4\/12 columns.*NOT SET UP/);
  assert.match(describeWidgetLayout(created.view.definition.widgets[1]), /8\/12 columns, minimized/);

  // add_widget_to_view never adds an unbound widget: the hand-added one is bound in place instead.
  assert.match(JSON.stringify(await tool("add_widget_to_view").execute(run, { widget: JSON.stringify({ type: "table", title: "Empty" }) })), /update_widget/);
  // A bad metric is refused before anything is saved.
  const refused = await tool("update_widget").execute(run, { widget_id: "table_1", changes: JSON.stringify({ metric: { source: "projects", agg: "sum", measure: "nope" } }) }) as any;
  assert.equal(refused.ok, false);

  // "I just created a new table, can you make it show jobs by source?" — bound, titled and moved first, in one call.
  const bound = await tool("update_widget").execute(run, {
    widget_id: "table_1", position: 0,
    changes: JSON.stringify({ title: "Projects by source", format: "number", metric: { source: "projects", agg: "count", group_by: "source", time: { field: "created_at" } } })
  }) as any;
  assert.equal(bound.ok, true, JSON.stringify(bound));
  assert.equal(bound.set_up, true);
  assert.ok(Array.isArray(bound.data["Projects by source"]) || Object.keys(bound.data).length === 1);
  let view = (await client.request("GET", `/v1/stats/organizations/${orgId}/views/${viewId}`)).view;
  assert.deepEqual(view.definition.widgets.map((widget: any) => widget.id), ["table_1", "old", "wide"]);
  assert.equal(byId(view, "table_1").metric.group_by, "source");
  assert.equal(byId(view, "table_1").span, 4, "binding keeps its width");

  // Resize, restore and move after another widget; every other field stays.
  assert.equal((await tool("update_widget").execute(run, { widget_id: "wide", changes: JSON.stringify({ span: 12, minimized: false }), before_widget_id: "table_1" }) as any).ok, true);
  assert.equal((await tool("update_widget").execute(run, { widget_id: "old", after_widget_id: "wide" }) as any).ok, true);
  view = (await client.request("GET", `/v1/stats/organizations/${orgId}/views/${viewId}`)).view;
  assert.deepEqual(view.definition.widgets.map((widget: any) => widget.id), ["wide", "old", "table_1"]);
  assert.equal(byId(view, "wide").span, 12);
  assert.equal(byId(view, "wide").minimized, undefined);
  assert.equal(byId(view, "wide").metric.group_by, "source");

  // Unknown fields, bad spans and unknown anchors are refused; metric: null unbinds it again.
  assert.match(JSON.stringify(await tool("update_widget").execute(run, { widget_id: "old", changes: JSON.stringify({ id: "renamed" }) })), /cannot change id/);
  assert.equal((await tool("update_widget").execute(run, { widget_id: "old", changes: JSON.stringify({ span: 0 }) }) as any).ok, false);
  assert.match(JSON.stringify(await tool("update_widget").execute(run, { widget_id: "old", before_widget_id: "nope" })), /No widget 'nope'/);
  assert.equal((await tool("update_widget").execute(run, { widget_id: "table_1", changes: JSON.stringify({ metric: null }) }) as any).set_up, false);
  view = (await client.request("GET", `/v1/stats/organizations/${orgId}/views/${viewId}`)).view;
  assert.equal(byId(view, "table_1").metric, undefined);
  assert.equal(byId(view, "table_1").title, "Projects by source");
  // Rendering an unbound widget says what it needs.
  assert.match(JSON.stringify(await tool("render_widget").execute(run, { widget: JSON.stringify({ type: "table", title: "x" }) })), /no metric yet/);
});

// GP-538: the warehouse mirrors schedule events and who was on them (crews, people, subcontractors), payments and
// documents, finds projects written without a work event, counts its own rows, and the views take any period and the
// new widget types.
test("stats warehouse answers crew leaderboards on a rolling period from schedule events, and counts its real projects", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  const { upsertDocument, readDocument } = await import("../platform/storage.js");
  const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString();
  const event = (id: string, offset: number, refs: Array<Record<string, unknown>>) => ({ id, title: id, type_id: "project_work", status: "completed", start_at: day(offset), end_at: new Date(Date.parse(day(offset)) + 4 * 3_600_000).toISOString(), resource_refs: refs });
  const alpha = { kind: "resource_group", id: "crew_alpha", name: "Alpha Crew", role: "crew" };
  const beta = { kind: "resource_group", id: "crew_beta", name: "Beta Crew", role: "crew" };
  const gutters = { kind: "organization_connection", id: "sub_gutters", name: "Keystone Gutters", role: "crew" };
  for (const [projectId, events] of [
    ["proj_a", [event("ev_a1", 3, [alpha, gutters]), event("ev_a2", 30, [beta])]],
    ["proj_b", [event("ev_b1", 5, [alpha])]],
    ["proj_c", [event("ev_c1", 10, [beta])]]
  ] as const) {
    const current = await readDocument(orgId, "projects", projectId);
    await upsertDocument(orgId, "projects", { id: projectId, data: { ...(current.data as object), address: "1438 Marlowe Ave, Cincinnati, OH 45224, USA", events } }, { replace: true });
  }
  // A project written with no work event (an import, demo data) is still found.
  await upsertDocument(orgId, "projects", { id: "proj_quiet", data: { title: "proj_quiet", source: "import" } });
  await upsertDocument(orgId, "payment_transactions", { data: { project_id: "proj_b", amount_cents: 120_000, direction: "inbound", status: "settled", kind: "customer_payment", received_at: day(2), method: { type: "card" } } });
  await upsertDocument(orgId, "documents", { data: { project_id: "proj_a", document_type: "proposal", status: "completed", title: "Proposal", params: { amount_cents: 500_000 }, delivery: { sent_at: day(6), signed_at: day(4), send_count: 1 } } });

  const synced = await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);
  assert.equal(synced.sync.project_count, 7, "the warehouse's own count, not what the first backfill saw");
  const { readRecordState } = await import("../stats/storage.js");
  const errors = [...(await readRecordState(orgId)).entries()].filter(([, state]) => String(state.error || "")).map(([kind, state]) => `${kind}: ${state.error}`);
  assert.deepEqual(errors, [], "every record adapter reads its store");

  const result = await client.request("POST", `/v1/stats/organizations/${orgId}/query`, { queries: {
    crews: { source: "assignments", agg: "count_distinct", measure: "project_id", group_by: "assignee_id", filters: [{ field: "assignee_kind", op: "eq", value: "group" }], time: { preset: "last_17_days" } },
    subs: { source: "assignments", agg: "sum", measure: "hours", group_by: "assignee_id", filters: [{ field: "assignee_kind", op: "eq", value: "company" }], time: { preset: "last_30_days" } },
    cash: { source: "payments", agg: "sum", measure: "net_amount_cents", time: { preset: "last_7_days" } },
    signed: { source: "documents", agg: "avg", measure: "days_to_sign", time: { preset: "last_30_days" } },
    cities: { source: "projects", agg: "count", group_by: "city", filters: [{ field: "city", op: "is_set" }] }
  } });
  const rows = (key: string) => result.results[key].rows;
  assert.deepEqual(rows("crews").map((row: any) => [row.group_label, row.value]), [["Alpha Crew", 2], ["Beta Crew", 1]]);
  assert.deepEqual(rows("subs").map((row: any) => [row.group_label, row.value]), [["Keystone Gutters", 4]]);
  assert.equal(rows("cash")[0].value, 620_000, "the seed's 5000.00 and this 1200.00");
  assert.ok(Math.abs(rows("signed")[0].value - 2) < 0.01);
  assert.deepEqual(rows("cities").map((row: any) => [row.group, row.value]), [["Cincinnati", 3]]);

  const schema = await client.request("GET", `/v1/stats/organizations/${orgId}/schema`);
  assert.ok(schema.schema.data_sources.includes("assignments"));
  assert.ok(schema.schema.assignees.some((entry: any) => entry.name === "Alpha Crew" && entry.kind === "group"));
  assert.ok(schema.schema.fields.records.some((source: any) => source.source === "schedule"));
  assert.equal(schema.schema.coverage.projects.count, 7);

  // "Make a new view with a leaderboard of the crews on a rolling 17-day basis": a new view, a new widget, saved.
  const view = await client.request("POST", `/v1/stats/organizations/${orgId}/views`, {
    title: "Friends Fun Time",
    definition: { title: "Friends Fun Time", widgets: [
      { id: "crews", type: "leaderboard", title: "Projects per crew", time_preset: "last_17_days", metric: { source: "assignments", agg: "count_distinct", measure: "project_id", group_by: "assignee_id", filters: [{ field: "assignee_kind", op: "eq", value: "group" }] } },
      { id: "busy", type: "heatmap", title: "Crew hours by weekday", format: "hours", metric: { source: "assignments", agg: "sum", measure: "hours", group_by: "assignee_id", split_by: "starts_at:day_of_week", time: { field: "starts_at" } } },
      { id: "goal", type: "progress", title: "Cash this month", format: "money", goal: 1_000_000, metric: { source: "payments", agg: "sum", measure: "net_amount_cents", time: { field: "received_at" } } }
    ] }
  });
  assert.equal(view.view.definition.widgets[0].time_preset, "last_17_days");
  const { statsVisualization } = await import("../stats/assistant.js");
  const heat = statsVisualization({ widget: view.view.definition.widgets[1], data: { Hours: [{ group: "crew_alpha", group_label: "Alpha Crew", split: "3", split_label: "Wednesday", value: 4 }] } }) as any;
  assert.deepEqual(heat.columns, ["", "Wednesday"]);
  assert.deepEqual(heat.rows, [["Alpha Crew", 4]]);
  // "Show the math on hover": detail metrics are in the hover card and tables, never drawn as bars.
  const detailWidget = { type: "bar", title: "Sold per lead", format: "money", metrics: [{ key: "Per lead", spec: {} }, { key: "Sold", role: "detail", spec: {} }, { key: "Leads", role: "detail", format: "number", spec: {} }] };
  const detailData = { "Per lead": [{ group: "a", group_label: "Ann", value: 50_000 }], Sold: [{ group: "a", group_label: "Ann", value: 200_000 }], Leads: [{ group: "a", group_label: "Ann", value: 4 }] };
  const bars = statsVisualization({ widget: detailWidget, data: detailData }) as any;
  assert.deepEqual(bars.series.map((entry: any) => [entry.name, entry.values]), [["Per lead", [500]]]);
  const table = statsVisualization({ widget: { ...detailWidget, type: "table" }, data: detailData }) as any;
  assert.deepEqual(table.rows, [["Ann", 500, 2000, 4]]);
  const badRole = await client.raw("POST", `/v1/stats/organizations/${orgId}/views`, { title: "Bad", definition: { title: "Bad", widgets: [{ ...detailWidget, id: "x", metrics: [{ key: "a", role: "hidden", spec: { agg: "count" } }] }] } });
  assert.equal(badRole.statusCode, 400);
});

// Scripts globalThis.fetch to return a queue of OpenAI Responses payloads.
function mockOpenAI(script: Array<Record<string, unknown>>) {
  const original = globalThis.fetch;
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body || "{}")));
    const payload = script[Math.min(index, script.length - 1)];
    index += 1;
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function functionCall(name: string, args: Record<string, unknown>, callId: string) {
  return { type: "function_call", name, arguments: JSON.stringify(args), call_id: callId };
}

function messageOutput(text: string) {
  return { type: "message", content: [{ type: "output_text", text }] };
}

test("the stats agent answers with live queries, renders widgets inline, and persists the turn", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);

  const views = await client.request("GET", `/v1/stats/organizations/${orgId}/views`);
  const viewId = views.views[0].id as string;
  const thread = (await client.request("POST", `/v1/stats/organizations/${orgId}/agent/threads`, { view_id: viewId })).thread;
  assert.ok(String(thread.id).startsWith("stats_thread_"));
  const listed = await client.request("GET", `/v1/stats/organizations/${orgId}/agent/threads?view_id=${viewId}`);
  assert.ok(listed.threads.some((item: any) => item.id === thread.id));

  const soldSpec = { source: "projects", agg: "count", filters: [{ field: "sold_at", op: "is_set" }], time: { field: "sold_at", preset: "this_month" } };
  const mock = mockOpenAI([
    { output: [functionCall("run_stats_queries", { queries: JSON.stringify({ sold: soldSpec }) }, "call_1")] },
    { output: [functionCall("render_widget", { widget: JSON.stringify({ type: "kpi", title: "Jobs sold this month", format: "number", metric: soldSpec }) }, "call_2")] },
    { output: [functionCall("report_result", { status: "success", summary: "You sold 2 jobs this month." }, "call_3")] },
    { output: [messageOutput("You sold 2 jobs this month. Want me to add this to your dashboard so you can track it going forward?")] }
  ]);
  try {
    const result = await client.request("POST", `/v1/stats/organizations/${orgId}/agent/threads/${thread.id}/messages`, {
      message: "How many jobs did we sell this month?"
    });
    assert.equal(result.status, "success");
    assert.match(result.assistant_message.content, /sold 2 jobs/);
    assert.equal(result.renders.length, 1);
    assert.equal(result.renders[0].widget.type, "kpi");
    const renderRows = result.renders[0].data["Jobs sold this month"];
    assert.equal(renderRows[0].value, 2);

    // The system prompt carries the stats manifest and warehouse status.
    const firstBody = mock.calls[0] as any;
    const systemText = String(firstBody.input[0].content);
    assert.match(systemText, /metric DSL/);
    assert.match(systemText, /stats warehouse/);
    assert.match(systemText, /tracks 6 projects/);

    const detail = await client.request("GET", `/v1/stats/organizations/${orgId}/agent/threads/${thread.id}`);
    assert.equal(detail.messages.length, 2);
    assert.equal(detail.messages[1].role, "assistant");
    assert.equal(detail.messages[1].data.renders.length, 1);
  } finally {
    mock.restore();
  }
});

test("failed agent runs revert dashboard edits", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);

  const views = await client.request("GET", `/v1/stats/organizations/${orgId}/views`);
  const view = views.views[0];
  const originalWidgetCount = view.definition.widgets.length;
  const thread = (await client.request("POST", `/v1/stats/organizations/${orgId}/agent/threads`, { view_id: view.id })).thread;

  const strippedDefinition = { ...view.definition, widgets: view.definition.widgets.slice(0, 1) };
  const mock = mockOpenAI([
    { output: [functionCall("save_view", { view_id: view.id, definition: JSON.stringify(strippedDefinition), change_note: "Removed widgets." }, "call_1")] },
    { output: [functionCall("report_result", { status: "failed", summary: "I couldn't finish restructuring the dashboard." }, "call_2")] },
    { output: [messageOutput("I couldn't finish that, so I left your dashboard unchanged.")] }
  ]);
  try {
    const result = await client.request("POST", `/v1/stats/organizations/${orgId}/agent/threads/${thread.id}/messages`, {
      message: "Rebuild this dashboard from scratch."
    });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.reverted_views, [view.id]);
    const after = await client.request("GET", `/v1/stats/organizations/${orgId}/views/${view.id}`);
    assert.equal(after.view.definition.widgets.length, originalWidgetCount);
  } finally {
    mock.restore();
  }
});

test("stats is part of the global assistant: the Stats tab conversation renders a chart as a panel and adds it to a view", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await seedOrganization(orgId);
  await client.request("POST", `/v1/stats/organizations/${orgId}/sync`);
  const view = (await client.request("GET", `/v1/stats/organizations/${orgId}/views`)).views[0];
  await enableExpandedPlatformFixture(orgId, { "apps.assistant": true });

  // GP-312: one private assistant conversation per view, opened with a question.
  const opened = await client.request("POST", `/v1/stats/organizations/${orgId}/conversation`, { view_id: view.id });
  assert.equal(opened.subject, `stats:${view.id}`);
  assert.equal(opened.thread.agent_id, "assistant");
  assert.equal(opened.thread.subject_id, `stats:${view.id}`);
  const again = await client.request("POST", `/v1/stats/organizations/${orgId}/conversation`, { view_id: view.id });
  assert.equal(again.thread.id, opened.thread.id);
  const general = await client.request("POST", `/v1/stats/organizations/${orgId}/conversation`, {});
  assert.equal(general.thread.subject_id, "stats");
  const missing = await client.raw("POST", `/v1/stats/organizations/${orgId}/conversation`, { view_id: "stats_view_missing" });
  assert.equal(missing.statusCode, 404);
  const opening = await client.request("GET", `/v1/assistant/organizations/${orgId}/threads/${opened.thread.id}`);
  assert.equal(opening.messages.length, 1);
  assert.match(opening.messages[0].content, /Which stat/);
  assert.ok(opening.messages[0].data.suggested_replies.length);

  const soldSpec = { source: "projects", agg: "count", filters: [{ field: "sold_at", op: "is_set" }], time: { field: "sold_at", preset: "this_month" } };
  const widget = { type: "kpi", title: "Jobs sold this month", format: "number", size: "sm", metric: soldSpec };
  const mock = mockOpenAI([
    { output: [functionCall("render_widget", { widget: JSON.stringify(widget) }, "call_1")] },
    { output: [functionCall("add_widget_to_view", { widget: JSON.stringify(widget) }, "call_2")] },
    { output: [functionCall("report_result", { status: "success", summary: "Added.", suggested_replies: ["Add it to the Sales dashboard", " "] }, "call_3")] },
    { output: [messageOutput("You sold 2 jobs this month. I added it to your dashboard.")] }
  ]);
  try {
    const result = await client.request("POST", `/v1/assistant/organizations/${orgId}/threads/${opened.thread.id}/messages`, {
      message: "Build me a jobs sold this month stat and put it on this dashboard"
    });
    assert.equal(result.status, "success");
    const panels = result.assistant_message.data.renders.filter((render: any) => render.type === "panel");
    assert.equal(panels.length, 1);
    const [chart] = panels[0].widgets;
    assert.equal(chart.type, "visualization");
    assert.equal(chart.kind, "metrics");
    assert.equal(chart.metrics[0].value, 2);
    assert.equal(chart.stats_widget.widget.type, "kpi");
    assert.equal(chart.stats_widget.data["Jobs sold this month"][0].value, 2);
    // The agent's replies for its closing offer are the message's suggested replies (GP-538).
    assert.deepEqual(result.assistant_message.data.suggested_replies, ["Add it to the Sales dashboard"]);

    const tools = (mock.calls[0] as any).tools.map((tool: any) => tool.name);
    for (const name of ["get_stats_schema", "render_widget", "list_views", "read_view", "save_view", "add_widget_to_view", "update_widget", "set_widget_period", "create_view_from_preset", "delete_view", "run_stats_queries"]) {
      assert.ok(tools.includes(name), `the assistant has ${name}`);
    }
    const systemText = String((mock.calls[0] as any).input[0].content);
    assert.match(systemText, /## Stats page/);
    assert.match(systemText, new RegExp(`dashboard view in focus is "${view.title}"`));
    assert.match(systemText, /tracks 6 projects/);

    const after = await client.request("GET", `/v1/stats/organizations/${orgId}/views/${view.id}`);
    const added = after.view.definition.widgets.filter((entry: any) => entry.title === "Jobs sold this month");
    assert.equal(added.length, 1);
    assert.equal(after.view.definition.widgets.length, view.definition.widgets.length + 1);
  } finally {
    mock.restore();
  }

  // Elsewhere the assistant has the same tools without the Stats page section.
  const elsewhere = await client.request("POST", `/v1/assistant/organizations/${orgId}/threads`, {});
  const second = mockOpenAI([
    { output: [functionCall("report_result", { status: "success", summary: "ok" }, "call_1")] },
    { output: [messageOutput("ok")] }
  ]);
  try {
    await client.request("POST", `/v1/assistant/organizations/${orgId}/threads/${elsewhere.thread.id}/messages`, { message: "hi" });
    const tools = (second.calls[0] as any).tools.map((tool: any) => tool.name);
    assert.ok(tools.includes("render_widget") && tools.includes("add_widget_to_view"));
    assert.doesNotMatch(String((second.calls[0] as any).input[0].content), /## Stats page/);
  } finally {
    second.restore();
  }
});
