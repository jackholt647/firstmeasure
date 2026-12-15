// List actions on the server (docs/architecture/list-actions.md): the config library kind and the platform defaults,
// the catalog a page reads, menus resolved stage -> pipeline -> surface -> platform default, an organization's own
// actions (one action linked to several pipelines), permissions, lost updates and tenant isolation; and a board view
// per sales pipeline (docs/architecture/crm.md, "A board per pipeline").
// node --experimental-sqlite --import tsx --test --test-force-exit tests/list-actions.test.ts
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import { useLibraryStore, TEST_LIBRARY_AUTHOR } from "./helpers/config-library.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
const DEFAULTS = new URL("../../../tools/list-actions/defaults/", import.meta.url);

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
  const registered = await c.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `la-${suffix}@example.test`,
    password: "correct horse battery staple", name: "Actions Owner", company: "Actions Org", organization_id: `org_la_${suffix}` });
  await enableExpandedPlatformFixture(String(registered.organization.id), { "crm.worklists": true, "crm.call_lists": true });
  return String(registered.organization.id);
}
/** A member of the organization without manage_company_settings. */
async function memberClient(orgId: string) {
  const storage = await import("../platform/storage.js");
  const { env } = await import("../src/config/env.js");
  const { createHmac } = await import("node:crypto");
  const identity = await storage.createIdentity({ email: `member-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Member" });
  const userId = `member_${Date.now().toString(36)}`;
  await storage.addIdentityMembership(String(identity.id), orgId, userId, "member");
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email: identity.email, status: "active", org_permissions: { level: "member", items: {} } } });
  const auth = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: "member" });
  const signature = createHmac("sha256", env.platformSessionSecret).update(auth.sessionId).digest("base64url");
  return (method: string, url: string, payload?: unknown) => app.inject({ method, url, payload,
    headers: { cookie: `fm_platform_session=${auth.sessionId}.${signature}`, "x-platform-csrf": String(auth.session.csrf_token) } });
}
const ids = (actions: Array<{ id: string }>) => actions.map((action) => action.id);

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-list-actions-test-"));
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
  // The platform defaults are data (tools/list-actions/defaults): every one passes the kind's checks.
  const { saveEntry } = await import("../config-library/writes.js");
  for (const file of (await readdir(DEFAULTS)).filter((name) => name.endsWith(".json")).sort()) {
    const data = JSON.parse(await readFile(new URL(file, DEFAULTS), "utf8"));
    await saveEntry({ kind: "list_action", id: data.id, data }, TEST_LIBRARY_AUTHOR, "create");
  }
  await saveEntry({ kind: "list_action", id: "test_admin_only", data: { id: "test_admin_only", label: "Admins only", icon: "fa-lock", group: "bulk", subjects: ["project"],
    run: { kind: "handler", handler: "test_admin_only" }, requires: { permission: "manage_company_settings" }, surfaces: { "crm.view": { priority: 900 } } } }, TEST_LIBRARY_AUTHOR, "create");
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

test("every list action route declares its access", async () => {
  const { default: Fastify } = await import("fastify");
  const { registerListActionsApi } = await import("../platform/list-actions/api.js");
  const probe = Fastify();
  const routes = new Map<string, unknown>();
  probe.addHook("onRoute", (route) => { for (const method of [route.method].flat()) if (method !== "HEAD") routes.set(`${method} ${route.url}`, (route.config as { access?: unknown } | undefined)?.access); });
  await probe.register(registerListActionsApi, { prefix: "/v1/platform" });
  await probe.ready();
  await probe.close();
  assert.deepEqual([...routes.keys()].sort(), ["DELETE /v1/platform/organizations/:orgId/list-actions/actions/:actionId", "GET /v1/platform/organizations/:orgId/list-actions",
    "PUT /v1/platform/organizations/:orgId/list-actions/actions", "PUT /v1/platform/organizations/:orgId/list-actions/menu"]);
  for (const [route, access] of routes) assert.equal(access, "customer_or_staff", route);
});

test("the kind refuses an entry that names what the code does not have, or reuses an id for something else", async () => {
  const { saveEntry } = await import("../config-library/writes.js");
  const base = { label: "X", icon: "fa-bolt", group: "bulk", subjects: ["project"] };
  await assert.rejects(saveEntry({ kind: "list_action", id: "bad_action", data: { ...base, id: "bad_action", run: { kind: "published_action", action: "no.such.action" } } }, TEST_LIBRARY_AUTHOR, "create"), /not a published action/);
  await assert.rejects(saveEntry({ kind: "list_action", id: "bad_flow", data: { ...base, id: "bad_flow", run: { kind: "flow", flow_id: "no_such_flow", per: "subject" } } }, TEST_LIBRARY_AUTHOR, "create"), /not a flow template/);
  await assert.rejects(saveEntry({ kind: "list_action", id: "other_id", data: { ...base, id: "not_other_id", run: { kind: "handler", handler: "x" } } }, TEST_LIBRARY_AUTHOR, "create"), /but the entry is/);
  await assert.rejects(saveEntry({ kind: "list_action", id: "bad_surface", data: { ...base, id: "bad_surface", run: { kind: "handler", handler: "x" }, surfaces: { "crm.nowhere": {} } } }, TEST_LIBRARY_AUTHOR, "create"));
  const todo = JSON.parse(await readFile(new URL("todo.json", DEFAULTS), "utf8"));
  await assert.rejects(saveEntry({ kind: "list_action", id: "todo", data: { ...todo, run: { kind: "coming_soon", waitlist: "todo" } } }, TEST_LIBRARY_AUTHOR, "update"), /never reused/);
});

test("the catalog: platform actions, capabilities, permissions; editing needs manage_company_settings and CSRF", async () => {
  const owner = client();
  const orgId = await registerOwner(owner);
  const url = `/v1/platform/organizations/${orgId}/list-actions`;
  const catalog = await owner.request("GET", url);
  assert.equal(catalog.can_edit, true);
  for (const id of ["text", "email", "todo", "tag", "assign", "move_stage", "start_scope", "follow_up", "mark_lost", "merge", "call_list", "worklist"]) {
    assert.ok(catalog.actions.some((action: { id: string; origin: string }) => action.id === id && action.origin === "platform"), `the catalog has ${id}`);
  }
  assert.deepEqual(catalog.menus, {});
  assert.equal(catalog.actions.find((action: { id: string }) => action.id === "merge").count.min, 2);

  // An action whose capability the organization has off is not in its catalog at all.
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "crm.call_lists": false });
  assert.equal(ids((await owner.request("GET", url)).actions).includes("call_list"), false, "call lists are off");
  await saveCapabilityValues(orgId, { "crm.call_lists": true });
  assert.equal(ids((await owner.request("GET", url)).actions).includes("call_list"), true);

  // Direct mail is behind crm.direct_mail, off by default: left out until the flag is on.
  assert.equal(ids(catalog.actions).includes("direct_mail"), false, "direct mail is off by default");
  await saveCapabilityValues(orgId, { "crm.direct_mail": true });
  assert.equal(ids((await owner.request("GET", url)).actions).includes("direct_mail"), true, "direct mail with its flag on");
  await saveCapabilityValues(orgId, { "crm.direct_mail": false });

  // An action that names its setup is offered while its feature is off, marked "setup" (a Set up pill), not left out.
  const textBefore = catalog.actions.find((action: { id: string }) => action.id === "text");
  assert.deepEqual(textBefore.setup, { experience: "comms.setup" });
  assert.equal(textBefore.unavailable, undefined);
  await saveCapabilityValues(orgId, { "comms.sms": false });
  const textOff = (await owner.request("GET", url)).actions.find((action: { id: string }) => action.id === "text");
  assert.equal(textOff?.unavailable, "setup", "texting off: offered with Set up");
  await saveCapabilityValues(orgId, { "comms.sms": true });

  // A member draws the buttons; an action that needs a permission they lack is marked, not hidden; they cannot edit.
  const member = await memberClient(orgId);
  const seen = JSON.parse((await member("GET", url)).body);
  assert.equal(seen.can_edit, false);
  assert.equal(seen.actions.find((action: { id: string }) => action.id === "test_admin_only").unavailable, "permission");
  assert.equal(catalog.actions.find((action: { id: string }) => action.id === "test_admin_only").unavailable, undefined);
  assert.equal((await member("PUT", `${url}/menu`, { surface: "crm.stage", menu: { changes: { text: { hidden: true } } }, expected_revision: 0 })).statusCode, 403);
  assert.equal((await member("PUT", `${url}/actions`, { action: { label: "Mine", icon: "fa-bolt", group: "list", subjects: ["project"], run: { kind: "flow", flow_id: "appointment_new", per: "subject" } }, expected_revision: 0 })).statusCode, 403);
  assert.equal((await member("DELETE", `${url}/actions/flow:appointment_new?expected_revision=0`)).statusCode, 403);
  assert.equal((await owner.raw("PUT", `${url}/menu`, { surface: "crm.stage", menu: { changes: {} }, expected_revision: 0 }, { csrf: false })).statusCode, 403, "CSRF");
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, "signed out");
});

test("menus resolve stage, then pipeline, then surface, then the platform default", async () => {
  const { resolveListActionMenu } = await import("../platform/list-actions/service.js");
  const owner = client();
  const orgId = await registerOwner(owner);
  const url = `/v1/platform/organizations/${orgId}/list-actions`;
  const read = async () => owner.request("GET", url);
  const menu = async (scope: { template_id?: string; stage_id?: string }, surface = "crm.stage") => resolveListActionMenu(await read(), surface as never, scope);

  // The platform default: what the entries say, in priority order, the rest behind More.
  const platform = await menu({});
  assert.deepEqual(ids(platform.main), ["text", "email", "todo", "call_list", "worklist"]);
  assert.deepEqual(ids(platform.more), ["tag", "assign", "move_stage", "follow_up", "mark_lost"]);
  assert.deepEqual(ids((await menu({}, "crm.selection")).main).slice(0, 7), ["worklist", "assign", "start_scope", "follow_up", "mark_lost", "tag", "merge"]);
  assert.deepEqual(ids(resolveListActionMenu(await read(), "crm.selection", {}, { subjectTypes: ["contact"] }).main).includes("assign"), false, "contacts get no project-only action");

  // The surface layer: everywhere on stage buttons, hide email and bring Tag forward.
  const surface = await owner.request("PUT", `${url}/menu`, { surface: "crm.stage", menu: { changes: { email: { hidden: true }, tag: { group: "menu", priority: 15 } } }, expected_revision: 0 });
  assert.equal(surface.key, "crm.stage");
  assert.equal(surface.menu.revision, 1);
  assert.deepEqual(ids((await menu({})).main), ["text", "tag", "todo", "call_list", "worklist"]);
  assert.deepEqual(ids((await menu({})).hidden), ["email"]);

  // The pipeline layer: this pipeline shows email again and sends call lists behind More.
  await owner.request("PUT", `${url}/menu`, { surface: "crm.stage", template_id: "sales_pipeline", menu: { changes: { email: { hidden: false }, call_list: { group: "more" } } }, expected_revision: 0 });
  assert.deepEqual(ids((await menu({ template_id: "sales_pipeline" })).main), ["text", "tag", "email", "todo", "worklist"]);
  assert.ok(ids((await menu({ template_id: "sales_pipeline" })).more).includes("call_list"));
  assert.deepEqual(ids((await menu({ template_id: "another_pipeline" })).main), ["text", "tag", "todo", "call_list", "worklist"], "another pipeline keeps the surface's menu");

  // The stage layer: one stage of that pipeline leads with Move to a stage and hides Text.
  await owner.request("PUT", `${url}/menu`, { surface: "crm.stage", template_id: "sales_pipeline", stage_id: "new", menu: { changes: { text: { hidden: true }, move_stage: { group: "menu", priority: 1 } } }, expected_revision: 0 });
  assert.deepEqual(ids((await menu({ template_id: "sales_pipeline", stage_id: "new" })).main), ["move_stage", "tag", "email", "todo", "worklist"]);
  assert.deepEqual(ids((await menu({ template_id: "sales_pipeline", stage_id: "quoted" })).main), ["text", "tag", "email", "todo", "worklist"], "another stage keeps the pipeline's menu");
  assert.deepEqual(ids((await menu({}, "crm.view")).main), ["worklist", "text", "email", "todo", "call_list", "test_admin_only"], "another surface is untouched");

  // Lost updates, unknown actions and bad scopes are refused; a reset lets the layer below show through.
  const stale = await owner.raw("PUT", `${url}/menu`, { surface: "crm.stage", menu: { changes: {} }, expected_revision: 0 });
  assert.equal(stale.statusCode, 409);
  assert.equal((await owner.raw("PUT", `${url}/menu`, { surface: "crm.stage", menu: { added: [{ id: "no_such_action" }] }, expected_revision: 1 })).statusCode, 400);
  assert.equal((await owner.raw("PUT", `${url}/menu`, { surface: "crm.nowhere", menu: { changes: {} }, expected_revision: 0 })).statusCode, 400);
  assert.equal((await owner.raw("PUT", `${url}/menu`, { surface: "crm.stage", stage_id: "new", menu: { changes: {} }, expected_revision: 0 })).statusCode, 400, "a stage names its pipeline");
  assert.equal((await owner.raw("PUT", `${url}/menu`, { surface: "crm.stage", menu: { changes: { text: { label: "Shout" } } }, expected_revision: 1 })).statusCode, 400, "a menu changes placement only");
  await owner.request("PUT", `${url}/menu`, { surface: "crm.stage", template_id: "sales_pipeline", stage_id: "new", menu: null, expected_revision: 1 });
  assert.deepEqual(ids((await menu({ template_id: "sales_pipeline", stage_id: "new" })).main), ["text", "tag", "email", "todo", "worklist"]);

  // Menus are kept in the slot overlay store but are not slots: the slots answer does not carry them.
  const slots = await owner.request("GET", `/v1/platform/organizations/${orgId}/slots`);
  assert.deepEqual(Object.keys(slots.overlays).filter((id) => id.startsWith("list_actions:")), []);
});

test("an organization's own action is its own object: made from a flow, linked to several pipelines, removed", async () => {
  const { resolveListActionMenu } = await import("../platform/list-actions/service.js");
  const owner = client(), other = client();
  const orgId = await registerOwner(owner);
  const otherOrg = await registerOwner(other);
  const url = `/v1/platform/organizations/${orgId}/list-actions`;

  const made = await owner.request("PUT", `${url}/actions`, { action: { label: "Welcome calls", icon: "fa-phone", group: "list", subjects: ["project", "contact"], run: { kind: "flow", flow_id: "appointment_new", per: "subject" }, surfaces: { "crm.stage": {} } }, expected_revision: 0 });
  assert.equal(made.action.id, "flow:appointment_new");
  assert.equal(made.action.origin, "organization");
  assert.equal(made.action.surfaces, undefined, "an organization's action is on no menu until one links it");
  assert.equal(made.actions_revision, 1);
  const published = await owner.request("PUT", `${url}/actions`, { action: { label: "Set a field", icon: "fa-pen", group: "bulk", subjects: ["project"], run: { kind: "published_action", action: "custom-fields.project.write", input: { values: {} } } }, expected_revision: 1 });
  assert.equal(published.action.id, "org:set_a_field");

  // What an organization may not make.
  const refuse = async (action: unknown, expected = 2) => (await owner.raw("PUT", `${url}/actions`, { action, expected_revision: expected })).statusCode;
  assert.equal(await refuse({ label: "X", icon: "fa-bolt", group: "bulk", subjects: ["project"], run: { kind: "flow", flow_id: "no_such_flow", per: "subject" } }), 400, "an unknown flow");
  assert.equal(await refuse({ label: "X", icon: "fa-bolt", group: "bulk", subjects: ["project"], run: { kind: "published_action", action: "no.such.action" } }), 400, "an unknown published action");
  assert.equal(await refuse({ label: "X", icon: "fa-bolt", group: "bulk", subjects: ["project"], run: { kind: "handler", handler: "text" } }), 400, "browser handlers are code");
  assert.equal(await refuse({ id: "text", label: "X", icon: "fa-bolt", group: "bulk", subjects: ["project"], run: { kind: "published_action", action: "custom-fields.project.write" } }), 200, "an id is always the organization's own");
  assert.ok(ids((await owner.request("GET", url)).actions).includes("org:text"));
  assert.equal(await refuse({ label: "X", icon: "<b>", group: "bulk", subjects: ["project"], run: { kind: "flow", flow_id: "appointment_new", per: "subject" } }, 3), 400, "an icon is a Font Awesome name");
  assert.equal(await refuse({ label: "Late", icon: "fa-bolt", group: "bulk", subjects: ["project"], run: { kind: "flow", flow_id: "appointment_new", per: "subject" } }, 0), 409, "a lost update");

  // One action, two pipelines: each pipeline's menu links it by id.
  for (const template of ["sales_pipeline", "insurance_roof_sale"]) {
    await owner.request("PUT", `${url}/menu`, { surface: "crm.stage", template_id: template, menu: { added: [{ id: "flow:appointment_new", priority: 1 }] }, expected_revision: 0 });
  }
  const catalog = await owner.request("GET", url);
  assert.equal(ids(resolveListActionMenu(catalog, "crm.stage", { template_id: "sales_pipeline" }).main)[0], "flow:appointment_new");
  assert.equal(ids(resolveListActionMenu(catalog, "crm.stage", { template_id: "insurance_roof_sale", stage_id: "any" }).main)[0], "flow:appointment_new");
  assert.equal(ids(resolveListActionMenu(catalog, "crm.stage", {}).main).includes("flow:appointment_new"), false, "not on a pipeline that did not link it");
  assert.equal(catalog.actions.filter((action: { id: string }) => action.id === "flow:appointment_new").length, 1, "one object");

  // Another organization sees neither the action nor the menus, and cannot write here.
  const theirs = await other.request("GET", `/v1/platform/organizations/${otherOrg}/list-actions`);
  assert.equal(ids(theirs.actions).includes("flow:appointment_new"), false);
  assert.deepEqual(theirs.menus, {});
  assert.ok((await other.raw("GET", url)).statusCode >= 400);
  assert.ok((await other.raw("PUT", `${url}/menu`, { surface: "crm.stage", menu: { changes: {} }, expected_revision: 0 })).statusCode >= 400);

  // Removing the action: menus that still name it simply stop showing it.
  assert.equal((await owner.raw("DELETE", `${url}/actions/text?expected_revision=3`)).statusCode, 404, "a platform action is not the organization's to remove");
  await owner.request("DELETE", `${url}/actions/${encodeURIComponent("flow:appointment_new")}?expected_revision=3`);
  const after = await owner.request("GET", url);
  assert.equal(ids(after.actions).includes("flow:appointment_new"), false);
  assert.equal(ids(resolveListActionMenu(after, "crm.stage", { template_id: "sales_pipeline" }).main).includes("flow:appointment_new"), false);
});

test("a board per sales pipeline: only with more than one, named after the pipeline, never brought back", async () => {
  const owner = client();
  const orgId = await registerOwner(owner);
  const { ensurePipelineViews, pipelineViewKey } = await import("../crm/presets.js");
  const { listScopeTemplates, installLibraryScopeTemplate } = await import("../scopes/storage.js");
  const { isSalesTemplate } = await import("../scopes/categories.js");
  const views = async () => (await owner.request("GET", `/v1/crm/organizations/${orgId}/views`)).views as Array<{ id: string; name: string; preset_key?: string; definition: any; pinned?: boolean }>;
  const sales = async () => (await listScopeTemplates(orgId, "default")).filter((template) => isSalesTemplate(template.definition));

  // One sales pipeline: the base Pipeline view is its board and nothing is added.
  const before = await sales();
  if (before.length < 2) {
    assert.equal(await ensurePipelineViews(orgId, { force: true }), 0);
    assert.equal((await views()).some((view) => view.id.startsWith("view_pipeline_")), false);
    for (const id of ["insurance_roof_sale", "in_home_sale"]) { if ((await sales()).length < 2) await installLibraryScopeTemplate(orgId, "default", id).catch(() => null); }
  }
  const pipelines = await sales();
  assert.ok(pipelines.length >= 2, `the organization has more than one sales pipeline: ${pipelines.map((p) => p.id)}`);
  assert.equal(await ensurePipelineViews(orgId, { force: true }), pipelines.length);
  const listed = await views();
  assert.ok(listed.some((view) => view.id === "view_pipeline"), "Pipeline stays");
  assert.equal(listed.find((view) => view.pinned)?.id, "view_new_leads", "the boards go after the views already there: New leads stays first");
  for (const pipeline of pipelines) {
    const view = listed.find((entry) => entry.id === `view_${pipelineViewKey(String(pipeline.id))}`);
    assert.ok(view, `a board for ${pipeline.id}`);
    assert.equal(view!.name, String(pipeline.name));
    assert.equal(view!.definition.layout, "board");
    assert.equal(view!.definition.group_by, "stage_id");
    assert.deepEqual(view!.definition.filter.rules.find((rule: { field: string }) => rule.field === "scope_template_id").value, [String(pipeline.id)]);
  }
  // Again adds nothing; a board someone deleted stays deleted.
  assert.equal(await ensurePipelineViews(orgId, { force: true }), 0);
  const gone = `view_${pipelineViewKey(String(pipelines[0]!.id))}`;
  await owner.request("DELETE", `/v1/crm/organizations/${orgId}/views/${encodeURIComponent(gone)}`);
  assert.equal(await ensurePipelineViews(orgId, { force: true }), 0);
  assert.equal((await views()).some((view) => view.id === gone), false, "a deleted board is not brought back");
});
