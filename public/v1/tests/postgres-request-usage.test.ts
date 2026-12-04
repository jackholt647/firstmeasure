// Locks how many PostgreSQL pool checkouts ordinary authenticated requests
// make. On 2026-12-04 dev became unusable because each request made ~170
// checkouts against a 4-connection pool. Runs only on PostgreSQL:
//   node tests/run-embedded-postgres.mjs tests/postgres-request-usage.test.ts
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import pg from "pg";

import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
const verbose = process.env.POSTGRES_USAGE_VERBOSE === "1";
let app: any = null;
let storageRoot = "";
let cookie = "";
let orgId = "";

before(async () => {
  if (!databaseUrl) return;
  const reset = new pg.Client({ connectionString: databaseUrl });
  await reset.connect();
  await reset.query("DROP SCHEMA IF EXISTS public CASCADE");
  await reset.query("CREATE SCHEMA public");
  await reset.end();
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-pg-usage-"));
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
    phone: nextTestPhone(), email: "usage.owner@example.test", password: "correct horse battery staple",
    name: "Usage Owner", company: "Usage Org", organization_id: "org_usage"
  } });
  assert.equal(registered.statusCode, 201, registered.body);
  const setCookie = registered.headers["set-cookie"];
  cookie = (Array.isArray(setCookie) ? setCookie : [String(setCookie)]).map((value) => value.split(";")[0]).join("; ");
  orgId = String(registered.json().organization.id);
  await enableExpandedPlatformFixture(orgId);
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

async function measure(url: string) {
  const { measurePostgresUsage } = await import("../src/database/postgres.js");
  // The first call warms per-process schema checks and caches.
  await app.inject({ method: "GET", url, headers: { cookie } });
  const { result, usage } = await measurePostgresUsage(async () => (await app.inject({ method: "GET", url, headers: { cookie } })) as { statusCode: number; body: string }, { keepStatements: verbose });
  assert.ok(result.statusCode < 400, `${url}: ${result.statusCode} ${result.body}`);
  if (verbose) {
    const counts = new Map<string, number>();
    for (const statement of usage.statements || []) counts.set(statement, (counts.get(statement) || 0) + 1);
    console.log(`\n${url}: ${usage.acquisitions} checkouts, ${usage.queries} pooled queries`);
    for (const [statement, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`  ${String(count).padStart(4)}  ${statement}`);
  }
  return usage;
}

async function addLeads(from: number, count: number) {
  const { receiveLead } = await import("../leads/receive.js");
  const { readScopeTemplate } = await import("../scopes/storage.js");
  const { instantiateScopeTemplateWorkPlan } = await import("../scopes/service.js");
  for (let i = from; i < from + count; i++) {
    await receiveLead(orgId, { project_id: `usage_lead_${i}`, source: { kind: "manual_lead" }, address: `${i} Usage St`, notification: false });
    if (i % 2) await instantiateScopeTemplateWorkPlan(orgId, { project_id: `usage_lead_${i}`, template: await readScopeTemplate(orgId, "default", "roof_replacement") });
  }
}

// Measured 2026-12-04 on an empty organization: before the fix 58-70 checkouts
// each (the auth context was built two or three times per request and every
// document read checked its organization separately), after it 21-28. /boards
// went from 205 with 4 leads and 529 with 12 to 35 for both. The ceilings
// leave a little room; raising one needs a reason.
const CEILINGS: Record<string, number> = { me: 25, credits: 24, capabilities: 27, attention: 31 };

test("ordinary authenticated requests make few PostgreSQL checkouts", { skip: !databaseUrl }, async () => {
  const routes: Record<string, string> = {
    me: "/v1/platform/me",
    credits: `/v1/platform/organizations/${orgId}/credits`,
    capabilities: `/v1/platform/organizations/${orgId}/capabilities`,
    attention: `/v1/platform/organizations/${orgId}/attention`
  };
  for (const [name, url] of Object.entries(routes)) {
    const { acquisitions } = await measure(url);
    assert.ok(acquisitions <= CEILINGS[name]!, `${url} made ${acquisitions} pool checkouts (ceiling ${CEILINGS[name]})`);
  }
});

test("work boards cost the same number of checkouts however many plans there are", { skip: !databaseUrl }, async () => {
  const url = `/v1/work/organizations/${orgId}/boards?include_completed=1`;
  await addLeads(0, 4);
  const few = await measure(url);
  await addLeads(4, 8);
  const more = await measure(url);
  assert.equal(more.acquisitions, few.acquisitions, `boards made ${few.acquisitions} checkouts with 4 leads and ${more.acquisitions} with 12`);
  assert.ok(more.acquisitions <= 40, `boards made ${more.acquisitions} checkouts`);
});
