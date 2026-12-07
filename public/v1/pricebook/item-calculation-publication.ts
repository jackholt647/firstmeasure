import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { badRequest, notFound } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { definitionForKey } from "../platform/publication/measurement-schemas.js";
import { formulaTokens } from "./setups/roofing.js";

/**
 * How a price book item's quantity is worked out (the price book agent, docs/architecture/flows.md "The price book
 * agent"): its quantity formula over the measurement dictionary, whether the job's waste is added, the unit the formula
 * gives, and how it is ordered (order packaging: "3 bundles per square", "100 ft per bundle"). Read one item, then set
 * any of those; prices are never touched here (pricebook.prices.update does prices).
 */
type Item = Record<string, unknown>;
type Token = { type: string; value: string };

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const tokensOf = (item: Item): Token[] => {
  const config = record(item.formula_config || item.formulaConfig);
  return (Array.isArray(config.tokens) ? config.tokens : []).map(record).map((token) => ({ type: String(token.type || ""), value: String(token.value ?? "") })).filter((token) => token.type && token.value);
};
const includeWasteOf = (item: Item) => record(item.formula_config || item.formulaConfig).includeWaste === true;
/** The formula as text, the form the agent writes it in ("(eavesLf + rakesLf) / 100"). */
export function formulaText(tokens: Token[]) {
  return tokens.map((token) => token.value).join(" ").replace(/\( /g, "(").replace(/ \)/g, ")");
}
function packagingOf(item: Item) {
  const raw = record(item.order_packaging || item.orderPackaging);
  if (!Object.keys(raw).length) return null;
  const positive = (value: unknown) => (Number(value) > 0 ? Number(value) : null);
  return {
    order_unit: String(raw.order_unit || ""), order_unit_plural: String(raw.order_unit_plural || ""),
    units_per_package: positive(raw.units_per_package), packages_per_unit: positive(raw.packages_per_unit), description: String(raw.description || "")
  };
}
/** What the agent reads about an item's quantity. */
export function itemCalculation(item: Item) {
  const tokens = tokensOf(item);
  const keys = [...new Set(tokens.filter((token) => token.type === "measurement").map((token) => token.value))];
  const metadata = record(item.metadata);
  return {
    id: String(item.id), name: String(item.name || ""), category: String(item.category || ""), type: String(item.type || ""), manufacturer: String(item.manufacturer || ""),
    unit: String(item.unit || ""),
    formula: tokens.length ? formulaText(tokens) : null,
    include_waste: includeWasteOf(item),
    measurements: keys.map((key) => ({ key, label: String(definitionForKey(key)?.label || key) })),
    order_packaging: packagingOf(item),
    quantity: tokens.length ? "formula" : "entered_by_hand",
    ...(metadata.coverage_per_unit ? { coverage_per_unit: Number(metadata.coverage_per_unit) } : {})
  };
}

const packaging = z.object({
  order_unit: z.string().trim().min(1).max(40),
  order_unit_plural: z.string().trim().max(40).optional(),
  units_per_package: z.number().finite().positive().max(1e6).optional(),
  packages_per_unit: z.number().finite().positive().max(1e6).optional(),
  description: z.string().trim().max(200).optional()
}).strict().refine((value) => value.units_per_package !== undefined || value.packages_per_unit !== undefined, "Give units_per_package or packages_per_unit.");
const setInput = z.object({
  item_id: z.string().trim().min(1).max(160),
  formula: z.string().trim().max(500).nullable().optional(),
  include_waste: z.boolean().optional(),
  unit: z.string().trim().min(1).max(40).optional(),
  order_packaging: packaging.nullable().optional(),
  note: z.string().max(500).optional()
}).strict().refine((value) => ["formula", "include_waste", "unit", "order_packaging"].some((key) => (value as Record<string, unknown>)[key] !== undefined), "Give something to change.");
const readInput = z.object({ item_id: z.string().trim().min(1).max(160).optional(), query: z.string().trim().max(120).optional() }).strict()
  .refine((value) => value.item_id || value.query, "Give an item_id or a query.");

/** Checks a formula against the measurement dictionary and that it can be evaluated; answers its tokens. */
export function formulaConfigTokens(formula: string): Token[] {
  const tokens = formulaTokens(formula);
  if (!tokens.length) throw badRequest("pricebook_item_formula", "The formula is empty.");
  // The same grammar the price book evaluates: operands and operators alternate, parentheses balance.
  let depth = 0, operand = false;
  for (const token of tokens) {
    if (token.type === "paren") {
      if (token.value === "(") { if (operand) throw badRequest("pricebook_item_formula", `Cannot read the formula ${formula}: an operator is missing before "(".`); depth += 1; }
      else { if (!operand || --depth < 0) throw badRequest("pricebook_item_formula", `Cannot read the formula ${formula}: the parentheses do not match.`); }
      continue;
    }
    if (token.type === "operator") { if (!operand) throw badRequest("pricebook_item_formula", `Cannot read the formula ${formula}: "${token.value}" needs a value before it.`); operand = false; continue; }
    if (operand) throw badRequest("pricebook_item_formula", `Cannot read the formula ${formula}: an operator is missing before ${token.value}.`);
    operand = true;
  }
  if (!operand || depth !== 0) throw badRequest("pricebook_item_formula", `Cannot read the formula ${formula}: it is incomplete.`);
  return tokens;
}

/** The item with the changes applied (pure: tested on its own). */
export function applyItemCalculation(item: Item, change: z.infer<typeof setInput>): Item {
  const next: Item = { ...item };
  const metadata = { ...record(item.metadata) };
  if (change.formula !== undefined || change.include_waste !== undefined) {
    const tokens = change.formula === undefined ? tokensOf(item) : change.formula === null || change.formula === "" ? [] : formulaConfigTokens(change.formula);
    const includeWaste = change.include_waste ?? includeWasteOf(item);
    if (tokens.length) {
      const config = { tokens, includeWaste };
      next.formulaConfig = config; next.formula_config = config;
      delete metadata.quantity;
      metadata.measurement_keys = [...new Set(tokens.filter((token) => token.type === "measurement").map((token) => token.value))];
    } else {
      delete next.formulaConfig; delete next.formula_config;
      metadata.quantity = "entered_by_hand";
      delete metadata.measurement_keys;
    }
  }
  if (change.unit !== undefined) next.unit = change.unit;
  if (change.order_packaging !== undefined) {
    delete next.orderPackaging;
    next.order_packaging = change.order_packaging === null ? null : {
      order_unit: change.order_packaging.order_unit,
      ...(change.order_packaging.order_unit_plural ? { order_unit_plural: change.order_packaging.order_unit_plural } : {}),
      // One of the two ratios: packages_per_unit wins where both are read, so only the one given is kept.
      ...(change.order_packaging.packages_per_unit !== undefined ? { packages_per_unit: change.order_packaging.packages_per_unit } : { units_per_package: change.order_packaging.units_per_package }),
      ...(change.order_packaging.description ? { description: change.order_packaging.description } : {})
    };
  }
  metadata.calculation_source = "assistant";
  next.metadata = metadata;
  return next;
}

let registered = false;
export function registerPricebookItemCalculationPublication() {
  if (registered) return;
  registered = true;
  registerAction({
    id: "pricebook.item.read", version: "1", domain: "pricebook", implementation: backendImplementationDigest(),
    description: "Read how price book items' quantities are worked out: by item_id, or the items whose name, code, type or manufacturer match `query` (at most 20). Each answers its unit, its quantity formula over the measurement dictionary (null: entered by hand on each job), whether the job's waste is added, the measurements it reads with their labels, and its order packaging (order_unit with units_per_package, such as 100 ft per bundle, or packages_per_unit, such as 3 bundles per square).",
    inputSchema: zodToJsonSchema(readInput, { $refStrategy: "none" }) as Record<string, unknown>, outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: ["view_pricebook|manage_company_settings"] },
    effect: "read", executionKinds: ["api", "agent", "module"], idempotency: "none",
    execute: async (ctx, _target, value) => {
      const { item_id: itemId, query } = readInput.parse(value);
      const { getOrganizationPricebook } = await import("./storage.js");
      const items = (await getOrganizationPricebook(ctx.organizationId)).catalog.items as Item[];
      if (itemId) {
        const item = items.find((entry) => String(entry.id) === itemId);
        if (!item) throw notFound("pricebook_item_not_found", `There is no price book item ${itemId}.`);
        return { items: [itemCalculation(item)] };
      }
      const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
      const matches = items.filter((item) => item.status !== "archived" && words.every((word) => [item.name, item.code, item.type, item.manufacturer].some((field) => String(field ?? "").toLowerCase().includes(word))));
      return { items: matches.slice(0, 20).map(itemCalculation), ...(matches.length > 20 ? { more: matches.length - 20 } : {}) };
    }
  });
  registerAction({
    id: "pricebook.item.calculation.set", version: "1", domain: "pricebook", implementation: backendImplementationDigest(),
    description: "Change how one price book item's quantity is worked out: `formula` over the measurement dictionary's keys with numbers, + - * / and parentheses, in the item's unit (\"(eavesLf + rakesLf)\" for starter in lf, \"roofSquares\" in squares; null makes it entered by hand), `include_waste` (add the job's waste), `unit` (the unit the formula gives), and `order_packaging` (how it is bought: order_unit with units_per_package, such as 100 lf per bundle, or packages_per_unit, such as 3 bundles per square; null removes it). Only what is given changes; never prices. Read the item first with pricebook.item.read. Returns the item before and after.",
    inputSchema: zodToJsonSchema(setInput, { $refStrategy: "none" }) as Record<string, unknown>, outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"] },
    effect: "write", executionKinds: ["api", "agent", "module"], idempotency: "required",
    validateInput: (value) => { const parsed = setInput.parse(value); if (parsed.formula) formulaConfigTokens(parsed.formula); },
    execute: async (ctx, _target, value) => {
      const change = setInput.parse(value);
      const { getOrganizationPricebook, saveOrganizationCatalog } = await import("./storage.js");
      const book = await getOrganizationPricebook(ctx.organizationId);
      const items = [...(book.catalog.items as Item[])];
      const at = items.findIndex((entry) => String(entry.id) === change.item_id);
      if (at < 0) throw notFound("pricebook_item_not_found", `There is no price book item ${change.item_id}.`);
      const before = items[at]!;
      items[at] = applyItemCalculation(before, change);
      const saved = await saveOrganizationCatalog(ctx.organizationId, { ...book.catalog, items }, Number(book.manifest.revision));
      const after = (saved.catalog.items as Item[]).find((entry) => String(entry.id) === change.item_id) || items[at]!;
      return { before: itemCalculation(before), after: itemCalculation(after) };
    }
  });
}
