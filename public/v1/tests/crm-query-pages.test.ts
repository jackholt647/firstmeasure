import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// What a CRM query sends (docs/architecture/crm.md, "What a query sends"; GP-772): the pages and trimmed rows a layout
// asks for are the same leads, order, counts and sums as the whole list, and Lost and Cancelled are groups of their own.

let app: any = null, storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-pages-test-"));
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
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

function sessionClient() {
  let cookie = "", csrf = "";
  return async (method: string, url: string, payload?: unknown) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) } });
    const set = [response.headers["set-cookie"] || []].flat() as string[];
    const named = (name: string) => set.find(value => value.startsWith(`${name}=`))?.split(";")[0] || "";
    if (named("fm_platform_session")) { cookie = `${named("fm_platform_session")}; ${named("fm_platform_session_csrf")}`; csrf = decodeURIComponent(named("fm_platform_session_csrf").split("=")[1] || ""); }
    assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
    return JSON.parse(response.body);
  };
}
async function organization(request: ReturnType<typeof sessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User", company: "CRM Pages Co", organization_id: `org_pages_${suffix}` });
  await enableExpandedPlatformFixture(data.organization.id);
  return data.organization.id as string;
}

test("pages of groups hold the whole list's rows, in its order, with its counts and sums", async () => {
  const { runPage, runQuery } = await import("../crm/views.js");
  const stages = ["a", "b", "c", "d"];
  const rows = Array.from({ length: 1300 }, (_, i) => ({ id: `r${String(i * 7919 % 1300).padStart(4, "0")}`, name: `Lead ${i % 90}`, stage: i % 11 === 0 ? "" : i % 9 === 0 ? "gone" : stages[(i * i) % 3]!, value_cents: (i * 37) % 900, created_at: i % 13 === 0 ? "" : new Date(1.7e12 + (i * 7919 % 400) * 1e7).toISOString(), "cf.owner": `u${i % 5}`, extra: "x".repeat(50) }));
  const result = { rows, labels: { "user:u1": "Uma" }, fields: [
    { key: "name", label: "Name", type: "text" as const }, { key: "stage", label: "Stage", type: "select" as const, options: stages.map(value => ({ value, label: value.toUpperCase() })) },
    { key: "value_cents", label: "Value", type: "money" as const }, { key: "created_at", label: "Created", type: "date" as const }, { key: "cf.owner", label: "Owner", type: "user" as const }] };
  const definition = { group_by: "stage", sort: [{ key: "created_at", dir: "desc" as const }, { key: "name", dir: "asc" as const }], filter: { match: "any", rules: [{ field: "cf.owner", operator: "in", value: ["u1", "u2", "u4"] }, { field: "value_cents", operator: "greater_than", value: 500 }] } };
  const whole = [0, 1000].flatMap(offset => runQuery(result, { definition, offset, limit: 1000 }, null).rows);
  const full = runQuery(result, { definition, limit: 1000 }, null);
  const of = (value: string) => whole.filter(row => row.stage === value).map(row => row.id);

  const page = await runPage(result, { definition, per_group: 30, row_fields: ["name", "stage"] }, null);
  assert.deepEqual([page.total, page.groups, page.value_cents], [full.total, full.groups, full.value_cents]);
  for (const group of page.groups) assert.deepEqual(page.rows.filter(row => row.stage === group.value).map(row => row.id), of(group.value).slice(0, 30), group.value);
  assert.deepEqual(Object.keys(page.rows[0]!).sort(), ["id", "name", "stage"], "only the fields asked for");
  for (const group of page.groups) {
    const ids = page.rows.filter(row => row.stage === group.value).map(row => row.id);
    while (ids.length < group.count) ids.push(...(await runPage(result, { definition, group: group.value, offset: ids.length, limit: 70 }, null)).rows.map(row => row.id));
    assert.deepEqual(ids, of(group.value), `every page of ${group.value}`);
  }
  const depths = await runPage(result, { definition, per_group: 30, group_limits: { a: 0, b: 95 } }, null);
  assert.deepEqual(["a", "b", ""].map(value => depths.rows.filter(row => row.stage === value).length), [0, Math.min(95, of("b").length), 30], "a collapsed group sends nothing, a scrolled one keeps its depth");
  assert.deepEqual((await runPage(result, { definition, offset: 40, limit: 25 }, null)).rows, whole.slice(40, 65), "ungrouped pages are the list's own");

  // The field list is sent once.
  assert.ok(page.fields && page.fields_key);
  const again = await runPage(result, { definition, per_group: 30, fields_key: page.fields_key }, null);
  assert.deepEqual([again.fields, again.labels, again.fields_key], [undefined, undefined, page.fields_key]);
});

test("the reads a request needs come from what it returns, filters, sorts and groups by", async () => {
  const { readsFor } = await import("../crm/views.js");
  const reads = (definition: object, fields?: string[]) => { const all = readsFor(definition, fields); return all && Object.entries(all).filter(([, on]) => on).map(([name]) => name); };
  assert.equal(reads({}, undefined), undefined, "whole rows read everything");
  assert.deepEqual(reads({}, ["name", "stage_id"]), []);
  assert.deepEqual(reads({}, ["days_in_stage"]), ["stage_times"]);
  assert.deepEqual(reads({ sort: [{ key: "last_touch_at", dir: "asc" }] }, []), ["touches"]);
  assert.deepEqual(reads({ filter: { match: "all", rules: [{ match: "any", conditions: [{ path: "milestone.set", operator: "is_present" }] }] } }, []), ["milestones"]);
  assert.deepEqual(reads({ filter: { "next_follow_up_at": "" } }, []), ["follow_ups"], "the map form names its field as a key");
});

test("Lost and Cancelled are groups after the stages, and a page's leads are the full answer's", async () => {
  const request = sessionClient(), orgId = await organization(request);
  const base = `/v1/crm/organizations/${orgId}`;
  const { receiveLead } = await import("../leads/receive.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  const { listScopeTemplates, saveScopeTemplate } = await import("../scopes/storage.js");
  const { isSalesTemplate } = await import("../scopes/categories.js");
  const { setOpportunityOutcome } = await import("../work/opportunities.js");
  const { templateStageOrder } = await import("../work/movement-rules.js");
  const { updateProjectData } = await import("../platform/project_document_mutation.js");

  for (const id of ["one", "two", "three", "four", "five"]) await receiveLead(orgId, { project_id: `pg_${id}`, source: { kind: "web_form" }, address: `${id} Elm St`, contacts: [{ name: `Lead ${id}`, email: `${id}@example.test` }] });
  await receiveLead(orgId, { project_id: "pg_new", source: { kind: "missed_call" }, contacts: [{ phone: "555-070-3000" }] });
  await drainWorkEvents();
  const query = (body: object) => request("POST", `${base}/query`, { collection: "opportunities", ...body });
  const open = { filter: { match: "all", rules: [{ field: "state", operator: "in", value: ["new_lead", "open"] }] }, group_by: "stage_id" };

  // Asked as before, an answer is as before: whole rows, no ends.
  const whole = await query({ definition: open });
  assert.equal(whole.total, 6);
  assert.ok(whole.groups.every((group: any) => !group.end) && whole.fields && !("fields_key" in whole));
  const row = whole.rows.find((r: any) => r.id === "pg_one"), templateId = row.scope_template_id;
  const template = (await listScopeTemplates(orgId, "default", { include_disabled: true })).find(t => t.id === templateId)!;
  assert.ok(isSalesTemplate(template.definition));

  const fields = ["contact_name", "stage_id", "days_in_stage", "next_follow_up_at", "last_touch_at", "milestone.lead", "value_cents"];
  const trimmed = await query({ definition: open, per_group: 30, row_fields: fields });
  assert.deepEqual(trimmed.rows, whole.rows.map((r: any) => Object.fromEntries(["id", ...fields].filter(key => key in r).map(key => [key, r[key]]))), "a trimmed row says what the full one does");
  assert.deepEqual([trimmed.summary.created_30d, trimmed.summary.avg_days_in_stage], [6, 0]);

  // Lost, with no rule on the pipeline: a Lost group once something is in it.
  await setOpportunityOutcome(orgId, { project_id: "pg_two", outcome: "lost", reason: "price" });
  await setOpportunityOutcome(orgId, { project_id: "pg_new", outcome: "lost", reason: "spam" });
  await drainWorkEvents();
  const board = (extra: object = {}) => query({ definition: open, per_group: 30, ends: true, row_fields: ["stage_id", "state"], ...extra });
  let page = await board();
  const ends = (answer: any) => Object.fromEntries(answer.groups.filter((g: any) => g.end).map((g: any) => [g.end, answer.rows.filter((r: any) => r._end === g.value).map((r: any) => r.id).sort()]));
  assert.deepEqual(ends(page), { lost: ["pg_new", "pg_two"] });
  const lately = await query({ definition: { ...open, filter: { match: "all", rules: [{ field: "state", operator: "in", value: ["lost"] }, { field: "lost_at", operator: "after", value: "now-30d" }] } } });
  assert.deepEqual(lately.rows.map((row: any) => row.id).sort(), ["pg_new", "pg_two"], "a filter on the day it was lost finds what the board's Lost lane shows");
  assert.equal(page.total, 4, "the view is still its open leads");
  assert.deepEqual(page.groups.at(-1).window_days, 30);
  assert.equal(page.rows.filter((r: any) => !r._end).length, 4);
  assert.deepEqual((await query({ definition: open, group: "end:lost", ends: true, offset: 1, limit: 5 })).rows.length, 1, "an end pages like a stage");

  // Cancelled: where the pipeline has a rule for it, a loss that left a stage it names, or the cancellation window's reason.
  const stages = templateStageOrder(template.definition), plan = (template.definition as any).work_plan;
  const stage = String(row.stage_id).split(":")[1]!;
  await saveScopeTemplate(orgId, "default", { ...(template.definition as any), work_plan: { ...plan, metadata: { ...plan.metadata, movement_rules: [
    { id: "to_lost", to: { kind: "lost" }, from: { stages: stages.map(s => s.id).filter(id => id !== stage) } }, { id: "to_cancelled", to: { kind: "cancelled" }, from: { stages: [stage] } }] } } } as any);
  page = await board();
  assert.deepEqual(page.groups.slice(-2).map((g: any) => g.end), ["cancelled", "lost"]);
  assert.deepEqual(ends(page), { cancelled: ["pg_two"], lost: ["pg_new"] }, "it left the stage a lead is cancelled from");
  assert.deepEqual(page.groups.at(-2).from, [`${templateId}:${stage}`]);
  const map = await request("POST", `${base}/map`, { collection: "opportunities", definition: open });
  const outcomes = Object.fromEntries(map.pipelines.find((p: any) => p.id === `pipeline:${templateId}`).outcomes.map((o: any) => [o.kind, o.count]));
  assert.equal(outcomes.cancelled, 1, "the overview's Cancelled board counts the same lead");

  // Older losses leave the window; a view that lists lost leads shows them all, with no window.
  await updateProjectData(orgId, "pg_new", (data: any) => ({ ...data, lost_at: "2020-01-01T00:00:00.000Z" }));
  await (await import("../work/service.js")).syncProjectWorkProjection(orgId, "pg_new");
  assert.deepEqual(ends(await board()), { cancelled: ["pg_two"], lost: [] });
  const every = await board({ definition: { group_by: "stage_id" } });
  assert.deepEqual(ends(every), { cancelled: ["pg_two"], lost: ["pg_new"] });
  assert.deepEqual([every.total, every.groups.at(-1).window_days, every.rows.length], [6, undefined, 6], "a lead is in one group only");
  // A view narrowed another way narrows its ends too.
  assert.deepEqual(ends(await board({ definition: { ...open, filter: { match: "all", rules: [...open.filter.rules, { field: "address", operator: "contains", value: "one" }] } } })), { cancelled: [], lost: [] });
  assert.equal((await board({ definition: { ...open, group_by: "source_kind" } })).groups.some((g: any) => g.end), false, "only beside stages");
});
