import assert from "node:assert/strict";
import test from "node:test";

import { resolveCatalogItemToScopeItem } from "../pricebook/resolver.js";

const record = (value: unknown) => value as Record<string, unknown>;

const catalog = {
  items: [{
    id: "gaf_hdz",
    code: "HDZ",
    name: "GAF Timberline HDZ",
    unit: "sq",
    unit_price: 100,
    internal_cost: 60,
    external_description: "Customer description",
    internal_description: "Crew description",
    default_variant_selection: { color: "charcoal", texture: "smooth", pricing_policy: "fixed_forever" },
    default_pricing_update_rule: { id: "fixed_forever", label: "Fixed forever", mode: "fixed" },
    variant_dimensions: [
      {
        id: "color",
        label: "Color",
        kind: "color",
        affects_sku: true,
        values: [
          { id: "charcoal", label: "Charcoal", hex: "#374151" },
          { id: "red", label: "Red", hex: "#b42318", adjustment: { operation: "add", value: 20, target: "sell_price" } }
        ]
      },
      {
        id: "texture",
        label: "Texture",
        kind: "option",
        affects_sku: true,
        values: [
          { id: "smooth", label: "Smooth" },
          { id: "rough", label: "Rough", adjustment: { operation: "multiply", value: 2, target: "sell_price" } }
        ]
      },
      {
        id: "pricing_policy",
        label: "Price behavior",
        kind: "pricing_policy",
        affects_sku: false,
        values: [
          { id: "fixed_forever", label: "Fixed forever", pricing_update_rule: { id: "fixed_forever", mode: "fixed" } },
          { id: "good_for_30_days", label: "Good for 30 days", pricing_update_rule: { id: "good_for_30_days", mode: "conditional", lock_on: ["signature"], expires_after: { amount: 30, unit: "days" } } }
        ]
      }
    ],
    variant_overrides: {
      "color=red|texture=rough|pricing_policy=good_for_30_days": { unit_price: 230 }
    }
  }],
  variation_sets: []
};

test("artifact lines snapshot the selected combination and keep commercial policies out of the SKU", () => {
  const line = resolveCatalogItemToScopeItem(catalog, "gaf_hdz", {
    selected_variants: { color: "red", texture: "rough", pricing_policy: "good_for_30_days" }
  });
  const snapshot = record(line.pricebook_snapshot);
  const updateRule = record(line.pricing_update_rule);

  assert.equal(line.unit_price, 230);
  assert.equal(snapshot.unit_price, 230);
  assert.equal(snapshot.internal_cost, 60);
  assert.equal(updateRule.mode, "conditional");
  assert.deepEqual(updateRule.lock_on, ["signature"]);
  assert.equal(line.sku_key, "HDZ/color:red/texture:rough");
  assert.doesNotMatch(String(line.sku_key), /pricing_policy/);
  assert.deepEqual(line.selected_variants, {
    color: "red",
    texture: "rough",
    pricing_policy: "good_for_30_days"
  });
});

test("fixed forever is the default artifact-line behavior", () => {
  const line = resolveCatalogItemToScopeItem(catalog, "gaf_hdz");
  assert.equal(line.unit_price, 100);
  assert.equal(record(line.pricing_update_rule).mode, "fixed");
  assert.equal(record(line.pricebook_snapshot).unit_price, 100);
});

test("an artifact line can carry a custom rule without changing the price book item", () => {
  const line = resolveCatalogItemToScopeItem(catalog, "gaf_hdz", {
    pricing_update_rule: {
      id: "custom_90_day_rule",
      label: "Good for 90 days",
      mode: "conditional",
      formula: "days_since(doc.sent_at) >= 90 && !doc.signed"
    }
  });
  assert.equal(record(line.pricing_update_rule).id, "custom_90_day_rule");
  assert.equal(record(line.pricebook_snapshot).unit_price, 100);
  assert.equal(record(record(line.pricebook_snapshot).pricing_update_rule).id, "custom_90_day_rule");
  assert.equal(record(catalog.items[0]!.default_pricing_update_rule).id, "fixed_forever");
});

test("variant price formulas use the safe arithmetic subset", () => {
  const formulaCatalog: any = structuredClone(catalog);
  const color = formulaCatalog.items[0]!.variant_dimensions[0]!.values[1]!;
  color.adjustment = { operation: "formula", formula: "base * 1.2 + 5", target: "sell_price" };
  formulaCatalog.items[0]!.variant_overrides = {};
  const line = resolveCatalogItemToScopeItem(formulaCatalog, "gaf_hdz", {
    selected_variants: { color: "red", texture: "smooth", pricing_policy: "fixed_forever" }
  });
  assert.equal(line.unit_price, 125);
});

test("an item with every color removed keeps zero colors through save and load, and still makes lines", async () => {
  const { readFile } = await import("node:fs/promises");
  const vm = await import("node:vm");
  const { catalogSchema } = await import("../pricebook/schemas.js");
  const noColors = {
    id: "plain_shingle",
    name: "Plain shingle",
    itemTypeId: "field_shingles",
    manufacturer: "gaf",
    unit: "sq",
    unit_price: 90,
    // A shingle preset would offer colors: removing them all must not bring them back.
    option_definitions: [{ id: "color", label: "Color", values: [{ value: "charcoal", label: "Charcoal" }] }],
    variant_dimensions: [
      { id: "color", label: "Color", kind: "color", affects_sku: true, values: [] },
      { id: "pricing_policy", label: "Price behavior", kind: "pricing_policy", affects_sku: false, values: [{ id: "fixed_forever", label: "Fixed forever", pricing_update_rule: { id: "fixed_forever", mode: "fixed" } }] },
    ],
  };

  // The server keeps an empty color list as it is, and resolves a line from it.
  const stored = catalogSchema.parse({ items: [noColors], variation_sets: [] });
  const storedColor = (stored.items[0].variant_dimensions as Array<Record<string, unknown>>).find((dimension) => dimension.id === "color");
  assert.deepEqual(storedColor?.values, []);
  const serverLine = record(resolveCatalogItemToScopeItem(stored, "plain_shingle", { quantity: 2 }));
  assert.equal(record(serverLine.pricebook_ref).item_id, "plain_shingle");
  assert.ok(!String(record(serverLine.pricebook_ref).combination_key).includes("color="));

  // The browser library: load the saved book, save what it holds, load that again.
  const source = await readFile(new URL("../../libraries/pricebook/firstmate-pricebook.js", import.meta.url), "utf8");
  const defaults = JSON.parse(await readFile(new URL("../../libraries/pricebook/default-pricebook.json", import.meta.url), "utf8"));
  const loadBook = async (catalog: unknown) => {
    const storage = new Map<string, string>();
    const win: Record<string, unknown> = {
      document: { currentScript: null, getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
      addEventListener() {}, setTimeout, clearTimeout, URL,
      localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem() {} },
      fetch: async () => ({ ok: true, json: async () => defaults }),
      PlatformAPI: { request: async () => ({ pricebook: { manifest: { revision: 1, id: "pb" }, catalog } }) },
      Portal: { state: { organizationId: "org_test" }, util: {} },
    };
    win.window = win;
    vm.runInContext(source, vm.createContext(win));
    const api = win.FirstMatePricebook as Record<string, (...args: unknown[]) => unknown>;
    await api.loadState(true);
    return api;
  };
  const check = (api: Record<string, (...args: unknown[]) => unknown>) => {
    const item = record((record(api.getState()).items as unknown[]).find((entry) => record(entry).id === "plain_shingle"));
    assert.ok(item.id, "the item is still in the book");
    const color = (item.variantDimensions as Array<Record<string, unknown>>).find((dimension) => dimension.kind === "color");
    assert.equal((color?.values as unknown[]).length, 0, "no color is re-created");
    assert.ok(!(item.optionDefinitions as Array<Record<string, unknown>>).some((definition) => definition.id === "color"), "no color option is offered");
    const line = record(api.lineItemFromPricebook("plain_shingle", {}, { manualQuantity: true, quantity: 3 }));
    assert.equal(line.unitPrice, "$90.00");
    assert.equal(line.amount, "$270.00");
    assert.ok(!String(line.skuKey).includes("color"));
    assert.ok(api.scopeItemFromPricebook("plain_shingle", {}, { quantity: 1 }));
    return item;
  };
  const first = await loadBook({ items: [noColors], variation_sets: [] });
  const saved = JSON.parse(JSON.stringify(record(first.getState())));
  check(first);
  check(await loadBook(catalogSchema.parse({ ...saved, items: saved.items })));
});
