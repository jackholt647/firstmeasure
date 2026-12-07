import type { HowToEntry } from "../types.js";

// The price book agent (docs/architecture/flows.md, "The price book agent"); actions in pricebook/item-calculation-publication.ts,
// exercised in tests/pricebook-item-calculation.test.ts.
export const setItemCalculation: HowToEntry = {
  id: "set_item_calculation",
  title: "Set how a price book item's quantity is worked out from the measurements",
  use_when: "The user explains how they figure a material (\"this is how I figure my starter\", \"3 bundles per square\", \"one roll per 4 squares of ice and water\"), or asks how an item's quantity is calculated.",
  keywords: ["price book", "pricebook", "formula", "ratio", "quantity", "calculate materials", "bundles per square", "coverage", "order packaging", "order unit", "starter", "waste"],
  steps: [
    {
      title: "Find the item and read how it is worked out now",
      detail: "The page context names the item open beside the agent (pricebook_item_id, pricebook_item_name, pricebook_item_category); \"this one\" means it. Otherwise platform_invoke pricebook.item.read { query } with the item's name. pricebook.item.read { item_id } answers its unit, formula (null: entered by hand), include_waste, the measurements it reads and its order_packaging.",
      refs: { actions: ["pricebook.item.read"] }
    },
    {
      title: "Find the measurements the user means",
      detail: "platform_read measurement-schemas.dictionary: each measurement's dataset key and unit (eavesLf, rakesLf, roofSquares, valleyLf ...). A formula uses only those keys, numbers, + - * / and parentheses.",
      refs: { data: ["measurement-schemas.dictionary"] }
    },
    {
      title: "Turn their words into the item's formula, unit and packaging",
      detail: "The formula gives the quantity in the item's unit; the packaging says how it is ordered. Starter run along the eaves and rakes, sold in bundles of 100 ft: unit lf, formula \"eavesLf + rakesLf\", order_packaging { order_unit: \"bundle\", units_per_package: 100 }. Shingles at 3 bundles per square: unit sq, formula \"roofSquares\", include_waste true, order_packaging { order_unit: \"bundle\", packages_per_unit: 3 }. Say back what you understood in plain words when it is not clear, before saving."
    },
    {
      title: "Save it",
      detail: "platform_invoke pricebook.item.calculation.set { item_id, formula?, include_waste?, unit?, order_packaging? } with only what changes. It checks the formula against the dictionary and answers the item before and after. Prices never change here. Needs manage_company_settings.",
      refs: { actions: ["pricebook.item.calculation.set"] }
    },
    {
      title: "Confirm",
      detail: "Say what the item now does in the user's words (\"Starter: eaves plus rakes, ordered in bundles of 100 ft.\"), never the raw formula unless they ask."
    }
  ],
  notes: [
    "A Settings > Material calculations line (material_calculations_* tools) is a separate rule that can also size a job's material; this is the price book item's own quantity.",
    "Never add or change prices here; prices are pricebook.prices.update and only when the user asks."
  ]
};
