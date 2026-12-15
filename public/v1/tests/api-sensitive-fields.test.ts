import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// Field rules (docs/architecture/api-access.md, "Sensitive fields"): reads follow the person's permissions; a property
// marked `x-fm-sensitive` (credentials, account numbers) never reaches an outside connection, administrators' included,
// while a signed-in person reading the same export sees it; and pay rates need manage_payroll everywhere a person reads.
const root = await mkdtemp(path.join(os.tmpdir(), "api-sensitive-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-api-sensitive-session-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});

const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { buildApp } = await import("../src/app.js");
const { initializePublication } = await import("../platform/publication/bootstrap.js");
const { registerDataProvider, listDataProviders } = await import("../platform/publication/providers.js");
const { registerAction, listActions } = await import("../platform/publication/actions.js");
const { redactSensitive, markSensitive, pointerPath, unmarkedSensitiveProperties, SENSITIVE_NAME_ALLOWED, sensitiveOpenKey } = await import("../platform/publication/sensitive.js");
const { validateJson } = await import("../platform/publication/validation.js");

const app = await buildApp();
await app.ready();
after(async () => {
  await app.close();
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

type Reply = { statusCode: number; json: () => any };
async function person(orgId: string, name: string, permissions: Record<string, boolean>) {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.test`;
  const userId = `user_${name}_${randomUUID().slice(0, 6)}`;
  const identity = await storage.createIdentity({ email, name, memberships: [{ organization_id: orgId, user_id: userId }] });
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name, status: "active", access_role_ids: [], org_permissions: { level: "custom", items: permissions } } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: "member" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  return (method: string, url: string, payload?: unknown) => app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { cookie, "x-platform-csrf": String(session.session.csrf_token) } }) as unknown as Promise<Reply>;
}
const withKey = (key: string, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { authorization: `Bearer ${key}`, ...headers } }) as unknown as Promise<Reply>;

const ORG = String((await storage.createOrganization({ name: "Sensitive Roofing" })).id);
await saveCapabilityValues(ORG, { "platform.expanded_access": true, "platform.api_access": true });

// A provider shaped like the real risks: an account number at the top, another inside an array of objects, a secret
// in an open metadata blob nobody could mark ahead of time, and a whole marked object. A tax id in the open blob
// follows permissions now, so it is read like any other field.
const payee = { type: "object", properties: { name: { type: "string" }, bank_account_number: { type: "string", "x-fm-sensitive": "bank account" }, metadata: { type: "object", additionalProperties: true } } };
const schema = { type: "object", properties: {
  name: { type: "string" },
  bank_account_number: { type: "string", "x-fm-sensitive": "bank account" },
  routing_number: { type: "string", "x-fm-sensitive": true },
  payees: { type: "array", items: payee },
  login: { type: "object", "x-fm-sensitive": "credentials", properties: { user: { type: "string" } } }
}, additionalProperties: false };
const value = {
  name: "Acme Roofing", bank_account_number: "000123456789", routing_number: "110000000",
  payees: [{ name: "Pat", bank_account_number: "12-3456789", metadata: { note: "fine", tax_id: "11-1111111", apiKey: "sk_live_x", nested: { client_secret: "abc" } } }, { name: "Sam", bank_account_number: "98-7654321", metadata: {} }],
  login: { user: "acme" }
};
const access = { scopes: ["organization"] as ["organization"], permissions: ["view_projects"] };
initializePublication();
registerDataProvider({ id: "sensitive-test", version: "1", apps: ["settings"], exports: {
  account: { description: "Test export with sensitive fields.", schema, schemaVersion: "1", access, read: async () => ({ value }) },
  payees: { description: "Test list.", schema: { type: "array", items: payee }, schemaVersion: "1", access, read: async () => ({ value: value.payees }), list: async () => ({ items: value.payees }) }
} });
registerAction({ id: "sensitive-test.payee.read", version: "1", domain: "sensitive-test", implementation: "test", description: "Test action with a sensitive output.",
  inputSchema: { type: "object", additionalProperties: false }, outputSchema: payee, effect: "read", executionKinds: ["api"], idempotency: "host", policy: access,
  execute: async () => value.payees[0] });
const WITHHELD = ["bank_account_number", "routing_number", "payees[].bank_account_number", "payees[].metadata.apiKey", "payees[].metadata.nested.client_secret", "login"];

test("a connection does not receive marked fields, nested ones included, and is told which; a person reading the same export sees them", async () => {
  const signedIn = await person(ORG, "owner", { connect_api: true, view_projects: true });
  const key = (await signedIn("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Claude Code", client_kind: "claude" })).json().key as string;

  const viaKey = (await withKey(key, "POST", "/v1/api/data/read", { id: "sensitive-test.account" })).json().result;
  assert.equal(viaKey.status, "ready", JSON.stringify(viaKey));
  assert.deepEqual(viaKey.value, { name: "Acme Roofing", payees: [{ name: "Pat", metadata: { note: "fine", tax_id: "11-1111111", nested: {} } }, { name: "Sam", metadata: {} }] });
  assert.deepEqual([...viaKey.withheld].sort(), [...WITHHELD].sort());
  for (const secret of ["000123456789", "110000000", "12-3456789", "sk_live_x", "abc\""]) assert.equal(JSON.stringify(viaKey).includes(secret), false, secret);

  const direct = (await signedIn("POST", `/v1/publication/organizations/${ORG}/data/read`, { provider: "sensitive-test", export: "account", target: { scope: "organization", organizationId: ORG } })).json();
  assert.equal(direct.status, "ready");
  assert.deepEqual(direct.value, value, "a signed-in person sees everything");
  assert.equal(direct.withheld, undefined);

  const listed = (await withKey(key, "POST", "/v1/api/data/list", { id: "sensitive-test.payees" })).json().result;
  assert.equal(listed.status, "ready", JSON.stringify(listed));
  assert.deepEqual(listed.items.map((item: { name: string }) => item.name), ["Pat", "Sam"]);
  assert.deepEqual([...listed.withheld].sort(), ["bank_account_number", "metadata.apiKey", "metadata.nested.client_secret"]);
  assert.equal(JSON.stringify(listed).includes("12-3456789"), false);

  const mcp = await withKey(key, "POST", "/v1/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "firstmate_read", arguments: { id: "sensitive-test.account" } } });
  const text = String(mcp.json().result.content[0].text);
  assert.equal(text.includes("000123456789"), false, "MCP reads go through the same layer");
  assert.match(text, /bank_account_number/);

  const invoked = (await withKey(key, "POST", "/v1/api/actions/invoke", { action: "sensitive-test.payee.read", input: {} }, { "idempotency-key": "payee-1" })).json();
  assert.equal(invoked.result.value.name, "Pat", JSON.stringify(invoked));
  assert.equal(invoked.result.value.bank_account_number, undefined);
  assert.ok(invoked.result.withheld.includes("bank_account_number"));
  const invokedByPerson = (await signedIn("POST", `/v1/publication/organizations/${ORG}/actions/invoke`, { action: "sensitive-test.payee.read", target: { scope: "organization", organizationId: ORG }, input: {} })).json();
  assert.equal(invokedByPerson.value.bank_account_number, "12-3456789", JSON.stringify(invokedByPerson));
});

test("the marker validates, redaction leaves its input alone, and markSensitive refuses a path that is not there", () => {
  assert.doesNotThrow(() => validateJson(schema, value), "x-fm-sensitive is an annotation the validator accepts");
  const before = JSON.stringify(value);
  redactSensitive(schema, value);
  assert.equal(JSON.stringify(value), before);
  const marked = markSensitive({ type: "object", properties: { rows: { type: "array", items: { type: "object", properties: { rate_cents: { type: "integer" } } } } } }, { "rows[].rate_cents": "pay rate" });
  assert.deepEqual(redactSensitive(marked, { rows: [{ rate_cents: 5 }] }), { value: { rows: [{}] }, withheld: ["rows[].rate_cents"] });
  assert.throws(() => markSensitive({ type: "object", properties: {} }, { "nope": true }), /nope/);
  assert.equal(pointerPath("/payees/0/tax_id"), "payees[].tax_id", "a value path names withheld fields the same way");
  // Declared properties follow their marks only; the name rule is for open parts.
  assert.deepEqual(redactSensitive({ type: "object", properties: { routing: { type: "string" } } }, { routing: "ring all" }).withheld, []);
  for (const name of ["bank_account_number", "routingNumber", "iban", "card_number", "password", "client_secret", "api_key", "refresh_token", "oauth_token"]) assert.ok(sensitiveOpenKey(name), name);
  // Identifiers follow the person's permissions (Jack, 2026-12-14), and short or partial names are not secrets.
  for (const name of ["ssn", "taxId", "ein", "passport_number", "date_of_birth", "tin", "token_count", "routing", "account", "pin", "description"]) assert.equal(sensitiveOpenKey(name), false, name);
});

test("every published property named like a secret or an account number is marked, or allowed with a reason", () => {
  const unmarked: string[] = [];
  for (const provider of listDataProviders()) for (const [name, entry] of Object.entries(provider.exports)) {
    if (provider.id === "sensitive-test") continue;
    for (const field of unmarkedSensitiveProperties(entry.schema as Record<string, unknown>)) if (!SENSITIVE_NAME_ALLOWED[`${provider.id}.${name}:${field}`]) unmarked.push(`${provider.id}.${name}:${field}`);
  }
  for (const action of listActions()) for (const field of unmarkedSensitiveProperties(action.outputSchema as Record<string, unknown>)) {
    if (!SENSITIVE_NAME_ALLOWED[`${action.id}@${action.version}:${field}`]) unmarked.push(`${action.id}@${action.version}:${field}`);
  }
  assert.deepEqual(unmarked, [], "mark these with x-fm-sensitive, or add them to SENSITIVE_NAME_ALLOWED in platform/publication/sensitive.ts with the reason");
  assert.deepEqual(unmarkedSensitiveProperties({ type: "object", properties: { payees: { type: "array", items: { type: "object", properties: { ssn: { type: "string" }, password: { type: "string" }, api_key: { type: "string", "x-fm-sensitive": true } } } } } }), ["payees[].password"]);
});

test("pay rates need manage_payroll: an administrator's key reads them and payroll data, a person without it sees pay sheets without rates in the app and through a key", async () => {
  await storage.saveGlobal(ORG, { data: { app_flags: { platform: { expanded_access: true, materials: true } } } }, { replace: false });
  await saveCapabilityValues(ORG, { "platform.expanded_access": true, "platform.api_access": true, "platform.materials": true, "platform.pricebook": true, "apps.crew": true, "apps.payroll": true });
  const summit = await (await import("../connections/storage.js")).createOrganizationConnection(ORG, { name: "Summit Roofing", relationship_type_ids: ["work_provider"] });
  const { savePaySheet } = await import("../labor/pay-sheets.js");
  const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: {} } as any;
  const saved = await savePaySheet(ORG, { subject: { type: "organization_connection", id: String(summit.id) }, name: "Summit hourly", inputs: [{ name: "hours", source: { kind: "manual" } }],
    entries: [{ label: "Hourly", kind: "hourly", rate_cents: 3200, input: "hours", minimum_cents: 10000 }], equipment: [{ name: "Shingle lift", included: false, rate_cents: 12000 }] }, owner);

  const admin = await person(ORG, "admin", { connect_api: true, manage_company_settings: true, view_materials: true, manage_payroll: true, view_projects: true, manage_projects: true });
  const lister = await person(ORG, "lister", { connect_api: true, manage_company_settings: true, view_materials: true, view_projects: true, manage_projects: true });
  const keyOf = async (who: typeof admin) => (await who("POST", `/v1/api/organizations/${ORG}/connections`, { name: "Claude", client_kind: "claude" })).json().key as string;
  const adminKey = await keyOf(admin), listerKey = await keyOf(lister);
  const rates = (sheets: any[]) => sheets.flatMap((sheet) => [...sheet.entries.map((entry: any) => entry.rate_cents), ...sheet.equipment.map((item: any) => item.rate_cents)]).filter((rate) => rate !== undefined);

  // An administrator's connection reads rates and payroll data like the administrator.
  const adminRead = (await withKey(adminKey, "POST", "/v1/api/data/read", { id: "pay-sheets.catalog" })).json().result;
  assert.equal(adminRead.status, "ready", JSON.stringify(adminRead));
  assert.deepEqual(rates(adminRead.value), [3200, 12000]);
  assert.equal(adminRead.withheld, undefined);
  const payroll = (await withKey(adminKey, "POST", "/v1/api/data/read", { id: "payroll.schedules" })).json().result;
  assert.equal(payroll.status, "ready", JSON.stringify(payroll));
  // A credential is still withheld from an administrator's connection.
  const adminSecret = (await withKey(adminKey, "POST", "/v1/api/data/read", { id: "sensitive-test.account" })).json().result;
  assert.equal(adminSecret.value.bank_account_number, undefined);
  assert.ok(adminSecret.withheld.includes("bank_account_number"));

  // Without manage_payroll the sheets are there, their amounts are not: through a key, the publication route and the editor's own route.
  const listerRead = (await withKey(listerKey, "POST", "/v1/api/data/read", { id: "pay-sheets.catalog" })).json().result;
  assert.equal(listerRead.status, "ready", JSON.stringify(listerRead));
  assert.equal(listerRead.value[0].name, "Summit hourly");
  assert.deepEqual(rates(listerRead.value), []);
  assert.equal(listerRead.value[0].entries[0].minimum_cents, undefined);
  assert.deepEqual([...listerRead.withheld].sort(), ["[].entries[].minimum_cents", "[].entries[].rate_cents", "[].equipment[].rate_cents"]);
  const inApp = (await lister("POST", `/v1/publication/organizations/${ORG}/data/read`, { provider: "pay-sheets", export: "catalog", target: { scope: "organization", organizationId: ORG } })).json();
  assert.deepEqual(rates(inApp.value), [], "the rule is the person's, not only the connection's");
  const editorList = (await lister("GET", `/v1/materials/organizations/${ORG}/pay-sheets`)).json();
  assert.equal(editorList.rates_visible, false);
  assert.equal(editorList.pay_sheets[0].rates_withheld, true);
  assert.deepEqual(rates(editorList.pay_sheets), []);
  assert.deepEqual(rates((await admin("GET", `/v1/materials/organizations/${ORG}/pay-sheets`)).json().pay_sheets), [3200, 12000]);
  const overview = (await lister("GET", `/v1/materials/organizations/${ORG}/pay-sheets/overview`)).json();
  assert.deepEqual(rates(overview.sheets), []);
  // Changing a sheet needs the same permission: a sheet saved without its rates would lose them.
  const change = await lister("PATCH", `/v1/materials/organizations/${ORG}/pay-sheets/${saved.id}`, { name: "Renamed", expected_revision: saved.revision });
  assert.equal(change.statusCode, 403);
  assert.equal(change.json().error, "pay_rates_payroll_required");

  // The workforce setup leaves each crew's pay out and says why.
  const setup = (await lister("POST", `/v1/publication/organizations/${ORG}/data/read`, { provider: "workforce-setup", export: "status", target: { scope: "organization", organizationId: ORG } })).json();
  assert.equal(setup.status, "ready", JSON.stringify(setup));
  assert.equal(setup.value.can.pay, false);
  assert.equal(setup.value.can.pay_needs, "manage_payroll");
  assert.ok(setup.value.assignees.every((row: any) => row.pay === undefined));
  const adminSetup = (await admin("POST", `/v1/publication/organizations/${ORG}/data/read`, { provider: "workforce-setup", export: "status", target: { scope: "organization", organizationId: ORG } })).json();
  assert.equal(adminSetup.value.can.pay, true);
  assert.ok(adminSetup.value.assignees.some((row: any) => row.pay), JSON.stringify(adminSetup.value.assignees));

  for (const [who, key] of [[admin, adminKey], [lister, listerKey]] as const) {
    const connections = (await who("GET", `/v1/api/organizations/${ORG}/connections`)).json().connections as { id: string }[];
    for (const connection of connections) await who("DELETE", `/v1/api/organizations/${ORG}/connections/${connection.id}`);
    assert.equal((await withKey(key, "GET", "/v1/api/catalog")).statusCode, 401);
  }
});
