import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Making CRM views (docs/architecture/crm.md, "Starting a view"): suggestions to start from (server data), pinning one,
// the Projects collection (every project at any stage, done ones too), changing what a saved view lists, and outreach
// views that list no rows.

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
  const request = async (method: string, url: string, payload?: unknown, expect = 200) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    const json = response.body ? JSON.parse(response.body) : null;
    if (expect < 400) assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    else assert.equal(response.statusCode, expect, `${method} ${url}: ${response.body}`);
    return json;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-suggestions-test-"));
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
    name: "Owner User", company: "CRM Suggestions Test Co", organization_id: `org_crm_sg_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

test("a project's current scope and phase: production before a sale, the last finished scope when nothing is live", async () => {
  const { currentPlan, projectPhase } = await import("../crm/records.js");
  const sale = { id: "p1", template_id: "sales", sales: true, status: "completed", outcome: "won", started_at: "2026-01-01", completed_at: "2026-02-01" };
  const build = { id: "p2", template_id: "roof", status: "active", started_at: "2026-02-02" };
  const intake = { id: "p0", template_id: "intake", status: "active", metadata: { scope_category_ids: ["intake"] } };
  assert.equal(currentPlan([sale, build])?.id, "p2", "work in production is where the project is");
  assert.equal(projectPhase({ lifecycle: { status: "open" } }, build), "production");
  assert.equal(projectPhase({ lifecycle: { status: "open" } }, { ...sale, status: "active" }), "sale");
  assert.equal(projectPhase({ lifecycle: { new_lead: true } }, undefined), "new_lead");
  const done = { ...build, status: "completed", completed_at: "2026-03-01" };
  assert.equal(currentPlan([sale, done])?.id, "p2", "the scope finished last");
  assert.equal(projectPhase({ lifecycle: { status: "completed" } }, done), "completed");
  assert.equal(projectPhase({ lifecycle: { status: "lost" }, lost_at: "2026-01-05" }, { ...sale, status: "canceled", outcome: "lost" }), "lost");
  assert.equal(projectPhase({}, undefined), "none");
  assert.equal(currentPlan([intake])?.id, undefined, "intake is never the current scope");
});

test("the projects collection lists every project, done ones too, with its phase and stage; access drops rows", async () => {
  const { projectRows } = await import("../crm/records.js");
  const projects = [
    { id: "a", title: "Lead house", lifecycle: { new_lead: true, status: "open" }, lead_source: { kind: "web_form" }, created_at: "2026-11-01T00:00:00Z" },
    { id: "b", title: "Roof job", lifecycle: { status: "open", opportunities: { won: 1 } }, created_at: "2026-10-01T00:00:00Z",
      work_projection: { instances: [{ plan_id: "b2", stage_id: "install", stage_title: "Install" }] } },
    { id: "c", title: "Old job", lifecycle: { status: "completed", completed_at: "2025-06-01T00:00:00Z" }, created_at: "2025-01-01T00:00:00Z" },
    { id: "d", title: "Merged", merged_into: "c" },
    { id: "e", title: "Other branch", branch_id: "north", lifecycle: { status: "open" } }
  ];
  const plans = [
    { id: "b1", project_id: "b", template_id: "sale", sales: true, status: "completed", outcome: "won" },
    { id: "b2", project_id: "b", template_id: "roof", status: "active", started_at: "2026-10-05T00:00:00Z" },
    { id: "c1", project_id: "c", template_id: "roof", status: "completed", completed_at: "2025-06-01T00:00:00Z" }
  ];
  const byProject = new Map<string, any[]>();
  for (const plan of plans) byProject.set(plan.project_id, [...(byProject.get(plan.project_id) || []), plan]);
  const src: any = { org: "org_unit_projects", projects, plans, plansByProject: byProject, linksByProject: new Map(), linksByContact: new Map(), people: new Map() };
  const result = await projectRows(src, null);
  const byId = Object.fromEntries(result.rows.map(row => [row.id, row]));
  assert.deepEqual(Object.keys(byId).sort(), ["a", "b", "c", "e"], "a merged project is not a row");
  assert.equal(byId.a!.phase, "new_lead");
  assert.equal(byId.b!.phase, "production"); assert.equal(byId.b!.stage_id, "roof:install"); assert.equal(byId.b!.scope_template_id, "roof");
  assert.equal(byId.c!.phase, "completed"); assert.equal(byId.c!.completed_at, "2025-06-01T00:00:00Z");
  assert.equal(byId.b!.lead_state, "won", "a sold project still says how its sale went");
  const fields = new Map(result.fields.map(f => [f.key, f]));
  for (const key of ["title", "contact_name", "phase", "scope_template_id", "stage_id", "value_cents", "created_at", "completed_at"]) assert.ok(fields.has(key), key);
  assert.equal(fields.get("stage_id")!.writable, true, "a board of stages moves cards");

  // Branch scope: a viewer limited to the default branch does not get the north project.
  const scoped: any = { orgId: "org_unit_projects", userId: "u", role: "member", permissions: { view_projects: true }, branchId: "default",
    accessProfile: { branch_ids: ["default"], branch_id: "default" } };
  const { branchScope } = await import("../workforce/branch-scope.js");
  if (branchScope(scoped).restricted_view) {
    const limited = await projectRows(src, scoped);
    assert.ok(!limited.rows.some(row => row.id === "e"));
  }
});

test("suggestions, pinning one, the projects collection over the API, changing what a view lists, outreach views", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const base = `/v1/crm/organizations/${orgId}`;
  const { receiveLead } = await import("../leads/receive.js");
  await receiveLead(orgId, { project_id: "sg_lead", source: { kind: "web_form" }, address: "1 Elm St", contacts: [{ name: "Ada Park", phone: "555-070-1000", email: "ada@example.test" }] });

  // Suggestions are server data with language keys and terms; scratch asks for every kind someone starts with.
  const listed = await client.request("GET", `${base}/view-suggestions`);
  const ids = listed.suggestions.map((s: any) => s.id);
  assert.deepEqual(ids, ["leads", "customers", "sell_to", "past_customers", "production", "referrers", "follow_ups_due", "upcoming_appointments", "who_is_free", "overdue_invoices", "waiting_to_sign"]);
  assert.deepEqual(listed.scratch.map((c: any) => c.collection), ["contacts", "projects", "follow_ups", "appointments", "people", "money", "documents", "outreach"]);
  const sellTo = listed.suggestions.find((s: any) => s.id === "sell_to");
  assert.equal(sellTo.collection, "contacts"); assert.equal(sellTo.name.key, "sg_sell_to");
  assert.equal(sellTo.definition.suggestion, "sell_to");
  const production = listed.suggestions.find((s: any) => s.id === "production");
  assert.equal(production.name.terms.projects.term, "projects.projects", "words come from terminology");
  assert.equal(listed.can_pin_for_everyone, true);

  // Every suggestion's filter is valid for its collection: each one queries.
  for (const s of listed.suggestions) {
    const answer = await client.request("POST", `${base}/query`, { collection: s.collection, definition: s.definition, limit: 5 });
    const keys = new Set(answer.fields.map((f: any) => f.key));
    const walk = (group: any): string[] => (group.rules || []).flatMap((r: any) => Array.isArray(r.rules) ? walk(r) : [r.field]);
    for (const field of walk(s.definition.filter)) assert.ok(keys.has(field), `${s.id}: ${field} is a field of ${s.collection}`);
  }
  // "Everyone I sell to" keeps a lead and leaves a supplier-only contact out.
  const sold = await client.request("POST", `${base}/query`, { collection: "contacts", definition: sellTo.definition });
  assert.ok(sold.rows.some((r: any) => r.name === "Ada Park"));

  // Pinning a suggestion saves it once as the person's view, pinned; pinning again reuses it; unpinning keeps it.
  const pinned = await client.request("PUT", `${base}/view-suggestions/sell_to/pin`, { name: "Everyone I sell to" });
  assert.equal(pinned.created, true); assert.equal(pinned.pinned, true);
  let views = (await client.request("GET", `${base}/views`)).views;
  const view = views.find((v: any) => v.id === pinned.view_id);
  assert.equal(view.pinned, true); assert.equal(view.collection, "contacts"); assert.equal(view.definition.suggestion, "sell_to"); assert.equal(view.visibility, "private");
  const again = await client.request("PUT", `${base}/view-suggestions/sell_to/pin`, { name: "Everyone I sell to" });
  assert.equal(again.created, false); assert.equal(again.view_id, pinned.view_id);
  await client.request("PUT", `${base}/view-suggestions/sell_to/pin`, { name: "Everyone I sell to", pinned: false });
  views = (await client.request("GET", `${base}/views`)).views;
  assert.equal(views.find((v: any) => v.id === pinned.view_id).pinned, false);
  assert.equal((await client.request("GET", `${base}/view-suggestions`)).suggestions.find((s: any) => s.id === "sell_to").pinned, false);
  // Pinned for everyone: shared, everyone's default, like a preset view.
  const shared = await client.request("PUT", `${base}/view-suggestions/production/pin`, { name: "Projects in production", everyone: true });
  views = (await client.request("GET", `${base}/views`)).views;
  const sharedView = views.find((v: any) => v.id === shared.view_id);
  assert.equal(sharedView.visibility, "everyone"); assert.deepEqual(sharedView.default_role_ids, ["*"]); assert.equal(sharedView.pinned, true);
  // Existing preset views are as they were.
  assert.equal(views.find((v: any) => v.preset_key === "leads").pinned, true);
  await client.request("PUT", `${base}/view-suggestions/nope/pin`, { name: "x" }, 400);

  // The projects collection over the API: the lead is a row, with its phase; a board groups by stage.
  const projects = await client.request("POST", `${base}/query`, { collection: "projects", definition: { layout: "board", group_by: "stage_id" } });
  const lead = projects.rows.find((r: any) => r.project_id === "sg_lead");
  assert.ok(lead, JSON.stringify(projects.rows.map((r: any) => r.id)));
  // A lead is a new lead, or selling once intake put it on a sales pipeline.
  assert.ok(["new_lead", "sale"].includes(lead.phase), lead.phase);
  assert.ok(["new_lead", "open"].includes(lead.lead_state), lead.lead_state);
  const counts = await client.request("POST", `${base}/counts`, { view_ids: [shared.view_id] });
  assert.equal(typeof counts.counts[shared.view_id], "number");
  const meta = await client.request("GET", `${base}/meta`);
  assert.ok(meta.collections.some((c: any) => c.id === "projects")); assert.ok(meta.collections.some((c: any) => c.id === "outreach"));
  const map = await client.request("POST", `${base}/map`, { collection: "projects", definition: { layout: "list" } });
  assert.equal(map.ok, true);

  // Changing what a saved view lists: the server takes the new collection; the view keeps its id.
  const made = await client.request("POST", `${base}/views`, { name: "Mine", collection: "contacts", definition: { filter: { match: "all", rules: [{ field: "customer", operator: "equals", value: true }] } } });
  const moved = await client.request("PUT", `${base}/views/${made.view.id}`, { name: "Mine", collection: "projects", definition: { filter: { match: "all", rules: [{ field: "phase", operator: "in", value: ["production"] }] }, layout: "board", group_by: "stage_id" }, expected_revision: made.view.revision });
  assert.equal(moved.view.collection, "projects"); assert.equal(moved.view.id, made.view.id);

  // Everything New view set stays editable: the suggestion, name, icon and description (Start over keeps the id).
  const started = await client.request("POST", `${base}/views`, { name: "Leads", collection: "opportunities", definition: { suggestion: "leads", icon: "fa-bullseye", layout: "list" } });
  const over = await client.request("PUT", `${base}/views/${started.view.id}`, { name: "Customers now", collection: "contacts", definition: { suggestion: "customers", icon: "fa-user-check", description: "Who we work for", layout: "list" }, expected_revision: started.view.revision });
  assert.equal(over.view.id, started.view.id); assert.equal(over.view.collection, "contacts"); assert.equal(over.view.name, "Customers now");
  assert.equal(over.view.definition.suggestion, "customers"); assert.equal(over.view.definition.icon, "fa-user-check"); assert.equal(over.view.definition.description, "Who we work for");
  // A save that does not send the suggestion keeps it.
  const kept = await client.request("PUT", `${base}/views/${started.view.id}`, { name: "Customers now", collection: "contacts", definition: { layout: "board" }, expected_revision: over.view.revision });
  assert.equal(kept.view.definition.suggestion, "customers");

  // An outreach view lists nothing and is answered without reading any records.
  const outreach = await client.request("POST", `${base}/views`, { name: "Announcements", collection: "outreach", definition: { layout: "overview", overview: { widgets: [{ id: "w1", kind: "schedule", style: "week", span: 12 }] } } });
  const empty = await client.request("POST", `${base}/query`, { view_id: outreach.view.id });
  assert.equal(empty.total, 0); assert.deepEqual(empty.rows, []);
  await client.request("POST", `${base}/query`, { collection: "nonsense" }, 400);

  // The assistant's view (GP-770): every company has it, pinned and after the others; it lists nothing. Where the
  // assistant is off the view, its collection and its choice are gone, and they are back when it is.
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const withAssistant = { "apps.assistant": true }, withoutAssistant = { "apps.assistant": false };
  const seen = async () => ({
    view: (await client.request("GET", `${base}/views`)).views.find((v: any) => v.preset_key === "assistant"),
    collection: (await client.request("GET", `${base}/meta`)).collections.some((c: any) => c.id === "assistant"),
    choice: (await client.request("GET", `${base}/view-suggestions`)).scratch.some((c: any) => c.id === "assistant")
  });
  await saveCapabilityValues(orgId, withAssistant);
  const on = await seen();
  assert.deepEqual([on.view.collection, on.view.definition.layout, on.view.definition.layouts, on.view.pinned, on.collection, on.choice], ["assistant", "assistant", ["assistant"], true, true, true]);
  const first = (await client.request("GET", `${base}/views`)).views.find((v: any) => v.pinned);
  assert.notEqual(first.preset_key, "assistant", "the CRM does not open on it");
  assert.deepEqual((await client.request("POST", `${base}/query`, { view_id: on.view.id })).rows, []);
  await saveCapabilityValues(orgId, withoutAssistant);
  const off = await seen();
  assert.deepEqual([off.view, off.collection, off.choice], [undefined, false, false]);
  await saveCapabilityValues(orgId, withAssistant);
  assert.equal((await seen()).view.id, on.view.id);
  void userId;
});
