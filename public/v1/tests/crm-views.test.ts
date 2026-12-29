import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The CRM app's server (docs/architecture/crm.md): collections built from the records,
// saved views with sharing and pins, the query, results, sources with spend, and the
// funnel read from history.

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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-views-test-"));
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
    name: "Owner User", company: "CRM Views Test Co", organization_id: `org_crm_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

test("CRM collections, saved views, the query, results, sources and the funnel", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const base = `/v1/crm/organizations/${orgId}`;
  const { receiveLead } = await import("../leads/receive.js");
  const { drainWorkEvents } = await import("../work/engine.js");

  // A source catalog: a paid search source with a campaign that matches the form's UTM source.
  await client.request("PUT", `${base}/sources`, { sources: [
    { id: "paid", label: "Paid", channel: "paid" },
    { id: "google", label: "Google", parent_id: "paid", channel: "paid", rules: { match: "all", rules: [{ field: "lead_source.utm_source", operator: "equals", value: "google" }] } },
    { id: "calls", label: "Phone calls", channel: "phone", rules: { match: "all", rules: [{ field: "lead_source.kind", operator: "equals", value: "missed_call" }] } }
  ] });
  await receiveLead(orgId, { project_id: "crm_lead_a", source: { kind: "web_form", utm_source: "google" }, address: "1 Elm St", contacts: [{ name: "Ada Park", phone: "555-070-1000", email: "ada@example.test" }] });
  await receiveLead(orgId, { project_id: "crm_lead_b", source: { kind: "missed_call" }, contacts: [{ phone: "555-070-2000" }] });
  await receiveLead(orgId, { project_id: "crm_lead_c", source: { kind: "web_form" }, address: "3 Oak St", contacts: [{ name: "Cy Ray", email: "cy@example.test" }] });
  await drainWorkEvents();

  const meta = await client.request("GET", `${base}/meta`);
  assert.deepEqual(meta.collections.map((c: any) => c.id), ["opportunities", "contacts", "follow_ups", "appointments", "projects", "outreach"]);
  assert.ok(meta.outcomes.some((o: any) => o.action === "lost"));

  // Opportunities: every lead with its stamped source, state and contact.
  const all = await client.request("POST", `${base}/query`, { collection: "opportunities", definition: { sort: [{ key: "created_at", dir: "asc" }] } });
  const rows = Object.fromEntries(all.rows.map((r: any) => [r.id, r]));
  assert.deepEqual([rows.crm_lead_a.source_id, rows.crm_lead_b.source_id, rows.crm_lead_c.source_id], ["google", "calls", ""]);
  assert.deepEqual([rows.crm_lead_a.state, rows.crm_lead_b.state, rows.crm_lead_b.new_lead], ["open", "new_lead", true], "routing leaves missed calls unscoped");
  assert.equal(rows.crm_lead_a.contact_name, "Ada Park");
  // Days in stage (GP-521): a scoped lead counts from when its plan reached the stage, an unscoped one from arrival.
  assert.ok(rows.crm_lead_a.stage_id && rows.crm_lead_a.stage_entered_at, "a lead in a stage knows when it got there");
  assert.equal(rows.crm_lead_b.stage_entered_at, rows.crm_lead_b.created_at);
  assert.deepEqual([rows.crm_lead_a.days_in_stage, rows.crm_lead_b.days_in_stage], [0, 0]);
  assert.ok(all.fields.some((f: any) => f.key === "days_in_stage"), "days in stage is a field");
  assert.ok(all.fields.some((f: any) => f.key === "milestone.lead"), "funnel milestones are fields");
  assert.ok(rows.crm_lead_a["milestone.lead"], "lead received is the lead milestone");

  // Filters in the one condition contract, grouping with counts, search.
  const newLeads = await client.request("POST", `${base}/query`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "new_lead", operator: "equals", value: "true" }] } } });
  assert.deepEqual(newLeads.rows.map((r: any) => r.id), ["crm_lead_b"]);
  const grouped = await client.request("POST", `${base}/query`, { collection: "opportunities", definition: { group_by: "state" } });
  assert.deepEqual(Object.fromEntries(grouped.groups.filter((g: any) => g.count).map((g: any) => [g.value, g.count])), { new_lead: 1, open: 2 });
  assert.deepEqual((await client.request("POST", `${base}/query`, { collection: "opportunities", search: "oak" })).rows.map((r: any) => r.id), ["crm_lead_c"]);
  const invalid = await client.raw("POST", `${base}/query`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "state", operator: "no_such_operator", value: "x" }] } } });
  assert.equal(invalid.statusCode, 400);

  // Contacts with what their projects say.
  const contacts = await client.request("POST", `${base}/query`, { collection: "contacts", definition: { filter: { match: "all", rules: [{ field: "lead", operator: "equals", value: "true" }] } } });
  assert.equal(contacts.total, 3);
  assert.ok(contacts.rows.every((c: any) => c.state === "lead" || c.state === "new_lead"));

  // Saved views: private by default, pinned for the owner, $me resolved per viewer.
  const created = await client.request("POST", `${base}/views`, { name: "My follow-ups", collection: "follow_ups", definition: { filter: { match: "all", rules: [{ field: "assigned_user_ids", operator: "contains", value: "$me" }] }, sort: [{ key: "due_at", dir: "asc" }] } });
  assert.deepEqual([created.view.visibility, created.view.owner_user_id], ["private", userId]);
  let views = (await client.request("GET", `${base}/views`)).views;
  // A board per sales pipeline joins these when there are several (list-actions.test.ts covers them).
  assert.deepEqual(views.filter((v: any) => v.pinned && !v.id.startsWith("view_pipeline_")).map((v: any) => v.name).sort(), ["Lead pipeline", "My Contacts", "My Projects", "My follow-ups", "New leads", "Pipeline", "To-dos due", "Upcoming appointments"], "the base views install themselves; pinned ones show for everyone");
  assert.ok(views.some((v: any) => v.name === "All contacts" && !v.pinned), "a base view that is not pinned is under More views");
  // GP-720: the one-layout project and contact views (GP-700) are no longer installed; My Projects and My Contacts do it all.
  const retiredKeys = ["projects_map", "project_stages", "project_tiles", "contact_list", "contact_tiles"];
  assert.deepEqual(views.filter((v: any) => retiredKeys.includes(v.preset_key)), [], "a new organization does not get the retired base views");
  // An organization that had them keeps them (installed here as they were), and they keep getting their updates.
  const { crmViewStore, renamePresetViews, installPresetViews } = await import("../crm/views.js");
  const { RENAMED_BASE_VIEWS, RETIRED_BASE_VIEWS, BASE_VIEWS } = await import("../crm/presets.js");
  assert.deepEqual(RETIRED_BASE_VIEWS.map(view => view.key), retiredKeys);
  assert.ok(BASE_VIEWS.every(view => !retiredKeys.includes(view.key)));
  assert.equal(await installPresetViews(orgId, RETIRED_BASE_VIEWS), 5);
  views = (await client.request("GET", `${base}/views`)).views;
  assert.deepEqual(Object.fromEntries(views.filter((v: any) => retiredKeys.includes(v.preset_key)).map((v: any) => [v.preset_key, `${v.collection}:${v.definition.layout}`])),
    { projects_map: "projects:map", project_stages: "projects:board", project_tiles: "projects:tiles", contact_list: "contacts:list", contact_tiles: "contacts:tiles" });
  // GP-715: each of those offers its one layout (no switch); My Projects and My Contacts offer several, the first primary.
  const offered = (key: string) => { const v = views.find((x: any) => x.preset_key === key); return `${v.definition.icon}:${v.definition.layout}:${v.definition.layouts.join(",")}`; };
  assert.deepEqual(["projects_map", "project_stages", "project_tiles", "contact_list", "contact_tiles", "my_projects", "my_contacts"].map(offered),
    ["fa-map-location-dot:map:map", "fa-table-columns:board:board", "fa-grip:tiles:tiles", "fa-address-book:list:list", "fa-id-card:tiles:tiles", "fa-briefcase:map:map,board,tiles,list", "fa-address-book:tiles:tiles,list"]);
  const { viewDefinitionSchema, offeredLayouts, settleLayout, replacePresetDefaults } = await import("../crm/views.js");
  // GP-734: My Contacts opens on tiles. A copy installed on the list follows once; one somebody saved is their choice.
  const { REPLACED_BASE_DEFAULTS } = await import("../crm/presets.js");
  const myContacts = async () => { const v = (await client.request("GET", `${base}/views`)).views.find((x: any) => x.preset_key === "my_contacts"); return `${v.definition.layout}:${v.definition.layouts.join(",")}:${v.definition.sort[0]?.key}:${v.revision}`; };
  const storeContacts = (revision: number) => crmViewStore().prepare("UPDATE crm_views SET definition_json=?,revision=? WHERE organization_id=? AND preset_key='my_contacts'")
    .run('{"layout":"list","layouts":["list","tiles"],"sort":[{"key":"name","dir":"asc"}]}', revision, orgId);
  await storeContacts(1);
  assert.equal(await replacePresetDefaults(orgId, REPLACED_BASE_DEFAULTS), 1);
  assert.equal(await myContacts(), "tiles:tiles,list:name:2");
  assert.equal(await replacePresetDefaults(orgId, REPLACED_BASE_DEFAULTS), 0, "replaced once");
  await storeContacts(3);
  assert.equal(await replacePresetDefaults(orgId, REPLACED_BASE_DEFAULTS), 0, "someone who put the list first keeps it");
  assert.equal(await myContacts(), "list:list,tiles:name:3");
  assert.equal(settleLayout(viewDefinitionSchema.parse({ layout: "list", layouts: ["board", "map", "board"] })).layout, "board", "a view is drawn in a layout it offers");
  assert.deepEqual(viewDefinitionSchema.parse({ layout: "list", layouts: ["board", "map", "board"] }).layouts, ["board", "map"]);
  assert.deepEqual(viewDefinitionSchema.parse({ layout: "tiles" }).layouts, [], "a stored definition that lists no layouts says so");
  assert.throws(() => viewDefinitionSchema.parse({ layouts: ["gallery"] }));
  // GP-735: a view that does not list its layouts offers the one it opens on and its collection's usual ones, never every one.
  assert.deepEqual(offeredLayouts("contacts", viewDefinitionSchema.parse({})), ["list", "tiles"]);
  assert.deepEqual(offeredLayouts("opportunities", viewDefinitionSchema.parse({ layout: "overview" })), ["overview", "list", "board"]);
  assert.deepEqual(offeredLayouts("outreach", viewDefinitionSchema.parse({ layout: "overview" })), ["overview"]);
  assert.deepEqual(offeredLayouts("assistant", viewDefinitionSchema.parse({ layout: "assistant" })), ["assistant"]);
  const { DASHBOARD_VIEW, PARTNER_VIEW, PACK_VIEWS } = await import("../crm/presets.js");
  const { VIEW_SUGGESTIONS } = await import("../crm/suggestions.js");
  const { COLLECTION_LAYOUTS } = await import("../crm/views.js");
  const packed = Object.values(PACK_VIEWS).flat();
  assert.ok(packed.includes(DASHBOARD_VIEW));
  for (const preset of [...BASE_VIEWS, ...RETIRED_BASE_VIEWS, ...packed, PARTNER_VIEW, ...VIEW_SUGGESTIONS]) {
    const name = "key" in preset ? preset.key : preset.id, { layout, layouts } = preset.definition, drawable = COLLECTION_LAYOUTS[preset.collection];
    assert.ok(layouts?.length && (layouts.length < drawable.length || drawable.length === 1) && layouts.every(id => drawable.includes(id)), `${name} lists the layouts that suit it`);
    assert.equal(layout, layouts![0], `${name} opens on the first layout it offers`);
  }
  assert.deepEqual(["new_leads", "pipeline", "lead_pipeline", "follow_ups_due", "upcoming_appointments", "all_contacts"].map(key => { const d = views.find((v: any) => v.preset_key === key).definition; return `${d.layout}:${d.layouts.join(",")}`; }),
    ["list:list", "pipeline:pipeline", "pipeline:pipeline", "list:list", "calendar:calendar,list", "list:list,tiles"]);
  assert.deepEqual(offeredLayouts("contacts", viewDefinitionSchema.parse({ layouts: ["map", "tiles"] })), ["tiles"], "a layout the collection cannot be drawn in is not offered");
  // GP-717: the pipeline widget over the whole view, for every open lead and new lead.
  const leadPipeline = views.find((v: any) => v.preset_key === "lead_pipeline");
  assert.deepEqual([leadPipeline.collection, leadPipeline.definition.layout, leadPipeline.definition.group_by, leadPipeline.pinned], ["opportunities", "pipeline", "stage_id", true]);
  assert.deepEqual(viewDefinitionSchema.parse({ layout: "pipeline", pipeline: { style: "flowchart", options: { open: "below" } } }).pipeline, { style: "flowchart", options: { open: "below" } }, "the pipeline layout keeps its own style and options");
  // A base view's default name that changed: views installed under the old name follow it, a renamed one is kept.
  await crmViewStore().prepare("UPDATE crm_views SET name='Projects map' WHERE organization_id=? AND preset_key='projects_map'").run(orgId);
  assert.equal(await renamePresetViews(orgId, RENAMED_BASE_VIEWS), 1);
  await crmViewStore().prepare("UPDATE crm_views SET name='Our jobs' WHERE organization_id=? AND preset_key='projects_map'").run(orgId);
  assert.equal(await renamePresetViews(orgId, RENAMED_BASE_VIEWS), 0, "a view someone renamed keeps their name");
  await crmViewStore().prepare("UPDATE crm_views SET name='Project map' WHERE organization_id=? AND preset_key='projects_map'").run(orgId);
  const { projectPoint } = await import("../crm/records.js");
  assert.deepEqual([projectPoint({ lat: 39.1, lng: -84.5 }), projectPoint({ latitude: "39.1", longitude: "-84.5" }), projectPoint({ lat: "", lng: "", pins: [{ lat: 0, lng: 0 }, { lat: 40, lng: -80 }] }), projectPoint({ address: "1 Elm St" })],
    [{ lat: 39.1, lng: -84.5 }, { lat: 39.1, lng: -84.5 }, { lat: 40, lng: -80 }, null], "a project is placed by its own point or its first pin");
  const mapped = await client.request("POST", `${base}/query`, { collection: "projects", definition: { layout: "map", group_by: "stage_id" } });
  assert.ok(mapped.rows.every((r: any) => "lat" in r && "lng" in r), "project rows carry where they are");
  assert.ok(mapped.rows.every((r: any) => "cover_media_id" in r), "project rows carry their cover photo for tiles");
  // A setting added to a base view later reaches views installed before it, and never replaces one a person set.
  const { addToPresetViews } = await import("../crm/views.js");
  const { ADDED_TO_BASE_VIEWS } = await import("../crm/presets.js");
  assert.deepEqual(views.find((v: any) => v.preset_key === "project_tiles").definition.tiles, { image: "cover", pills: ["stage_id", "phase"], text: "" });
  await crmViewStore().prepare("UPDATE crm_views SET definition_json='{\"layout\":\"tiles\"}' WHERE organization_id=? AND preset_key='project_tiles'").run(orgId);
  assert.equal(await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS), 2, "its tiles and its one layout");
  assert.equal(await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS), 0, "added once");
  // GP-715: Project stages saved before it had layouts becomes the board only, unless someone left it on another layout.
  await crmViewStore().prepare("UPDATE crm_views SET definition_json='{\"layout\":\"list\",\"group_by\":\"stage_id\"}' WHERE organization_id=? AND preset_key='project_stages'").run(orgId);
  assert.equal(await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS), 0, "a view left on another layout keeps it");
  assert.deepEqual((await client.request("GET", `${base}/views`)).views.find((v: any) => v.preset_key === "project_stages").definition.layouts, ["list", "board", "map"], "with its collection's usual ones");
  await crmViewStore().prepare("UPDATE crm_views SET definition_json='{\"layout\":\"board\",\"group_by\":\"stage_id\"}' WHERE organization_id=? AND preset_key='project_stages'").run(orgId);
  assert.equal(await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS), 1);
  assert.deepEqual((await client.request("GET", `${base}/views`)).views.find((v: any) => v.preset_key === "project_stages").definition.layouts, ["board"]);
  // GP-735: Pipeline was a board with every layout. A copy nobody saved becomes the pipeline alone; so does one saved on
  // the pipeline; one somebody saved as a board stays a board, with the usual layouts.
  const pipelineView = async () => { const d = (await client.request("GET", `${base}/views`)).views.find((v: any) => v.preset_key === "pipeline").definition; return `${d.layout}:${d.layouts.join(",")}`; };
  for (const [layout, revision, now] of [["board", 1, "pipeline:pipeline"], ["pipeline", 2, "pipeline:pipeline"], ["board", 2, "board:board,list"]] as const) {
    await crmViewStore().prepare("UPDATE crm_views SET definition_json=?,revision=? WHERE organization_id=? AND preset_key='pipeline'").run(JSON.stringify({ layout, layouts: [], group_by: "stage_id" }), revision, orgId);
    await replacePresetDefaults(orgId, REPLACED_BASE_DEFAULTS); await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS);
    assert.equal(await pipelineView(), now, `${layout} at revision ${revision}`);
  }
  // GP-730: the roofing Dashboard is its overview only, with no layout switch, in new and existing organizations.
  const dashboardLayouts = async () => (await client.request("GET", `${base}/views`)).views.find((v: any) => v.preset_key === "dashboard")?.definition.layouts;
  assert.equal(await dashboardLayouts(), undefined, "an organization without the Dashboard is not given one");
  await installPresetViews(orgId, [DASHBOARD_VIEW]);
  assert.deepEqual(await dashboardLayouts(), ["overview"]);
  for (const stored of ['{"layout":"overview","assistant_open":true}', '{"layout":"overview","layouts":[],"assistant_open":true}']) {
    await crmViewStore().prepare("UPDATE crm_views SET definition_json=?,revision=1 WHERE organization_id=? AND preset_key='dashboard'").run(stored, orgId);
    assert.equal(await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS), 1, `installed as ${stored} and never saved`);
    assert.deepEqual(await dashboardLayouts(), ["overview"]);
  }
  await crmViewStore().prepare("UPDATE crm_views SET definition_json='{\"layout\":\"overview\",\"layouts\":[\"overview\",\"list\",\"board\",\"pipeline\",\"tiles\",\"map\"],\"assistant_open\":true}',revision=revision+1 WHERE organization_id=? AND preset_key='dashboard'").run(orgId);
  assert.equal(await addToPresetViews(orgId, ADDED_TO_BASE_VIEWS), 0, "someone who turned every layout back on keeps them");
  await crmViewStore().prepare("DELETE FROM crm_views WHERE organization_id=? AND preset_key='dashboard'").run(orgId);
  await client.request("PUT", `${base}/views/${created.view.id}/preference`, { pinned: false });
  views = (await client.request("GET", `${base}/views`)).views;
  assert.equal(views.find((v: any) => v.id === created.view.id).pinned, false);
  for (const view of views) await client.request("POST", `${base}/query`, { view_id: view.id });
  const shared = await client.request("POST", `${base}/views`, { name: "New leads", collection: "opportunities", visibility: "everyone", definition: { filter: { match: "all", rules: [{ field: "new_lead", operator: "equals", value: "true" }] } } });
  assert.equal(shared.view.visibility, "everyone", "an owner who manages company settings can share");

  // A result: "follow up again" on a lead creates a follow-up for the person who recorded it; it shows in their view.
  const followUp = meta.outcomes.find((o: any) => o.action === "reschedule");
  const recorded = await client.request("POST", `${base}/results`, { project_id: "crm_lead_c", disposition: "no_answer", outcome_id: followUp.id, note: "Left a message" });
  assert.equal(recorded.result.path, "follow_up_created");
  const mine = await client.request("POST", `${base}/query`, { view_id: created.view.id });
  assert.deepEqual(mine.rows.map((r: any) => r.project_id), ["crm_lead_c"]);
  assert.equal((await client.request("GET", `${base}/projects/crm_lead_c/results`)).results[0].note, "Left a message");
  const touched = (await client.request("POST", `${base}/query`, { collection: "opportunities", search: "oak" })).rows[0];
  assert.ok(touched.last_touch_at && touched.next_follow_up_at, "last touch and next follow-up come from results and to-dos");

  // A "lost" result loses the lead with the outcome as the reason.
  const lost = meta.outcomes.find((o: any) => o.action === "lost");
  await client.request("POST", `${base}/results`, { project_id: "crm_lead_b", disposition: "answered", outcome_id: lost.id });
  const afterLost = (await client.request("POST", `${base}/query`, { collection: "opportunities", definition: { filter: { match: "all", rules: [{ field: "state", operator: "equals", value: "lost" }] } } })).rows;
  assert.deepEqual(afterLost.map((r: any) => r.id), ["crm_lead_b"]);

  // Spend and the funnel report: a cohort by lead date, grouped by source, with cost per lead.
  const today = new Date().toISOString().slice(0, 10);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "platform.expanded_access": true, "crm.source_spend": true });
  await client.request("PUT", `${base}/spend/new`, { source_id: "google", period_start: today, period_end: today, amount_cents: 30000 });
  const report = await client.request("GET", `${base}/funnel/report?from=${today}&to=${today}&group=source`);
  const google = report.groups.find((g: any) => g.key === "google");
  assert.deepEqual([google.milestones[0].count, google.spend_cents, google.milestones[0].cost_cents], [1, 30000, 30000]);
  assert.equal(report.totals.milestones[0].count, 3);
  assert.deepEqual(google.milestones[0].project_ids, ["crm_lead_a"], "a report cell names its leads");
});

test("industry presets, tracking tags and the cancellation window", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/crm/organizations/${orgId}`;
  const { receiveLead } = await import("../leads/receive.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  const { listNodeRecords, listPlanRecords, updateNodeRecord } = await import("../work/storage.js");
  const { transitionWorkNode } = await import("../work/service.js");
  const { readDocument } = await import("../platform/storage.js");

  // A roofing company of 30: sources, a funnel, cancellation rules, the insurance scope and features for its size.
  const presets = await client.request("GET", `${base}/presets?employees=30`);
  assert.ok(presets.packs.some((p: any) => p.id === "roofing"));
  assert.equal(presets.tier.tier, "mid");
  const roofing = (await client.request("POST", `${base}/presets/apply`, { industry: "roofing", employees: 30, capabilities: true })).applied;
  assert.ok(roofing.sources > 5 && roofing.funnel && roofing.rescission);
  assert.deepEqual(roofing.scopes, ["insurance_roof_sale"]);
  assert.equal(roofing.capabilities["crm.source_spend"], true);
  const again = (await client.request("POST", `${base}/presets/apply`, { industry: "roofing", employees: 30 })).applied;
  assert.deepEqual([again.views, again.sources, again.funnel, again.rescission, again.scopes], [0, 0, false, false, []], "applying again adds nothing");
  // A second pack only adds what is missing: its scope and views, not another catalog or funnel.
  const inHome = (await client.request("POST", `${base}/presets/apply`, { industry: "in_home" })).applied;
  assert.deepEqual([inHome.sources, inHome.funnel, inHome.scopes], [0, false, ["in_home_sale"]]);
  const views = (await client.request("GET", `${base}/views`)).views;
  assert.ok(views.some((v: any) => v.name === "Open claims") && views.some((v: any) => v.name === "In the cancellation window"));
  // GP-716: the roofing Dashboard is everyone's first pinned view (the CRM opens on it): an overview of open leads with
  // the pipeline board, the week's schedule and the summary numbers.
  const first = views.find((v: any) => v.pinned);
  assert.deepEqual([first.preset_key, first.name, first.definition.layout], ["dashboard", "Dashboard", "overview"]);
  assert.deepEqual(first.definition.overview.widgets.map((w: any) => w.kind), ["pipeline", "schedule", "summary"]);
  // GP-732: the Dashboard opens the assistant; one installed before the setting gets it, and one turned off stays off.
  assert.equal(first.definition.assistant_open, true);
  assert.deepEqual(views.filter((v: any) => v.definition.assistant_open !== undefined).map((v: any) => v.preset_key), ["dashboard"], "no other view says anything about the assistant");
  const { addToPresetViews, crmViewStore, viewDefinitionSchema } = await import("../crm/views.js");
  const opensAssistant = { key: "dashboard", definition: { assistant_open: true } };
  assert.deepEqual((await import("../crm/presets.js")).ADDED_TO_BASE_VIEWS.filter(addition => "assistant_open" in addition.definition), [opensAssistant]);
  const store = (definition: any) => crmViewStore().prepare("UPDATE crm_views SET definition_json=? WHERE preset_key='dashboard' AND id=?").run(JSON.stringify(definition), first.id);
  const { assistant_open: _setting, ...before } = first.definition;
  await store(viewDefinitionSchema.parse(before));
  assert.equal(await addToPresetViews(orgId, [opensAssistant]), 1, "a Dashboard from before the setting");
  await store({ ...before, assistant_open: false });
  assert.equal(await addToPresetViews(orgId, [opensAssistant]), 0, "someone turned it off");
  await store(first.definition);
  for (const view of views) await client.request("POST", `${base}/query`, { view_id: view.id });
  const fields = (await client.request("POST", `${base}/query`, { collection: "opportunities" })).fields;
  assert.ok(fields.some((f: any) => f.key === "cf.claim.status" && f.options?.some((o: any) => o.value === "approved")), "scope fields are filterable before any project has them");
  assert.ok((await client.request("GET", `${base}/funnel`)).funnel.milestones.some((m: any) => m.id === "net"));

  // A form lead from an ad: the page's tracking tags are kept and pick the most specific source.
  await receiveLead(orgId, { project_id: "crm_ad_lead", source: { kind: "web_form", page_url: "https://roof.example.test/quote?utm_source=google&utm_campaign=spring&gclid=abc123" }, address: "9 Pine St", contacts: [{ name: "Ida Moss", phone: "555-070-3000" }] });
  const tagged = (await readDocument(orgId, "projects", "crm_ad_lead")).data as any;
  assert.deepEqual([tagged.lead_source.utm_source, tagged.lead_source.utm_campaign, tagged.lead_source.gclid, tagged.lead_source.source_id], ["google", "spring", "abc123", "google_ads"]);

  // Selling through the in-home scope: the sale is won at signing and waits out the window before production.
  async function sellToWindow(projectId: string) {
    // A missed call is left unscoped by routing, so this scope is the only one on the lead.
    await receiveLead(orgId, { project_id: projectId, source: { kind: "missed_call" }, address: `${projectId} Rd`, contacts: [{ name: `Buyer ${projectId}`, phone: "555-070-4000" }] });
    await client.request("POST", `/v1/scopes/organizations/${orgId}/projects/${projectId}/scopes`, { template_id: "in_home_sale" });
    await drainWorkEvents();
    for (let round = 0; round < 30; round++) {
      const nodes = await listNodeRecords(orgId, { project_id: projectId });
      const window = nodes.find((n: any) => n.template_node_id === "rescission_window");
      if (window && !["pending", "blocked"].includes(String(window.status))) { await drainWorkEvents(); return window; }
      const next = nodes.filter((n: any) => String(n.terminology_key).endsWith("task") && n.template_node_id !== "rescission_window" && ["ready", "active"].includes(String(n.status)));
      assert.ok(next.length, `the scope moves on (round ${round})`);
      for (const node of next) await transitionWorkNode(orgId, String(node.id), "completed", { reason: "test" });
      await drainWorkEvents();
    }
    throw new Error("The cancellation window never opened.");
  }
  const sold = await sellToWindow("crm_sale_cancelled");
  const windowNode = (await listNodeRecords(orgId, { project_id: "crm_sale_cancelled" })).find((n: any) => n.id === sold.id) as any;
  assert.ok(windowNode.due_at && windowNode.metadata.rescission.rule_id === "federal_cooling_off", "the end of the window comes from the federal rule");
  const plan = (await listPlanRecords(orgId, { project_id: "crm_sale_cancelled", sales: true }))[0] as any;
  assert.equal(plan.outcome, "won");
  let row = (await client.request("POST", `${base}/query`, { collection: "opportunities", search: "crm_sale_cancelled" })).rows.find((r: any) => r.id === "crm_sale_cancelled");
  assert.equal(row.rescission_until, windowNode.due_at);
  await client.request("POST", `${base}/projects/crm_sale_cancelled/cancel-sale`, { reason: "Changed their mind" });
  await drainWorkEvents();
  assert.equal((await listPlanRecords(orgId, { project_id: "crm_sale_cancelled", sales: true }))[0]!.outcome, "lost");
  assert.equal((await listNodeRecords(orgId, { project_id: "crm_sale_cancelled" })).find((n: any) => n.id === sold.id)!.status, "canceled");
  const closed = await client.raw("POST", `${base}/projects/crm_sale_cancelled/cancel-sale`, {});
  assert.equal(closed.statusCode, 409, "a sale without an open window cannot be cancelled this way");

  // The window ends on its own: the step completes and the net sale milestone is reached.
  const stands = await sellToWindow("crm_sale_stands");
  await updateNodeRecord(orgId, String(stands.id), { due_at: new Date(Date.now() - 60_000).toISOString() });
  const { runWorkSchedulerTick } = await import("../work/scheduler.js");
  await runWorkSchedulerTick();
  await drainWorkEvents();
  assert.equal((await listNodeRecords(orgId, { project_id: "crm_sale_stands" })).find((n: any) => n.id === stands.id)!.status, "completed");
  row = (await client.request("POST", `${base}/query`, { collection: "opportunities", search: "crm_sale_stands" })).rows.find((r: any) => r.id === "crm_sale_stands");
  assert.ok(row["milestone.net"], "the net sale milestone is the window ending");
});
