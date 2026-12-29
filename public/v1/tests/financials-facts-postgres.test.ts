// Financials on PostgreSQL with a company of a demo's size: what it answers after writes, and what a read costs once
// the facts are kept (financials/facts.ts). Runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/financials-facts-postgres.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

import { financialsDocuments, TODAY } from "./helpers/financials-fixture.js";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim(), skip = databaseUrl ? false : "needs PostgreSQL";
const org = "org_fin_large", COPIES = Number(process.env.FINANCIALS_COPIES) || 25;
let root = "", client: pg.Client, reads: typeof import("../financials/reads.js"), storage: typeof import("../platform/storage.js");
const auth = { orgId: org, userId: "fin_owner", role: "owner", permissions: { "*": true }, branchId: "default", organization: {}, user: {} } as never, today = TODAY;
const timings: string[] = [];
async function timed<T>(label: string, ask: () => Promise<T>, times = 5) {
  const took: number[] = [];
  let answer!: T;
  for (let run = 0; run < times; run += 1) { const start = performance.now(); answer = await ask(); took.push(performance.now() - start); }
  took.sort((a, b) => a - b);
  timings.push(`${label}: ${took.length > 1 ? `median ${took[Math.floor(took.length / 2)]!.toFixed(0)} ms, best ${took[0]!.toFixed(0)}, worst ${took.at(-1)!.toFixed(0)}` : `${took[0]!.toFixed(0)} ms`}`);
  return answer;
}

before(async () => {
  if (!databaseUrl) return;
  client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  await client.query("DROP SCHEMA IF EXISTS public CASCADE"); await client.query("CREATE SCHEMA public");
  root = await mkdtemp(path.join(os.tmpdir(), "financials-large-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", CONFIG_LIBRARY_SOURCE: "snapshot", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", OPENAI_API_KEY: "", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CRM_STORAGE_ROOT: path.join(root, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: databaseUrl, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "6"
  });
  storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: org, name: "Large Roofing", timezone: "America/New_York" } as never);
  // The fixture's four projects over and over, each project with the reports and measurements a real one carries.
  const report = "r".repeat(60_000), rows: Array<[string, string, string]> = [];
  for (let copy = 0; copy < COPIES; copy += 1) {
    const names = new Set(financialsDocuments().map(([, id]) => id)), rename = (value: unknown): unknown => typeof value === "string" ? names.has(value) ? `${value}_${copy}` : value : Array.isArray(value) ? value.map(rename) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rename(entry)])) : value;
    for (const [collection, id, { metadata, ...data }] of financialsDocuments()) {
      if (collection === "users") continue;
      const key = `${id}_${copy}`;
      rows.push([collection, key, JSON.stringify({ id: key, data: { id: key, ...rename(data) as object, ...(metadata ? { metadata: rename(metadata) } : {}), ...(collection === "projects" ? { report } : {}) }, metadata: rename(metadata || {}), revision: 1, created_at: "2026-07-01T00:00:00.000Z", updated_at: "2026-07-01T00:00:00.000Z" })]);
    }
  }
  for (let start = 0; start < rows.length; start += 500) {
    const part = rows.slice(start, start + 500);
    await client.query("INSERT INTO platform_documents (organization_id, collection, id, document) SELECT $1, * FROM unnest($2::text[], $3::text[], $4::jsonb[])", [org, part.map((row) => row[0]), part.map((row) => row[1]), part.map((row) => row[2])]);
  }
  await client.query("ANALYZE platform_documents");
  timings.push(`${COPIES * 4} projects, ${rows.length} documents`);
  reads = await import("../financials/reads.js");
}, { timeout: 300_000 });
after(async () => {
  if (!databaseUrl) return;
  console.log(timings.join("\n"));
  await client.end();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

test("the company is the sum of its projects, and one project read alone says the same", { skip }, async () => {
  const company = await timed("company summary, first read in a process", () => reads.readSummary(auth, { today }), 1);
  await timed("company summary", () => reads.readSummary(auth, { today }));
  const list = await timed("records, first page and view counts", () => reads.readRecords(auth, { today, direction: "in", types: ["invoice", "scheduled"], states: ["due", "partial", "overdue"], sort: "due", dir: "asc", limit: 50 }));
  await timed("attention", () => reads.readAttentionList(auth, { today }));
  const jobs = await timed("jobs", () => reads.readJobs(auth, { today }));
  await timed("cash flow", () => reads.readCashFlow(auth, { today, from: "2026-07-01", through: "2026-07-31" }));
  const project = await timed("project summary", () => reads.readSummary(auth, { today, project_id: "fin_maple_0" }));
  await timed("project records", () => reads.readRecords(auth, { today, project_id: "fin_maple_0" }));
  await timed("one record", () => reads.readRecordDetail(auth, "invoice:inv_1002_0", { today }));
  assert.equal(project.figures.owed_cents, 500_000);
  assert.equal(company.figures.owed_cents, 2_239_000 * COPIES);
  assert.equal(list.totals.open_cents, company.figures.owed_cents);
  assert.equal(jobs.totals.owed_cents, company.figures.owed_cents);
  const row = jobs.items.find((item) => item.id === "fin_maple_0") || (await reads.readJobs(auth, { today, project_id: "fin_maple_0" })).items[0]!;
  assert.deepEqual([row.owed_cents, row.collected_cents, row.cost_cents], [project.figures.owed_cents, project.figures.collected_cents, (project.figures as { cost_cents: number | null }).cost_cents]);
});

test("a write shows in the next read, whichever process made it", { skip }, async () => {
  const owed = async () => (await reads.readSummary(auth, { today })).figures.owed_cents, start = await owed();
  const invoice = (project_id: string, total_cents: number) => ({ id: "inv_new", data: { id: "inv_new", project_id, total_cents, status: "due", due_date: "2026-07-30", obligation_ids: [], created_at: "2026-07-15T00:00:00.000Z" }, metadata: { project_id } });
  await storage.upsertDocument(org, "payment_invoices", invoice("fin_maple_1", 12_300));
  assert.equal(await timed("company summary after a write", owed, 1), start + 12_300);
  // Another process: this one is told nothing and only finds the document changed.
  await client.query("UPDATE platform_documents SET document = jsonb_set(document, '{data,total_cents}', '45600'), updated_at = clock_timestamp() WHERE organization_id = $1 AND collection = 'payment_invoices' AND id = 'inv_new'", [org]);
  assert.equal(await owed(), start + 45_600);
  await client.query("UPDATE platform_documents SET document = jsonb_set(document, '{data,project_id}', '\"fin_cedar_1\"'), updated_at = clock_timestamp() WHERE organization_id = $1 AND collection = 'payment_invoices' AND id = 'inv_new'", [org]);
  const cedar = async () => (await reads.readJobs(auth, { today, q: "408 Cedar", limit: 500 })).items.find((item) => item.id === "fin_cedar_1")!.owed_cents, one = async (id: string) => (await reads.readSummary(auth, { today, project_id: id })).figures.owed_cents;
  assert.equal(await cedar(), await one("fin_cedar_1"), "moved to another project, on both");
  assert.equal(await one("fin_maple_1"), 500_000);
  await client.query("DELETE FROM platform_documents WHERE organization_id = $1 AND collection = 'payment_invoices' AND id = 'inv_new'", [org]);
  assert.equal(await owed(), start);
  // A project in the trash takes its money out of the company, and brings it back.
  await storage.upsertDocument(org, "projects", { id: "fin_maple_1", data: { deleted_at: "2026-07-15T00:00:00.000Z" } });
  assert.equal(await owed(), start - 500_000);
  await storage.upsertDocument(org, "projects", { id: "fin_maple_1", data: { deleted_at: null } });
  assert.equal(await owed(), start);
});

test("a project read opens its own documents through an index", { skip }, async () => {
  const plan = (await client.query(`EXPLAIN SELECT collection, document FROM platform_documents WHERE organization_id = '${org}' AND collection IN ('payment_invoices', 'payment_obligations') AND (COALESCE(document->'data'->>'project_id', document->'metadata'->>'project_id', '')) = 'fin_maple_0'`)).rows.map((row) => String(row["QUERY PLAN"])).join("\n");
  assert.match(plan, /platform_documents_project_idx/);
  assert.deepEqual((await storage.listProjectDocuments(org, "fin_maple_0", ["payment_invoices"])).map((row) => row.document.id).sort(), ["inv_1001_0", "inv_1002_0", "inv_1003_0"]);
});
