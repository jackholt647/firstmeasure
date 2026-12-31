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

const ACTIVITY_MONEY = ["payment.received", "expense.recorded", "payroll.batch.paid"];
/** The browser's sentences, with real plural rules. */
async function sentences() {
  const vm = await import("node:vm"), { readFile } = await import("node:fs/promises"), { IntlMessageFormat } = await import("intl-messageformat");
  const page: any = vm.createContext({ Intl, Date, URL, console, matchMedia: () => ({ matches: false }) });
  page.window = page.globalThis = page;
  page.PlatformLanguage = { locale: () => "en-US", text: (_space: string, _key: string, message: string, values?: Record<string, unknown>) => values ? new IntlMessageFormat(message, "en-US").format(values as any) : message };
  for (const file of ["view-kinds", "activity"]) vm.runInContext(await readFile(new URL(`../../libraries/view-kinds/${file}.js`, import.meta.url), "utf8"), page);
  return page.FirstMateViewKinds.activity as { say(row: any): { text: string; sum: string; more: string; html: string } | null; types(): string[] };
}

test("activity: every type in the event catalog, and every other one that can be a line, has a sentence", async () => {
  const { listWorkEventDefinitions } = await import("../work/events.js"), { activityTypes, ACTIVITY_LEFT_OUT, ACTIVITY_NAMES, ACTIVITY_UNREGISTERED } = await import("../crm/kinds/activity-events.js");
  const { say, types } = await sentences(), catalog = listWorkEventDefinitions().filter(event => event.visibility === "activity").map(event => event.name);
  assert.deepEqual(activityTypes().filter(({ type }) => !ACTIVITY_NAMES[type]).map(({ type }) => type), [], "give these a short name in ACTIVITY_NAMES (crm/kinds/activity-events.ts)");
  const under = (id: string) => activityTypes().filter(({ category }) => category === id).map(({ type }) => type);
  for (const type of ["lead.received", "opportunity.won", "contact.created"]) assert.ok(under("leads").includes(type), `${type} is under Leads`);
  for (const type of ["communication.received", "customer.upload.added", "portal.visited"]) assert.ok(under("customers").includes(type), `${type} is under Customers`);
  const said = new Set(types()), needed = [...new Set([...catalog, ...activityTypes().map(({ type }) => type)])];
  assert.deepEqual(needed.filter(type => !said.has(type)), [], "give these a sentence in SAYS (libraries/view-kinds/activity.js), or a reason in ACTIVITY_LEFT_OUT and a sentence");
  for (const type of Object.keys(ACTIVITY_LEFT_OUT)) assert.ok(catalog.includes(type), `${type} is left out but no longer exists`);
  for (const type of Object.keys(ACTIVITY_UNREGISTERED)) assert.ok(!catalog.includes(type), `${type} is in the catalog now: take it out of ACTIVITY_UNREGISTERED`);
  // Whoever did it and however often, a line is a whole sentence: nothing missing, no gap, no internal name.
  for (const type of needed) for (const by of ["person", "customer", "auto", ""]) for (const count of [1, 3]) {
    const row = { id: "e", at: at(0), type, by, actor_id: by === "person" ? "u" : "", actor_name: by === "person" ? "Alex Reed" : "", detail: {} };
    const line = say({ ...row, items: Array.from({ length: count }, (_, i) => ({ ...row, id: `e${i}`, actor_id: row.actor_id && `u${/^crew.clock/.test(type) ? i : ""}` })) })!, where = `${type} by ${by || "nobody"} × ${count}: ${line.text}`;
    assert.match(line.text, /^[\p{Lu}\d]/u, where); assert.doesNotMatch(line.text, /undefined|null|NaN|[{}]| {2}|\w\.\w|_/, where);
    if (count > 1) assert.match(`${line.text} ${line.more}`, /3/, `${where} says how many`);
    if (by === "person" && !ACTIVITY_LEFT_OUT[type] && type !== "communication.auto_replied") assert.doesNotMatch(line.text, /^FirstMate/, where);
  }
  const alex = { type: "work.node.completed", by: "person", actor_name: "Alex", detail: {}, subject: "Order <shingles>" };
  assert.equal(say({ ...alex, items: [1, 2, 3, 4] })!.text, "Alex finished 4 steps");
  assert.equal(say(alex)!.html, "<b>Alex</b> finished <b>Order &lt;shingles&gt;</b>");
  assert.equal(say({ ...alex, by: "auto", actor_name: "" })!.text, "FirstMate marked Order <shingles> as done");
  const signed = say({ type: "document.signed", by: "customer", signer_name: "Priya", document_title: "Roof proposal", total_cents: 1_840_000, detail: {} })!;
  assert.deepEqual([signed.text, signed.sum], ["Priya signed Roof proposal", "$18,400"]);
  const paid = say({ type: "payment.received", detail: { amount_cents: 250_000 } })!;
  assert.deepEqual([paid.text, paid.sum], ["Payment received", "$2,500"]);
  assert.equal(say({ type: "made.up_yesterday", detail: {} }), null, "a type nobody wrote a sentence for is not shown");
});

test("activity: what only repeats another line is left out, and FirstMate is named for what it did", async () => {
  const { org, user, all, page } = await organization();
  const { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  await upsertDocument(org, "projects", { id: "oak", data: { title: "Oak Street", customer_name: "Priya Shah" } }, { contactsProjection: true });
  const add = (type: string, minutes: number, payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => insertWorkEvent(org, type, "oak", minutes, { payload, ...extra });
  // Left out: each of these has another line that says it, or nobody did anything.
  await add("work.plan.started", 1); await add("work.node.completed", 2, { reason: "child_rollup" }); await add("work.node.completed", 3, { reason: "external_event:document.signed" });
  await add("work.plan.completed", 4, { status_counts: { completed: 1 } }); await add("document.payment.received", 5, { amount_cents: 5 }); await add("project.event.started", 6, { title: "Inspection" });
  await add("project.event_scheduled", 7, { parent_event_id: "visit", event: { title: "Part" } }); await add("contact.created", 8, { name: "Import" }); await add("lead.received", 9, { source_kind: "canvassing" });
  await add("project.created", 10, { new_lead: true }); await add("document.created", 11, { document_type: "invoice" }); await add("external.conn_1.something", 12);
  // Lines.
  await add("work.node.completed", 20, { reason: "Automation" }); await add("work.node.completed", 21, { reason: "Done" }, { actor_user_id: user });
  await add("feedback.request.sent", 22, {}, { context: { type: "automation" } }); await add("portal.visited", 23, {}, { actor_user_id: "customer_portal" });
  await add("project.event_scheduled", 24, { event: { title: "Inspection — Oak Street", start_at: at(-600), notes: "gate code 1234" } });
  await add("communication.received", 25, { channel: "sms", sender_address: "+15555550100", text: "secret words" });
  const { say } = await sentences(), rows = (await all("activity")).filter(row => row.project_id === "oak");
  assert.deepEqual(rows.map(row => [say(row)!.text, row.by]), [
    ["FirstMate marked a step as done", "auto"], ["Owner User finished a step", "person"], ["FirstMate asked Priya Shah for a review", "auto"],
    ["Priya Shah opened their portal", "customer"], ["Inspection was booked", ""], ["Priya Shah sent a text", "customer"]
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /secret words|gate code|5555550100/, "only what a line shows leaves the server");
  const { fields } = await page("activity"), what = fields.find((field: any) => field.key === "type");
  assert.ok(what.options.length > 60 && what.options.every((option: any) => option.label && !/^[a-z_]+\.[a-z_.]+$/.test(option.label)), "the What filter has words, not type names");
});

test("activity: the same kind of thing in a short burst is one line, across projects and people", async () => {
  const { org, user, all } = await organization();
  const { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents(), { say } = await sentences();
  for (const id of ["a", "b"]) await upsertDocument(org, "projects", { id, data: { title: id } });
  for (let i = 0; i < 4; i++) await insertWorkEvent(org, "lead.received", i % 2 ? "a" : "b", 10 + i, { payload: { title: `Lead ${i}`, source_kind: "web_form" } });
  await insertWorkEvent(org, "lead.received", "a", 500, { payload: { title: "Earlier", source_kind: "web_form" } });
  await insertWorkEvent(org, "crew.clock.in", "a", 20, { actor_user_id: user }); await insertWorkEvent(org, "crew.clock.in", "b", 21, { actor_user_id: "someone" });
  for (const limit of [1, 2, 50]) {
    const rows = (await all("activity", { limit })).filter(row => /^(lead|crew)/.test(row.type)), events = rows.flatMap(row => row.items.map((item: any) => item.id));
    assert.deepEqual([events.length, new Set(events).size], [7, 7], `limit ${limit}`);
    if (limit === 50) assert.deepEqual(rows.map(row => [say(row)!.text, row.project_title]), [["4 new leads", ""], ["2 people clocked in", ""], ["New lead: Earlier", "a"]]);
  }
});

test("activity: what an import makes for many projects is one line; what a person makes is one line for each", async () => {
  const { org, user, all } = await organization();
  const { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents(), { say } = await sentences();
  for (let i = 0; i < 30; i++) {
    await upsertDocument(org, "projects", { id: `p${i}`, data: { title: `Job ${i}` } });
    await insertWorkEvent(org, "document.created", `p${i}`, 10 + i, { payload: { document_type: "work_order", document_title: "Work order" } });
    await insertWorkEvent(org, "material.lines.created", `p${i}`, 10.5 + i, { payload: { origin: "defaults", title: "Materials" } });
  }
  for (const id of ["p0", "p1"]) await insertWorkEvent(org, "document.created", id, 5, { actor_user_id: user, payload: { document_type: "work_order", document_title: "Work order" } });
  for (const limit of [1, 3, 50]) {
    const rows = (await all("activity", { limit })).filter(row => /^(document|material)/.test(row.type)), events = rows.flatMap(row => row.items.map((item: any) => item.id));
    assert.deepEqual([events.length, new Set(events).size], [62, 62], `limit ${limit}`);
    if (limit === 50) assert.deepEqual(rows.map(row => [`${say(row)!.text} ${say(row)!.more}`.trim(), row.project_title]).slice(2), [["Work order was made 30 times", ""], ["FirstMate made 30 material lists", ""]]);
    if (limit === 50) assert.deepEqual(rows.slice(0, 2).map(row => row.project_title).sort(), ["Job 0", "Job 1"]);
  }
});

test("activity: a note's line says what the note says, to whoever may read the note", async () => {
  const { org, user } = await organization(), { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  const { createChannelRecord, createMessageRecord } = await import("../channels/storage.js"), { runKindPage } = await import("../crm/views.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  await upsertDocument(org, "projects", { id: "oak", data: { title: "Oak Street" } });
  const channel = await createChannelRecord({ organization_id: org, type: "project", project_id: "oak", created_by: user });
  const write = async (minutes: number, text: string, metadata: Record<string, unknown> = {}, audience: string[] = []) => {
    const message = await createMessageRecord({ organization_id: org, channel_id: channel.id, author_id: "someone", text, audience, metadata: { project_note: true, ...metadata } } as any);
    await insertWorkEvent(org, "project.note.created", "oak", minutes, { actor_user_id: user, payload: { message_id: message.id } }); return message;
  };
  await write(1, "Gate code changed,\n  call first"); await write(600, "Only for sales", {}, ["sales"]);
  const base = await backgroundAuthContext(org, user), read = async (ctx: any) => ((await runKindPage({ ctx, orgId: org } as any, "activity", { definition: { filter: { match: "all", rules: [] } } as any })) as any).rows.filter((row: any) => row.type === "project.note.created").map((row: any) => row.words || "");
  assert.deepEqual(await read(base), ["Gate code changed, call first", "Only for sales"]);
  assert.deepEqual(await read({ ...base, role: "viewer", userId: "crew_member", user: { roles: {} }, accessProfile: { ...base!.accessProfile, access_role_ids: ["crew_field"] } }), ["Gate code changed, call first", ""]);
});

test("activity: a project and a contact show their own lines and nobody else's", async () => {
  const { org, user } = await organization(), { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  const { createContact, saveProjectContacts } = await import("../contacts/records.js"), { runKindPage } = await import("../crm/views.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  for (const [i, id] of ["oak", "elm"].entries()) { await upsertDocument(org, "projects", { id, data: { title: id } }); await insertWorkEvent(org, "invoice.sent", id, i); }
  const contact = await createContact(org, { name: "Priya Shah" });
  await saveProjectContacts(org, "oak", [{ contact_id: contact.id, roles: ["homeowner"] }]);
  const ctx = await backgroundAuthContext(org, user), sent = async (scope: Record<string, string>) => {
    const answer: any = await runKindPage({ ctx, orgId: org, scope } as any, "activity", { definition: { filter: { match: "all", rules: [] } } as any });
    return answer.rows.filter((row: any) => row.type === "invoice.sent").map((row: any) => row.project_id);
  };
  assert.deepEqual((await sent({})).sort(), ["elm", "oak"]);
  assert.deepEqual(await sent({ project_id: "elm" }), ["elm"]);
  assert.deepEqual(await sent({ contact_id: contact.id }), ["oak"]);
  assert.deepEqual(await sent({ contact_id: "contact_nobody" }), []);
});

test("activity: lines about money, and amounts in other lines, need the permission of the money itself", async () => {
  const { org, user } = await organization(), { upsertDocument } = await import("../platform/storage.js"), { insertWorkEvent } = await workEvents();
  await upsertDocument(org, "projects", { id: "oak", data: { title: "Oak Street" } });
  for (const [i, type] of [...ACTIVITY_MONEY, "project.closeout.completed", "lead.instant_estimate.generated", "work.node.completed", "proposal.payment.pay_later", "invoice.sent"].entries())
    await insertWorkEvent(org, type, "oak", i, { payload: { amount_cents: 123456, total_cents: 123456, low_cents: 123456, high_cents: 123456, reason: "Done" } });
  const { runKindPage } = await import("../crm/views.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  const seen = async (permissions: Record<string, boolean>, filter?: unknown) => {
    const base = await backgroundAuthContext(org, user), ctx = { ...base!, permissions: { ...base!.permissions, ...permissions } }, answer: any = await runKindPage({ ctx, orgId: org }, "activity", { definition: { filter: filter || { match: "all", rules: [] } } as any });
    return { types: answer.rows.filter((row: any) => row.project_id === "oak").map((row: any) => row.type), text: JSON.stringify(answer.rows), options: answer.fields.find((field: any) => field.key === "category").options.map((option: any) => option.value) };
  };
  const everything = await seen({}), noMoney = await seen({ view_financials: false }), noPayroll = await seen({ manage_payroll: false, manage_company_settings: false });
  assert.equal(everything.types.length, 8); assert.match(everything.text, /123456/);
  assert.deepEqual(noMoney.types, ["project.closeout.completed", "lead.instant_estimate.generated", "work.node.completed"]);
  assert.doesNotMatch(noMoney.text, /123456/, "no amount in any line"); assert.ok(!noMoney.options.includes("money"));
  assert.deepEqual((await seen({ view_financials: false }, { match: "all", rules: [{ field: "category", operator: "in", value: ["money"] }] })).types, [], "asking for Money is not a way around it");
  assert.deepEqual((await seen({ view_financials: false }, { match: "all", rules: [{ field: "type", operator: "in", value: ["payment.received"] }] })).types, []);
  assert.deepEqual(noPayroll.types.filter((type: string) => type.startsWith("payroll")), []); assert.ok(noPayroll.types.includes("payment.received"));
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
  await request("PUT", `${feed}/settings`, { revision: settings.revision, enabled: false });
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
