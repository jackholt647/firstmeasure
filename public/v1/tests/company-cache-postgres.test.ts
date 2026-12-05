// The company cache (platform/company-cache.ts) is exact across processes: a
// change written through one API process is seen by the very next request on
// another that had the old value cached. PostgreSQL only:
//   node tests/run-embedded-postgres.mjs tests/company-cache-postgres.test.ts
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test, { after, before } from "node:test";

import pg from "pg";

import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";

const databaseUrl = String(process.env.TEST_POSTGRES_URL ?? "").trim();
let app: any = null;
let storageRoot = "";
let orgId = "";
let ownerCookie = "";
let memberCookie = "";
let roleRevision = 0;
let peer: ChildProcessWithoutNullStreams | null = null;
const answers = new Map<number, (value: any) => void>();
let nextId = 1;

async function sessionCookie(identityEmail: string, userId: string, data: Record<string, unknown>) {
  const storage = await import("../platform/storage.js");
  const { env } = await import("../src/config/env.js");
  const identity = await storage.createIdentity({ email: identityEmail, name: "Cache Member" });
  await storage.addIdentityMembership(String(identity.id), orgId, userId, "member");
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email: identity.email, status: "active", ...data } });
  const auth = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: "member" });
  return `fm_platform_session=${auth.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(auth.sessionId).digest("base64url")}`;
}

function ask(message: Record<string, unknown>): Promise<any> {
  const id = nextId++;
  return new Promise((resolve) => { answers.set(id, resolve); peer!.stdin.write(`${JSON.stringify({ ...message, id })}\n`); });
}
const peerGet = async (url: string, cookie = memberCookie) => {
  const answer = await ask({ op: "get", url, cookie });
  if (answer.error) throw new Error(answer.error);
  return answer as { status: number; body: any; checkouts: number };
};
const peerStructure = async () => (await ask({ op: "structure", orgId })).structure;

before(async () => {
  if (!databaseUrl) return;
  const reset = new pg.Client({ connectionString: databaseUrl });
  await reset.connect();
  await reset.query("DROP SCHEMA IF EXISTS public CASCADE");
  await reset.query("CREATE SCHEMA public");
  await reset.end();
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-company-cache-"));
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
    phone: nextTestPhone(), email: "cache.owner@example.test", password: "correct horse battery staple",
    name: "Cache Owner", company: "Cache Org", organization_id: "org_cache"
  } });
  assert.equal(registered.statusCode, 201, registered.body);
  const setCookie = registered.headers["set-cookie"];
  ownerCookie = (Array.isArray(setCookie) ? setCookie : [String(setCookie)]).map((value) => value.split(";")[0]).join("; ");
  orgId = String(registered.json().organization.id);
  await enableExpandedPlatformFixture(orgId);
  const { createAccessRole } = await import("../workforce/access.js");
  const role = await createAccessRole(orgId, { id: "cache_billing", name: "Cache billing", permissions: { manage_billing: true, view_billing: true } });
  roleRevision = Number(role.revision);
  memberCookie = await sessionCookie("cache.member@example.test", "cache_member", { access_role_ids: [String(role.id)] });
  await sessionCookie("cache.leaver@example.test", "cache_leaver", {});
  // Every store has opened and installed its version trigger; this process checks them again.
  (await import("../platform/company-cache.js")).resetCompanyCacheForTests();

  peer = spawn(process.execPath, ["--experimental-sqlite", "--import", "tsx", path.join("tests", "helpers", "company-cache-peer.ts")],
    { cwd: process.cwd(), env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  peer.stderr.on("data", (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    peer!.on("exit", (code) => reject(new Error(`peer exited ${code}: ${stderr.slice(-2000)}`)));
    readline.createInterface({ input: peer!.stdout }).on("line", (line) => {
      let message: any;
      try { message = JSON.parse(line); } catch { return; }
      if (message?.ready) resolve();
      else if (typeof message?.id === "number") { answers.get(message.id)?.(message); answers.delete(message.id); }
    });
  });
});

after(async () => {
  if (peer) { await ask({ op: "close" }).catch(() => undefined); peer.kill(); }
  if (!app) return;
  await app.close();
  await closePlatformFixtureStores();
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  await closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("a change written through one process is seen by the next request on another", { skip: !databaseUrl }, async () => {
  const storage = await import("../platform/storage.js");
  // The other process has everything cached: a repeated request is cheap.
  await peerGet("/v1/platform/me");
  const cold = await peerGet("/v1/platform/me");
  const warm = await peerGet("/v1/platform/me");
  assert.equal(warm.status, 200, JSON.stringify(warm.body));
  assert.ok(warm.checkouts <= 6, `a warm /me on the other process made ${warm.checkouts} checkouts (cold ${cold.checkouts})`);
  assert.equal(warm.body.membership.permissions.manage_billing, true);
  await peerGet(`/v1/platform/organizations/${orgId}/capabilities`, ownerCookie);
  await peerStructure();

  // A role grant change (workforce_access_roles).
  const { patchAccessRole } = await import("../workforce/access.js");
  await patchAccessRole(orgId, "cache_billing", { permissions: { manage_billing: false, view_billing: true }, expected_revision: roleRevision });
  assert.equal((await peerGet("/v1/platform/me")).body.membership.permissions.manage_billing, false);

  // A settings change (the global document).
  await storage.saveGlobal(orgId, { data: { branding: { company_name: "Cache Org Renamed" } } });
  assert.equal((await peerGet("/v1/platform/me")).body.global.data.branding.company_name, "Cache Org Renamed");

  // An app flag change.
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const before = (await peerGet(`/v1/platform/organizations/${orgId}/capabilities`, ownerCookie)).body;
  const key = "apps.assistant";
  const previous = before.values?.[key] ?? before.effective?.[key];
  await saveCapabilityValues(orgId, { [key]: previous === true ? false : true });
  const afterFlag = (await peerGet(`/v1/platform/organizations/${orgId}/capabilities`, ownerCookie)).body;
  assert.notDeepEqual(afterFlag.values ?? afterFlag.effective, before.values ?? before.effective, "the flag change was not seen");
  assert.equal((await peerGet("/v1/platform/me")).body.platform_assistant_access, previous === true ? false : true);

  // A branch change.
  assert.ok(!(await peerStructure()).branches.some((branch: any) => branch.id === "north"));
  await storage.upsertDocument(orgId, "branch", { id: "north", data: { name: "North" } });
  assert.ok((await peerStructure()).branches.some((branch: any) => branch.id === "north"), "the new branch was not seen");

  // A user removal.
  assert.ok((await peerStructure()).users.some((user: any) => user.id === "cache_leaver"));
  await storage.deleteDocument(orgId, "users", "cache_leaver");
  assert.ok(!(await peerStructure()).users.some((user: any) => user.id === "cache_leaver"), "the removed user was still listed");

  // Disabling the signed-in person ends their access on the very next request.
  await storage.upsertDocument(orgId, "users", { id: "cache_member", data: { status: "disabled" } });
  assert.equal((await peerGet("/v1/platform/me")).status, 403);
});

test("a warm request in a company with thousands of users does not read them", { skip: !databaseUrl }, async () => {
  const { queryPostgres, measurePostgresUsage } = await import("../src/database/postgres.js");
  await queryPostgres(`INSERT INTO platform_documents(organization_id, collection, id, document)
    SELECT $1::text, 'users', 'bulk_user_' || n, jsonb_build_object('id', 'bulk_user_' || n, 'organization_id', $1::text, 'collection', 'users',
      'data', jsonb_build_object('status', 'active', 'name', 'Bulk user ' || n), 'revision', 1)
    FROM generate_series(1, 3000) AS n`, [orgId]);
  const me = () => app.inject({ method: "GET", url: "/v1/platform/me", headers: { cookie: ownerCookie } });
  const cold = await measurePostgresUsage(me, { keepStatements: true });
  assert.ok(cold.usage.statements!.some((statement) => statement.includes("jsonb_object_agg")), "the cold request should list the users");
  const warm = await measurePostgresUsage(me, { keepStatements: true });
  assert.equal((warm.result as { statusCode: number }).statusCode, 200);
  assert.ok(!warm.usage.statements!.some((statement) => /collection = \$2 WHERE o.id = \$1 ORDER BY|jsonb_object_agg/.test(statement)),
    `a warm request listed documents: ${warm.usage.statements!.filter((s) => !s.startsWith("checkout")).join("\n")}`);
  assert.ok(warm.usage.acquisitions <= 6, `a warm /me made ${warm.usage.acquisitions} checkouts`);
});
