// Flow launch points (docs/architecture/flows.md, "Launch points", GP-320): the routes declare their access; candidates
// are the caller's plus the organization's flows that list the point; the default is the organization's (company
// settings, recorded with who and when), else the platform's (config library `flow_launch_default`), else the first
// offered; the dev-only selector is for the development tools audience on development.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import { useLibraryStore, TEST_LIBRARY_AUTHOR } from "./helpers/config-library.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
const POINT = "documents.new_proposal";
const BASE = (orgId: string) => `/v1/flows/organizations/${orgId}/launch-points`;

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function client() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, options: { csrf?: boolean } = {}) => {
    const response = await app.inject({ method, url, payload, headers: {
      ...(cookie ? { cookie } : {}),
      ...(csrf && options.csrf !== false && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {})
    } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session");
    const csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || csrfCookie) {
      cookie = [session || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    return { statusCode: response.statusCode, data: response.body ? JSON.parse(response.body) : null, body: response.body };
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
    return response.data;
  };
  return { raw, request };
}
async function registerOwner(c: ReturnType<typeof client>, label: string) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await c.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `launch-${label}-${suffix}@example.test`,
    password: "correct horse battery staple", name: "Launch Owner", company: "Launch Org", organization_id: `org_launch_${label}_${suffix}` });
  await enableExpandedPlatformFixture(String(registered.organization.id));
  return { orgId: String(registered.organization.id), userId: String(registered.user?.id || registered.membership?.user_id || "") };
}
/** A member of the organization without manage_company_settings. */
async function memberClient(orgId: string) {
  const storage = await import("../platform/storage.js");
  const { env } = await import("../src/config/env.js");
  const { createHmac } = await import("node:crypto");
  const identity = await storage.createIdentity({ email: `member-${Date.now().toString(36)}@example.test`, name: "Member" });
  const userId = `member_${Date.now().toString(36)}`;
  await storage.addIdentityMembership(String(identity.id), orgId, userId, "member");
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email: identity.email, status: "active", org_permissions: { level: "member", items: {} } } });
  const auth = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: "member" });
  const signature = createHmac("sha256", env.platformSessionSecret).update(auth.sessionId).digest("base64url");
  return async (method: string, url: string, payload?: unknown) => {
    const response = await app.inject({ method, url, payload, headers: { cookie: `fm_platform_session=${auth.sessionId}.${signature}`, "x-platform-csrf": String(auth.session.csrf_token) } });
    return { statusCode: response.statusCode, data: response.body ? JSON.parse(response.body) : null };
  };
}
const flowDefinition = (name: string, launchPoints: string[]) => ({ schema_version: 2, name, description: "A candidate.", kind: "workflow", audience: "staff", start: "one",
  steps: [{ id: "one", title: "One", blocks: [{ id: "hi", kind: "say", text: "Hello" }], next: "two" }, { id: "two", title: "Two", blocks: [{ id: "bye", kind: "say", text: "Bye" }], next: null }],
  metadata: { launch_points: launchPoints } });

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-flow-launch-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook")
  });
  useLibraryStore();
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  if (app) await app.close();
  await closePlatformFixtureStores();
  const [{ closePayrollDatabase }, { closeWorkforceDatabase }, { closeWorkDatabase }] = await Promise.all([
    import("../payroll/storage.js"), import("../workforce/storage.js"), import("../work/storage.js")]);
  await closePayrollDatabase(); await closeWorkforceDatabase(); await closeWorkDatabase();
  await closeSqlStoresForTests();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  catch (error: any) { if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error; }
});

test("every launch point route declares its access", async () => {
  // /v1/flows is not yet a covered prefix; the routes declare access in their options so nothing changes when it is.
  const { default: Fastify } = await import("fastify");
  const { registerFlowsApi } = await import("../flows/api.js");
  const probe = Fastify();
  const routes = new Map<string, unknown>();
  probe.addHook("onRoute", (route) => { for (const method of [route.method].flat()) if (method !== "HEAD") routes.set(`${method} ${route.url}`, (route.config as { access?: unknown } | undefined)?.access); });
  await probe.register(registerFlowsApi, { prefix: "/v1/flows" });
  await probe.ready();
  await probe.close();
  for (const route of ["GET /v1/flows/organizations/:orgId/launch-points", "GET /v1/flows/organizations/:orgId/launch-points/:pointId",
    "PUT /v1/flows/organizations/:orgId/launch-points/:pointId", "GET /v1/flows/organizations/:orgId/launch-points/:pointId/history"]) {
    assert.equal(routes.get(route), "customer_or_staff", route);
  }
});

test("candidates, defaults (organization, platform, first), who may set one, history and the dev-only selector", async () => {
  const owner = client();
  const { orgId } = await registerOwner(owner, "main");
  const offered = "?offered=agentic,stepped";

  // Declared points; an unknown point is a 404.
  const points = await owner.request("GET", BASE(orgId));
  assert.ok(points.launch_points.some((point: any) => point.id === POINT && point.candidates_from.includes("caller")));
  assert.equal((await owner.raw("GET", `${BASE(orgId)}/documents.nope`)).statusCode, 404);

  // No defaults anywhere: the first offered launches. Not a sandbox test organization: no selector.
  let read = await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`);
  assert.equal(read.default_id, "agentic");
  assert.equal(read.organization_default, null);
  assert.equal(read.platform_default, null);
  assert.equal(read.selector, false);
  assert.equal(read.can_set_default, true);
  assert.deepEqual(read.candidates, []);

  // The platform default is config library data; one the caller does not offer is skipped.
  const { saveEntry } = await import("../config-library/writes.js");
  await saveEntry({ kind: "flow_launch_default", id: POINT, data: { candidate_id: "stepped", note: "test" } }, TEST_LIBRARY_AUTHOR, "create");
  read = await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`);
  assert.equal(read.platform_default, "stepped");
  assert.equal(read.default_id, "stepped");
  assert.equal((await owner.request("GET", `${BASE(orgId)}/${POINT}?offered=agentic`)).default_id, "agentic");
  // The kind refuses an entry for a point that is not declared.
  await assert.rejects(saveEntry({ kind: "flow_launch_default", id: "documents.nowhere", data: { candidate_id: "x" } }, TEST_LIBRARY_AUTHOR, "create"), /no launch point/);

  // An organization flow that lists the point is a candidate; one that does not, or is unpublished, is not.
  const listed = await owner.request("POST", `/v1/flows/organizations/${orgId}/flows`, { id: "proposal_quick", definition: flowDefinition("Quick proposal", [POINT]) });
  await owner.request("POST", `/v1/flows/organizations/${orgId}/flows`, { id: "unrelated", definition: flowDefinition("Unrelated", ["documents.other"]) });
  await owner.request("POST", `/v1/flows/organizations/${orgId}/flows`, { id: "draft_only", definition: flowDefinition("Draft only", [POINT]), publish: false });
  read = await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`);
  assert.deepEqual(read.candidates.map((candidate: any) => candidate.id), ["flow:proposal_quick"]);
  assert.deepEqual({ ...read.candidates[0], description: undefined }, { id: "flow:proposal_quick", kind: "workflow", label: "Quick proposal", flow_id: "proposal_quick", source: "organization",
    version: listed.flow.version, style: "", steps: 2, description: undefined, icon: "fa-diagram-project" });

  // Only company settings set the organization's default; a member reads but may not.
  const member = await memberClient(orgId);
  const memberRead = await member("GET", `${BASE(orgId)}/${POINT}${offered}`);
  assert.equal(memberRead.statusCode, 200);
  assert.equal(memberRead.data.can_set_default, false);
  assert.equal(memberRead.data.selector, false);
  assert.equal((await member("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "agentic" })).statusCode, 403);
  // Nor through the generic branch module route.
  assert.equal((await member("PUT", `/v1/platform/organizations/${orgId}/branch/default/modules/flow_launch_defaults`, { data: { points: { [POINT]: { candidate_id: "agentic" } } } })).statusCode, 403);
  // CSRF is required.
  assert.equal((await owner.raw("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "agentic" }, { csrf: false })).statusCode, 403);
  assert.equal((await owner.raw("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "bad id!" })).statusCode, 400);

  // The organization's default wins over the platform's, when it is offered.
  const saved = await owner.request("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "flow:proposal_quick", expected_revision: read.revision });
  assert.equal(saved.default_id, "flow:proposal_quick");
  assert.equal(saved.organization_default.candidate_id, "flow:proposal_quick");
  assert.ok(saved.organization_default.set_by_user_id && saved.organization_default.set_at);
  // A stale revision is refused.
  assert.equal((await owner.raw("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "agentic", expected_revision: read.revision })).statusCode, 409);
  await owner.request("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "agentic" });
  read = await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`);
  assert.equal(read.default_id, "agentic");
  // An organization default the caller no longer offers falls back to the platform's.
  await owner.request("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: "gone" });
  assert.equal((await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`)).default_id, "stepped");
  // Clearing it goes back to the platform's.
  const cleared = await owner.request("PUT", `${BASE(orgId)}/${POINT}`, { candidate_id: null });
  assert.equal(cleared.organization_default, null);
  // Every change is recorded: who, when, from, to.
  const { history } = await owner.request("GET", `${BASE(orgId)}/${POINT}/history`);
  assert.deepEqual(history.map((entry: any) => [entry.from, entry.to]), [[null, "flow:proposal_quick"], ["flow:proposal_quick", "agentic"], ["agentic", "gone"], ["gone", null]]);
  assert.ok(history.every((entry: any) => entry.by_user_id && entry.at));

  // Another organization sees none of it.
  const other = client();
  const { orgId: otherOrg } = await registerOwner(other, "other");
  const otherRead = await other.request("GET", `${BASE(otherOrg)}/${POINT}${offered}`);
  assert.deepEqual(otherRead.candidates, []);
  assert.equal(otherRead.organization_default, null);
  assert.equal((await other.raw("GET", `${BASE(orgId)}/${POINT}${offered}`)).statusCode, 403);

  // The development tools audience (a sandbox test organization's settings managers, on development) gets the selector.
  const { patchOrganization } = await import("../platform/storage.js");
  await patchOrganization(orgId, { metadata: { sandbox_test_org: true, sandbox_instance_id: "sb_launch" } });
  assert.equal((await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`)).selector, true);
  assert.equal((await member("GET", `${BASE(orgId)}/${POINT}${offered}`)).data.selector, false);
  // Demo mode (set from the Signup Suite): no selector, and the answer says so, so the browser launches an agentic flow.
  await patchOrganization(orgId, { metadata: { demo_mode: true } });
  const demo = await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`);
  assert.equal(demo.selector, false);
  assert.equal(demo.demo, true);
  await patchOrganization(orgId, { metadata: { demo_mode: false } });
  assert.equal((await owner.request("GET", `${BASE(orgId)}/${POINT}${offered}`)).demo, undefined);
});

test("resolveLaunchDefault: the organization's, else the platform's, else the first, only among those offered", async () => {
  const { resolveLaunchDefault } = await import("../flows/launch-points.js");
  assert.equal(resolveLaunchDefault(["a", "b"], { organization: "b", platform: "a" }), "b");
  assert.equal(resolveLaunchDefault(["a", "b"], { organization: "z", platform: "b" }), "b");
  assert.equal(resolveLaunchDefault(["a", "b"], { organization: "z", platform: "y" }), "a");
  assert.equal(resolveLaunchDefault([], { organization: "a" }), "");
});

test("GP-324: documents.setup, a flow's own point (flow:<id>), which points have tagged flows, and launch_point on a setup", async () => {
  const owner = client();
  const { orgId } = await registerOwner(owner, "gp324");
  // documents.setup is declared; the guided setup is the caller's candidate and launches when no flow is tagged.
  const points = await owner.request("GET", BASE(orgId));
  assert.ok(points.launch_points.some((point: any) => point.id === "documents.setup"));
  // GP-327: the appointments setup is a point too (Scheduling's first visit, the first New appointment).
  assert.ok(points.launch_points.some((point: any) => point.id === "appointments.setup"));
  // GP-334: and the CRM's new leads setup (the CRM's first visit).
  assert.ok(points.launch_points.some((point: any) => point.id === "leads.setup"));
  // GP-517: and the feedback setup, whose agentic flow is a library template tagged for it (the snapshot carries it).
  assert.ok(points.launch_points.some((point: any) => point.id === "feedback.setup"));
  // What the library's own templates tag (the organization has made no flows yet); nothing for documents.setup.
  const fromLibrary = points.tagged;
  assert.equal(fromLibrary["documents.setup"], undefined);
  let read = await owner.request("GET", `${BASE(orgId)}/documents.setup?offered=guided`);
  assert.equal(read.default_id, "guided");
  assert.deepEqual(read.candidates, []);

  // Flows tagged for documents.setup and for another flow's own point.
  await owner.request("POST", `/v1/flows/organizations/${orgId}/flows`, { id: "setup_by_agent", definition: flowDefinition("Setup by agent", ["documents.setup"]) });
  await owner.request("POST", `/v1/flows/organizations/${orgId}/flows`, { id: "intro_call", definition: flowDefinition("Intro call", []) });
  await owner.request("POST", `/v1/flows/organizations/${orgId}/flows`, { id: "intro_call_short", definition: flowDefinition("Short intro call", ["flow:intro_call", "documents.nowhere"]) });
  const tagged = (await owner.request("GET", BASE(orgId))).tagged;
  assert.deepEqual(tagged, { ...fromLibrary, "documents.setup": ["flow:setup_by_agent"], "flow:intro_call": ["flow:intro_call_short"] }, "undeclared points are left out");
  read = await owner.request("GET", `${BASE(orgId)}/documents.setup?offered=guided`);
  assert.deepEqual(read.candidates.map((candidate: any) => candidate.id), ["flow:setup_by_agent"]);
  assert.equal(read.default_id, "guided");

  // A flow's own point: its candidates are the flows tagged for it; it takes an organization default like any point.
  read = await owner.request("GET", `${BASE(orgId)}/${encodeURIComponent("flow:intro_call")}?offered=${encodeURIComponent("flow:intro_call")}`);
  assert.equal(read.point.id, "flow:intro_call");
  assert.deepEqual(read.candidates.map((candidate: any) => candidate.id), ["flow:intro_call_short"]);
  assert.equal(read.default_id, "flow:intro_call");
  const saved = await owner.request("PUT", `${BASE(orgId)}/${encodeURIComponent("flow:intro_call")}`, { candidate_id: "flow:intro_call_short" });
  assert.equal(saved.default_id, "flow:intro_call_short");
  assert.equal((await owner.raw("GET", `${BASE(orgId)}/${encodeURIComponent("flow:Bad id")}`)).statusCode, 404);

  // The platform default for documents.setup is config library data, as for any declared point.
  const { saveEntry } = await import("../config-library/writes.js");
  await saveEntry({ kind: "flow_launch_default", id: "documents.setup", data: { candidate_id: "guided", note: "GP-324" } }, TEST_LIBRARY_AUTHOR, "create");
  assert.equal((await owner.request("GET", `${BASE(orgId)}/documents.setup?offered=guided`)).platform_default, "guided");

  // launch_point on an experience: a setup only, and a point that exists.
  const { experienceSchema } = await import("../guided-experiences/contracts.js");
  const { readFileSync } = await import("node:fs");
  const base = JSON.parse(readFileSync(new URL("../config-library/snapshot/guided_experience/operations.proposal.setup.json", import.meta.url), "utf8")).data;
  assert.equal(experienceSchema.parse({ ...base, launch_point: "documents.setup" }).launch_point, "documents.setup");
  assert.equal(experienceSchema.parse({ ...base, launch_point: "appointments.setup" }).launch_point, "appointments.setup");
  assert.equal(experienceSchema.parse({ ...base, launch_point: "leads.setup" }).launch_point, "leads.setup");
  assert.equal(experienceSchema.safeParse({ ...base, launch_point: "bad point!" }).success, false);
  await assert.rejects(saveEntry({ kind: "guided_experience", id: base.id, data: { ...base, launch_point: "documents.nowhere" } }, TEST_LIBRARY_AUTHOR, "update"), /no launch point/);
});
