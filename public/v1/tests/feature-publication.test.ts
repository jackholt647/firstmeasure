import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// GP-789: the assistant changes what Settings › Developer Settings has: features, presets and where apps are.
const dir = await mkdtemp(path.join(os.tmpdir(), "features-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), WORKFORCE_STORAGE_ROOT: path.join(dir, "workforce"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_features";
const flags = { "platform.people_access": true, "platform.expanded_access": true };
const person = (extra: Record<string, unknown> = {}) => ({ orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", identity: { email: "someone@example.com" }, session: { metadata: {} }, organization: { id: ORG, data: {} }, capabilities: { effectiveByKey: flags }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } }, ...extra }) as any;
/** Whoever a signup sandbox made its own organization for: its operator, and no operator of FirstMate. */
const operator = person({ session: { metadata: { source: "signup_sandbox_instance", sandbox_instance_id: "box" } }, organization: { id: ORG, data: {}, metadata: { sandbox_test_org: true, sandbox_instance_id: "box" } } });

let ready: Promise<void> | null = null, turn = 0;
const setup = () => ready ||= (async () => {
  await (await import("../platform/storage.js")).createOrganization({ id: ORG, name: "Features" }).catch(() => {});
  (await import("../platform/publication/bootstrap.js")).initializePublication();
})();
const invoke = async (auth: any, action: string, input: Record<string, unknown>, executionKind = "agent") => {
  await setup();
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const context = { ...userPublicationContext(auth, { mode: "command" }), executionKind } as any;
  return ((await invokeAction(context, { action, target: { scope: "organization", organizationId: ORG } }, input, { idempotencyKey: `turn-${turn += 1}` })) as any).value;
};
const raw = async () => (await import("../platform/capabilities.js")).rawCapabilityValues(ORG);

test("a feature is turned on with what it needs, off with what stops said, and the rest is left alone", async () => {
  await setup();
  const capabilities = await import("../platform/capabilities.js");
  const nodes = capabilities.capabilityDefinitions().filter((node) => node.stores_value !== false && (node.type || "boolean") === "boolean");
  const part = nodes.find((node) => node.parent && nodes.some((other) => other.key === node.parent))!, whole = part.parent!;
  await capabilities.saveCapabilityValues(ORG, { [part.key]: false, [whole]: false });
  const before = await raw();
  const on = await invoke(operator, "platform.features.set", { values: { [part.key]: true } });
  assert.ok(on.also_turned_on.some((one: any) => one.key === whole && one.label), `${whole} comes with ${part.key}`);
  const now = await raw(), moved = Object.keys(now).filter((key) => now[key] !== before[key]).sort();
  assert.deepEqual(moved, [part.key, ...on.also_turned_on.map((one: any) => one.key)].sort(), "nothing else moved");
  const off = await invoke(operator, "platform.features.set", { values: { [whole]: false } });
  assert.ok(off.also_stopped.some((one: any) => one.key === part.key));
  assert.equal((await raw())[part.key], true, "it keeps its own switch");
  const alone = await invoke(operator, "platform.features.set", { values: { [part.key]: true }, with_needed: false });
  assert.deepEqual(alone.also_turned_on, []);
  assert.equal(alone.on_but_not_working[0].key, part.key);
  await assert.rejects(() => invoke(operator, "platform.features.set", { values: { "not.there": true } }), /no feature not\.there/);
  const listed = await invoke(operator, "platform.features.list", { search: part.label });
  assert.equal(listed.features.find((one: any) => one.key === part.key).part_of, whole);
  assert.ok(!listed.features.some((one: any) => one.key.startsWith("equipment.") || one.key.startsWith("permission.")));
});

test("a preset says what it changes and leaves out what it is told to", async () => {
  const { presets } = await invoke(operator, "platform.presets.list", {});
  const preset = presets.find((one: any) => Object.keys(one.changes).length > 1), [kept, ...others] = Object.keys(preset.changes), before = await raw();
  assert.ok(!("platform.expanded_access" in preset.changes || "platform.more_apps" in preset.changes));
  await invoke(operator, "platform.presets.apply", { preset_id: preset.id, leave_out: [kept!] });
  const now = await raw();
  assert.equal(now[kept!], before[kept!]);
  for (const key of others) assert.equal(now[key], preset.changes[key], key);
  await invoke(operator, "platform.presets.apply", { preset_id: preset.id });
  assert.equal((await invoke(operator, "platform.presets.list", {})).presets.find((one: any) => one.id === preset.id).in_use, true);
});

test("an app is placed and the others stay", async () => {
  await invoke(operator, "platform.app-places.set", { places: { "portal.crm": "settings", "portal.feed": "more" } });
  assert.deepEqual(await invoke(operator, "platform.app-places.set", { places: { "portal.crm": "sidebar" } }), { places: { "portal.crm": "sidebar", "portal.feed": "more" } });
});

test("only an operator, only the assistant, and what every company shares only for FirstMate", async () => {
  await assert.rejects(() => invoke(person(), "platform.features.set", { values: { "platform.more_apps": true } }), /authorized operator/);
  await assert.rejects(() => invoke(person(), "platform.features.list", {}), /authorized operator/);
  await assert.rejects(() => invoke(operator, "platform.features.list", {}, "api"), /unavailable in this runtime/);
  for (const [action, input] of [["platform.presets.save", { name: "Ours" }], ["platform.presets.delete", { preset_id: "ours" }], ["platform.presets.new-companies.set", { preset_id: null }]] as const)
    await assert.rejects(() => invoke(operator, action, input), /authorized operator/, action);
});

test("a preset of ours is kept, replaced, given to new companies and deleted", async () => {
  process.env.PLATFORM_TEST_ORG_IDS = ORG;
  const staff = person({ identity: { email: "notifications@1m8.ai" } });
  const made = (await invoke(staff, "platform.presets.save", { name: "Night crews", description: "What a night crew uses" })).preset;
  await invoke(staff, "platform.features.set", { values: { "platform.advanced_app_menu": !(await raw())["platform.advanced_app_menu"] } });
  const find = async () => (await invoke(staff, "platform.presets.list", {})).presets.find((one: any) => one.id === made.id);
  assert.equal((await find()).in_use, false);
  await invoke(staff, "platform.presets.save", { preset_id: made.id });
  assert.deepEqual([(await find()).in_use, (await find()).name], [true, "Night crews"]);
  await invoke(staff, "platform.presets.new-companies.set", { preset_id: made.id });
  assert.equal((await invoke(staff, "platform.presets.list", {})).new_companies_start_with, made.id);
  await invoke(staff, "platform.presets.new-companies.set", { preset_id: null });
  await invoke(staff, "platform.presets.delete", { preset_id: made.id });
  assert.equal(await find(), undefined);
});
