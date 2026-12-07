// The supplier setup's data (GP-575): the saved suppliers, the suggested ones and the price book, as the agent's tools
// (suppliers-assistant.ts) and the setup's picker (libraries/flows/agentic-supplier-widgets.js, provider
// `suppliers-setup`) read them.
import type { JsonObject } from "../platform/storage.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { roofingSupplierPresets } from "../pricebook/setups/roofing.js";
import { listSuppliers, type Supplier } from "./suppliers.js";

const MANAGE = "manage_company_settings";
const cleanText = (value: unknown) => String(value ?? "").trim();
export const dollars = (cents: number | null | undefined) => cents == null ? null : Math.round(cents) / 100;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The price book items (id, name, unit, cost), for matching and naming what a supplier carries. */
export async function pricebookItems(orgId: string) {
  const { getOrganizationPricebook } = await import("../pricebook/storage.js");
  const items = ((await getOrganizationPricebook(orgId)).catalog.items || []) as JsonObject[];
  return items.map((item) => ({ id: cleanText(item.id), name: cleanText(item.name), code: cleanText(item.code), unit: cleanText(item.unit), manufacturer: cleanText(item.manufacturer), category: cleanText(item.category), cost: Number.isFinite(Number(item.internal_cost)) ? Number(item.internal_cost) : null }))
    .filter((item) => item.id);
}

/** The researched suppliers (library data), and for a saved supplier with the same name, its typical prices for this price book. */
export function suggestions() {
  return roofingSupplierPresets().map((preset) => ({ id: preset.id, name: preset.name, kind: preset.kind, color: preset.color, regions: preset.regions, prices: preset.prices }));
}
export function typicalPrices(name: string, itemIds: Set<string>) {
  const preset = suggestions().find((entry) => same(entry.name, name));
  return preset ? Object.entries(preset.prices || {}).filter(([id, price]) => itemIds.has(id) && Number(price) > 0) : [];
}

export function supplierSummary(row: Supplier, itemIds: Set<string>) {
  const priced = row.offerings.filter((offering) => offering.price_cents != null).length;
  return {
    id: row.id, name: row.name, order_email: row.order_email || null, phone: row.phone || null, address: row.address || null,
    delivery_fee: row.delivery_fee ? { amount: dollars(row.delivery_fee.amount_cents), free_above: dollars(row.delivery_fee.free_above_cents) } : null,
    products: row.offerings.length, priced, typical_prices_available: typicalPrices(row.name, itemIds).length,
    locations: row.locations.map((location) => ({ id: location.id, name: location.name, order_email: location.order_email || null }))
  };
}

/** Everything the setup knows: the saved suppliers, the suggested ones, the price book's size and whether sheets can be read. */
export async function supplierSetupStatus(orgId: string) {
  const [rows, items] = await Promise.all([listSuppliers(orgId), pricebookItems(orgId).catch(() => [])]);
  const ids = new Set(items.map((item) => item.id));
  const { env } = await import("../src/config/env.js");
  return {
    suppliers: rows.map((row) => supplierSummary(row, ids)),
    suggestions: suggestions().map(({ prices: _prices, ...entry }) => entry),
    pricebook_items: items.length,
    price_sheets_readable: !!env.openaiApiKey && process.env.PRICEBOOK_AI_DISABLED !== "1"
  };
}

/** The picker's data: the saved suppliers and the suggested ones (libraries/flows/agentic-supplier-widgets.js). */
let registered = false;
export function registerSupplierSetupPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "suppliers-setup", version: "1", apps: ["materials", "pricebook"], exports: {
    status: { description: "The supplier setup's state: the company's suppliers (each one's products, how many have a cost, its order email, phone, delivery fee and branches), the suggested suppliers (researched distributors and stores, with a colour), how many products the price book has, and whether price sheets can be read.",
      schema: { type: "object", additionalProperties: true }, schemaVersion: "1",
      access: { scopes: ["organization"], permissions: [MANAGE], capabilities: ["platform.materials"], systemKinds: ["agent"] },
      read: async (ctx) => { const value = await supplierSetupStatus(ctx.organizationId); return { value, revision: value.suppliers.map((row) => `${row.id}:${row.products}:${row.priced}`).join(",") || "none" }; } }
  } });
}
