import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// The price book agent's actions (pricebook/item-calculation-publication.ts; docs/architecture/flows.md "The price book agent").
const dir = await mkdtemp(path.join(os.tmpdir(), "pricebook-item-calculation-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_item_calculation";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "platform.materials": true, "platform.pricebook": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
const viewer = { ...owner, userId: "viewer", role: "member", permissions: { view_pricebook: true }, accessProfile: { roles: [], app_restrictions: [] } } as any;

test("formulas are checked against the measurement dictionary and the price book's grammar", async () => {
  const { formulaConfigTokens, formulaText, applyItemCalculation, itemCalculation } = await import("../pricebook/item-calculation-publication.js");
  assert.equal(formulaText(formulaConfigTokens("(eavesLf + rakesLf) / 100")), "(eavesLf + rakesLf) / 100");
  assert.throws(() => formulaConfigTokens("eaves + rakesLf"), /not a measurement/);
  assert.throws(() => formulaConfigTokens("eavesLf +"), /incomplete/);
  assert.throws(() => formulaConfigTokens("(eavesLf + rakesLf"), /incomplete|parentheses/);
  assert.throws(() => formulaConfigTokens("eavesLf rakesLf"), /operator is missing/);
  const item = { id: "starter", name: "Starter strip", unit: "bundle", internal_cost: 40, unit_price: 40, formulaConfig: { tokens: [{ type: "measurement", value: "eavesLf" }], includeWaste: true }, formula_config: { tokens: [{ type: "measurement", value: "eavesLf" }], includeWaste: true }, metadata: { setup: "pricebook.roofing" } };
  const next = applyItemCalculation(item, { item_id: "starter", formula: "eavesLf + rakesLf", unit: "lf", order_packaging: { order_unit: "bundle", units_per_package: 100 } });
  const read = itemCalculation(next);
  assert.deepEqual([read.unit, read.formula, read.include_waste, read.order_packaging?.units_per_package, read.order_packaging?.order_unit], ["lf", "eavesLf + rakesLf", true, 100, "bundle"], "waste kept when not given");
  assert.deepEqual((next.formula_config as any).tokens, (next.formulaConfig as any).tokens, "both spellings carry the new formula");
  assert.deepEqual([next.internal_cost, next.unit_price, (next.metadata as any).setup], [40, 40, "pricebook.roofing"], "prices and other metadata untouched");
  const byHand = applyItemCalculation(next, { item_id: "starter", formula: null });
  assert.equal(itemCalculation(byHand).quantity, "entered_by_hand");
  assert.equal((byHand.metadata as any).quantity, "entered_by_hand");
  const packed = applyItemCalculation(next, { item_id: "starter", order_packaging: { order_unit: "bundle", packages_per_unit: 3, units_per_package: 33 } });
  assert.deepEqual(packed.order_packaging, { order_unit: "bundle", packages_per_unit: 3 }, "one ratio kept: packages per unit wins");
});

test("the agent reads and sets an item's calculation through published actions, as the person", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Item Calculation" });
  await enableExpandedPlatformFixture(ORG, { "platform.materials": true, "platform.pricebook": true });
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  initializePublication();
  const { invokeAction, describeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  assert.ok(describeAction("pricebook.item.read")?.executionKinds.includes("agent"));
  assert.ok(describeAction("pricebook.item.calculation.set")?.executionKinds.includes("agent"));
  const storage = await import("../pricebook/storage.js");
  const first = (await storage.getOrganizationPricebook(ORG)).catalog.items[0] as any;
  assert.ok(first, "the default price book has items");
  const target = { scope: "organization" as const, organizationId: ORG };
  const read = await invokeAction(userPublicationContext(viewer, { mode: "evaluate" }), { action: "pricebook.item.read", target }, { item_id: first.id }) as any;
  assert.equal(read.value.items[0].id, first.id);
  const found = await invokeAction(userPublicationContext(viewer, { mode: "evaluate" }), { action: "pricebook.item.read", target }, { query: String(first.name).split(/\s+/)[0] }) as any;
  assert.ok(found.value.items.some((item: any) => item.id === first.id), "found by name");
  const change = { item_id: first.id, formula: "roofSquares * 3", include_waste: true, unit: "bundle" };
  await assert.rejects(async () => invokeAction(userPublicationContext(viewer, { mode: "command" }), { action: "pricebook.item.calculation.set", target }, change, { idempotencyKey: "denied" }), /not permitted|permission/i);
  await assert.rejects(async () => invokeAction(userPublicationContext(owner, { mode: "command" }), { action: "pricebook.item.calculation.set", target }, { item_id: first.id, formula: "roofSize * 3" }, { idempotencyKey: "bad" }), /not a measurement/);
  const set = await invokeAction(userPublicationContext(owner, { mode: "command" }), { action: "pricebook.item.calculation.set", target }, change, { idempotencyKey: "set-1" }) as any;
  assert.deepEqual([set.value.after.formula, set.value.after.include_waste, set.value.after.unit], ["roofSquares * 3", true, "bundle"]);
  const after = (await storage.getOrganizationPricebook(ORG)).catalog.items.find((item: any) => item.id === first.id) as any;
  assert.deepEqual(after.formulaConfig.tokens.map((token: any) => token.value), ["roofSquares", "*", "3"]);
  assert.equal(after.internal_cost, first.internal_cost, "the price is untouched");
  await assert.rejects(async () => invokeAction(userPublicationContext(owner, { mode: "command" }), { action: "pricebook.item.calculation.set", target }, { item_id: "nope", unit: "ea" }, { idempotencyKey: "missing" }), /no price book item/);
});
