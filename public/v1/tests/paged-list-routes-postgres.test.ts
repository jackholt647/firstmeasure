// The paged project and user list routes (docs/architecture/paged-lists.md): what they answer against the whole
// list, what a card leaves out, that a card can never be saved over a project, branch scope before the cut, the
// change event, and how many queries and bytes a page costs. Runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/paged-list-routes-postgres.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

import { queryListedDocuments } from "../platform/list-keys.js";
import { makeProjectData, seededRandom } from "./helpers/paged-list-fixture.js";
import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
const verbose = process.env.POSTGRES_USAGE_VERBOSE === "1";
const FEATURE = "platform.multiple_branches";
let app: any = null;
let storageRoot = "";
let cookie = "";
let csrf = "";
let orgId = "";
const PROJECTS = 200;
const base = () => `/v1/platform/organizations/${orgId}`;

/** A measurement record the size and shape dev's are: most of it is the order's own copy of itself. */
function measurementRecord(index: number) {
  const inner = { id: `m${index}`, faces: "f".repeat(7000), lines: "l".repeat(700) };
  return {
    id: `m${index}`, status: "completed", address: `${index} Measured Way`,
    raw: {
      id: `m${index}`, status: "completed", photos: [{ id: "top_down_thumbnail" }], thumbnail_photo: { id: "top_down_thumbnail" },
      measurement: inner, measurement_project: inner, work_history: [{ note: "w".repeat(3000) }],
      email_events: [{ subject: "e".repeat(600) }], email_state: { sent: true }, qa_history: [{ note: "q".repeat(800) }]
    }
  };
}

before(async () => {
  if (!databaseUrl) return;
  const reset = new pg.Client({ connectionString: databaseUrl });
  await reset.connect();
  await reset.query("DROP SCHEMA IF EXISTS public CASCADE");
  await reset.query("CREATE SCHEMA public");
  await reset.end();
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-paged-routes-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1",
    FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", EMAIL_DELIVERY_MODE: "capture",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), V1_LOG_LEVEL: "error",
    FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: databaseUrl, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "4"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  const registered = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
    phone: nextTestPhone(), email: "paged.owner@example.test", password: "correct horse battery staple",
    name: "Paged Owner", company: "Paged Org", organization_id: "org_paged"
  } });
  assert.equal(registered.statusCode, 201, registered.body);
  const setCookie = registered.headers["set-cookie"];
  const cookies = (Array.isArray(setCookie) ? setCookie : [String(setCookie)]).map((value) => value.split(";")[0]!);
  cookie = cookies.join("; ");
  csrf = decodeURIComponent((cookies.find((value) => value.startsWith("fm_platform_session_csrf=")) ?? "").split("=").slice(1).join("="));
  orgId = String(registered.json().organization.id);
  await enableExpandedPlatformFixture(orgId, { [FEATURE]: true });
  const storage = await import("../platform/storage.js");
  const random = seededRandom(11);
  for (let i = 0; i < PROJECTS; i++) {
    const data = makeProjectData(random, i);
    if (i % 5) { data.measurement_project = measurementRecord(i); data.measurement = i % 7 ? measurementRecord(i) : { ...measurementRecord(i), status: "queued" }; }
    await storage.upsertDocument(orgId, "projects", { id: `project_r${String(i).padStart(3, "0")}`, data }, { contactsProjection: true } as any);
  }
  for (const [id, name] of [["scranton", "Scranton"], ["erie", "Erie"]]) await storage.upsertDocument(orgId, "branch", { id, data: { name } });
  for (let i = 0; i < 23; i++) {
    const branch = ["default", "scranton", "erie"][i % 3]!;
    await storage.upsertDocument(orgId, "users", { id: `person_${i}`, data: { name: `Person ${String.fromCharCode(97 + (i * 7) % 26)}${i}`, email: `p${i}@example.test`, status: "active", branch_id: branch, ...(i % 5 === 0 ? { branch_ids: [branch, "erie"] } : {}) } });
  }
  await storage.flushProjectListChanges();
  (await import("../platform/company-cache.js")).resetCompanyCacheForTests();
});

after(async () => {
  if (!app) return;
  await app.close();
  await closePlatformFixtureStores();
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  await (await import("../work/storage.js")).closeWorkDatabase();
  await closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function send(method: string, url: string, payload?: unknown) {
  return await app.inject({ method, url, ...(payload ? { payload } : {}), headers: { cookie, ...(method === "GET" ? {} : { "x-platform-csrf": csrf }) } }) as { statusCode: number; body: string; json(): any };
}
async function get(url: string) {
  const response = await send("GET", url);
  assert.equal(response.statusCode, 200, `${url}: ${response.body}`);
  return response.json();
}
async function walk(query: string, limit: number) {
  const documents: any[] = [];
  let after = "", total = -1, pages = 0;
  do {
    const page = await get(`${base()}/projects?limit=${limit}&count=1${query}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    assert.equal(page.paged, true);
    assert.ok(page.documents.length <= limit);
    if (page.next) assert.equal(page.documents.length, limit, "a page before the last is full");
    documents.push(...page.documents); after = page.next ?? ""; total = page.total; pages += 1;
  } while (after);
  return { documents, total, pages };
}
const ids = (documents: any[]) => documents.map((document) => String(document.id));

test("the paged project list is the whole list, filtered, ordered and cut", { skip: !databaseUrl }, async () => {
  const whole = (await get(`${base()}/projects`)).documents as any[];
  assert.equal(whole.length, PROJECTS);
  for (const [query, options] of [["", { includeHidden: true }], ["&hide_drafts=1", {}], ["&search=maple", { includeHidden: true, search: "maple" }], ["&search=SMITH&hide_drafts=1", { search: "SMITH" }]] as const) {
    const expected = queryListedDocuments("projects", whole, { ...options, limit: 500, count: true });
    for (const limit of [7, 60, 500]) {
      const paged = await walk(query, limit);
      assert.deepEqual(ids(paged.documents), ids(expected.documents), `${query} by ${limit}`);
      assert.equal(paged.total, expected.total);
    }
    // A numbered page, as Tiles asks for it.
    const third = await get(`${base()}/projects?limit=25&page=3&count=1${query}`);
    assert.deepEqual(ids(third.documents), ids(expected.documents).slice(50, 75));
    assert.equal(third.unfiltered, queryListedDocuments("projects", whole, { includeHidden: true, limit: 1, count: true }).total);
  }
  // Only the projects named, where the list has a row for them.
  const listed = ids(queryListedDocuments("projects", whole, { includeHidden: true, limit: 500 }).documents);
  const some = [listed[3]!, listed[40]!, "project_missing"];
  assert.deepEqual(ids((await get(`${base()}/projects?limit=100&ids=${some.join(",")}`)).documents).sort(), some.slice(0, 2).sort());
});

test("a card is the project without what no list shows, and can never be saved over it", { skip: !databaseUrl }, async () => {
  const whole = new Map<string, any>(((await get(`${base()}/projects`)).documents as any[]).map((document) => [String(document.id), document]));
  const cards = (await get(`${base()}/projects?limit=500&view=card`)).documents as any[];
  assert.ok(cards.length > 100);
  let same = 0, shortened = 0;
  for (const card of cards) {
    const full = whole.get(String(card.id));
    const { measurement, measurement_project, ...rest } = card.data;
    const { measurement: fullMeasurement, measurement_project: fullProject, ...fullRest } = full.data;
    assert.deepEqual(rest, fullRest, "everything but the measurement records is the project's");
    assert.deepEqual({ revision: card.revision, updated_at: card.updated_at }, { revision: full.revision, updated_at: full.updated_at });
    if (!fullProject) { assert.equal(measurement_project, undefined); continue; }
    shortened += 1;
    const { raw, ...top } = measurement_project;
    const { raw: fullRaw, ...fullTop } = fullProject;
    assert.deepEqual(top, fullTop);
    if (fullRaw && typeof fullRaw === "object") {
      const kept = Object.fromEntries(Object.entries(fullRaw).filter(([key]) => !["measurement", "measurement_project", "work_history", "email_events", "email_state", "qa_history", "qa_threads"].includes(key)));
      assert.deepEqual(raw, { ...kept, _card_view: true });
    } else assert.deepEqual(raw, fullRaw);
    if (JSON.stringify(fullMeasurement) === JSON.stringify(fullProject)) { same += 1; assert.deepEqual(measurement, { _same_as: "measurement_project" }); }
    else { assert.equal(measurement._same_as, undefined); assert.equal(measurement.status, fullMeasurement.status); }
  }
  assert.ok(same > 50 && shortened > same);

  const card = cards.find((entry) => entry.data.measurement?._same_as);
  const before = whole.get(String(card.id));
  for (const [method, data] of [["PATCH", { measurement_project: card.data.measurement_project }], ["PATCH", { measurement: card.data.measurement }], ["PUT", card.data]] as const) {
    const refused = await send(method, `${base()}/projects/${card.id}`, { data });
    assert.equal(refused.statusCode, 400, refused.body);
    assert.equal(refused.json().error?.code ?? refused.json().code ?? refused.json().error, "project_card_copy", refused.body);
  }
  assert.deepEqual((await get(`${base()}/projects/${card.id}`)).document.data, before.data, "the stored project is untouched");
});

test("a project write tells open pages which project changed", { skip: !databaseUrl }, async () => {
  const storage = await import("../platform/storage.js");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const seen = async () => (await client.query("SELECT payload FROM platform_realtime_events WHERE organization_id = $1 AND topic = $2 ORDER BY seq", [orgId, storage.PROJECT_LIST_CHANGED_TOPIC])).rows.map((row) => row.payload);
    const start = (await seen()).length;
    const saved = await send("PATCH", `${base()}/projects/project_r001`, { data: { title: "Changed once" } });
    assert.equal(saved.statusCode, 200, saved.body);
    await send("PATCH", `${base()}/projects/project_r002`, { data: { title: "Changed too" } });
    await storage.flushProjectListChanges();
    const events = (await seen()).slice(start);
    assert.deepEqual(events.map((payload) => [...payload.ids].sort()), [["project_r001", "project_r002"]], "one event for the writes of a second");
  } finally { await client.end(); }
});

test("who may see a user is decided before the page is cut", { skip: !databaseUrl }, async () => {
  const storage = await import("../platform/storage.js");
  const { pagedCollectionList } = await import("../platform/api.js");
  const { scopeUsers } = await import("../workforce/branch-guards.js");
  const structure = await (await import("../workforce/organization-structure.js")).resolveOrganizationStructure(orgId);
  const as = async (userId: string, permissions: Record<string, boolean>) => {
    const document = await storage.readDocument(orgId, "users", userId);
    return {
      orgId, userId, role: "member", permissions, user: document.data, userDocument: document, branchId: String(document.data.branch_id || "default"),
      identity: {}, organization: {}, identityId: "", csrfToken: "", accessProfile: { roles: [] },
      capabilities: { effectiveByKey: { [FEATURE]: true, "platform.expanded_access": true } },
      applicationAccess: { management: { enabled: true, role_id: "", permissions } }, organizationStructure: structure, scopedAccessGrants: []
    } as any;
  };
  const everyone = await storage.listDocuments(orgId, "users");
  for (const [userId, permissions, query] of [
    ["person_1", {}, {}], ["person_2", {}, {}], ["person_0", {}, {}], ["person_1", { view_all_branches: true }, {}],
    ["person_1", { view_all_branches: true }, { branch_ids: "erie" }], ["person_1", {}, { search: "person" }]
  ] as Array<[string, Record<string, boolean>, Record<string, string>]>) {
    const ctx = await as(userId, permissions);
    const allowed = new Set(scopeUsers(ctx, everyone, query).map((row: any) => String(row.id)));
    const expected = ids(queryListedDocuments("users", everyone.filter((row: any) => allowed.has(String(row.id))), { limit: 500, search: query.search ?? "" }).documents);
    assert.ok(expected.includes(userId), "a person always sees themselves");
    const seen: string[] = [];
    let after = "", total = -1;
    do {
      const page: any = await pagedCollectionList(ctx, orgId, "users", { ...query, limit: "4", count: "1", ...(after ? { after } : {}) });
      if (page.next) assert.equal(page.documents.length, 4, "no page is short because rows were removed after the cut");
      seen.push(...ids(page.documents)); after = page.next ?? ""; total = page.total;
    } while (after);
    assert.deepEqual(seen, expected, `${userId} ${JSON.stringify(permissions)} ${JSON.stringify(query)}`);
    assert.equal(total, expected.length);
    if (!permissions.view_all_branches) assert.ok(expected.length < everyone.length, "the fixture has people this viewer may not see");
  }
});

// Measured 2026-12-04 on this fixture (200 projects whose measurement records are the size dev's are). The whole
// list: 5 queries and 6.6 MB. A first page of 200 cards with its counts: 9 queries and 139 KB; a Tiles page of 25: 9
// queries and 18 KB. Saving one project: 21 checkouts, none of them a list statement.
test("a page of the project list costs a few queries and a fraction of the bytes", { skip: !databaseUrl }, async () => {
  const { measurePostgresUsage } = await import("../src/database/postgres.js");
  const measure = async (url: string) => {
    await send("GET", url);
    const { result, usage } = await measurePostgresUsage(() => send("GET", url), { keepStatements: verbose });
    assert.equal(result.statusCode, 200, result.body);
    if (verbose) for (const statement of usage.statements || []) console.log(`  ${statement.slice(0, 160)}`);
    return { queries: usage.queries, checkouts: usage.acquisitions, bytes: Buffer.byteLength(result.body) };
  };
  const whole = await measure(`${base()}/projects`);
  const first = await measure(`${base()}/projects?limit=200&count=1&view=card&hide_drafts=1`);
  const tiles = await measure(`${base()}/projects?limit=25&page=2&count=1&view=card&hide_drafts=1`);
  console.log(`project list, ${PROJECTS} projects: whole ${JSON.stringify(whole)}, first page of cards ${JSON.stringify(first)}, a Tiles page ${JSON.stringify(tiles)}`);
  // What every request reads (the session, the identity, the company version), then the list's own check, the page
  // and its count; with a search or the drafts rule in force, the check and the count again for the unfiltered number.
  assert.ok(first.queries <= whole.queries + 4 && first.queries <= 10, JSON.stringify({ first, whole }));
  assert.ok(tiles.queries <= first.queries, JSON.stringify({ first, tiles }));
  assert.ok(first.bytes * 8 < whole.bytes, JSON.stringify({ first, whole }));
  assert.ok(tiles.bytes * 40 < whole.bytes, JSON.stringify({ tiles, whole }));

  // Saving a project writes its list keys in the statement that writes the project: no query more than before.
  const patch = async (title: string) => send("PATCH", `${base()}/projects/project_r003`, { data: { title } });
  await patch("warm");
  const saved = await measurePostgresUsage(() => patch("measured"), { keepStatements: true });
  assert.equal(saved.result.statusCode, 200, saved.result.body);
  console.log(`saving one project: ${saved.usage.queries} pooled queries, ${saved.usage.acquisitions} checkouts`);
  assert.deepEqual((saved.usage.statements || []).filter((statement) => /platform_list_/.test(statement)), [], "no list statement beside the write");
  assert.ok(saved.usage.acquisitions <= 23, `saving one project: ${saved.usage.acquisitions} checkouts`);
  await (await import("../platform/storage.js")).flushProjectListChanges();
});

// Measured on dev 2026-12-04 (organization of 424 demo projects): a card was 43 KB, 25 KB of it the report's
// `language_snapshot` inside the order's manifest and 3 KB the plan records inside `work_projection`. This project
// carries both at those sizes, once with the manifest under `raw.manifest` and once with it flat in `raw`.
test("a card of a project with a full measurement project and work projection is a few KB", { skip: !databaseUrl }, async () => {
  const storage = await import("../platform/storage.js");
  const { projectListedDocument, PROJECT_CARD_OMITTED } = await import("../platform/list-keys.js");
  const manifest = {
    id: "order-full", status: "completed", address: "1 Full Way", lat: 30.1, lng: -97.1, project_type: "residential",
    pins: [{ lat: 30.1, lng: -97.1 }], components: { roof: true }, artifacts: { report_url: "/v1/firstmeasure/projects/order-full/artifacts/Report.pdf" },
    timestamps: { created_at: "2026-11-01T10:00:00Z", completed_at: "2026-11-01T12:00:00Z" }, delivery: { status: "released" },
    language_snapshot: { locale: "en", report_dictionary: Object.fromEntries(Array.from({ length: 520 }, (unused, i) => [`report_label_${i}`, `Eave Drip Edge (${i} ft) label text`])) },
    pdf_sync: { state: "s".repeat(220) }, audit: { by: "a".repeat(90) }, work_history: [{ note: "w".repeat(3000) }]
  };
  const record = (flat: boolean) => ({
    id: "order-full", project_id: "order-full", folder: "order-full", status: "completed", report_mode: "full", submitted_at: "2026-11-01T10:00:00Z",
    report_url: "/v1/firstmeasure/projects/order-full/artifacts/Report.pdf",
    raw: flat ? { ...manifest, folder: "order-full" } : { id: "order-full", folder: "order-full", status: "completed", manifest }
  });
  const instance = (n: number) => ({ plan_id: `plan_${n}`, template_id: "tpl_roof", sales: n === 0, outcome: "", category_ids: ["sales"], source_type: "scope", status: n ? "completed" : "active",
    title: `Scope ${n}`, color: "#336699", started_at: "2026-11-01T10:00:00Z", completed_at: "", canceled_at: "", stage_id: "stage_1", stage_title: "Estimate", stage_color: "#336699", stage_entered_at: "2026-11-02T10:00:00Z" });
  const node = (n: number) => ({ id: `node_${n}`, plan_id: "plan_0", title: `Stage ${n}`, status: "active", terminology_key: "work.stage", metadata: { note: "n".repeat(200) } });
  const plan = (n: number) => ({ id: `plan_${n}`, project_id: "project_full", template_id: "tpl_roof", status: n ? "completed" : "active", title: `Scope ${n}`, metadata: { board_color: "#336699", settings: "p".repeat(1400) } });
  const work_projection = {
    project_id: "project_full", plans: [plan(0), plan(1)], instances: [instance(0), instance(1)], active_instances: [instance(0)],
    lifecycle: { state: "sold", sold_at: "2026-11-03T10:00:00Z" }, active_phases: [node(1)], active_stages: [node(2)], primary_phase: node(1), primary_stage: node(2), completed: false
  };
  const ids = ["project_full", "project_full_flat"];
  try {
    for (const id of ids) {
      const measurement = record(id.endsWith("flat"));
      await storage.upsertDocument(orgId, "projects", { id, data: {
        title: "1 Full Way", address: "1 Full Way, Austin, TX 78701", created_at: "2026-11-01T10:00:00Z", has_report: true, measurement_project_id: `order-${id}`,
        measurement_project: { ...measurement, id: `order-${id}` }, measurement: { ...structuredClone(measurement), id: `order-${id}` }, work_projection: { ...work_projection, project_id: id }
      } });
    }
    for (const id of ids) {
      const whole = (await get(`${base()}/projects/${id}`)).document;
      const answer = await send("GET", `${base()}/projects?limit=5&view=card&ids=${id}`);
      assert.equal(answer.statusCode, 200, answer.body);
      const [card] = answer.json().documents as any[];
      const wholeBytes = Buffer.byteLength(JSON.stringify(whole)), cardBytes = Buffer.byteLength(JSON.stringify(card));
      console.log(`card of ${id}: ${cardBytes} bytes of ${wholeBytes}`);
      assert.ok(wholeBytes > 60_000, `the fixture is as large as dev's: ${wholeBytes}`);
      assert.ok(cardBytes < 5_000, `a card is a few KB: ${cardBytes}`);

      // What the lists read stays: the instances and lifecycle, the order's files, place and status.
      assert.deepEqual(card.data.work_projection, { project_id: id, instances: work_projection.instances, active_instances: work_projection.active_instances, lifecycle: work_projection.lifecycle, completed: false, _card_view: true });
      assert.deepEqual(card.data.measurement, { _same_as: "measurement_project" });
      const kept = id.endsWith("flat") ? card.data.measurement_project.raw : card.data.measurement_project.raw.manifest;
      assert.deepEqual({ artifacts: kept.artifacts, pins: kept.pins, status: kept.status, timestamps: kept.timestamps }, { artifacts: manifest.artifacts, pins: manifest.pins, status: "completed", timestamps: manifest.timestamps });
      assert.equal(kept.language_snapshot, undefined);
      // The database's card is the card the shared rule describes, plus the marks.
      const expected: any = projectListedDocument(whole, PROJECT_CARD_OMITTED);
      expected.data = { ...expected.data, work_projection: { ...expected.data.work_projection, _card_view: true },
        measurement_project: { ...expected.data.measurement_project, raw: { ...expected.data.measurement_project.raw, _card_view: true } } };
      assert.deepEqual(card.data, expected.data);

      // A card's work projection is never saved, alone or with the rest of the card.
      for (const [method, data] of [["PATCH", { work_projection: card.data.work_projection }], ["PUT", { ...card.data, measurement: undefined, measurement_project: undefined }]] as const) {
        const refused = await send(method, `${base()}/projects/${id}`, { data });
        assert.equal(refused.statusCode, 400, refused.body);
        assert.match(refused.body, /project_card_copy/);
      }
      assert.deepEqual((await get(`${base()}/projects/${id}`)).document.data, whole.data, "the stored project is untouched");
    }
  } finally {
    for (const id of ids) await storage.deleteDocument(orgId, "projects", id).catch(() => undefined);
    await storage.flushProjectListChanges();
  }
});
