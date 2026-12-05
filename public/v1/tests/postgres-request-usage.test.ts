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
const OUTSIDE_COMPANIES = 12;
const EXTRA_MEMBERSHIPS = 3;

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
  // Outside companies and extra memberships: their reads used to grow with
  // their number (two queries per company per auth build, three per membership
  // at sign-in), so the counts below would not hold if that came back.
  const { createOrganizationConnection } = await import("../connections/storage.js");
  for (let i = 0; i < OUTSIDE_COMPANIES; i++) {
    await createOrganizationConnection(orgId, { id: `usage_company_${i}`, name: `Usage Company ${i}`, branch_ids: ["default"] });
  }
  const storage = await import("../platform/storage.js");
  const identity = await storage.findIdentityByEmail("usage.owner@example.test");
  for (let i = 0; i < EXTRA_MEMBERSHIPS; i++) {
    const other = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
      phone: nextTestPhone(), email: `usage.other${i}@example.test`, password: "correct horse battery staple",
      name: `Usage Other ${i}`, company: `Usage Other Org ${i}`, organization_id: `org_usage_other_${i}`
    } });
    assert.equal(other.statusCode, 201, other.body);
    const user = await storage.upsertDocument(`org_usage_other_${i}`, "users", { data: { name: "Usage Owner", email: "usage.owner@example.test" } });
    await storage.addIdentityMembership(String(identity.id), `org_usage_other_${i}`, String(user.id));
  }
  // Every store has opened (and installed its version trigger) by now; check the triggers again.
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

type Probe = { method?: "GET" | "POST"; url: string; payload?: unknown; anonymous?: boolean; status?: number };
async function measure(probe: string | Probe) {
  const { measurePostgresUsage } = await import("../src/database/postgres.js");
  const { method = "GET", url, payload, anonymous, status } = typeof probe === "string" ? { url: probe } as Probe : probe;
  const send = async () => (await app.inject({ method, url, ...(payload ? { payload } : {}), headers: anonymous ? {} : { cookie } })) as { statusCode: number; body: string };
  // The first call warms per-process schema checks and caches.
  await send();
  const { result, usage } = await measurePostgresUsage(send, { keepStatements: verbose });
  if (status) assert.equal(result.statusCode, status, `${url}: ${result.body}`);
  else assert.ok(result.statusCode < 400, `${url}: ${result.statusCode} ${result.body}`);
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

// Measured 2026-12-04. On an empty organization the first pass took /me,
// /credits, /capabilities and /attention from 58-70 checkouts to 21-28 (one
// auth build per request; organization check folded into each read) and
// /boards from 205 (4 leads) and 529 (12) to 35. With 12 outside companies and
// 3 extra memberships the dev tip then made 44-55 (me 46, credits 45,
// capabilities 48, attention 52, app-flags 52, preferences 52, portal-action
// 48, a FirstMeasure route 44, sign-in 55); phase 1 of the scaling audit
// (connections in two queries, the global document read once per request, no
// pricing or commerce reads on price-free routes, batch reads) took them to
// 19-25. Phase 2 (the company cache, docs/architecture/company-cache.md) took a
// warm request to 3-6: the session, the identity, the version rows and the
// route's own reads (sign-in, which builds a new session, stays at 25; /boards
// went from 36 to 21). The ceilings leave a little room; raising one needs a reason.
const CEILINGS: Record<string, number> = {
  me: 6, credits: 6, capabilities: 5, attention: 6, app_flags: 5, preferences: 6,
  portal_action: 8, firstmeasure_route: 6, login: 28
};

test("ordinary authenticated requests make few PostgreSQL checkouts", { skip: !databaseUrl }, async () => {
  const routes: Record<string, string | Probe> = {
    me: "/v1/platform/me",
    credits: `/v1/platform/organizations/${orgId}/credits`,
    capabilities: `/v1/platform/organizations/${orgId}/capabilities`,
    attention: `/v1/platform/organizations/${orgId}/attention`,
    app_flags: `/v1/platform/organizations/${orgId}/app-flags`,
    preferences: "/v1/platform/me/preferences",
    portal_action: { method: "POST", url: "/v1/platform/portal-action", payload: { action: "org_get_my" } },
    // Passes the route-access gate as a customer, then finds no such report.
    firstmeasure_route: { url: "/v1/firstmeasure/projects/usage_missing_report", status: 404 },
    login: { method: "POST", url: "/v1/platform/auth/login", anonymous: true, payload: {
      identifier: "usage.owner@example.test", password: "correct horse battery staple", organization_id: "org_usage" } }
  };
  const counts: Record<string, number> = {};
  for (const [name, probe] of Object.entries(routes)) counts[name] = (await measure(probe)).acquisitions;
  console.log(`checkouts per request: ${JSON.stringify(counts)}`);
  for (const [name, acquisitions] of Object.entries(counts)) {
    assert.ok(acquisitions <= CEILINGS[name]!, `${name} made ${acquisitions} pool checkouts (ceiling ${CEILINGS[name]})`);
  }
});

test("work boards cost the same number of checkouts however many plans there are", { skip: !databaseUrl }, async () => {
  const url = `/v1/work/organizations/${orgId}/boards?include_completed=1`;
  await addLeads(0, 4);
  const few = await measure(url);
  await addLeads(4, 8);
  const more = await measure(url);
  assert.equal(more.acquisitions, few.acquisitions, `boards made ${few.acquisitions} checkouts with 4 leads and ${more.acquisitions} with 12`);
  assert.ok(more.acquisitions <= 24, `boards made ${more.acquisitions} checkouts`);
});

test("routes that skip the pricing and commerce reads answer the same as with them", { skip: !databaseUrl }, async () => {
  const { setPriceFreeRouteSkipping } = await import("../commerce/price-free-routes.js");
  const { saveGlobal, readGlobal } = await import("../platform/storage.js");
  const { profileForCountry } = await import("../commerce/profile.js");
  const urls = [
    "/v1/platform/me", "/v1/platform/me/preferences", "/v1/platform/me/localization",
    `/v1/platform/organizations/${orgId}/capabilities`, `/v1/platform/organizations/${orgId}/app-flags`,
    `/v1/platform/organizations/${orgId}/app-groups`, `/v1/platform/organizations/${orgId}/attention`,
    `/v1/platform/organizations/${orgId}/notifications`
  ];
  const answers = async () => {
    const bodies: Record<string, unknown> = {};
    for (const url of urls) {
      const response = await app.inject({ method: "GET", url, headers: { cookie } });
      assert.equal(response.statusCode, 200, `${url}: ${response.body}`);
      bodies[url] = response.json();
    }
    return bodies;
  };
  const original = (await readGlobal(orgId)).data as Record<string, unknown>;
  try {
    for (const country of ["US", "DE"]) {
      await saveGlobal(orgId, { data: { commercial_profile: profileForCountry(country) } });
      setPriceFreeRouteSkipping(false);
      const withReads = await answers();
      setPriceFreeRouteSkipping(true);
      assert.deepEqual(await answers(), withReads, `answers differ for a ${country} organization`);
    }
  } finally {
    setPriceFreeRouteSkipping(true);
    await saveGlobal(orgId, { data: { commercial_profile: original.commercial_profile ?? null } });
  }
});
