import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Kinds of view and the default views (docs/architecture/crm.md, "Kinds" and "Default views"; GP-774): what a kind must
// say, a kind that pages by itself, and how a company's copies of the default views follow the config library.

let app: any = null, storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-kinds-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function company() {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  let cookie = "", csrf = "";
  const request = async (method: string, url: string, payload?: unknown, expected = 200) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) } });
    for (const line of [response.headers["set-cookie"] || []].flat() as string[]) {
      const pair = line.split(";")[0]!, name = pair.split("=")[0];
      if (name === "fm_platform_session" || name === "fm_platform_session_csrf") cookie = [...cookie.split("; ").filter(part => part && !part.startsWith(`${name}=`)), pair].join("; ");
      if (name === "fm_platform_session_csrf") csrf = decodeURIComponent(pair.slice(name.length + 1));
    }
    if (expected === 200) assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`); else assert.equal(response.statusCode, expected, response.body);
    return response.body ? JSON.parse(response.body) : null;
  };
  const orgId = `org_kinds_${suffix}`;
  const made = await request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User", company: "Kinds Co", organization_id: orgId });
  await enableExpandedPlatformFixture(orgId);
  return { orgId, userId: String(made.user?.id || made.identity?.id || ""), request, base: `/v1/crm/organizations/${orgId}` };
}

test("a kind of view says everything the app needs, and the server refuses one that does not", async () => {
  const { viewKinds, describeKind, SHARED_LAYOUTS } = await import("../crm/kinds/index.js");
  for (const kind of viewKinds()) {
    const sent = describeKind(kind);
    assert.ok(sent.label && sent.one.label && sent.icon.startsWith("fa-") && kind.about, `${kind.id} has its words, icon and sentence`);
    assert.ok(kind.rowless || kind.rows || kind.page, `${kind.id} has rows`);
    for (const layout of kind.layouts) assert.ok(SHARED_LAYOUTS.includes(layout) || (kind.client && kind.own_layouts?.some(own => own.id === layout)), `${kind.id}: someone draws ${layout}`);
    if (kind.layouts.includes("board")) assert.ok(kind.group_by, `${kind.id} says what its board groups by`);
    if (kind.layouts.includes("tiles")) assert.ok(kind.card?.title.length, `${kind.id} says what a tile shows`);
  }
  const { request, base } = await company();
  const meta = await request("GET", `${base}/meta`);
  assert.ok(meta.collections.every((kind: any) => kind.layouts.length && kind.opens !== undefined));
  await request("POST", `${base}/views`, { name: "Nothing", collection: "weather", definition: {} }, 400);
  await request("POST", `${base}/views`, { name: "Wall", collection: "contacts", definition: { layout: "wall" } }, 400);
  const kept = await request("POST", `${base}/views`, { name: "No settings of its own", collection: "contacts", definition: { options: { colour: "red" } } });
  assert.equal(kept.view.definition.options, undefined, "settings a kind does not have are not kept");
});

test("default views: every company gets the library's, a changed one is theirs, a deleted one stays deleted", async () => {
  const { orgId, request, base } = await company();
  const { crmViewStore } = await import("../crm/views.js");
  const { defaultViews, syncDefaultViews, forgetSyncedViews } = await import("../crm/defaults.js");
  const views = async () => (await request("GET", `${base}/views`)).views as any[];
  const keys = async () => (await views()).map(view => view.preset_key).filter(Boolean).sort();
  const shipped = defaultViews().map(view => view.key).filter(key => key !== "assistant");
  // Photos, Activity and Team are shown where the company has the Photos app, the schedule's where it has Scheduling; this one has neither.
  const ours = shipped.filter(key => !["photos", "activity", "team"].includes(key) && !key.startsWith("schedule"));
  assert.ok(ours.length <= 8, "a short menu");
  assert.deepEqual((await keys()).filter(key => key !== "assistant"), ours.sort());
  assert.ok(!(await keys()).includes("rebook"), "an industry's own views come with its pack");

  // A copy nobody changed follows its entry; one somebody saved does not.
  const todos = (await views()).find(view => view.preset_key === "todos"), projects = (await views()).find(view => view.preset_key === "projects");
  await request("PUT", `${base}/views/${projects.id}`, { name: "Our jobs", collection: projects.collection, visibility: "everyone", definition: projects.definition });
  await crmViewStore().prepare("UPDATE crm_views SET name='An older name',library_sha='older' WHERE organization_id=? AND id=?").run(orgId, todos.id);
  forgetSyncedViews();
  assert.deepEqual(await syncDefaultViews(orgId), { added: 0, updated: 1, removed: 0 });
  assert.deepEqual((await views()).filter(view => ["todos", "projects"].includes(view.preset_key)).map(view => view.name).sort(), ["Our jobs", "To-dos"]);
  assert.deepEqual(await syncDefaultViews(orgId), { added: 0, updated: 0, removed: 0 }, "nothing to do twice");

  // The Dashboard comes to a company whose old one went, and is not a second one where theirs stayed.
  const row = (sql: string, ...values: string[]) => crmViewStore().prepare(sql).run(...values);
  const again = async () => { await row("DELETE FROM crm_views WHERE organization_id=? AND preset_key='company_dashboard'", orgId); forgetSyncedViews(); await syncDefaultViews(orgId); return (await keys()).includes("company_dashboard"); };
  assert.ok(await again());
  await row("INSERT INTO crm_views(organization_id,id,collection,name,definition_json,owner_user_id,visibility,role_ids_json,default_role_ids_json,preset_key,library_sha,position,created_at,updated_at) VALUES(?,'view_dashboard','opportunities','Our dashboard','{}','','everyone','[]','[]','dashboard','own',0,'2026-01-01','2026-01-01')", orgId);
  assert.equal(await again(), false);
  await row("UPDATE crm_views SET deleted_at='2026-12-31' WHERE organization_id=? AND id='view_dashboard'", orgId);
  assert.ok(await again());

  await request("DELETE", `${base}/views/${todos.id}`);
  forgetSyncedViews();
  await syncDefaultViews(orgId);
  assert.ok(!(await keys()).includes("todos"), "a deleted one is not brought back");
  assert.deepEqual((await syncDefaultViews(orgId, { pack: "appointments" })).added, 1);
  assert.ok((await keys()).includes("rebook"));
});

test("default views from before the library go away untouched, and stay when someone made them theirs", async () => {
  const { orgId, request, base } = await company();
  const { crmViewStore, viewDefinitionSchema } = await import("../crm/views.js");
  const { syncDefaultViews, forgetSyncedViews, viewFingerprint } = await import("../crm/defaults.js");
  const { RETIRED_VIEWS } = await import("../crm/retired-views.js");
  await request("GET", `${base}/views`);
  const [key, retired] = Object.entries(RETIRED_VIEWS).find(([id]) => id === "new_leads")!;
  const old = { layout: "list", layouts: ["list"], filter: { match: "all", rules: [{ field: "new_lead", operator: "equals", value: "true" }] } };
  const add = (id: string, name: string, definition: unknown) => crmViewStore().prepare("INSERT INTO crm_views(organization_id,id,collection,name,definition_json,visibility,preset_key,library_sha,position,created_at,updated_at) VALUES(?,?,?,?,?,'everyone',?,'',50,'2026-12-01','2026-12-01')")
    .run(orgId, id, "opportunities", name, JSON.stringify(viewDefinitionSchema.parse(definition)), key);
  retired.as.push(viewFingerprint(old, key));
  try {
    await add("view_new_leads", retired.names[0] || "New leads", old);
    await add("view_new_leads_2", "Hot ones", old);
    await add("view_new_leads_3", retired.names[0] || "New leads", { ...old, sort: [{ key: "contact_name", dir: "asc" }], columns: ["contact_name"] });
    forgetSyncedViews();
    assert.equal((await syncDefaultViews(orgId)).removed, 1);
    const left = (await request("GET", `${base}/views`)).views.filter((view: any) => view.preset_key === key).map((view: any) => view.id).sort();
    assert.deepEqual(left, ["view_new_leads_2", "view_new_leads_3"], "renamed or rearranged: theirs");
  } finally { retired.as.pop(); }
});

test("a kind with its own query pages by cursor, with one-tap filters and settings of its own", async () => {
  const { z } = await import("zod");
  const { viewDefinitionSchema, runKindPage } = await import("../crm/views.js");
  const { viewKind } = await import("../crm/kinds/index.js");
  // Stands in for photos or the activity stream: thousands of rows that are never read whole.
  const seen: any[] = [], kind = viewKind("outreach")!, before = { ...kind };
  Object.assign(kind, {
    rowless: false, options: z.object({ people: z.boolean().default(true) }).strict(),
    fields: async () => ({ fields: [{ key: "name", label: "Name", type: "text" }], labels: {} }),
    page: async (from: any, input: any) => { seen.push({ filter: input.filter, cursor: input.cursor, range: from.range, options: input.definition.options }); const start = Number(input.cursor || 0); return { total: null, rows: Array.from({ length: 2 }, (_, i) => ({ id: `row_${start + i}`, name: `Row ${start + i}` })), next: start < 4 ? String(start + 2) : "" }; }
  });
  try {
    const definition = viewDefinitionSchema.parse({ segments: [{ id: "a", name: "A", filter: { match: "all", rules: [{ field: "name", operator: "equals", value: "x" }] } }], segment: "a", options: { people: false } });
    const range = { from: "2026-12-01", to: "2026-12-31" };
    const first = await runKindPage({ ctx: null, orgId: "org_x", range }, "outreach", { definition, limit: 2 }) as any;
    const second = await runKindPage({ ctx: null, orgId: "org_x", range }, "outreach", { definition, limit: 2, cursor: first.next }) as any;
    assert.deepEqual([first.rows, second.rows].flat().map((row: any) => row.id), ["row_0", "row_1", "row_2", "row_3"]);
    assert.equal(first.total, null, "how many there are is not always known");
    assert.equal(seen[1].cursor, "2");
    assert.deepEqual([seen[0].range, seen[0].options], [range, { people: false }]);
    assert.match(JSON.stringify(seen[0].filter), /"value":"x"/, "the tapped filter reaches the kind's query");
  } finally { for (const key of Object.keys(kind)) delete (kind as any)[key]; Object.assign(kind, before); }
});
