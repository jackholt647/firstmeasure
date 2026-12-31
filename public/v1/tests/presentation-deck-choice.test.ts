import { createRequire } from "node:module";
// Which deck an estimate is shown with, and what a whole package says about itself (documents/modules/presentation-service.ts).
import assert from "node:assert/strict";
import test from "node:test";
import "../documents/service.js";
import { offeredChoices, normalizeChoices } from "../documents/modules/presentation-choices.js";
import { deckForEstimate } from "../documents/modules/presentation-service.js";
import type { JsonObject } from "../platform/storage.js";

const line = (name: string): JsonObject => ({ id: name.toLowerCase().replace(/\W+/g, "_"), name, quantity: 1, unit_price: 10, selection: { mode: "fixed", selected: true } });
const option = (group: string, name: string, selected: boolean, children: string[]): JsonObject => ({ id: name.toLowerCase(), name, quantity: 1, selection: { mode: "choice", group_id: group, group_title: "Roof", selected }, children: children.map(line) });
const packages = [{ id: "roof", name: "Roof", selection: { mode: "fixed", selected: true }, children: [
  option("piece_x:roof_package", "Good", false, ["Tear off", "Timberline NS"]),
  option("piece_x:roof_package", "Best", true, ["Tear off", "Timberline UHDZ", "Silver Pledge"])
] }];
const deck = (id: string, trades: string[], ...groups: string[]) => ({ id, data: { name: id, trades, layout: { assemblies: Object.fromEntries(groups.map((group, at) => [`a${at}`, { type: "choice_selection", config: { source: { kind: "group", id: group } } }])) } } });
const decks = [deck("itemized", ["roofing"], "shingle_profile"), deck("options", ["roofing"], "roof_package"), deck("siding", ["siding"], "roof_package")];

test("an estimate sold as whole packages is shown with the trade's deck for packages", () => {
  assert.equal(deckForEstimate("preset_presentation_itemized", packages, decks), "preset_presentation_options");
});

test("the deck a workflow names stays when it fits, when nothing fits better, and when it is the company's own", () => {
  assert.equal(deckForEstimate("preset_presentation_options", packages, decks), "preset_presentation_options");
  assert.equal(deckForEstimate("preset_presentation_itemized", [], decks), "preset_presentation_itemized");
  assert.equal(deckForEstimate("preset_presentation_itemized", packages, [decks[0]!, decks[2]!]), "preset_presentation_itemized", "another trade's deck is never picked");
  assert.equal(deckForEstimate("module_ours", packages, decks), "module_ours");
});

test("a package says what sets it apart and holds everything in it", () => {
  const [group] = offeredChoices(packages, normalizeChoices({})).offered.groups as Array<{ options: JsonObject[] }>;
  assert.deepEqual(group!.options.map((entry) => entry.highlights), [["Timberline NS"], ["Timberline UHDZ", "Silver Pledge"]]);
  assert.deepEqual(group!.options[1]!.includes, ["Tear off", "Timberline UHDZ", "Silver Pledge"]);
});

test("what every package comes with is in its price, so a package costs the same on every slide", () => {
  const parts: any = createRequire(import.meta.url)("../../libraries/doc-parts/firstmate-doc-parts.js");
  const entry = (id: string, price_cents: number, selected = false) => ({ id, title: id, price_cents, selected });
  const state = (subtotal_cents: number, gutter = false) => parts.stateFromPresentation({ pricing: { totals: { subtotal_cents, total_cents: subtotal_cents }, schedule: [] }, offered: {
    groups: [{ id: "piece_1:roof_package", label: "Roof", options: [entry("good", 1_560_270), entry("better", 1_806_870, true)] }], optional: [entry("gutter", 262_200, gutter)] } });
  const prices = (value: any) => value.groups[0].options.map((option: any) => option.price_cents);
  assert.deepEqual(prices(state(2_110_470)), [1_863_870, 2_110_470], "better alone is the total");
  assert.deepEqual(prices(state(2_372_670, true)), [1_863_870, 2_110_470], "an add-on is not in the package's price");
  assert.deepEqual(prices(state(1_806_870)), [1_560_270, 1_806_870], "nothing else in the estimate, nothing added");
});
