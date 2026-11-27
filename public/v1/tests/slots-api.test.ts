// Slot routes (docs/architecture/slots.md, "Routes"): access per route, CSRF, manage_company_settings, tenant
// isolation, expected_revision conflicts, history and reset; the organization's slots answer carries the defaults
// (config library `slot_defaults`), the library overlay and the organization's overlay.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import { useLibraryStore, TEST_LIBRARY_AUTHOR } from "./helpers/config-library.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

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
async function registerOwner(c: ReturnType<typeof client>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await c.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `slots-${suffix}@example.test`,
    password: "correct horse battery staple", name: "Slots Owner", company: "Slots Org", organization_id: `org_slots_${suffix}` });
  await enableExpandedPlatformFixture(String(registered.organization.id));
  return String(registered.organization.id);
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
  return (method: string, url: string, payload?: unknown) => app.inject({ method, url, payload,
    headers: { cookie: `fm_platform_session=${auth.sessionId}.${signature}`, "x-platform-csrf": String(auth.session.csrf_token) } });
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-slots-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook")
  });
  useLibraryStore();
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  const { saveEntry } = await import("../config-library/writes.js");
  const defaults = JSON.parse(await readFile(new URL("./fixtures/slots/projects.header.end.json", import.meta.url), "utf8"));
  await saveEntry({ kind: "slot_defaults", id: "projects.header.end", data: defaults }, TEST_LIBRARY_AUTHOR, "create");
  await saveEntry({ kind: "slot_overlay", id: "projects.header.end", data: { slot: "projects.header.end", added: [], changes: { manage_view: { tooltip: "Columns, order and filters" } } } }, TEST_LIBRARY_AUTHOR, "create");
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

test("every slot route declares its access", async () => {
  // /v1/platform is not yet a covered prefix; the routes declare access in their options so nothing changes when it is.
  const { default: Fastify } = await import("fastify");
  const { registerSlotsApi } = await import("../platform/slots/api.js");
  const probe = Fastify();
  const routes = new Map<string, unknown>();
  probe.addHook("onRoute", (route) => { for (const method of [route.method].flat()) if (method !== "HEAD") routes.set(`${method} ${route.url}`, (route.config as { access?: unknown } | undefined)?.access); });
  await probe.register(registerSlotsApi, { prefix: "/v1/platform" });
  await probe.ready();
  await probe.close();
  assert.equal(routes.size, 6);
  for (const route of ["GET /v1/platform/slots/registry", "GET /v1/platform/organizations/:orgId/slots",
    "GET /v1/platform/organizations/:orgId/slots/:slotId/overlay", "PUT /v1/platform/organizations/:orgId/slots/:slotId/overlay",
    "DELETE /v1/platform/organizations/:orgId/slots/:slotId/overlay", "GET /v1/platform/organizations/:orgId/slots/:slotId/overlay/revisions"]) {
    assert.equal(routes.get(route), "customer_or_staff", route);
  }
});

test("a member reads the registry and the organization's slots; saving needs manage_company_settings and CSRF", async () => {
  const owner = client();
  const orgId = await registerOwner(owner);
  const registry = await owner.request("GET", "/v1/platform/slots/registry");
  assert.ok(registry.declarations.some((slot: { id: string }) => slot.id === "projects.header.end"));
  assert.ok(registry.schemas.item && registry.handlers.some((handler: { id: string }) => handler.id === "projects.set_view"));
  const slots = await owner.request("GET", `/v1/platform/organizations/${orgId}/slots`);
  assert.deepEqual(slots.defaults["projects.header.end"].map((item: { id: string }) => item.id), ["views", "manage_view"]);
  assert.equal(slots.library["projects.header.end"].changes.manage_view.tooltip, "Columns, order and filters");
  assert.deepEqual(slots.overlays, {});

  const member = await memberClient(orgId);
  assert.equal((await member("GET", `/v1/platform/organizations/${orgId}/slots`)).statusCode, 200, "a member draws the slots");
  const url = `/v1/platform/organizations/${orgId}/slots/projects.header.end/overlay`;
  assert.equal((await member("PUT", url, { overlay: { changes: { manage_view: { hidden: true } } }, expected_revision: 0 })).statusCode, 403);
  assert.equal((await member("GET", url)).statusCode, 403);
  assert.equal((await owner.raw("PUT", url, { overlay: { changes: {} }, expected_revision: 0 }, { csrf: false })).statusCode, 403, "CSRF");
  assert.equal((await app.inject({ method: "GET", url: `/v1/platform/organizations/${orgId}/slots` })).statusCode, 401, "signed out");
});

test("tenant isolation, lost updates, history and reset", async () => {
  const owner = client(), other = client();
  const orgId = await registerOwner(owner);
  const otherOrg = await registerOwner(other);
  const url = `/v1/platform/organizations/${orgId}/slots/projects.header.end/overlay`;
  const overlay = { added: [{ id: "help", kind: "button", label: "Help", icon: "fa-circle-question", action: { type: "route", route: { url: "https://help.example.com" } } }],
    changes: { manage_view: { label: "View options" } } };
  const saved = await owner.request("PUT", url, { overlay, expected_revision: 0 });
  assert.equal(saved.overlay.revision, 1);
  assert.equal(saved.overlay.added[0].id, "org:help");
  assert.equal((await owner.raw("PUT", url, { overlay, expected_revision: 0 })).statusCode, 409);
  assert.ok((await other.raw("PUT", url, { overlay, expected_revision: 1 })).statusCode >= 400, "another organization");
  assert.ok((await other.raw("GET", `/v1/platform/organizations/${orgId}/slots`)).statusCode >= 400);
  assert.deepEqual((await other.request("GET", `/v1/platform/organizations/${otherOrg}/slots`)).overlays, {}, "overlays stay in their organization");
  const bad = await owner.raw("PUT", url, { overlay: { added: [{ id: "x", kind: "button", label: "X", group: "settings", action: { type: "route", route: { url: "javascript:1" } } }] }, expected_revision: 1 });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body, /settings|https/);
  assert.equal((await owner.raw("PUT", "/v1/platform/organizations/" + orgId + "/slots/nope.slot/overlay", { overlay: {}, expected_revision: 0 })).statusCode, 404);

  const read = await owner.request("GET", url);
  assert.equal(read.overlay.revision, 1);
  assert.deepEqual(read.stale, []);
  await owner.request("PUT", url, { overlay: { changes: { removed_item: { hidden: true } } }, expected_revision: 1 });
  assert.deepEqual((await owner.request("GET", url)).stale, ["removed_item"]);
  assert.equal((await owner.raw("DELETE", `${url}?expected_revision=1`)).statusCode, 409);
  const reset = await owner.request("DELETE", `${url}?expected_revision=2`);
  assert.equal(reset.overlay.revision, 3);
  assert.deepEqual(reset.overlay.added, []);
  const history = await owner.request("GET", `${url}/revisions`);
  assert.deepEqual(history.revisions.map((entry: { revision: number; action: string }) => [entry.revision, entry.action]), [[3, "reset"], [2, "save"], [1, "save"]]);
});

test("the config library refuses defaults for an undeclared slot and ids reused as another kind", async () => {
  const { saveEntry } = await import("../config-library/writes.js");
  await assert.rejects(saveEntry({ kind: "slot_defaults", id: "nope.slot", data: { slot: "nope.slot", items: [] } }, TEST_LIBRARY_AUTHOR, "create"), /not a declared slot/);
  const defaults = JSON.parse(await readFile(new URL("./fixtures/slots/projects.header.end.json", import.meta.url), "utf8"));
  defaults.items[1] = { ...defaults.items[1], kind: "menu", items: [{ id: "a", kind: "button", label: "A", action: { type: "route", route: { url: "/x" } } }] };
  delete defaults.items[1].action;
  await assert.rejects(saveEntry({ kind: "slot_defaults", id: "projects.header.end", data: defaults }, TEST_LIBRARY_AUTHOR), /never reused/);
});

test("published: slots.slot is what the person sees, slots.overlay and slots.saveOverlay need manage_company_settings", async () => {
  const owner = client();
  const orgId = await registerOwner(owner);
  const target = { scope: "organization", organizationId: orgId };
  const read = (call: (method: string, url: string, payload?: unknown) => Promise<{ statusCode: number; data?: any; body?: string }>, exportName: string, args: Record<string, unknown>) =>
    call("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "slots", export: exportName, args, target });
  const slot = await owner.request("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "slots", export: "slot", args: { slotId: "projects.header.end", context: { "projects.boards": true, "projects.view": "list", "not.a.field": "x" } }, target });
  assert.equal(slot.status, "ready", JSON.stringify(slot));
  assert.deepEqual(slot.value.items.map((item: { id: string }) => item.id), ["views", "manage_view"]);
  assert.deepEqual(slot.value.unresolved_sources, []);
  const overlay = await owner.request("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "slots", export: "overlay", args: { slotId: "projects.header.end" }, target });
  assert.equal(overlay.value.overlay.revision, 0);
  const saved = await owner.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action: "slots.saveOverlay", version: "1", target, idempotencyKey: "slots-save-1",
    input: { slotId: "projects.header.end", overlay: { added: [{ id: "help", kind: "button", label: "Help", action: { type: "route", route: { url: "https://example.com/help" } } }], changes: { manage_view: { label: "View options" } } }, expected_revision: 0 } });
  assert.equal(saved.value?.revision ?? saved.result?.revision ?? saved.revision, 1, JSON.stringify(saved));
  const after = await owner.request("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "slots", export: "slot", args: { slotId: "projects.header.end", context: { "projects.boards": true, "projects.view": "list", "not.a.field": "x" } }, target });
  assert.deepEqual(after.value.items.map((item: { id: string }) => item.id), ["views", "manage_view", "org:help"], "the added item, before nothing: there is no Settings here");
  assert.equal(after.value.items.find((item: { id: string }) => item.id === "manage_view").label, "View options");
  const stale = await owner.raw("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action: "slots.saveOverlay", version: "1", target, idempotencyKey: "slots-save-2",
    input: { slotId: "projects.header.end", overlay: { changes: {} }, expected_revision: 0 } });
  assert.equal(stale.statusCode, 409, "a lost update is refused");
  const member = await memberClient(orgId);
  const asMember = async (method: string, url: string, payload?: unknown) => { const response = await member(method, url, payload); return { statusCode: response.statusCode, data: response.body ? JSON.parse(response.body) : null }; };
  const seen = await read(asMember, "slot", { slotId: "projects.header.end" });
  assert.equal(seen.data?.status, "ready", "anyone draws a slot: who sees an item is never a permission");
  const hidden = await read(asMember, "overlay", { slotId: "projects.header.end" });
  assert.notEqual(hidden.data?.status, "ready", "the overlay is a company setting");
  const refused = await member("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action: "slots.saveOverlay", version: "1", target, idempotencyKey: "slots-member",
    input: { slotId: "projects.header.end", overlay: null, expected_revision: 1 } });
  assert.equal(refused.statusCode, 403);
});
