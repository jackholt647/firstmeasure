/**
 * Price book settings (docs/architecture/pricebook-settings.md): what an organization's price book offers and what
 * money its Operations lists show. The truth is the organization's capability values; this module is the one place a
 * customer may write them, and only the whitelisted keys below, for whoever may edit the price book.
 */
import type { CapabilityValue } from "../platform/capabilities.js";
import { capabilityValuesForUser, resolveCapabilities, saveCapabilityValues } from "../platform/capabilities.js";

export type ListMoney = { material_prices: boolean; material_costs: boolean; labor_prices: boolean; labor_costs: boolean };
export type PricebookSettings = {
  list_money: ListMoney;
  skus: boolean;
  color_variants: boolean;
  price_variants: boolean;
  custom_variants: boolean;
  global_catalog: boolean;
};

/** The capability behind each boolean setting. labor_prices is the select below. */
const BOOLEAN_KEYS = {
  material_prices: "materials.prices",
  material_costs: "materials.material_costs",
  labor_costs: "materials.labor_costs",
  skus: "materials.skus",
  color_variants: "pricebook.color_variants",
  price_variants: "pricebook.price_variants",
  custom_variants: "pricebook.custom_variants"
} as const;
/** "auto" (unset) follows materials.prices: organizations that had list prices on before the split keep labor prices. */
export const LABOR_PRICES_KEY = "materials.labor_prices";

/** Every capability this route may write. Nothing else, ever. */
export const PRICEBOOK_SETTINGS_CAPABILITIES: readonly string[] = [...Object.values(BOOLEAN_KEYS), LABOR_PRICES_KEY];

export const PRICEBOOK_SETTINGS_WRITE_PERMISSION = "manage_company_settings";

/** The FirstMate global catalog is "Coming soon": asking to turn it on is refused (400). Sending false is accepted. */
export function globalCatalogComingSoon() {
  return Object.assign(new Error("The FirstMate global catalog is coming soon and cannot be turned on yet."), { statusCode: 400, code: "global_catalog_coming_soon" });
}

function laborPrices(values: Record<string, CapabilityValue>) {
  const choice = String(values[LABOR_PRICES_KEY] ?? "auto");
  return choice === "on" || (choice !== "off" && values[BOOLEAN_KEYS.material_prices] === true);
}

/** The settings as the organization chose them (not narrowed by whether Materials or the price book is on). */
export function pricebookSettingsFromValues(values: Record<string, CapabilityValue>): PricebookSettings {
  const on = (key: string) => values[key] === true;
  return {
    list_money: {
      material_prices: on(BOOLEAN_KEYS.material_prices),
      material_costs: on(BOOLEAN_KEYS.material_costs),
      labor_prices: laborPrices(values),
      labor_costs: on(BOOLEAN_KEYS.labor_costs)
    },
    skus: on(BOOLEAN_KEYS.skus),
    color_variants: on(BOOLEAN_KEYS.color_variants),
    price_variants: on(BOOLEAN_KEYS.price_variants),
    custom_variants: on(BOOLEAN_KEYS.custom_variants),
    // The FirstMate global catalog is "Coming soon": there is no switch behind it, so it is always off.
    global_catalog: false
  };
}

export async function readPricebookSettings(orgId: string) {
  return pricebookSettingsFromValues(await capabilityValuesForUser(orgId, undefined, undefined, true));
}

/**
 * Applies a partial of the settings shape. Unknown fields and non-booleans are refused by the route's schema; here a
 * field maps to exactly one whitelisted capability.
 */
export async function savePricebookSettings(orgId: string, partial: { list_money?: Partial<ListMoney> } & Partial<Omit<PricebookSettings, "list_money">>) {
  const values: Record<string, CapabilityValue> = {};
  const money = partial.list_money || {};
  if (typeof money.material_prices === "boolean") values[BOOLEAN_KEYS.material_prices] = money.material_prices;
  if (typeof money.material_costs === "boolean") values[BOOLEAN_KEYS.material_costs] = money.material_costs;
  if (typeof money.labor_costs === "boolean") values[BOOLEAN_KEYS.labor_costs] = money.labor_costs;
  if (typeof money.labor_prices === "boolean") values[LABOR_PRICES_KEY] = money.labor_prices ? "on" : "off";
  // The four list switches are independent: once any is saved, labor prices are pinned to what they read now, so
  // turning material prices on or off never takes labor along. "auto" stays only for organizations that never saved.
  else if (Object.values(money).some((value) => typeof value === "boolean")) {
    values[LABOR_PRICES_KEY] = (await readPricebookSettings(orgId)).list_money.labor_prices ? "on" : "off";
  }
  if (partial.global_catalog === true) throw globalCatalogComingSoon();
  for (const field of ["skus", "color_variants", "price_variants", "custom_variants"] as const) {
    if (typeof partial[field] === "boolean") values[BOOLEAN_KEYS[field]] = partial[field] as boolean;
  }
  if (Object.keys(values).some((key) => !PRICEBOOK_SETTINGS_CAPABILITIES.includes(key))) throw new Error("pricebook settings may only write their own capabilities");
  if (Object.keys(values).length) await saveCapabilityValues(orgId, values);
  return readPricebookSettings(orgId);
}

/** What money a list of this type shows, as it applies (off while Materials is off). Equipment follows material lists. */
export async function listMoneyFor(orgId: string, type: "material" | "labor" | "equipment") {
  const values = await capabilityValuesForUser(orgId);
  const resolution = resolveCapabilities(values);
  const materials = resolution.effectiveByKey["platform.materials"] === true;
  const settings = pricebookSettingsFromValues(values).list_money;
  if (!materials) return { prices: false, costs: false };
  return type === "labor"
    ? { prices: settings.labor_prices, costs: settings.labor_costs }
    : { prices: settings.material_prices, costs: settings.material_costs };
}
