import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// People, money and documents as kinds of view (docs/architecture/crm.md, "People, money and documents"; GP-790): the
// rows and fields of each, every filter a field takes, who is offered what, and the assistant's tools making one of each.

let app: any = null, storageRoot = "";
let org = "", owner: Client, day: (days: number, hour?: number) => string;
type Client = { raw(method: string, url: string, payload?: unknown): Promise<any>; request(method: string, url: string, payload?: unknown, expected?: number): Promise<any> };
const base = () => `/v1/crm/organizations/${org}`;
const all = (...rules: unknown[]) => ({ match: "all", rules }), rule = (field: string, operator: string, value?: unknown) => ({ field, operator, ...(value === undefined ? {} : { value }) });
const query = (client: Client, collection: string, definition: unknown = {}, expected = 200) => client.request("POST", `${base()}/query`, { collection, definition, limit: 500 }, expected);
const byId = (answer: any) => new Map<string, any>(answer.rows.map((row: any) => [row.id, row]));

/** A session for a user made here with only these permissions, in these branches. */
async function signIn(id: string, items: Record<string, boolean>, data: Record<string, unknown> = {}): Promise<Client> {
  const storage = await import("../platform/storage.js"), { env } = await import("../src/config/env.js");
  const email = `${id}@example.test`, identity = await storage.createIdentity({ email, name: id });
  await storage.addIdentityMembership(String(identity.id), org, id, "member");
  await storage.upsertDocument(org, "users", { id, data: { identity_id: identity.id, name: id, email, status: "active", access_role_ids: [], org_permissions: { level: "member", items }, ...data } });
  const auth = await storage.createAuthSession({ identity_id: identity.id, organization_id: org, user_id: id, role: "member" });
  const signature = createHmac("sha256", env.platformSessionSecret).update(auth.sessionId).digest("base64url");
  return client({ cookie: `fm_platform_session=${auth.sessionId}.${signature}`, "x-platform-csrf": String(auth.session.csrf_token) });
}
function client(headers: Record<string, string>): Client {
  const raw = (method: string, url: string, payload?: unknown) => app.inject({ method, url, payload, headers });
  return { raw, async request(method, url, payload, expected = 200) {
    const response = await raw(method, url, payload);
    if (expected === 200) assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`); else assert.equal(response.statusCode, expected, response.body);
    return response.body ? JSON.parse(response.body) : null;
  } };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-three-kinds-"));
  Object.assign(process.env, {
    NODE_ENV: "test", CONFIG_LIBRARY_SOURCE: "snapshot", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();

  org = `org_three_${Date.now().toString(36)}`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email: `owner-${org}@example.test`, password: "correct horse battery staple", name: "Olive Owner", company: "Three Kinds Co", organization_id: org } });
  assert.ok(response.statusCode < 400, response.body);
  const cookies = [response.headers["set-cookie"]].flat().map((line: any) => String(line).split(";")[0]!);
  owner = client({ cookie: cookies.join("; "), "x-platform-csrf": decodeURIComponent(cookies.find(line => line.startsWith("fm_platform_session_csrf="))!.split("=")[1]!) });
  await enableExpandedPlatformFixture(org, { "platform.money": true, "money.profitability": true, "platform.documents": true, "apps.assistant": true, "platform.multiple_branches": true });

  const { patchOrganization, upsertDocument } = await import("../platform/storage.js"), { updateProjectData } = await import("../platform/project_document_mutation.js"), { receiveLead } = await import("../leads/receive.js");
  await patchOrganization(org, { timezone: "America/New_York" } as any);
  const { localDate, localInstant, addDays, weekdayOf } = await import("../assignees/availability.js");
  const zone = "America/New_York", today = localDate(Date.now(), zone), monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  day = (days, hour = 0) => new Date(localInstant(addDays(monday, days), hour * 60, zone)).toISOString();

  await upsertDocument(org, "branch", { id: "north", data: { name: "North", status: "active" } } as any);
  const person = (id: string, data: Record<string, unknown>) => upsertDocument(org, "users", { id, data: { id, status: "active", access_role_ids: [], email: `${id}@example.test`, ...data } } as any);
  await person("sam", { name: "Sam Ortiz", title: "Estimator", phone: "555-0101", profile: { avatar_media_id: "media_sam" } });
  await person("ana", { name: "Ana Reyes", title: "Roofer" });
  await person("noor", { name: "Noor Haddad", title: "Office", status: "invited", branch_id: "north" });
  const { readOrganizationDepartments, saveDepartmentSettings } = await import("../workforce/departments.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  const start: any = await readOrganizationDepartments(org); boss = await backgroundAuthContext(org, (await owner.request("GET", `${base()}/meta`)).user_id);
  await saveDepartmentSettings(boss, { departments: [...start.departments, { id: "estimating", label: "Estimating", branch_id: "default", role_ids: [], subject_keys: ["organization_user:sam"] }], revision: start.revision, legacy_token: start.legacy_token } as any);
  const { createResourceGroup } = await import("../workforce/storage.js"), { createOrganizationConnection } = await import("../connections/storage.js");
  crew = String((await createResourceGroup(org, { name: "Crew A", kind_id: "crew", branch_id: "default", members: [{ user_id: "ana", role: "member" }] } as any, "sam") as any).id);
  company = String((await createOrganizationConnection(org, { name: "Peak Gutters", connection_kind: "subcontractor" } as any, "sam") as any).id);

  // One lead that is Sam's by its appointment; next week the crew is on the schedule for a day and two half days.
  const lead: any = await receiveLead(org, { project_id: "lead_one", source: { kind: "web_form" }, address: "1 Elm St", title: "Elm St roof", contacts: [{ name: "Ada Park", phone: "555-071-1000" }] } as any);
  assert.ok(lead);
  await updateProjectData(org, "lead_one", data => ({ ...data, events: [
    { id: "ev_visit", title: "Inspection", start_at: day(8, 10), end_at: day(8, 12), status: "scheduled", resource_refs: [{ kind: "organization_user", id: "sam" }] },
    { id: "ev_all_day", title: "Tear off", start_at: day(9, 0), end_at: day(10, 0), status: "scheduled", resource_refs: [{ kind: "resource_group", id: crew }, { kind: "organization_user", id: "ana" }] },
    { id: "ev_gone", title: "Cancelled", start_at: day(10, 8), end_at: day(10, 17), status: "canceled", resource_refs: [{ kind: "organization_user", id: "sam" }] }
  ] }));
  const { saveAvailabilityEntry } = await import("../assignees/availability.js");
  await saveAvailabilityEntry(org, { kind: "block", all_day: false, target: { kind: "assignee", id: "organization_user:sam" }, from: new Date(Date.now() - 3_600_000).toISOString(), until: new Date(Date.now() + 7_200_000).toISOString(), category: "vacation", reason: "Beach" }, boss);

  await (await import("./helpers/financials-fixture.js")).saveFinancialsFixture(org, "sam");

  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString(), signature = { customer: { type: "signature", party: "customer", required: true } };
  const document = (id: string, data: Record<string, unknown>) => upsertDocument(org, "documents", { id, data: { id, organization_id: org, branch_id: "default", project_id: "lead_one", document_type: "proposal", status: "draft", params: {}, output_defs: {}, outputs: {}, delivery: {}, created_by_user_id: "sam", created_at: ago(20), updated_at: ago(1), ...data } } as any);
  const items = [{ id: "a", description: "Roof", amount_cents: 900_000 }, { id: "b", description: "Gutters", amount_cents: 100_000 }];
  await document("doc_waiting", { title: "Elm St proposal", status: "sent", output_defs: signature, params: { scope_items: items }, delivery: { sent_at: ago(9) } });
  await document("doc_discount", { title: "With a discount", status: "viewed", output_defs: signature, params: { scope_items: items, pricing_adjustments: [
    { id: "early", description: "Sign early", expires_at: ago(-5), pricing: { formula: "round(rows_subtotal_cents * -10 / 100)" } }, { id: "late", description: "Ended", expires_at: ago(5), pricing: { formula: "round(rows_subtotal_cents * -50 / 100)" } }] }, delivery: { sent_at: ago(2), first_viewed_at: ago(1) } });
  await document("doc_signed", { title: "Signed one", status: "signed", output_defs: signature, outputs: { customer: { name: "Ada", signed_at: ago(3) } }, delivery: { sent_at: ago(6), signed_at: ago(3) } });
  await document("doc_draft", { title: "Not sent", document_type: "contract" });
  await document("doc_void", { title: "Void", status: "void" });
  await document("doc_private", { title: "Private", department_access: "restricted", department_ids: ["dep_none"] });
});
let crew = "", company = "", boss: any;
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("people: one row per employee, crew and company, with how busy each is", async () => {
  const answer = await query(owner, "people"), rows = byId(answer), field = (key: string) => answer.fields.find((item: any) => item.key === key);
  const sam = rows.get("organization_user:sam"), ana = rows.get("organization_user:ana"), team = rows.get(`resource_group:${crew}`), outside = rows.get(`organization_connection:${company}`);
  assert.deepEqual([sam.assignee_kind, team.assignee_kind, outside.assignee_kind], ["person", "group", "company"]);
  assert.deepEqual([sam.name, sam.title, sam.phone, sam.profile_media_id, sam.account], ["Sam Ortiz", "Estimator", "555-0101", "media_sam", "active"]);
  assert.equal(rows.get("organization_user:noor").account, "invited");
  assert.deepEqual([team.member_ids, team.member_count, ana.group_ids], [["ana"], 1, [`resource_group:${crew}`]]);
  assert.equal(sam.open_leads, 1, "the lead they have an appointment on");
  assert.equal(ana.open_leads, 1, "and the one their crew is on");
  assert.equal(outside.open_leads, 0);
  assert.deepEqual([sam.hours_next_week, sam.jobs_next_week], [2, 1], "a cancelled event is not work");
  assert.deepEqual([ana.hours_next_week, team.hours_next_week], [8, 8], "an all-day job is a day's work, and once for someone named twice");
  assert.equal(sam.next_appointment_title, "Inspection"); assert.equal(sam.next_appointment_at, day(8, 10));
  assert.equal(sam.away, true); assert.ok(Date.parse(sam.away_until) > Date.now()); assert.equal(ana.away, false);
  assert.equal(field("branch_ids").options.length, 2);
  assert.ok(answer.fields.every((item: any) => !item.writable), "nothing is dragged");
});

test("people: working hours that were set are what counts", async () => {
  const { saveAvailabilityEntry, removeAvailabilityEntry } = await import("../assignees/availability.js");
  const hours = Object.fromEntries(["1", "2", "3", "4", "5"].map(weekday => [weekday, [{ start: "08:00", end: "14:00" }]]));
  const entry = await saveAvailabilityEntry(org, { kind: "weekly_hours", target: { kind: "assignee", id: "organization_user:ana" }, days: hours }, boss);
  assert.equal(byId(await query(owner, "people")).get("organization_user:ana").hours_next_week, 6);
  await removeAvailabilityEntry(org, { id: entry.id }, boss);
});

test("people: open to-dos are counted for each person they are for", async () => {
  const before = byId(await query(owner, "people")).get("organization_user:ana").open_todos;
  const made = await owner.request("POST", `/v1/work/organizations/${org}/todos`, { title: "Order drip edge", project_id: "lead_one", assigned_user_ids: ["ana"], due_at: new Date(Date.now() - 86_400_000).toISOString() });
  assert.ok(made.ok);
  const ana = byId(await query(owner, "people")).get("organization_user:ana");
  assert.deepEqual([ana.open_todos, ana.overdue_todos], [before + 1, 1]);
});

test("money: Financials' own records and figures, never a sum", async () => {
  const answer = await query(owner, "money", { sort: [{ key: "open_cents", dir: "desc" }] });
  const { backgroundAuthContext } = await import("../platform/auth.js"), { readRecords } = await import("../financials/reads.js");
  const me = (await owner.request("GET", `${base()}/meta`)).user_id, ctx = await backgroundAuthContext(org, me);
  const real: any = await readRecords(ctx, { limit: 50_000 } as any), rows = byId(answer);
  assert.ok(real.records.length > 5);
  assert.equal(answer.total, real.records.length);
  for (const record of real.records) {
    const row = rows.get(record.id);
    assert.deepEqual([row.amount_cents, row.open_cents || 0, row.state, row.due_date, row.party], [record.amount_cents, record.open_cents, record.state, record.due_date, record.party?.name || ""], record.id);
  }
  assert.equal(answer.value_cents, 0, "a view of money adds nothing up");
  assert.ok(!answer.fields.some((field: any) => field.key === "value_cents"));
  // The one-tap filters are Financials' own lists.
  const { viewKind } = await import("../crm/kinds/index.js"), start: any = viewKind("money")!.start;
  const kept = async (id: string) => (await query(owner, "money", { segments: start.segments, segment: id })).rows.map((row: any) => row.id).sort();
  const listed = async (filters: any) => (await readRecords(ctx, { ...filters, limit: 50_000 } as any) as any).records.map((record: any) => record.id).sort();
  assert.deepEqual(await kept("owed"), await listed({ direction: "in", types: ["invoice", "scheduled"], states: ["due", "partial", "overdue"] }));
  assert.deepEqual(await kept("overdue"), await listed({ direction: "in", types: ["invoice", "scheduled"], states: ["overdue"] }));
  assert.deepEqual(await kept("to_pay"), await listed({ direction: "out", types: ["bill"], states: ["open", "partial", "overdue"] }));
});

test("documents: what the Documents app lists, with status, who it waits for and its amount", async () => {
  const answer = await query(owner, "documents"), rows = byId(answer);
  const listed = (await owner.request("GET", `/v1/documents/organizations/${org}/documents?scope=organization`)).documents.filter((document: any) => document.status !== "void").map((document: any) => document.id).sort();
  assert.deepEqual([...rows.keys()].sort(), listed);
  const waiting = rows.get("doc_waiting");
  assert.deepEqual([waiting.status, waiting.waiting_for, waiting.days_waiting, waiting.amount_cents, waiting.project_title], ["sent", "customer_signature", 9, 1_000_000, "Elm St roof"]);
  assert.equal(waiting.customer, "Ada Park");
  assert.equal(rows.get("doc_discount").amount_cents, 900_000, "a discount that ended is not in it, one still on is");
  const { documentSummary } = await import("../documents/summary.js"), { readDocument } = await import("../platform/storage.js");
  for (const id of ["doc_waiting", "doc_discount"]) assert.equal(rows.get(id).amount_cents, (await documentSummary(org, (await readDocument(org, "documents", id)).data)).total_cents, `${id}: the document's own total`);
  assert.deepEqual([rows.get("doc_signed").status, rows.get("doc_signed").waiting_for, rows.get("doc_signed").days_waiting], ["signed", "", null]);
  assert.deepEqual([rows.get("doc_draft").waiting_for, rows.get("doc_draft").amount_cents], ["", null]);
  assert.ok(!JSON.stringify(answer.rows).includes("Gutters"), "a document's contents are not sent");
  const late = await query(owner, "documents", { filter: all(rule("document_type", "equals", "proposal"), rule("waiting_for", "equals", "customer_signature"), rule("days_waiting", "greater_than", 7)) });
  assert.deepEqual(late.rows.map((row: any) => row.id), ["doc_waiting"]);
});

test("every field of each kind can be filtered, sorted and, where it says so, grouped", async () => {
  for (const kind of ["people", "money", "documents"]) {
    const whole = await query(owner, kind), checks: Array<{ filter: unknown; right: (count: number) => boolean; what: string }> = [];
    const check = (field: any, operator: string, value: unknown, right: (count: number) => boolean) => checks.push({ filter: all(rule(field.key, operator, value)), right, what: `${kind}.${field.key} ${operator} ${value ?? ""}` });
    for (const field of whole.fields) {
      const has = (row: any) => { const value = row[field.key]; return !(value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)); };
      const sample = whole.rows.find(has)?.[field.key], one = Array.isArray(sample) ? sample[0] : sample, exactly = (keeps: (row: any) => boolean) => { const count = whole.rows.filter(keeps).length; return (found: number) => found === count; };
      check(field, "is_present", undefined, exactly(has));
      if (sample === undefined) continue;
      if (["select", "bool", "text"].includes(field.type)) check(field, "equals", one, exactly(row => String(row[field.key]).toLowerCase() === String(one).toLowerCase()));
      if (field.type === "select") assert.ok(field.options.some((option: any) => option.value === one && option.label), `${kind}.${field.key} names ${one}`);
      if (["multi", "user"].includes(field.type)) check(field, "contains", one, found => found >= 1);
      if (["number", "money"].includes(field.type)) check(field, "greater_or_equal", one, exactly(row => has(row) && Number(row[field.key]) >= Number(one)));
      if (field.type === "date") check(field, "after", "now-3650d", exactly(has));
    }
    // One question counts twelve filters, as the one-tap filters do.
    for (let i = 0; i < checks.length; i += 12) {
      const some = checks.slice(i, i + 12), { segments } = await query(owner, kind, { segments: some.map((item, k) => ({ id: `s${k}`, name: `s${k}`, filter: item.filter })) });
      for (const [k, item] of some.entries()) assert.ok(item.right(segments[`s${k}`]), `${item.what}: ${segments[`s${k}`]}`);
    }
    for (const field of whole.fields.filter((item: any) => item.groupable !== false)) {
      const grouped = await query(owner, kind, { group_by: field.key, sort: [{ key: field.key, dir: "desc" }] });
      assert.equal(grouped.groups.reduce((sum: number, group: any) => sum + group.count, 0), whole.total, `${kind} by ${field.key}`);
    }
  }
});

test("who is offered what: money needs its permission, a branch sees its own people, contact details need People", async () => {
  await owner.request("POST", `${base()}/views`, { name: "Overdue", collection: "money", visibility: "everyone", definition: {} });
  const planner = await signIn("planner", { view_projects: true, view_schedule: true });
  const meta = await planner.request("GET", `${base()}/meta`), kinds = meta.collections.map((kind: any) => kind.id);
  assert.ok(!kinds.includes("money")); assert.ok(kinds.includes("people") && kinds.includes("documents"));
  await query(planner, "money", {}, 400);
  assert.ok(!(await planner.request("GET", `${base()}/views`)).views.some((view: any) => view.collection === "money"));
  const people = byId(await query(planner, "people"));
  assert.ok(people.has("organization_user:sam") && !people.has("organization_user:noor"), "another branch's people are not shown");
  assert.equal(people.get("organization_user:sam").email, "", "a planner sees who, not how to reach them");
  assert.ok(!byId(await query(planner, "documents")).has("doc_private"));

  const salesperson = await signIn("seller", { view_projects: true });
  const offered = (await salesperson.request("GET", `${base()}/meta`)).collections.map((kind: any) => kind.id);
  assert.ok(!offered.includes("people") && !offered.includes("money"));
  await query(salesperson, "people", {}, 400);

  const office = await signIn("office", { manage_company_users: true });
  const seen = await query(office, "people"), keys = seen.fields.map((field: any) => field.key);
  assert.equal(byId(seen).get("organization_user:sam").email, "sam@example.test");
  assert.ok(!keys.includes("hours_this_week") && !keys.includes("open_leads"), "how busy someone is needs the schedule and projects");
  assert.ok(seen.rows.every((row: any) => row.assignee_kind === "person" && row.hours_this_week === undefined && row.open_leads === undefined));
});

test("the People view every company starts with, and the assistant's tools making one of each", async () => {
  const views = (await owner.request("GET", `${base()}/views`)).views, shipped = views.find((view: any) => view.preset_key === "people");
  assert.ok(shipped?.pinned); assert.deepEqual(shipped.definition.layouts, ["tiles", "list", "board"]);
  const answer = await owner.request("POST", `${base()}/query`, { view_id: shipped.id, limit: 100 });
  assert.ok(answer.segments.employees >= 3); assert.deepEqual([answer.segments.crews, answer.segments.companies, answer.segments.away], [1, 1, 1]);

  const { crmTools } = await import("../crm/assistant.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  const userId = (await owner.request("GET", `${base()}/meta`)).user_id, ctx = await backgroundAuthContext(org, userId);
  const run: any = { agentId: "assistant", orgId: org, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] };
  const use = (name: string, args: unknown): Promise<any> => crmTools.find(tool => tool.name === name)!.execute(run, args as any) as Promise<any>;
  const make = async (name: string, collection: string, definition: unknown) => {
    const fields = await use("crm_fields", { collection });
    assert.ok(fields.fields.length > 5);
    const saved = await use("crm_save_view", { name, collection, definition: JSON.stringify(definition) });
    assert.ok(saved.ok, JSON.stringify(saved));
    return owner.request("POST", `${base()}/query`, { view_id: saved.view_id, limit: 100 });
  };
  const busy = await make("Employees by department", "people", { layout: "board", group_by: "department_ids", filter: all(rule("assignee_kind", "equals", "person")), columns: ["name", "hours_this_week", "open_leads", "active_jobs"] });
  assert.ok(busy.groups.some((group: any) => group.value === "estimating" && group.count === 1), JSON.stringify(busy.groups));
  assert.ok(busy.rows.every((row: any) => row.assignee_kind === "person"));
  const overdue = await make("Overdue invoices", "money", { filter: all(rule("type", "equals", "invoice"), rule("state", "equals", "overdue")), sort: [{ key: "open_cents", dir: "desc" }] });
  assert.ok(overdue.rows.length); assert.deepEqual(overdue.rows.map((row: any) => row.open_cents), [...overdue.rows.map((row: any) => row.open_cents)].sort((a, b) => b - a));
  const waiting = await make("Waiting a week", "documents", { filter: all(rule("document_type", "equals", "proposal"), rule("waiting_for", "equals", "customer_signature"), rule("days_waiting", "greater_than", 7)) });
  assert.deepEqual(waiting.rows.map((row: any) => row.id), ["doc_waiting"]);
});
