import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// The FirstMate API (docs/architecture/api-access.md): an outside agent or program connected with a person's key.
// These are the rules that keep a connection inside what its person may do, checked through the real routes.
const root = await mkdtemp(path.join(os.tmpdir(), "api-access-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-api-access-session-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});

const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { buildApp } = await import("../src/app.js");
const { actionExposure, assertExposureClassified, appBlockedReason } = await import("../platform/publication/exposure.js");
const { listActions } = await import("../platform/publication/actions.js");
const { initializePublication } = await import("../platform/publication/bootstrap.js");
const { setOrganizationPolicy } = await import("../api-access/policy.js");

const app = await buildApp();
await app.ready();
after(async () => {
  await app.close();
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

type Reply = { statusCode: number; json: () => any; headers: Record<string, unknown> };
type Person = { userId: string; call: (method: string, url: string, payload?: unknown) => Promise<Reply> };
async function person(orgId: string, name: string, permissions: Record<string, boolean>): Promise<Person> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.test`;
  const userId = `user_${name}_${randomUUID().slice(0, 6)}`;
  const identity = await storage.createIdentity({ email, name, memberships: [{ organization_id: orgId, user_id: userId }] });
  // An empty role list is authoritative: this person has exactly the listed permissions.
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name, status: "active", access_role_ids: [], org_permissions: { level: "custom", items: permissions } } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: "member" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  return { userId, call: (method, url, payload) => app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { cookie, "x-platform-csrf": String(session.session.csrf_token) } }) as never };
}
async function setPermissions(orgId: string, who: Person, permissions: Record<string, boolean>) {
  const current = await storage.readDocument(orgId, "users", who.userId);
  await storage.upsertDocument(orgId, "users", { id: who.userId, data: { ...(current.data as object), access_role_ids: [], org_permissions: { level: "custom", items: permissions } } });
}
const withKey = (key: string, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { authorization: `Bearer ${key}`, ...headers } }) as unknown as Promise<Reply>;
const mcp = async (key: string, method: string, params: Record<string, unknown> = {}) => (await withKey(key, "POST", "/v1/api/mcp", { jsonrpc: "2.0", id: 1, method, params })).json();
const tool = async (key: string, name: string, args: Record<string, unknown>) => {
  const result = (await mcp(key, "tools/call", { name, arguments: args })).result;
  return { isError: result.isError as boolean, value: JSON.parse(result.content[0].text) };
};

const ORG = String((await storage.createOrganization({ name: "API Roofing" })).id);
const OTHER = String((await storage.createOrganization({ name: "Other Roofing" })).id);
const ADMINISH = { connect_api: true, connect_api_write: true, manage_company_settings: true, view_projects: true };
for (const org of [ORG, OTHER]) await saveCapabilityValues(org, { "platform.expanded_access": true, "platform.api_access": true });

test("every action that sends, charges or publishes outside FirstMate is classified, and the decided ones are restricted", () => {
  initializePublication();
  assert.doesNotThrow(() => assertExposureClassified(listActions()));
  assert.throws(() => assertExposureClassified([{ id: "brand-new.thing.send", effect: "external", executionKinds: ["api"] }]), /brand-new\.thing\.send/);
  const level = (id: string) => { const action = listActions().find((entry) => entry.id === id); assert.ok(action, id); return actionExposure("client", action).level; };
  for (const id of ["comms.project.sendSms", "comms.project.sendEmail", "chat.conversation.send", "documents.instance.send", "proposals.send", "payments.payment.refund",
    "payments.invoices.batch.send", "feedback.project.request", "customer-calls.conference.add", "payroll.ledger.post", "payments.invoice.create"]) assert.equal(level(id), "restricted", id);
  for (const id of ["company-profile.save", "customer-calls.analysis.ask"]) assert.equal(level(id), "open", id);
  assert.equal(actionExposure("client", { id: "agent.assistant.x", effect: "write", executionKinds: ["api"] }).level, "never");
  assert.equal(actionExposure("client", { id: "external.quickbooks.invoice.create", effect: "external", executionKinds: ["api"] }).level, "restricted", "an unclassified outside action is restricted");
  // App Studio's blocked list moved here unchanged.
  assert.match(appBlockedReason("payments.payment.refund") || "", /Refunds/);
  assert.equal(appBlockedReason("company-profile.save"), null);
});

test("a person makes a key only within what their role allows, and sees only their own unless an administrator", async () => {
  const reader = await person(ORG, "reader", { connect_api: true, view_projects: true });
  const nobody = await person(ORG, "nobody", { view_projects: true });
  assert.equal((await nobody.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Claude" })).statusCode, 403);
  const readWrite = await reader.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Claude", scope: "read_write" });
  assert.equal(readWrite.statusCode, 403, "making changes needs connect_api_write");
  assert.equal(readWrite.json().error, "api_access_write_denied");
  const made = await reader.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Claude Code", client_kind: "claude" });
  assert.equal(made.statusCode, 201);
  assert.match(made.json().key, /^fmpk_/);
  assert.equal(made.json().connection.scope, "read");
  assert.equal(JSON.stringify((await reader.call("GET", `/v1/api/organizations/${ORG}/connections`)).json()).includes(made.json().key), false, "a key is shown once and never listed");
  assert.equal((await reader.call("GET", `/v1/api/organizations/${ORG}/connections?all=1`)).statusCode, 403);
  const admin = await person(ORG, "admin", { ...ADMINISH, manage_company_users: true });
  const everyone = (await admin.call("GET", `/v1/api/organizations/${ORG}/connections?all=1`)).json().connections;
  assert.ok(everyone.some((connection: { id: string }) => connection.id === made.json().connection.id));
  assert.equal(everyone.find((connection: { id: string }) => connection.id === made.json().connection.id).person_name, "reader", "administrators see whose connection it is");
  assert.equal((await reader.call("GET", `/v1/api/organizations/${ORG}/connections/options`)).json().user_id, reader.userId);
  assert.equal((await admin.call("DELETE", `/v1/api/organizations/${ORG}/connections/${made.json().connection.id}`)).statusCode, 200, "an administrator revokes anyone's");
  assert.equal((await withKey(made.json().key, "GET", "/v1/api/catalog")).statusCode, 401, "a revoked key stops at once");
});

test("a connection reads and changes only what its person may, in its own organization, and restricted actions refuse", async () => {
  const owner = await person(ORG, "owner", ADMINISH);
  const key = (await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Codex", client_kind: "codex", scope: "read_write" })).json().key as string;

  const catalog = (await withKey(key, "GET", "/v1/api/catalog?q=company-profile")).json();
  const save = catalog.operations.find((entry: { id: string }) => entry.id === "company-profile.save");
  assert.equal(save.availability, "available");
  assert.deepEqual(save.lifecycle, { stability: "stable" }, "every operation carries its lifecycle");
  const sms = (await withKey(key, "GET", "/v1/api/catalog?q=sendSms")).json().operations.find((entry: { id: string }) => entry.id === "comms.project.sendSms");
  assert.equal(sms.availability, "restricted", "restricted actions are listed, and marked");
  assert.match(sms.reason, /FirstMate support/);

  const read = await withKey(key, "POST", "/v1/api/data/read", { id: "company-profile.profile" });
  assert.equal(read.statusCode, 200, JSON.stringify(read.json()));
  assert.equal(read.json().result.status, "ready");

  assert.equal((await withKey(key, "POST", "/v1/api/actions/invoke", { action: "company-profile.save", input: { locations: 3 } })).json().error, "api_idempotency_required");
  const changed = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "company-profile.save", input: { locations: 3 } }, { "idempotency-key": "first" });
  assert.equal(changed.statusCode, 200, JSON.stringify(changed.json()));
  assert.equal(changed.json().result.value.locations, 3);
  const again = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "company-profile.save", input: { locations: 3 } }, { "idempotency-key": "first" });
  assert.equal(again.json().result.receipt.replayed, true, "a retry with the same key is never done twice");

  const restricted = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "comms.project.sendSms", target: { scope: "project", projectId: "p1" }, input: {} }, { "idempotency-key": "sms" });
  assert.equal(restricted.statusCode, 403);
  assert.equal(restricted.json().error, "api_operation_restricted");

  const elsewhere = await withKey(key, "POST", "/v1/api/data/read", { id: "company-profile.profile", target: { scope: "organization", organizationId: OTHER } });
  assert.equal(elsewhere.statusCode, 403, "a connection never reaches another organization");

  // Layers only take away: losing a permission stops the connection at its next call.
  await setPermissions(ORG, owner, { connect_api: true, view_projects: true });
  const readOnlyNow = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "company-profile.save", input: { locations: 4 } }, { "idempotency-key": "second" });
  assert.equal(readOnlyNow.statusCode, 403, "without connect_api_write the key acts read-only");
  assert.equal(readOnlyNow.json().error, "api_scope_read_only");
  await setPermissions(ORG, owner, { view_projects: true });
  assert.equal((await withKey(key, "GET", "/v1/api/catalog")).statusCode, 401, "without connect_api the key stops");
  await setPermissions(ORG, owner, ADMINISH);
  await saveCapabilityValues(ORG, { "platform.api_access": false });
  assert.equal((await withKey(key, "GET", "/v1/api/catalog")).statusCode, 401, "the organization switch stops every connection");
  await saveCapabilityValues(ORG, { "platform.api_access": true });
  assert.equal((await withKey(key, "GET", "/v1/api/catalog")).statusCode, 200);
});

test("only FirstMate staff open a restricted action for one organization, and only a restricted one", async () => {
  await assert.rejects(setOrganizationPolicy(ORG, { restricted_open: ["company-profile.save"] }, "staff@example.test"), /not a restricted action/);
  const policy = await setOrganizationPolicy(ORG, { restricted_open: ["comms.project.sendSms"], note: "test" }, "staff@example.test");
  assert.deepEqual(policy.restricted_open, ["comms.project.sendSms"]);
  const owner = await person(ORG, "opened", ADMINISH);
  const key = (await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Cursor", scope: "read_write" })).json().key as string;
  const sms = (await withKey(key, "GET", "/v1/api/catalog?q=sendSms")).json().operations.find((entry: { id: string }) => entry.id === "comms.project.sendSms");
  assert.notEqual(sms.availability, "restricted", "opened for this organization, it falls to the person's own permissions");
  await setOrganizationPolicy(ORG, { restricted_open: [] }, "staff@example.test");
  const customer = await person(ORG, "customer-admin", { ...ADMINISH, manage_company_users: true });
  assert.equal((await customer.call("PUT", `/v1/api/staff/organizations/${ORG}/policy`, { restricted_open: ["comms.project.sendSms"] })).statusCode, 403, "an organization cannot open it itself");
});

test("MCP: one URL and a key, a small fixed tool set, and refusals the model can relay", async () => {
  const owner = await person(ORG, "mcp", ADMINISH);
  const key = (await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Claude Desktop", client_kind: "claude", scope: "read_write" })).json().key as string;
  assert.equal((await app.inject({ method: "POST", url: "/v1/api/mcp", payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} } })).statusCode, 401, "no key, no server");
  const init = await mcp(key, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.match(init.result.instructions, /firstmate_search/);
  const tools = (await mcp(key, "tools/list")).result.tools.map((entry: { name: string }) => entry.name);
  assert.deepEqual(tools, ["firstmate_search", "firstmate_describe", "firstmate_read", "firstmate_list", "firstmate_invoke", "firstmate_how_to_search", "firstmate_how_to_read"]);
  const search = await tool(key, "firstmate_search", { query: "company profile" });
  assert.ok(search.value.matches.some((entry: { id: string }) => entry.id === "company-profile.save"));
  const described = await tool(key, "firstmate_describe", { kind: "action", id: "company-profile.save" });
  assert.equal(described.value.availability, "available");
  assert.ok(described.value.input_schema);
  assert.equal(described.value.lifecycle.stability, "stable");
  const saved = await tool(key, "firstmate_invoke", { action: "company-profile.save", input: { locations: 5 }, idempotency_key: "mcp-1" });
  assert.equal(saved.isError, false, JSON.stringify(saved.value));
  const retry = await tool(key, "firstmate_invoke", { action: "company-profile.save", input: { locations: 5 }, idempotency_key: "mcp-1" });
  assert.equal(retry.value.receipt.replayed, true);
  for (const idempotency_key of [undefined, " ", 123, "a".repeat(201)]) {
    const invalid = await tool(key, "firstmate_invoke", { action: "company-profile.save", input: { locations: 6 }, idempotency_key });
    assert.equal(invalid.value.error, "api_idempotency_required");
  }
  const refused = await tool(key, "firstmate_invoke", { action: "comms.project.sendEmail", idempotency_key: "restricted", target: { scope: "project", projectId: "p1" }, input: {} });
  assert.equal(refused.isError, true);
  assert.equal(refused.value.error, "api_operation_restricted");
  const howTos = await tool(key, "firstmate_how_to_search", { query: "" });
  assert.ok(howTos.value.how_tos.length > 0);
  const howTo = await tool(key, "firstmate_how_to_read", { id: howTos.value.how_tos[0].id });
  assert.equal(JSON.stringify(howTo.value).includes("platform_invoke"), false, "how-tos name this API's tools");
  assert.equal((await withKey(key, "GET", "/v1/api/mcp")).statusCode, 405);
});

test("versions: an unpinned call gets the newest stable version; a pinned deprecated one works with a warning; a retired one refuses", async () => {
  const { registerAction } = await import("../platform/publication/actions.js");
  const probe = (version: string, extra: Record<string, unknown>) => registerAction({
    id: "zz-api-access.versioned", version, implementation: `versioned-${version}`, domain: "test", description: "A versioned probe.", inputSchema: { type: "object" },
    outputSchema: { type: "object", properties: { version: { type: "string" } } }, effect: "read", executionKinds: ["api"], idempotency: "none",
    policy: { scopes: ["organization"], permissions: [] }, execute: () => ({ version }), ...extra
  });
  probe("1", { stability: "stable", deprecated: { since: "2026-12-01", sunset: "2099-01-01", replacement: "2", note: "Version 2 returns the same." } });
  probe("2", { stability: "stable" });
  probe("3", {});
  probe("0", { stability: "stable", deprecated: { since: "2020-01-01", sunset: "2020-07-01" } });
  const owner = await person(ORG, "versions", ADMINISH);
  const key = (await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Versions", scope: "read" })).json().key as string;

  const listed = (await withKey(key, "GET", "/v1/api/catalog?q=zz-api-access.versioned")).json().operations;
  assert.deepEqual(listed.map((entry: { version: string; lifecycle: unknown }) => [entry.version, entry.lifecycle]), [["2", { stability: "stable" }]]);
  const plain = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "zz-api-access.versioned", input: {} }, { "idempotency-key": "v-plain" });
  assert.equal(plain.json().result.value.version, "2");
  assert.equal(plain.headers.deprecation, undefined);

  const pinned = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "zz-api-access.versioned", version: "1", input: {} }, { "idempotency-key": "v-pinned" });
  assert.equal(pinned.statusCode, 200);
  assert.equal(pinned.json().result.value.version, "1");
  assert.equal(pinned.headers.deprecation, `@${Date.parse("2026-12-01T00:00:00Z") / 1000}`);
  assert.equal(pinned.headers.sunset, new Date("2099-01-02T00:00:00Z").toUTCString());
  assert.match(String(pinned.headers.link), /rel="successor-version"/);
  assert.equal(pinned.json().warnings[0].code, "api_version_deprecated");

  const retired = await withKey(key, "POST", "/v1/api/actions/invoke", { action: "zz-api-access.versioned", version: "0", input: {} }, { "idempotency-key": "v-retired" });
  assert.equal(retired.statusCode, 410);
  assert.equal(retired.json().error, "api_version_sunset");

  const viaMcp = await tool(key, "firstmate_invoke", { action: "zz-api-access.versioned", version: "1", input: {}, idempotency_key: "v-mcp" });
  assert.equal(viaMcp.isError, false);
  assert.equal(viaMcp.value.warnings[0].sunset, "2099-01-01");
  const retiredMcp = await tool(key, "firstmate_invoke", { action: "zz-api-access.versioned", version: "0", input: {}, idempotency_key: "v-mcp-0" });
  assert.equal(retiredMcp.isError, true);
  assert.equal(retiredMcp.value.error, "api_version_sunset");
});

test("the public reference and llms.txt describe every operation a connection sees, without any organization or key", async () => {
  // Organization data that must never appear in the public reference.
  const owner = await person(ORG, "reference", ADMINISH);
  await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Reference check", client_kind: "other", scope: "read" });
  const response = await app.inject({ method: "GET", url: "/v1/api/reference" });
  assert.equal(response.statusCode, 200, "no key, no session");
  assert.match(String(response.headers["cache-control"]), /public/);
  const body = response.body;
  for (const secret of [ORG, OTHER, "fmpk_", owner.userId]) assert.equal(body.includes(secret), false, `the reference leaks ${secret}`);
  const reference = response.json();
  const byId = new Map(reference.operations.map((entry: { kind: string; id: string }) => [`${entry.kind}:${entry.id}`, entry]));
  const save = byId.get("action:company-profile.save") as Record<string, unknown>;
  assert.equal(save.exposure, "open");
  assert.ok(save.input_schema, "schemas are included");
  assert.ok(Array.isArray(save.permissions));
  const email = byId.get("action:comms.project.sendEmail") as Record<string, unknown>;
  assert.equal(email.exposure, "restricted");
  assert.match(String(email.exposure_reason), /support/);
  assert.ok(byId.has("data:company-profile.profile"));
  assert.equal(reference.operations.some((entry: { id: string }) => entry.id.startsWith("agent.") || entry.id.startsWith("sandbox.") || entry.id.startsWith("external.")), false, "never-exposed and organization-specific operations are left out");
  for (const entry of reference.operations as Record<string, unknown>[]) for (const internal of ["authorize", "systemKinds", "execute", "capabilities"]) assert.equal(internal in entry, false, `${entry.id} exposes ${internal}`);
  assert.deepEqual(reference.tools.map((entry: { name: string }) => entry.name).slice(0, 2), ["firstmate_search", "firstmate_describe"]);

  // The catalog a connection sees is the reference: the same ids (a connection may see more: its organization's own).
  const key = (await owner.call("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Reference compare", scope: "read" })).json().key as string;
  const catalogIds = new Set((await withKey(key, "GET", "/v1/api/catalog")).json().operations.map((entry: { kind: string; id: string }) => `${entry.kind}:${entry.id}`));
  for (const id of byId.keys()) assert.ok(catalogIds.has(id), `${id} is in the reference but not in a connection's catalog`);

  const etag = String(response.headers.etag);
  assert.equal((await app.inject({ method: "GET", url: "/v1/api/reference", headers: { "if-none-match": etag } })).statusCode, 304);
  const summary = (await app.inject({ method: "GET", url: "/v1/api/reference?summary=1" })).json();
  assert.equal(summary.operations.length, reference.operations.length);
  assert.equal("input_schema" in summary.operations[0] || "schema" in summary.operations[0], false, "the summary has no schemas");
  const one = await app.inject({ method: "GET", url: "/v1/api/reference/action/company-profile.save" });
  assert.equal(one.statusCode, 200);
  assert.deepEqual(one.json().operation.input_schema, save.input_schema);
  assert.equal((await app.inject({ method: "GET", url: "/v1/api/reference/action/agent.anything" })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/v1/api/reference/changelog" })).json().ok, true);

  const llms = await app.inject({ method: "GET", url: "/v1/api/llms.txt", headers: { host: "dev.1m8.ai" } });
  assert.equal(llms.statusCode, 200);
  assert.match(String(llms.headers["content-type"]), /text\/plain/);
  assert.match(llms.body, /^# FirstMate API/);
  assert.match(llms.body, /https:\/\/dev\.1m8\.ai\/v1\/api\/mcp/);
  assert.match(llms.body, /firstmate_invoke/);
  assert.match(llms.body, /llms-full\.txt/);
  assert.ok(llms.body.length < 30_000, `llms.txt stays short (${llms.body.length} characters)`);
  const full = await app.inject({ method: "GET", url: "/v1/api/llms-full.txt", headers: { host: "dev.1m8.ai" } });
  assert.match(full.body, /company-profile\.save/);
  assert.equal(llms.body.includes(ORG), false);
  const spoofed = await app.inject({ method: "GET", url: "/v1/api/llms.txt", headers: { host: "evil.example" } });
  assert.match(spoofed.body, /https:\/\/app\.1m8\.ai\/v1\/api\/mcp/, "links point at our own host only");
  assert.match(llms.body, /https:\/\/dev\.1m8\.ai\/v1\/api\/install\.md/);
  const install = await app.inject({ method: "GET", url: "/v1/api/install.md", headers: { host: "dev.1m8.ai" } });
  assert.equal(install.statusCode, 200);
  assert.match(String(install.headers["content-type"]), /text\/markdown/);
  assert.equal(install.headers["access-control-allow-origin"], "*");
  assert.match(install.body, /^# Install the FirstMate MCP server/);
  assert.match(install.body, /^claude mcp add --transport http firstmate https:\/\/dev\.1m8\.ai\/v1\/api\/mcp$/m);
  assert.match(install.body, /^codex mcp add firstmate --url https:\/\/dev\.1m8\.ai\/v1\/api\/mcp$/m);
  assert.match(install.body, /cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=firstmate&config=/);
  assert.match(install.body, /Settings › Connections › API & agents/);
  assert.match(install.body, /organization\.profile/);
  assert.equal(install.body.includes(ORG), false);
  const installSpoofed = await app.inject({ method: "GET", url: "/v1/api/install.md", headers: { host: "evil.example" } });
  assert.doesNotMatch(installSpoofed.body, /evil\.example/);
});
