/**
 * Several reads in one request (docs/architecture/shared-reads.md): every part of `GET /v1/platform/reads` is exactly
 * what its own route answers the same caller, refusals included, and only listed read routes are answered.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import vm from "node:vm";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";
import { customerFixture, type CustomerFixture } from "./helpers/security-fixture.js";

let app: any = null;
let storageRoot = "";
let owner: CustomerFixture, viewer: CustomerFixture, plain: CustomerFixture, stranger: CustomerFixture;

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-reads-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1",
    EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error", FIRSTMEASURE_DATABASE_MODE: "sqlite", DATABASE_URL: "",
    FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_SESSION_SECRET: "reads-fixture-session-secret", FIRSTMEASURE_INTERNAL_API_SECRET: "reads-fixture-internal-secret",
    PUBLIC_BASE_URL: "https://app.example.test", CORS_ALLOWED_ORIGINS: "https://app.example.test",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"),
    CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook")
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  // An owner of an organization with the platform apps, a viewer in it (no settings, billing or people permissions),
  // an owner of an organization without the platform apps, and someone from another organization.
  owner = await customerFixture();
  await enableExpandedPlatformFixture(owner.orgId);
  viewer = await customerFixture({ orgId: owner.orgId, level: "viewer" });
  plain = await customerFixture();
  stranger = await customerFixture();
});

after(async () => {
  await app?.close();
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

const get = (who: CustomerFixture | null, url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { origin: "https://app.example.test", accept: "application/json", ...(who ? { cookie: who.cookie } : {}), ...headers } });
const reads = (who: CustomerFixture | null, paths: unknown) => get(who, `/v1/platform/reads?paths=${encodeURIComponent(JSON.stringify(paths))}`);

/** The page's own list of start-up reads, from the browser client. */
function portalPaths(orgId: string, branchId = "default"): string[] {
  const window: any = { __APP: {} };
  vm.runInNewContext(readFileSync(new URL("../../libraries/platform-api/platform-api.js", import.meta.url), "utf8"), {
    window, document: { cookie: "", addEventListener() {}, removeEventListener() {} }, location: { hostname: "app.example.test", protocol: "https:", origin: "https://app.example.test", href: "https://app.example.test/portal/" },
    FormData, URLSearchParams, URL, console, setTimeout, clearTimeout, fetch: async () => new Response("{}")
  });
  return [...window.PlatformAPI.bootstrap.portalPaths(orgId, branchId)];
}

// Values a route stamps with the moment it answered; everything else must match to the letter.
const VOLATILE = new Set(["server_time", "generated_at", "now", "request_id", "expires_in"]);
function settled(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(settled);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([name]) => !VOLATILE.has(name)).map(([name, item]) => [name, settled(item)]));
  return value;
}

async function assertPartsEqualRoutes(who: CustomerFixture, paths: string[], label: string) {
  const combined = await reads(who, paths);
  assert.equal(combined.statusCode, 200, `${label}: ${combined.body.slice(0, 300)}`);
  assert.match(String(combined.headers["cache-control"]), /no-store/);
  const answer = combined.json();
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.skipped, [], `${label}: every start-up path is a listed read`);
  assert.deepEqual(answer.parts.map((part: { path: string }) => part.path), paths, `${label}: parts come back in the order asked`);
  const statuses: Record<string, number> = {};
  for (const part of answer.parts) {
    const single = await get(who, part.path);
    assert.equal(part.status, single.statusCode, `${label}: ${part.path} status`);
    assert.equal(part.type, String(single.headers["content-type"] ?? ""), `${label}: ${part.path} type`);
    assert.deepEqual(settled(part.body), settled(single.json()), `${label}: ${part.path} body`);
    statuses[part.path] = part.status;
  }
  return statuses;
}

test("every start-up part equals its own route, for an owner and for a viewer", async () => {
  const paths = portalPaths(owner.orgId);
  assert.ok(paths.length >= 15 && paths.length <= 40);
  const asOwner = await assertPartsEqualRoutes(owner, paths, "owner");
  const asViewer = await assertPartsEqualRoutes(viewer, paths, "viewer");
  assert.equal(asOwner["/v1/platform/me"], 200);
  assert.equal(asViewer["/v1/platform/me"], 200);
  assert.ok(Object.values(asOwner).filter((status) => status === 200).length >= 10, JSON.stringify(asOwner));
  // The two people are told apart: each part is made as the caller, never shared between callers.
  const mine = (await reads(owner, ["/v1/platform/me"])).json().parts[0].body;
  const theirs = (await reads(viewer, ["/v1/platform/me"])).json().parts[0].body;
  assert.notDeepEqual(settled(mine), settled(theirs));
});

test("an organization without the platform apps gets each route's own answer or refusal", async () => {
  const statuses = await assertPartsEqualRoutes(plain, portalPaths(plain.orgId), "plain");
  assert.equal(statuses["/v1/platform/me"], 200);
});

test("a part the caller may not read is that route's refusal", async () => {
  const foreign = portalPaths(owner.orgId).filter((item) => item.includes(owner.orgId));
  const statuses = await assertPartsEqualRoutes(stranger, foreign, "stranger");
  const refused = Object.entries(statuses).filter(([, status]) => status === 401 || status === 403 || status === 404);
  assert.ok(refused.length >= 8, `another organization's reads are refused part by part: ${JSON.stringify(statuses)}`);
  assert.ok(!Object.entries(statuses).some(([item, status]) => status === 200 && /capabilities|app-flags|credits|branch/.test(item)), JSON.stringify(statuses));
});

test("only listed reads are answered, and only for someone signed in", async () => {
  const anonymous = await reads(null, ["/v1/platform/me"]);
  assert.equal(anonymous.statusCode, 401);
  const notListed = [
    `/v1/platform/organizations/${owner.orgId}/events/stream`, "/v1/platform/auth/session", "/v1/platform/auth/logout",
    `/v1/platform/organizations/${owner.orgId}/projects`, `/v1/platform/organizations/${owner.orgId}/users`,
    "/v1/platform/reads?paths=%5B%22%2Fv1%2Fplatform%2Fme%22%5D", "/v1/internal/me", "/v1/firstmeasure/projects/abc", "/v1/firstmeasure/projects/abc/artifacts/Report.pdf?view=portal-card",
    "/v1/platform/me/../auth/session", "/v1/platform/me%2F..%2Fauth%2Fsession", "https://evil.example/v1/platform/me", "//evil.example/v1/platform/me", "/portal/index.php", "/v1/platform/me#x"
  ];
  const answer = (await reads(owner, ["/v1/platform/me", ...notListed])).json();
  assert.deepEqual(answer.parts.map((part: { path: string }) => part.path), ["/v1/platform/me"]);
  assert.deepEqual([...answer.skipped].sort(), [...notListed].sort());
  for (const bad of ["", "{}", "[]", JSON.stringify([1]), JSON.stringify(Array.from({ length: 41 }, (_, index) => `/v1/platform/me?n=${index}`))]) {
    const response = await get(owner, `/v1/platform/reads?paths=${encodeURIComponent(bad)}`);
    assert.equal(response.statusCode, 400, bad.slice(0, 40));
  }
  assert.equal((await get(owner, "/v1/platform/reads")).statusCode, 400);
  // Not a way to change anything.
  const post = await app.inject({ method: "POST", url: "/v1/platform/reads", headers: { ...owner.headers, origin: "https://app.example.test" }, payload: { paths: ["/v1/platform/me"] } });
  assert.equal(post.statusCode, 404);
});

test("project cards in one request equal the single route and keep its per-project access", async () => {
  const fm = await import("../firstmeasure/storage.js");
  const mine = ["a", "b", "c"].map((letter) => letter.repeat(32));
  const theirs = "d".repeat(32), nobody = "e".repeat(32);
  for (const id of mine) { await fm.createProject({ id, address: "5401 S Kings Hwy, Myrtle Beach, SC 29575, USA", status: "queued" }); await fm.patchManifest(id, { organization_id: owner.orgId, status: "awaiting_review" }); }
  await fm.createProject({ id: theirs, address: "1 Other St, Myrtle Beach, SC 29575, USA", status: "queued" });
  await fm.patchManifest(theirs, { organization_id: stranger.orgId, status: "completed" });
  await fm.saveArtifact(mine[0]!, "Report.pdf", Buffer.from("%PDF-1.4 unapproved report"));
  const card = (id: string, revision = "") => `/v1/firstmeasure/projects/${id}?view=portal-card${revision ? `&revision=${revision}` : ""}`;
  const ids = [...mine, theirs, nobody];

  for (const [label, who] of [["owner", owner], ["viewer", viewer], ["stranger", stranger]] as const) {
    const answer = (await reads(who, ids.map((id) => card(id)))).json();
    assert.deepEqual(answer.skipped, [], label);
    assert.equal(answer.parts.length, ids.length, label);
    for (const part of answer.parts) {
      const single = await get(who, part.path);
      assert.equal(part.status, single.statusCode, `${label}: ${part.path}`);
      assert.deepEqual(part.body, single.json(), `${label}: ${part.path}`);
    }
    const byId = Object.fromEntries(answer.parts.map((part: { path: string; status: number }) => [part.path.split("/")[4]!.slice(0, 1), part.status]));
    if (label === "stranger") {
      assert.ok([byId.a, byId.b, byId.c].every((status) => status === 403 || status === 404), `another organization's projects are refused one by one: ${JSON.stringify(byId)}`);
      assert.equal(byId.d, 200);
    } else {
      assert.deepEqual([byId.a, byId.b, byId.c], [200, 200, 200], label);
      assert.ok(byId.d === 403 || byId.d === 404, `${label}: a project of another organization in the same request (${byId.d})`);
    }
    assert.ok(byId.e >= 400, `${label}: a project that does not exist`);
  }

  // A customer is not told of report files that are not theirs yet, in a batch as alone (FM-625).
  const first = (await reads(owner, [card(mine[0]!)])).json().parts[0].body;
  assert.deepEqual(first.project.artifact_flags, { has_report_pdf: false, has_summary_pdf: false, has_model_data: false });
  // The revision short cut works per card.
  const again = (await reads(owner, [card(mine[0]!, first.project.revision), card(mine[1]!, "stale")])).json().parts;
  assert.deepEqual(again[0].body, { ok: true, unchanged: true, revision: first.project.revision });
  assert.equal(again[1].body.project.summary_only, true);
  // Someone signed out gets nothing through the batch either.
  assert.equal((await reads(null, [card(mine[0]!)])).statusCode, 401);
});
