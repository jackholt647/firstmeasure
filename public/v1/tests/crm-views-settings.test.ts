import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The Views settings on the server (GP-792; docs/architecture/crm.md, "Views settings"): who gets leads as one list of
// rows, lead sources one at a time, cancellation windows, and each of them as a published action.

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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-settings-test-"));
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

let client: ReturnType<typeof createSessionClient>, orgId = "", base = "", ada = "", bo = "", ownerId = "";
const refused = async (method: string, url: string, body?: unknown) => { const answer = await client.raw(method, url, body); return { status: answer.statusCode as number, ...JSON.parse(answer.body) }; };
const routes = async () => await client.request("GET", `${base}/lead-routes`);
const row = async (body: Record<string, unknown>) => (await client.request("POST", `${base}/lead-routes/route`, body)).lead_routes;

test("a company with pipelines, sources and people", async () => {
  client = createSessionClient();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User", company: "Settings Test Co", organization_id: `org_set_${suffix}` });
  orgId = registered.organization.id; ownerId = registered.user?.id || registered.user?.user_id || ""; base = `/v1/crm/organizations/${orgId}`;
  await enableExpandedPlatformFixture(orgId);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "crm.sources": true, "crm.source_spend": true, "crm.rescission": true });
  [ada, bo] = await Promise.all(["Rep Ada", "Rep Bo"].map(async (name) => (await client.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { name, email: `${name.replace(/\W/g, "").toLowerCase()}-${suffix}@example.test`, password: "test-only-member-pass", send_invite: false, status: "active" } })).document.id)) as [string, string];
  const add = async (label: string, more: Record<string, unknown> = {}) => (await client.request("POST", `${base}/sources`, { label, ...more })).id;
  assert.equal(await add("Google", { channel: "paid", rules: { match: "all", rules: [{ field: "lead_source.utm_source", operator: "equals", value: "google" }] } }), "google");
  assert.equal(await add("Spring roofs", { parent_id: "google", rules: { match: "all", rules: [{ field: "lead_source.utm_campaign", operator: "equals", value: "spring" }] } }), "spring_roofs");
  await add("Yard signs", { channel: "other" });
});

test("one row says who, where and what happens at once, and the lead follows it", async () => {
  let now = await row({ source_ids: ["google"], cities: ["Austin"], user_ids: [ada], tell: { role_ids: [], user_ids: [bo] }, call: false, description: "Austin ads" });
  const made = now.routes.at(-1);
  assert.deepEqual(made.when, [{ field: "lead_source.source_id", operator: "in", value: ["google", "spring_roofs"] }, { field: "place.city", operator: "in", value: ["Austin"] }], "a source brings its campaigns");
  assert.deepEqual([made.user_ids, made.call, made.description, made.template_id], [[ada], false, "Austin ads", now.everyone.template_id]);
  assert.equal(now.everyone.call, true, "every other lead is still called first");
  now = (await client.request("PUT", `${base}/lead-routes`, { revision: now.revision, everyone: { user_ids: [bo] } })).lead_routes;

  // Who would get it, before one arrives.
  const tried = (query: string) => client.request("GET", `${base}/lead-routes/try?${query}`).then((answer) => answer.lead);
  assert.deepEqual(await tried("source_id=google&city=austin"), { route_id: made.id, user_id: ada, entry: made.entry, template_id: made.template_id, stage_id: "" });
  assert.deepEqual((({ route_id, user_id }) => ({ route_id, user_id }))(await tried("source_id=google&city=Dallas")), { route_id: "", user_id: bo });

  const { receiveLead } = await import("../leads/receive.js"), { drainWorkEvents } = await import("../work/engine.js"), { readDocument, listDocuments } = await import("../platform/storage.js");
  const arrive = async (id: string, address: string) => { await receiveLead(orgId, { project_id: id, source: { kind: "web_form", utm_source: "google" }, address, contacts: [{ name: `Buyer ${id}`, phone: nextTestPhone() }] }); };
  await arrive("austin1", "12 Oak St, Austin, TX 78701, USA"); await arrive("dallas1", "9 Elm St, Dallas, TX 75201");
  await drainWorkEvents();
  const data = async (id: string) => (await readDocument(orgId, "projects", id)).data as any;
  const [austin, dallas] = [await data("austin1"), await data("dallas1")];
  assert.deepEqual([austin.lead_source.route_id, austin.custom_field_values.crm.owner.subject_id], [made.id, ada]);
  assert.deepEqual([dallas.lead_source.route_id, dallas.custom_field_values.crm.owner.subject_id], [undefined, bo]);

  const told = (await listDocuments(orgId, "notifications").catch(() => [])).map((one: any) => one.data).filter((one: any) => /new_lead_/.test(one.id || "") || one.title === "Contact new lead");
  const about = (id: string) => told.filter((one: any) => JSON.stringify(one).includes(id));
  if (told.length) { assert.ok(about("austin1").every((one: any) => JSON.stringify(one).includes(bo))); assert.equal(about("austin1").length, 1, "one notice, to whom the row names"); }
  const { listLists, listEntries } = await import("../comms/call-lists.js");
  const waiting = (await Promise.all((await listLists(orgId, { include_all: true })).map((list: any) => listEntries(orgId, list.key)))).flat().map((entry: any) => entry.project_id);
  assert.deepEqual([waiting.includes("dallas1"), waiting.includes("austin1")], [true, false], "the row's leads are not called first");
});

test("two people at once, rows in order, and what is refused", async () => {
  const before = (await routes()).lead_routes;
  await row({ states: ["tx"], user_ids: [bo], position: 0 });
  const stale = await refused("PUT", `${base}/lead-routes`, { revision: before.revision, everyone: { user_ids: [ada] } });
  assert.deepEqual([stale.status, stale.code], [409, "lead_routes_revision_conflict"]);
  let now = (await routes()).lead_routes;
  assert.deepEqual(now.routes.map((one: any) => one.when[0].field), ["place.state", ...before.routes.map((one: any) => one.when[0].field)]);
  now = await row({ id: now.routes[0].id, position: 5 });
  assert.equal(now.routes.at(-1).when[0].field, "place.state");
  now = await row({ id: now.routes.at(-1).id, remove: true });
  assert.equal(now.routes.length, before.routes.length);
  assert.equal((await refused("POST", `${base}/lead-routes/route`, { user_ids: [ada] })).code, "lead_route_matches_everything");
  assert.equal((await refused("POST", `${base}/lead-routes/route`, { id: "gone", user_ids: [ada] })).status, 404);
  assert.equal((await refused("PUT", `${base}/lead-routes`, { routes: [{ id: "x", when: [], template_id: "no_such_pipeline" }] })).code, "lead_route_pipeline_missing");
  const quiet = (await client.request("PUT", `${base}/lead-routes`, { everyone: { tell: { role_ids: [], user_ids: [ada] }, call: false } })).lead_routes;
  assert.deepEqual([quiet.everyone.tell, quiet.everyone.call], [{ role_ids: [], user_ids: [ada] }, false], "everyone else's are the organization's own rules");
});

test("a source is added inside, followed by the rows, merged with everything it has, and removed only when unused", async () => {
  const summer = (await client.request("POST", `${base}/sources`, { label: "Summer roofs", parent_id: "google" })).id;
  const google = (await routes()).lead_routes.routes.find((one: any) => one.when.some((clause: any) => clause.field === "lead_source.source_id"));
  assert.deepEqual(google.when[0].value, ["google", "spring_roofs", summer], "a row for Google is for its new campaign too");
  await client.request("PUT", `${base}/spend/new`, { source_id: "google", period_start: "2026-12-01", period_end: "2026-12-31", amount_cents: 50000 });
  assert.equal((await refused("DELETE", `${base}/sources/google`)).code, "crm_source_in_use");
  assert.equal((await refused("POST", `${base}/sources/google/merge`, { into_id: summer })).code, "crm_source_merge_inside");
  const ads = (await client.request("POST", `${base}/sources`, { label: "Google Ads", channel: "paid" })).id;
  const merged = await client.request("POST", `${base}/sources/google/merge`, { into_id: ads });
  assert.equal(merged.leads, 2);
  const listed = await client.request("GET", `${base}/sources?leads=1`);
  assert.deepEqual(listed.sources.filter((one: any) => one.id === "google"), []);
  assert.deepEqual(listed.sources.filter((one: any) => one.parent_id === ads).map((one: any) => one.id).sort(), ["spring_roofs", summer]);
  assert.equal(listed.sources.find((one: any) => one.id === ads).leads, 2);
  assert.equal(listed.sources.find((one: any) => one.id === ads).rules.rules[0].value, "google", "what matched Google matches the one it became");
  assert.equal((await client.request("GET", `${base}/spend`)).spend[0].source_id, ads);
  assert.deepEqual((await routes()).lead_routes.routes.find((one: any) => one.when.some((clause: any) => clause.field === "place.city")).when[0].value, [ads, "spring_roofs", summer]);
  await client.request("DELETE", `${base}/sources/yard_signs`);
  await Promise.all(["Radio", "Mailers", "Truck"].map((label) => client.request("POST", `${base}/sources`, { label })));
  const names = (await client.request("GET", `${base}/sources`)).sources.map((one: any) => one.label);
  for (const label of ["Radio", "Mailers", "Truck"]) assert.ok(names.includes(label), `${label}: sources added at once are all there`);
});

test("cancellation windows keep both people's changes", async () => {
  const first = (await client.request("GET", `${base}/rescission`)).rescission;
  const rule = (id: string, days: number) => ({ id, label: id, days, count: "business", holidays: "us_federal", conditions: {}, note: "" });
  const saved = (await client.request("PUT", `${base}/rescission`, { ...first, enabled: true, rules: [rule("federal", 3)] })).rescission;
  assert.equal(saved.rules[0].days, 3);
  assert.equal((await refused("PUT", `${base}/rescission`, { ...first, rules: [rule("mine", 5)] })).status, 409);
});

test("everything a page saves is an action the assistant can run, for someone who may change company settings", async () => {
  const { invokeAction } = await import("../platform/publication/actions.js") as any;
  const { userPublicationContext } = await import("../platform/publication/context.js") as any;
  const auth = { orgId, userId: ownerId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: {} } };
  const run = (action: string, input: unknown, as: unknown = auth) => invokeAction(userPublicationContext(as, { mode: "command" }), { action, target: { scope: "organization", organizationId: orgId } }, input, { idempotencyKey: `${action}-${Math.random()}` });
  const after = (await run("crm.lead-routes.route.save", { source_ids: ["radio"], user_ids: [ada] })).value;
  assert.deepEqual(after.routes.at(-1).user_ids, [ada]);
  await run("crm.lead-routes.save", { limits: { max_open_leads: 9 } });
  assert.equal((await routes()).lead_routes.limits.max_open_leads, 9);
  const radio = (await run("crm.lead-sources.save", { id: "radio", label: "Local radio" })).value;
  assert.equal(radio.sources.find((one: any) => one.id === "radio").label, "Local radio");
  await run("crm.lead-sources.merge", { from_id: "truck", into_id: "mailers" });
  const spent = (await run("crm.source-spend.save", { source_id: "radio", period_start: "2026-11-01", period_end: "2026-11-30", amount_cents: 1200 })).value;
  await run("crm.source-spend.remove", { id: spent.id });
  await run("crm.cancellation-windows.save", { rules: [{ id: "texas", label: "Texas", days: 5, conditions: { match: "all", rules: [{ field: "address.state", operator: "in", value: ["TX"] }] } }] });
  assert.equal((await client.request("GET", `${base}/rescission`)).rescission.rules[0].days, 5);
  await assert.rejects(run("crm.lead-routes.save", { limits: { max_open_leads: 1 } }, { ...auth, role: "member", permissions: { view_projects: true } }));
});

test("contact automations are saved one at a time, so two people's changes are both kept", async () => {
  const { invokeAction } = await import("../platform/publication/actions.js") as any;
  const { userPublicationContext } = await import("../platform/publication/context.js") as any;
  const auth = { orgId, userId: ownerId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: {} } };
  const run = (action: string, input: unknown, as: unknown = auth) => invokeAction(userPublicationContext(as, { mode: "command" }), { action, target: { scope: "organization", organizationId: orgId } }, input, { idempotencyKey: `${action}-${Math.random()}` });
  const stored = async () => (await client.request("GET", `${base}/contact-rules`)).contact_rules.rules as any[];
  const rule = (title: string) => ({ title, trigger: { kind: "created" }, actions: [{ kind: "todo", title: "Say hello" }] });
  const first = (await client.request("POST", `${base}/contact-rules/rule`, rule("Say hello"))).rule;
  const [same, other] = await Promise.all([client.request("POST", `${base}/contact-rules/rule`, rule("Say hello")), run("crm.contact-automations.save", rule("Call them"))]);
  assert.notEqual(same.rule.id, first.id, "the same words twice are two automations");
  assert.deepEqual((await stored()).map((one) => one.id).sort(), [first.id, same.rule.id, other.value.rule.id].sort());
  const rules = (await client.request("GET", `/v1/work/organizations/${orgId}/branches/default/automation-rules`)).rules as any[];
  assert.equal(rules.filter((one) => one.id.startsWith("contact_rule_")).length, 3, "and each runs");
  await run("crm.contact-automations.save", { ...first, title: "Say hello twice", enabled: false });
  assert.deepEqual((await stored()).filter((one) => one.id === first.id).map((one) => [one.title, one.enabled]), [["Say hello twice", false]]);
  assert.equal((await run("crm.contact-automations.remove", { id: other.value.rule.id })).value.removed, true);
  await client.request("DELETE", `${base}/contact-rules/${same.rule.id}`);
  assert.deepEqual((await stored()).map((one) => one.id), [first.id]);
  assert.equal((await refused("POST", `${base}/contact-rules/rule`, { ...first, id: "gone" })).status, 404, "one somebody removed does not come back");
  assert.equal((await refused("POST", `${base}/contact-rules/rule`, { title: "Nothing to do", trigger: { kind: "created" }, actions: [] })).status, 400);
  await assert.rejects(run("crm.contact-automations.save", rule("Not mine"), { ...auth, role: "member", permissions: { view_projects: true } }));
});

test("the Forms page says where each form's leads go", async () => {
  await client.request("POST", `${base}/sources`, { label: "Website", rules: { match: "all", rules: [{ field: "lead_source.kind", operator: "equals", value: "web_form" }] } });
  assert.equal((await client.request("GET", `${base}/lead-routes/forms?ids=contact_form`)).forms.contact_form.source_id, "website");
  const now = await row({ source_ids: ["website"], user_ids: [bo], template_id: "sales_pipeline" });
  const after = (await client.request("GET", `${base}/lead-routes/forms?ids=contact_form,other`)).forms;
  assert.deepEqual([after.contact_form.route_id, after.contact_form.template_id, after.contact_form.user_ids], [now.routes.at(-1).id, "sales_pipeline", [bo]]);
  assert.deepEqual(Object.keys(after), ["contact_form", "other"]);
});
