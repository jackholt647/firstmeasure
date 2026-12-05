// Paged lists on PostgreSQL (docs/architecture/paged-lists.md): a page cut by the database equals the same cut of
// the whole list, pages never repeat or skip a document that did not change, documents stored without list keys are
// repaired on the next read, and every list query uses the list index at 20,000 projects in one organization and
// 2,000 organizations. Runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/paged-lists-postgres.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

import { makeProjectData, makeUserData, seededRandom } from "./helpers/paged-list-fixture.js";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
const skip = databaseUrl ? false : "TEST_POSTGRES_URL is not set";
const ORG = "org_paged";
let storageRoot = "";
let storage: typeof import("../platform/storage.js");
let postgres: typeof import("../platform/storage_postgres.js");
let keys: typeof import("../platform/list-keys.js");
let db: pg.Client;

before(async () => {
  if (!databaseUrl) return;
  db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  await db.query("DROP SCHEMA IF EXISTS public CASCADE");
  await db.query("CREATE SCHEMA public");
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-paged-lists-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), V1_LOG_LEVEL: "error",
    FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: databaseUrl, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "4"
  });
  storage = await import("../platform/storage.js");
  postgres = await import("../platform/storage_postgres.js");
  keys = await import("../platform/list-keys.js");
  await storage.createOrganization({ id: ORG, name: "Paged Org" });
  const random = seededRandom(20261204);
  for (let i = 0; i < 160; i++) await storage.upsertDocument(ORG, "projects", { id: `project_p${String(i).padStart(3, "0")}`, data: makeProjectData(random, i) }, { contactsProjection: true });
  for (let i = 0; i < 45; i++) await storage.upsertDocument(ORG, "users", { id: `user_u${String(i).padStart(3, "0")}`, data: makeUserData(random, i) });
});

after(async () => {
  if (!databaseUrl) return;
  await db.end();
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  await closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

/** Every document of the collection as stored, with the row's write time (what PostgreSQL orders by) as `updated_at`. */
async function wholeList(collection: string) {
  const rows = await db.query(`SELECT document, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
    FROM platform_documents WHERE organization_id = $1 AND collection = $2`, [ORG, collection]);
  return rows.rows.map((row) => ({ ...row.document, updated_at: row.at }));
}
async function walk(collection: string, query: Record<string, unknown>, onPage?: (page: number) => Promise<void>) {
  const documents: any[] = [];
  let after: string | undefined, total: number | undefined, pages = 0;
  do {
    const page = await storage.queryDocuments(ORG, collection, { ...query, ...(after ? { after } : {}), count: !after });
    if (!after) total = page.total;
    documents.push(...page.documents);
    after = page.next ?? undefined;
    pages += 1;
    if (onPage) await onPage(pages);
    assert.ok(pages < 2000, "the list must end");
  } while (after);
  return { documents, total, pages };
}
function wholeQuery(collection: string, documents: any[], query: Record<string, unknown>) {
  return keys.queryListedDocuments(collection, documents, { ...query, limit: 500, count: true });
}

test("a paged list equals the same filter and order over the whole list", { skip }, async () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["projects", {}], ["projects", { includeHidden: true }], ["projects", { search: "maple" }], ["projects", { search: "SMITH" }],
    ["projects", { search: "555" }], ["projects", { search: "no such text anywhere" }], ["projects", { tags: ["branch:north"] }],
    ["projects", { tags: ["branch:north", "branch:default"], search: "oak", includeHidden: true }],
    ["users", {}], ["users", { search: "an" }], ["users", { tags: ["branch:north"] }], ["users", { tags: ["branch:south"], alwaysIds: ["user_u003"] }],
    ["users", { tags: [], alwaysIds: ["user_u007"] }]
  ];
  for (const [collection, query] of cases) {
    const expected = wholeQuery(collection, await wholeList(collection), query);
    for (const limit of [1, 7, 50, 500]) {
      if (limit === 1 && expected.documents.length > 60) continue;
      const got = await walk(collection, { ...query, limit });
      const label = `${collection} ${JSON.stringify(query)} limit ${limit}`;
      assert.deepEqual(got.documents.map((document) => document.id), expected.documents.map((document) => document.id), label);
      assert.equal(got.total, expected.total, label);
      assert.equal(got.pages, Math.max(1, Math.ceil(expected.documents.length / limit)), `${label}: no empty last page`);
    }
  }
  // The fixture has what the cases are for.
  const projects = await wholeList("projects");
  const all = wholeQuery("projects", projects, { includeHidden: true });
  assert.ok(all.total! < projects.length, "some projects share an order and are one row");
  const sortKeys = projects.map((document) => keys.documentListDeriver("projects")!.derive(document).sort);
  assert.ok(new Set(sortKeys).size < sortKeys.length - 10, "many projects tie on the sort key");
});

test("a numbered page is the same slice, and a page carries whole documents unless fields are left out", { skip }, async () => {
  const projects = await wholeList("projects");
  const expected = wholeQuery("projects", projects, {}).documents;
  const third = await storage.queryDocuments(ORG, "projects", { limit: 25, offset: 50 });
  assert.deepEqual(third.documents.map((document) => document.id), expected.slice(50, 75).map((document) => document.id));
  const stored = new Map((await storage.listDocuments(ORG, "projects")).map((document) => [document.id, document]));
  for (const document of third.documents) assert.deepEqual(document, stored.get(document.id));
  const left = { omitSame: [["measurement", "measurement_project"]] as Array<[string, string]>,
    omitPaths: [["data", "measurement_project", "raw", "work_history"], ["data", "measurement", "raw", "work_history"], ["data", "contacts"], ["data", "address", "not", "there"], ["data", "nothing"]] };
  const slim = await storage.queryDocuments(ORG, "projects", { limit: 500, includeHidden: true, ...left });
  let same = 0, different = 0;
  for (const document of slim.documents as any[]) {
    const whole = stored.get(document.id)! as any;
    assert.deepEqual(document, keys.projectListedDocument(whole, left), String(document.id));
    assert.equal(document.data.contacts, undefined);
    assert.equal(document.data.measurement_project?.raw?.work_history, undefined);
    const noted = document.data.measurement?._same_as === "measurement_project";
    if (whole.data.measurement && noted) same += 1;
    if (whole.data.measurement && !noted) { different += 1; assert.notDeepEqual(whole.data.measurement, whole.data.measurement_project); }
  }
  assert.ok(same > 10 && different > 0, `${same} second copies left out, ${different} kept because they differ`);
  await assert.rejects(storage.queryDocuments(ORG, "projects", { after: "not-a-cursor" }), /list position/);
  await assert.rejects(storage.queryDocuments(ORG, "proposals", {}), /no paged list/);
  await assert.rejects(storage.queryDocuments("org_missing", "projects", {}), /not found/);
});

test("documents written between pages: nothing unchanged is repeated or skipped", { skip }, async () => {
  const before = wholeQuery("projects", await wholeList("projects"), {}).documents.map((document) => String(document.id));
  const touched = new Set<string>();
  const got = await walk("projects", { limit: 20 }, async (page) => {
    if (page === 2) {
      // One document from a page already read and one from a page still to come are saved again (they move to
      // the front of their ties), one new project arrives, one unread project is deleted.
      for (const id of [before[5]!, before[90]!]) { touched.add(id); await storage.upsertDocument(ORG, "projects", { id, data: { project_notes: "edited between pages" } }); }
      touched.add("project_new_between"); await storage.upsertDocument(ORG, "projects", { id: "project_new_between", data: { title: "Arrived between pages", created_at: "2031-01-01T00:00:00Z" } });
      touched.add(before[120]!); await storage.deleteDocument(ORG, "projects", before[120]!);
    }
  });
  const ids = got.documents.map((document) => String(document.id));
  assert.equal(new Set(ids).size, ids.length, "no document twice");
  const untouched = before.filter((id) => !touched.has(id));
  assert.deepEqual(ids.filter((id) => !touched.has(id)), untouched, "every unchanged document once, in order");
});

test("a document stored without list keys, or under an older rule, is repaired by the next read", { skip }, async () => {
  // Another writer changes a document and its write time without the list columns.
  const target = String(wholeQuery("projects", await wholeList("projects"), {}).documents[3]!.id);
  await db.query(`UPDATE platform_documents SET document = jsonb_set(document, '{data,address}', '"77 Bypassed Writer Way"'), updated_at = now() + interval '1 second'
    WHERE organization_id = $1 AND collection = 'projects' AND id = $2`, [ORG, target]);
  await db.query(`INSERT INTO platform_documents(organization_id, collection, id, document) VALUES ($1, 'projects', 'project_copied_in', $2::jsonb)`,
    [ORG, JSON.stringify({ id: "project_copied_in", data: { title: "Copied in by a script", address: "78 Bypassed Writer Way" }, metadata: {}, revision: 1 })]);
  const found = await walk("projects", { search: "bypassed writer", limit: 10 });
  assert.deepEqual(found.documents.map((document) => document.id).sort(), ["project_copied_in", target].sort());
  // The rule's version changes: every key in the organization is rebuilt.
  await db.query("UPDATE platform_documents SET list_search = 'wrong', list_hidden = true WHERE organization_id = $1 AND collection = 'projects'", [ORG]);
  await db.query("UPDATE platform_list_state SET version = 0 WHERE organization_id = $1 AND collection = 'projects'", [ORG]);
  postgres.resetDocumentListKeyStateForTests();
  const expected = wholeQuery("projects", await wholeList("projects"), { search: "maple" });
  const rebuilt = await walk("projects", { search: "maple", limit: 50 });
  assert.ok(expected.total! > 0);
  assert.deepEqual(rebuilt.documents.map((document) => document.id), expected.documents.map((document) => document.id));
  const stale = await db.query("SELECT (SELECT count(*)::int FROM platform_documents WHERE collection IN ('projects','users') AND list_at IS DISTINCT FROM updated_at) AS n, (SELECT count(*)::int FROM platform_list_stale) AS marks");
  assert.deepEqual(stale.rows[0], { n: 0, marks: 0 });
});

test("list queries use the list index with 20,000 projects in one organization and 2,000 organizations", { skip }, async () => {
  // Rows are written directly with keys shaped like real ones; documents are small because only plans are read.
  await db.query(`INSERT INTO platform_organizations(id, document) SELECT 'org_scale_' || n, jsonb_build_object('id', 'org_scale_' || n, 'name', 'Scale ' || n) FROM generate_series(0, 2000) n`);
  const insert = `INSERT INTO platform_documents(organization_id, collection, id, document, updated_at, list_sort, list_search, list_hidden, list_tags, list_group, list_rank, list_at)
    SELECT o, c, id, jsonb_build_object('id', id, 'data', jsonb_build_object('address', id || ' Scale Street', 'measurement', repeat('x', 400)), 'revision', 1), at,
      lpad((100000000000000000 + 1700000000000 + (n % 5000) * 60000)::text, 18, '0'), id || ' scale street', n % 9 = 0, ARRAY['branch:' || (n % 4)], g,
      lpad((100000000000000000 + 1700000000000 + (n % 4000) * 60000)::text, 18, '0'), at FROM (`;
  await db.query(`${insert} SELECT 'org_scale_0' AS o, 'projects' AS c, 'project_s' || n AS id, n, now() - (n || ' seconds')::interval AS at,
    CASE WHEN n % 50 = 0 THEN 'measurement:m' || (n / 100) ELSE 'platform:project_s' || n END AS g FROM generate_series(1, 20000) n) x`);
  await db.query(`${insert} SELECT 'org_scale_' || (1 + n / 10) AS o, 'projects' AS c, 'project_t' || n AS id, n, now() - (n || ' seconds')::interval AS at,
    'platform:project_t' || n AS g FROM generate_series(0, 19999) n) x`);
  await db.query(`${insert} SELECT 'org_scale_0' AS o, 'users' AS c, 'user_s' || n AS id, n, now() - (n || ' seconds')::interval AS at, '' AS g FROM generate_series(1, 3000) n) x`);
  // Their keys are current: the first read must not rebuild them from these stand-in documents.
  await db.query(`INSERT INTO platform_list_state(organization_id, collection, version) SELECT 'org_scale_' || n, c, $1 FROM generate_series(0, 2000) n, unnest(ARRAY['projects','users']) c`, [keys.documentListDeriver("projects")!.version]);
  assert.equal(keys.documentListDeriver("users")!.version, keys.documentListDeriver("projects")!.version);
  await db.query("ANALYZE platform_documents");
  const first = await postgres.queryDocuments("org_scale_0", "projects", { limit: 50, count: true });
  assert.equal(first.documents.length, 50);
  // 20,000 less the hidden ninth and the rows that lose their group to a newer one.
  const shownInBig = await db.query(`SELECT count(*)::int AS n FROM platform_documents d WHERE organization_id = 'org_scale_0' AND collection = 'projects' AND NOT list_hidden
    AND NOT EXISTS (SELECT 1 FROM platform_documents w WHERE w.organization_id = d.organization_id AND w.collection = d.collection AND w.list_sort IS NOT NULL AND w.list_group <> '' AND w.list_group = d.list_group AND w.id <> d.id
      AND (w.list_rank > d.list_rank OR (w.list_rank = d.list_rank AND (w.updated_at, w.id) < (d.updated_at, d.id))))`);
  assert.equal(first.total, shownInBig.rows[0].n);
  assert.ok(first.total! > 17000 && first.total! < 17800, String(first.total));
  let seen = 0, after: string | null = null;
  do {
    const page: any = await postgres.queryDocuments("org_scale_0", "projects", { limit: 500, ...(after ? { after } : {}) });
    seen += page.documents.length; after = page.next;
  } while (after);
  assert.equal(seen, first.total, "walking every page of 20,000 projects reaches each row once");
  const plans: Array<[string, Record<string, unknown>, RegExp]> = [
    ["first page", { limit: 50 }, /platform_documents_listkeys_idx/],
    ["a later page", { limit: 50, after: first.next! }, /platform_documents_listkeys_idx/],
    ["with drafts", { limit: 50, includeHidden: true }, /platform_documents_listkeys_idx/],
    ["a search", { limit: 50, search: "scale street" }, /platform_documents_listkeys_idx/],
    ["a branch", { limit: 50, tags: ["branch:2"] }, /platform_documents_listkeys_idx/]
  ];
  for (const collection of ["projects", "users"]) {
    for (const [label, query, index] of plans) {
      if (collection === "users" && query.after) continue;
      const plan = await postgres.explainDocumentQueryForTests("org_scale_0", collection, query);
      for (const [kind, text] of Object.entries(plan)) {
        assert.doesNotMatch(text, /Seq Scan on platform_documents/, `${collection} ${label} ${kind}:\n${text}`);
        assert.match(text, /platform_documents_(listkeys|listgroup)_idx|platform_documents_pkey/, `${collection} ${label} ${kind}:\n${text}`);
      }
      assert.match(plan.page, index, `${collection} ${label}:\n${plan.page}`);
      // A page stops at its limit: the plan must not sort the organization's rows.
      assert.doesNotMatch(plan.page, /\bSort\b/, `${collection} ${label}:\n${plan.page}`);
    }
  }
  // A small organization among thousands answers from its own rows.
  const small = await postgres.explainDocumentQueryForTests("org_scale_77", "projects", { limit: 50 });
  assert.doesNotMatch(small.page, /Seq Scan on platform_documents/);
  const page = await postgres.queryDocuments("org_scale_77", "projects", { limit: 50, count: true });
  const shown = await db.query("SELECT count(*)::int AS n FROM platform_documents WHERE organization_id = 'org_scale_77' AND collection = 'projects' AND NOT list_hidden");
  assert.equal(page.total, shown.rows[0].n);
  assert.equal(page.documents.length, shown.rows[0].n);
});
