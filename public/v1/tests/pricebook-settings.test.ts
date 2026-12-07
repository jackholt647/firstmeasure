// Price book settings (docs/architecture/pricebook-settings.md): GET/PUT /v1/pricebook/settings read and write a
// whitelisted set of capabilities for the caller's organization; only someone who may edit the price book writes.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import Fastify from "fastify";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const SECRET = "pricebook-settings-fixture-secret";
let storageRoot = "";
let app: ReturnType<typeof Fastify>;

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-pricebook-settings-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", CONFIG_LIBRARY_SOURCE: "store", PLATFORM_HEARTBEAT_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_SESSION_SECRET: SECRET, PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "index.sqlite")
  });
  await import("../platform/capability_defs.js");
  const { registerPricebookSettingsApi } = await import("../pricebook/settings-api.js");
  app = Fastify();
  await app.register(registerPricebookSettingsApi, { prefix: "/v1/pricebook" });
  await app.ready();
});

after(async () => {
  await app?.close();
  (await import("../config-library/library.js")).stopLibrarySync();
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

async function member(orgId: string, label: string, items: Record<string, boolean> | null) {
  const storage = await import("../platform/storage.js");
  const email = `${label}-${randomUUID()}@example.test`;
  const userId = `${label}_${randomUUID().slice(0, 8)}`;
  const identity = await storage.createIdentity({ email, name: label, memberships: [{ organization_id: orgId, user_id: userId }] });
  const permissions = items ? { level: "custom", items } : { level: "owner", items: {} };
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name: label, status: "active", org_permissions: permissions } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: items ? "member" : "owner" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", SECRET).update(session.sessionId).digest("base64url")}`;
  const csrf = String(session.session.csrf_token);
  return (method: "GET" | "PUT", payload?: unknown, withCsrf = true) => app.inject({
    method, url: "/v1/pricebook/settings", payload: payload as any,
    headers: { cookie, ...(withCsrf ? { "x-platform-csrf": csrf } : {}) }
  });
}

async function organization(values: Record<string, unknown> = {}) {
  const storage = await import("../platform/storage.js");
  const org = await storage.createOrganization({ name: `Price book ${randomUUID().slice(0, 6)}` });
  await enableExpandedPlatformFixture(String(org.id), { "platform.materials": true, "platform.pricebook": true, ...values });
  return String(org.id);
}

const DEFAULTS = {
  list_money: { material_prices: false, material_costs: false, labor_prices: false, labor_costs: false },
  skus: false, color_variants: false, price_variants: false, custom_variants: false, global_catalog: false
};

test("signed out is refused; a new organization reads every switch off but the library's defaults", async () => {
  const anonymous = await app.inject({ method: "GET", url: "/v1/pricebook/settings" });
  assert.equal(anonymous.statusCode, 401);
  const orgId = await organization();
  const response = await (await member(orgId, "owner", null))("GET");
  assert.equal(response.statusCode, 200, response.body);
  // color_variants is on through capability_defaults/platform (a library entry); without it every switch is off.
  const { capabilityDefaultValues } = await import("../platform/capabilities.js");
  const expected = { ...DEFAULTS, color_variants: capabilityDefaultValues()["pricebook.color_variants"] === true };
  assert.deepEqual(response.json().settings, expected);
});

test("an organization that had list prices on keeps labor prices; each switch is written separately", async () => {
  const orgId = await organization({ "materials.prices": true });
  const owner = await member(orgId, "owner", null);
  assert.deepEqual((await owner("GET")).json().settings.list_money, { material_prices: true, material_costs: false, labor_prices: true, labor_costs: false });

  const saved = await owner("PUT", { list_money: { labor_prices: false, labor_costs: true }, color_variants: true });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().settings, { ...DEFAULTS, list_money: { material_prices: true, material_costs: false, labor_prices: false, labor_costs: true }, color_variants: true });

  const { rawCapabilityValues } = await import("../platform/capabilities.js");
  const raw = await rawCapabilityValues(orgId);
  assert.equal(raw["materials.labor_prices"], "off");
  assert.equal(raw["materials.labor_costs"], true);

  // Turning material prices off no longer takes labor prices with it once labor is chosen explicitly.
  const again = await owner("PUT", { list_money: { material_prices: false, labor_prices: true } });
  assert.deepEqual(again.json().settings.list_money, { material_prices: false, material_costs: false, labor_prices: true, labor_costs: true });

  const { listMoneyFor } = await import("../pricebook/settings.js");
  assert.deepEqual(await listMoneyFor(orgId, "labor"), { prices: true, costs: true });
  assert.deepEqual(await listMoneyFor(orgId, "material"), { prices: false, costs: false });
  assert.deepEqual(await listMoneyFor(orgId, "equipment"), { prices: false, costs: false });
});

test("only someone who may edit the price book writes, with a CSRF token, and only the settings' own fields", async () => {
  const orgId = await organization();
  const viewer = await member(orgId, "viewer", { view_projects: true });
  assert.equal((await viewer("GET")).statusCode, 200);
  const refused = await viewer("PUT", { skus: true });
  assert.equal(refused.statusCode, 403, refused.body);

  const owner = await member(orgId, "owner", null);
  assert.equal((await owner("PUT", { skus: true }, false)).statusCode, 403);
  // Anything outside the contract (another capability, a non-boolean) is refused, and nothing is written.
  for (const body of [{ "platform.expanded_access": false }, { values: { "materials.ordering": true } }, { skus: "yes" }, { list_money: { equipment_prices: true } }]) {
    const response = await owner("PUT", body);
    assert.equal(response.statusCode, 400, `${JSON.stringify(body)}: ${response.body}`);
  }
  const { rawCapabilityValues } = await import("../platform/capabilities.js");
  assert.equal((await rawCapabilityValues(orgId))["materials.skus"], false);
  assert.equal((await owner("PUT", { skus: true })).json().settings.skus, true);
});

test("the route writes nothing but its whitelisted capabilities", async () => {
  const { PRICEBOOK_SETTINGS_CAPABILITIES } = await import("../pricebook/settings.js");
  assert.deepEqual([...PRICEBOOK_SETTINGS_CAPABILITIES].sort(), [
    "materials.labor_costs", "materials.labor_prices", "materials.material_costs", "materials.prices", "materials.skus",
    "pricebook.color_variants", "pricebook.custom_variants", "pricebook.price_variants"
  ]);
  const orgId = await organization({ "materials.ordering": true });
  const before = { ...(await (await import("../platform/capabilities.js")).rawCapabilityValues(orgId)) };
  await (await member(orgId, "owner", null))("PUT", { list_money: { material_costs: true }, price_variants: true, custom_variants: true });
  const after = await (await import("../platform/capabilities.js")).rawCapabilityValues(orgId);
  const changed = Object.keys(after).filter((key) => after[key] !== before[key]).sort();
  // Saving a list switch also pins labor prices (auto -> off here) so the four switches stay independent.
  assert.deepEqual(changed, ["materials.labor_prices", "materials.material_costs", "pricebook.custom_variants", "pricebook.price_variants"]);
  assert.equal(after["materials.labor_prices"], "off");
});

test("a list line keeps the price book item's internal cost for the cost column; no cost entered stays empty", async () => {
  const orgId = await organization();
  const storage = await import("../platform/storage.js"), materials = await import("../materials/storage.js");
  await storage.upsertDocument(orgId, "projects", { id: "project", data: { title: "1 Cost St", address: "1 Cost St", events: [] } });
  const actor = { orgId, branchId: "default", identity: {}, organization: {}, user: {}, userId: "owner", role: "owner", permissions: { "*": true },
    capabilities: { effectiveByKey: { "platform.materials": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
  const list = await materials.createMaterialList(orgId, "project", { title: "Shingles", resource_type: "material", items: [
    { id: "a", name: "Shingles", quantity: 3, unit: "bundle", projected_unit_price: 40, pricebook_snapshot: { item: { id: "pb_a", internalCost: 28.5 } } },
    { id: "b", name: "Nails", quantity: 1, unit: "box", projected_unit_price: 9, pricebook_snapshot: { item: { id: "pb_b", internalCost: 0 } } },
    { id: "c", name: "Vent", quantity: 1, unit: "ea", projected_unit_cost: 11 }
  ] }, actor);
  const byId = Object.fromEntries(((list as any).current_items as any[]).map((item) => [item.id, item.projected_unit_cost]));
  assert.deepEqual(byId, { a: 28.5, b: undefined, c: 11 });
});

test("the FirstMate global catalog is Coming soon: it reads off, a PUT asking for it is refused, and nothing can store it", async () => {
  const orgId = await organization();
  const owner = await member(orgId, "owner", null);
  const refused = await owner("PUT", { global_catalog: true, skus: true });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.equal(refused.json().error, "global_catalog_coming_soon");
  assert.equal((await owner("GET")).json().settings.skus, false, "a refused request writes nothing");
  const off = await owner("PUT", { global_catalog: false });
  assert.equal(off.statusCode, 200, off.body);
  assert.equal(off.json().settings.global_catalog, false);

  // No capability backs it, so no operator write, preset or library default can turn it on.
  const c = await import("../platform/capabilities.js");
  assert.equal(c.capabilityDefinition("pricebook.global_catalog"), null);
  await assert.rejects(() => c.saveCapabilityValues(orgId, { "pricebook.global_catalog": true }), /Unknown capability/);
  const { pricebookSettingsFromValues, savePricebookSettings } = await import("../pricebook/settings.js");
  assert.equal(pricebookSettingsFromValues({ "pricebook.global_catalog": true } as any).global_catalog, false);
  await assert.rejects(() => savePricebookSettings(orgId, { global_catalog: true }), /coming soon/);
});

// An organization whose capabilities were saved before pricebook.color_variants existed has no stored value for it, so
// it reads the library default (on, capability_defaults/platform) like a new one; an explicit false still turns it off.
test("color variants follow the library default for organizations saved before the switch existed", async () => {
  const library = await import("../config-library/library.js");
  const { saveLibraryEntry } = await import("../platform/capability-library.js");
  const author = { kind: "person" as const, id: "operator@1m8.test" };
  const entry = library.libraryEntry<{ values: Record<string, unknown> }>("capability_defaults", "platform")!;
  await saveLibraryEntry("capability_defaults", "platform", { values: { ...entry.data.values, "pricebook.color_variants": true } }, author);
  try {
    const storage = await import("../platform/storage.js");
    const org = await storage.createOrganization({ name: `Older ${randomUUID().slice(0, 6)}` });
    const orgId = String(org.id);
    // Stored flags as an organization saved them before the key: whole groups, no pricebook.color_variants.
    await storage.mutateGlobal(orgId, () => ({ data: { app_offers: [], app_flags: { platform: { expanded_access: true, materials: true, pricebook: true }, materials: { prices: false, skus: false } } } }));
    const owner = await member(orgId, "owner", null);
    assert.equal((await owner("GET")).json().settings.color_variants, true, "unset reads the default: on");
    assert.equal((await owner("PUT", { color_variants: false })).json().settings.color_variants, false, "an explicit off sticks");
    assert.equal((await owner("GET")).json().settings.color_variants, false);
  } finally {
    await saveLibraryEntry("capability_defaults", "platform", { values: entry.data.values }, author);
  }
});

test("the four list switches are independent: material prices never take labor prices along", async () => {
  const fresh = await member(await organization(), "owner", null);
  const on = await fresh("PUT", { list_money: { material_prices: true } });
  assert.deepEqual(on.json().settings.list_money, { material_prices: true, material_costs: false, labor_prices: false, labor_costs: false });
  assert.equal((await fresh("PUT", { list_money: { labor_prices: true } })).json().settings.list_money.labor_prices, true);
  assert.equal((await fresh("PUT", { list_money: { material_prices: false } })).json().settings.list_money.labor_prices, true, "labor stays on");

  // An organization that had list prices on before the split keeps labor prices when it turns material prices off.
  const older = await member(await organization({ "materials.prices": true }), "owner", null);
  assert.deepEqual((await older("PUT", { list_money: { material_prices: false } })).json().settings.list_money,
    { material_prices: false, material_costs: false, labor_prices: true, labor_costs: false });
});
