// The provider app keys page (integrations/provider-app-keys.ts, docs/architecture/provider-apps.md): only platform
// administrators reach it, and no answer ever carries a stored key.
import { nextTestPhone, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null, storageRoot = "";
const PAGE = "/v1/integrations/provider-keys", INTUIT = `${PAGE}/intuit`;
const keys = { intuit_client_id: "ABclientid123", intuit_client_secret: "topsecretvalue456", intuit_webhook_verifier: "verifier-789", intuit_environment: "sandbox" };

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-app-keys-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"), CONNECTIONS_PUBLIC_ORIGIN: "https://keys.example.test" });
  for (const key of Object.keys(keys)) delete process.env[key.toUpperCase()];
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../workforce/storage.js")).closeWorkforceDatabase().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

/** The owner of a new organization; `role` also makes them FirstMate staff. */
async function person(role?: string) {
  const suffix = Math.random().toString(36).slice(2, 10), email = `keys-${suffix}@example.test`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email, password: "correct horse battery staple", name: "Owner User", company: "Keys Test Org", organization_id: `org_keys_${suffix}` } });
  assert.ok(response.statusCode < 400, response.body);
  if (role) await (await import("../internal/storage.js")).saveInternalUser({ email, name: "Staff", role, status: "active", account_type: "employee" });
  const cookies = [response.headers["set-cookie"]].flat().map((value: any) => String(value).split(";")[0]);
  const csrf = decodeURIComponent(cookies.find((value) => value?.startsWith("fm_platform_session_csrf="))!.split("=")[1]!);
  return (method: string, url: string, payload?: unknown, headers: Record<string, string> = { "x-platform-csrf": csrf }) => app.inject({ method, url, payload, headers: { cookie: cookies.join("; "), ...headers } });
}
const stored = async (key: string) => ((await (await import("../internal/storage.js")).readInternalDocument("server_config", key))?.data as any)?.value;
const leaks = (body: string) => Object.entries(keys).filter(([key, value]) => key !== "intuit_environment" && body.includes(value)).map(([key]) => key);

test("only platform administrators reach the keys", async () => {
  const anonymous = (method: string, url: string, payload?: unknown) => app.inject({ method, url, payload });
  assert.equal((await anonymous("GET", PAGE)).statusCode, 401);
  assert.equal((await anonymous("PUT", INTUIT, { values: keys })).statusCode, 401);
  for (const role of [undefined, "manager", "technician"]) {
    const call = await person(role);
    const page = await call("GET", PAGE);
    assert.equal(page.statusCode, 403, `${role} page`);
    assert.doesNotMatch(page.body, /<form|<script/);
    assert.equal((await call("PUT", INTUIT, { values: keys })).statusCode, 403, `${role} save`);
  }
  const admin = await person("admin");
  assert.equal((await admin("PUT", INTUIT, { values: keys }, {})).statusCode, 403, "no CSRF token");
  assert.equal((await admin("PUT", INTUIT, { values: keys }, { origin: "https://elsewhere.example" })).statusCode, 403, "another site");
  assert.equal(await stored("intuit_client_id"), undefined);
});

test("an administrator saves keys, the app uses them, and nothing shows them again", async () => {
  const admin = await person("admin"), { providerAppConfig } = await import("../integrations/provider-apps.js");
  const { quickbooksEnvironment } = await import("../integrations/quickbooks/connection.js");
  assert.equal((await providerAppConfig("intuit")).configured, false);
  const before = await admin("GET", PAGE);
  assert.equal(before.statusCode, 200);
  assert.equal(before.headers["cache-control"], "no-store");
  assert.match(String(before.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/);
  assert.match(before.body, /https:\/\/keys\.example\.test\/v1\/integrations\/apps\/intuit\/oauth\/callback/);

  const { intuit_environment: _choice, ...noChoice } = keys;
  assert.equal((await admin("PUT", INTUIT, { values: noChoice })).statusCode, 400, "sandbox or production must be chosen");
  assert.equal(await stored("intuit_client_id"), undefined, "a refused save writes nothing");

  const saved = await admin("PUT", INTUIT, { values: { ...keys, intuit_client_id: ` ${keys.intuit_client_id}\n` } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(leaks(saved.body), []);
  assert.equal(saved.json().app.configured, true);
  const config = await providerAppConfig("intuit");
  assert.deepEqual([config.clientId, config.clientSecret], [keys.intuit_client_id, keys.intuit_client_secret]);
  assert.equal(await quickbooksEnvironment(), "sandbox");
  const page = await admin("GET", PAGE);
  assert.deepEqual(leaks(page.body), []);
  assert.match(page.body, /Ready to connect/);

  // A blank field keeps what is saved; a second save of an existing key replaces it.
  assert.equal((await admin("PUT", INTUIT, { values: { intuit_client_secret: "replacement", intuit_client_id: "" } })).statusCode, 200);
  assert.deepEqual([await stored("intuit_client_id"), await stored("intuit_client_secret")], [keys.intuit_client_id, "replacement"]);

  const events = await (await import("../internal/storage.js")).listInternalDocuments("security_audit");
  const changes = JSON.stringify(events.filter((event: any) => event.data?.type === "provider_app_keys_changed"));
  assert.match(changes, /intuit_client_secret/);
  assert.deepEqual(leaks(changes), []);
  assert.doesNotMatch(changes, /replacement/);
});

test("the auto draft key is one field, used at once and never shown", async () => {
  const admin = await person("admin"), url = `${PAGE}/anthropic`, key = "firstmeasure_auto_draft_api_key", value = "test-anthropic-value-1";
  delete process.env.FIRSTMEASURE_AUTO_DRAFT_API_KEY;
  assert.match((await admin("GET", PAGE)).body, /Anthropic \(auto draft\)<span data-status>Not set up/);
  assert.equal((await admin("PUT", url, { values: { [key]: "two words" } })).statusCode, 400);
  assert.equal((await admin("PUT", url, { values: { intuit_client_id: "x" } })).statusCode, 400);
  assert.equal((await (await person("manager"))("PUT", url, { values: { [key]: value } })).statusCode, 403);
  const saved = await admin("PUT", url, { values: { [key]: value } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual([saved.json().app.configured, saved.json().app.signs_in, saved.body.includes(value)], [true, false, false]);
  assert.equal(await stored(key), value);
  const page = (await admin("GET", PAGE)).body;
  assert.match(page, /Anthropic \(auto draft\)<span data-status class="ok">Ready</);
  assert.equal(page.includes(value), false);
});

test("the photo search key is saved like it, and used over the server's own", async () => {
  const admin = await person("admin"), value = "test-openai-value-1", { openaiKey } = await import("../firstmeasure/photo_providers.js");
  const saved = await admin("PUT", `${PAGE}/openai`, { values: { firstmeasure_photo_search_openai_key: value } });
  assert.equal(saved.statusCode, 200, saved.body); assert.equal(saved.body.includes(value), false);
  assert.equal(await openaiKey(), value);
});

test("values that cannot be right are refused without repeating them", async () => {
  const admin = await person("admin");
  const refused = async (url: string, values: Record<string, string>) => { const r = await admin("PUT", url, { values }); assert.equal(r.statusCode, 400, r.body); return r.body; };
  assert.doesNotMatch(await refused(INTUIT, { intuit_client_secret: "two words" }), /two words/);
  await refused(INTUIT, { intuit_client_id: "alone" });
  await refused(INTUIT, { intuit_environment: "staging" });
  await refused(INTUIT, { data_agent_openai_api_key: "x" });
  await refused(INTUIT, {});
  await refused(`${PAGE}/google`, { gmail_client_secret: "x" });
  await refused(`${PAGE}/constructor`, { x: "x" });
});
