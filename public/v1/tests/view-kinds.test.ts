import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Photos, Activity and Team as kinds of view (docs/architecture/feed-views.md, GP-776): each reads itself a page at a
// time, in order, with nothing skipped or repeated, and never sends what the person may not see.

let app: any = null, root = "";
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "firstmate-view-kinds-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CRM_STORAGE_ROOT: path.join(root, "crm"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await (await import("../channels/storage.js")).closeChannelsDatabase();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function organization() {
  let cookie = "", csrf = "";
  const request = async (method: string, url: string, payload?: unknown, expected = 0) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) } });
    const set = [response.headers["set-cookie"] || []].flat() as string[], named = (name: string) => set.find(value => value.startsWith(`${name}=`))?.split(";")[0] || "";
    if (named("fm_platform_session")) { cookie = `${named("fm_platform_session")}; ${named("fm_platform_session_csrf")}`; csrf = decodeURIComponent(named("fm_platform_session_csrf").split("=")[1] || ""); }
    assert.ok(expected ? response.statusCode === expected : response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
    return JSON.parse(response.body);
  };
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `kinds-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User", company: "Kinds Test", organization_id: `org_kinds_${suffix}` });
  const org = String(data.organization.id), user = String(data.user.id);
  await enableExpandedPlatformFixture(org, { "platform.photos_feed": true, "platform.project_photos": true, "crm.views": true });
  const page = (kind: string, body: unknown = {}, expected = 0) => request("POST", `/v1/crm/organizations/${org}/kinds/${kind}/query`, body, expected);
  /** Every page of a kind, `limit` at a time. */
  const all = async (kind: string, body: Record<string, unknown> = {}) => { const items: any[] = []; let next = ""; do { const answer = await page(kind, { ...body, ...(next ? { cursor: next } : {}) }); items.push(...answer.rows); next = answer.next; } while (next); return items; };
  return { org, user, request, page, all };
}
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 1) - minutes * 60_000).toISOString();
async function photo(org: string, projectId: string, minutes: number, metadata: Record<string, unknown> = {}, contentType = "image/png") {
  const { storeMediaUpload } = await import("../platform/storage.js");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const saved = await storeMediaUpload(org, { ownerType: projectId ? "project" : "organization", ownerId: projectId || org, slot: "photos", fileName: `p${minutes}.png`, contentType, bytes: png, metadata: { uploaded_at: at(minutes), ...(projectId ? { project_id: projectId } : {}), ...metadata } } as any) as { id: string };
  return saved.id;
}

test("photos: pages in order with nothing skipped or repeated, filtered, and without the trash", async () => {
  const { org, user, page, all, request } = await organization();
  const { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(org, "projects", { id: "oak", data: { title: "Oak Street", address: "1 Oak St" } });
  await upsertDocument(org, "projects", { id: "elm", data: { title: "Elm Street", address: "2 Elm St" } });
  const ids: string[] = [];
  // Two taken in the same moment sit across a page boundary.
  for (let i = 0; i < 9; i++) ids.push(await photo(org, i % 2 ? "elm" : "oak", i === 4 ? 3 : i, { uploaded_by_user_id: i < 5 ? user : "someone", uploaded_by_name: "Sam", ...(i === 2 ? { tags: ["Before"] } : {}) }));
  const satellite = await photo(org, "oak", 0.5, { source: "satellite_top_down" }), loose = await photo(org, "", 20);
  await upsertDocument(org, "projects", { id: "oak", data: { title: "Oak Street", address: "1 Oak St", photos: [{ media_id: ids[6], in_trash: true }] } });

  const shown = await all("photos", { limit: 2 }), wanted = [...ids.filter((_, i) => i !== 6), satellite, loose];
  assert.deepEqual(shown.map(item => item.id).sort(), [...wanted].sort());
  assert.deepEqual(shown.map(item => item.at), shown.map(item => item.at).sort().reverse());
  assert.deepEqual((await all("photos", { limit: 200 })).map(item => item.id), shown.map(item => item.id));

  const only = async (rules: unknown[], extra = {}) => (await all("photos", { limit: 3, definition: { filter: { match: "all", rules } }, ...extra })).map(item => item.id).sort();
  assert.deepEqual(await only([{ field: "satellite", operator: "equals", value: false }]), wanted.filter(id => id !== satellite).sort());
  assert.deepEqual(await only([{ field: "person_id", operator: "in", value: ["$me"] }]), ids.slice(0, 5).sort());
  assert.deepEqual(await only([{ field: "tags", operator: "in", value: ["Before"] }]), [ids[2]]);
  assert.deepEqual(await only([{ field: "on_project", operator: "equals", value: false }]), [loose]);
  assert.deepEqual(await only([{ field: "at", operator: "before", value: at(6.5) }]), [ids[7], ids[8], loose].sort());
  // A rule the database is not given is still honoured.
  assert.deepEqual(await only([{ field: "project_title", operator: "contains", value: "elm" }]), ids.filter((_, i) => i % 2).sort());
  assert.deepEqual(await only([], { search: "oak" }), [ids[0], ids[2], ids[4], ids[8], satellite].sort());
  assert.deepEqual(await only([], { scope: { project_id: "elm" } }), ids.filter((_, i) => i % 2).sort());

  // The choices of the one-tap filters, and a person picked there ("any of these").
  const { fields } = await page("photos"), field = (key: string) => fields.find((item: any) => item.key === key);
  assert.deepEqual(field("tags").options, [{ value: "before", label: "before" }]);
  assert.ok(field("person_id").options.some((option: any) => option.value === user));
  assert.deepEqual(await only([{ match: "any", rules: [{ field: "person_id", operator: "contains", value: user }] }]), ids.slice(0, 5).sort());
  // The Views app's own query gives the same rows.
  const query = await request("POST", `/v1/crm/organizations/${org}/query`, { collection: "photos", limit: 200 });
  assert.deepEqual(query.rows.map((row: any) => row.id), shown.map(item => item.id));
  await page("photos", { cursor: "nonsense" }, 400);
  await page("nothing", {}, 400);
});

test("someone who cannot see a project is sent none of its photos or activity", async () => {
  const { org, all } = await organization();
  const { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  await upsertDocument(org, "projects", { id: "open", data: { title: "Open" } });
  await upsertDocument(org, "projects", { id: "gone", data: { title: "Gone" } });
  const seen = await photo(org, "open", 1); await photo(org, "gone", 2);
  await insertWorkEvent(org, "project.created", "open", 1); await insertWorkEvent(org, "project.created", "gone", 2);
  assert.equal((await all("photos")).length, 2);
  await upsertDocument(org, "projects", { id: "gone", data: { title: "Gone", department_access: "restricted", department_ids: ["dept_other"], deleted_at: at(0) } });
  assert.deepEqual((await all("photos")).map(item => item.id), [seen]);
  assert.deepEqual((await all("activity")).filter(item => item.project_id).map(item => item.project_id), ["open"]);
});

async function workEvents() {
  const { createEventRecord } = await import("../work/storage.js") as any;
  return { insertWorkEvent: (org: string, type: string, project: string, minutes: number, extra: Record<string, unknown> = {}) => createEventRecord({ organization_id: org, type, project_id: project, visibility: "activity", idempotency_key: `${type}:${project}:${minutes}:${Math.random()}`, payload: {}, ...extra }, { occurredAt: at(minutes) }) };
}

test("activity: repeats are one line, and every event is in exactly one line across pages", async () => {
  const { org, user, all, page } = await organization();
  const { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  for (const id of ["a", "b"]) await upsertDocument(org, "projects", { id, data: { title: id } });
  for (let i = 0; i < 8; i++) await insertWorkEvent(org, "work.node.completed", i % 2 ? "a" : "b", i, { actor_user_id: user });
  await insertWorkEvent(org, "payment.received", "a", 3.5);
  await insertWorkEvent(org, "work.node.completed", "a", 3 * 24 * 60, { actor_user_id: user });
  const mine = (items: any[]) => items.filter(item => item.project_id);
  const whole = mine((await page("activity", { limit: 100 })).rows);
  assert.deepEqual(whole.map(item => [item.type, item.project_id, item.count]), [["work.node.completed", "b", 4], ["work.node.completed", "a", 4], ["payment.received", "a", 1], ["work.node.completed", "a", 1]]);
  for (const limit of [1, 2, 3]) {
    const events = mine(await all("activity", { limit })).flatMap(item => item.items.map((event: any) => event.id));
    assert.equal(events.length, 10, `limit ${limit}`); assert.equal(new Set(events).size, 10, `limit ${limit}`);
  }
  assert.deepEqual(mine(await all("activity", { definition: { filter: { match: "all", rules: [{ field: "category", operator: "in", value: ["money"] }] } } })).map(item => item.type), ["payment.received"]);
});

test("team: on by default, pages with pinned posts first, and gone everywhere when the company turns it off", async () => {
  const { org, request, page, all } = await organization();
  const feed = `/v1/channels/organizations/${org}/feed`, texts: string[] = [];
  for (let i = 0; i < 5; i++) { await request("POST", `${feed}/posts/manual`, { text: `Post ${i}` }); texts.unshift(`Post ${i}`); await new Promise(done => setTimeout(done, 3)); }
  assert.deepEqual((await all("team", { limit: 2 })).map(item => item.post.text), texts);
  const views = async () => (await request("GET", `/v1/crm/organizations/${org}/views`)).views.map((view: any) => view.collection);
  for (const kind of ["photos", "activity", "team"]) await request("POST", `/v1/crm/organizations/${org}/views`, { name: kind, collection: kind, definition: {} });
  const listed = await views();
  for (const kind of ["photos", "activity", "team"]) assert.ok(listed.includes(kind), kind);
  const { settings } = await request("GET", `${feed}/settings`);
  assert.equal(settings.enabled, true);
  await request("PUT", `${feed}/settings`, { ...settings, enabled: false });
  assert.ok(!(await views()).includes("team")); assert.ok((await views()).includes("photos"));
  await page("team", {}, 403);
  await request("POST", `${feed}/posts/manual`, { text: "Too late" }, 403);
});

test("photos.find and activity.find: the answer in words, and the widget that shows exactly it (GP-800)", async () => {
  const { org, user, request } = await organization();
  const { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  const { userPublicationContext } = await import("../platform/publication/context.js"), { invokeAction } = await import("../platform/publication/actions.js");
  const { initializePublication } = await import("../platform/publication/bootstrap.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  initializePublication();
  await upsertDocument(org, "projects", { id: "oak", data: { title: "Oak Street", address: "1 Oak St" } });
  await upsertDocument(org, "projects", { id: "gone", data: { title: "Gone", department_access: "restricted", department_ids: ["dept_other"], deleted_at: at(0) } });
  const mine = await photo(org, "oak", 1, { uploaded_by_user_id: user, uploaded_by_name: "Owner User", tags: ["chimney"] }), old = await photo(org, "oak", 3 * 24 * 60, { uploaded_by_user_id: "someone" });
  await photo(org, "oak", 2, { source: "satellite_top_down" }); await photo(org, "gone", 3);
  await insertWorkEvent(org, "payment.received", "oak", 5, { actor_user_id: user }); await insertWorkEvent(org, "project.created", "gone", 6);
  const call = async (action: string, input: unknown) => (await invokeAction(userPublicationContext((await backgroundAuthContext(org, user))!, { mode: "evaluate" }), { action, target: { scope: "organization", organizationId: org } } as any, input as any, {} as any)).value as any;

  const all = await call("photos.find", {});
  assert.deepEqual(all.photos.map((item: any) => item.media_id), [mine, old]); assert.equal(all.count, 2); assert.equal(all.at_least, false);
  assert.deepEqual(all.by_project, [{ name: "Oak Street", count: 2 }]);
  const chimney = await call("photos.find", { person: "owner", tags: ["chimney"], project: "the Oak Street job" });
  assert.deepEqual(chimney.photos.map((item: any) => item.media_id), [mine]);
  // What it hands on draws the same photos.
  assert.deepEqual(chimney.show.scope, { project: "oak" });
  const drawn = await request("POST", `/v1/crm/organizations/${org}/kinds/photos/query`, { definition: { filter: chimney.show.options.filter }, scope: { project_id: "oak" } });
  assert.deepEqual(drawn.rows.map((row: any) => row.id), [mine]);
  // A day is the company's own day, as the answer gives it.
  const day = all.photos[1].taken_at.slice(0, 10);
  assert.deepEqual((await call("photos.find", { from: day, through: day })).photos.map((item: any) => item.media_id), [old]);
  await assert.rejects(call("photos.find", { person: "Nobody Here" }), /Nobody here/);
  // A job this person may not see is not named, not even to say so.
  await assert.rejects(call("photos.find", { project: "Gone" }), /No job here/);
  await upsertDocument(org, "projects", { id: "oak2", data: { title: "Oak Street gutters", address: "7 Oak St" } });
  await assert.rejects(call("activity.find", { project: "oak street" }), /2 jobs match/);
  const money = await call("activity.find", { about: ["money"] });
  assert.equal(money.count, 1); assert.equal(money.happened[0].project, "Oak Street"); assert.ok(money.happened[0].what);
  assert.ok(!(await call("activity.find", {})).happened.some((item: any) => item.project_id === "gone"));
});
