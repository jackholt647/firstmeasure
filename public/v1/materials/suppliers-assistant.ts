// Suppliers in the shared FirstMate assistant (GP-575; docs/architecture/guided-experiences.md, "Supplier setup"). There
// is no supplier agent: these tools are the assistant's everywhere, and the agentic supplier setup
// (flow_template/suppliers_setup) is the assistant in a conversation that walks through them, with its widgets beside it
// (libraries/flows/agentic-supplier-widgets.js): who the company buys from, what each one charges (a price sheet read
// here, typed costs, or the typical prices of a researched supplier), and how it takes orders. Every write goes through
// the same published writers as Settings › Price book › Suppliers, as the person.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { invokeAction } from "../platform/publication/actions.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext } from "../flows/agentic.js";
import { listSuppliers } from "./suppliers.js";
import { dollars, pricebookItems, supplierSetupStatus, supplierSummary, typicalPrices } from "./suppliers-setup.js";

export const SUPPLIERS_SETUP_FLOW_ID = "suppliers_setup";
export const SUPPLIERS_SETUP_EXPERIENCE = "operations.suppliers.setup";
const MANAGE = "manage_company_settings";

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("suppliers_user", "A signed-in user is required to work with suppliers.");
  return run.ctx;
}
const inSetup = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === SUPPLIERS_SETUP_FLOW_ID;
/** In the supplier setup, a change redraws the widget it belongs to beside the conversation. */
function changed(run: AgentRun, line: string, widget: "supplier_picker" | "supplier_prices" | "supplier_ordering", supplierId = "") {
  run.changeLog.push(line);
  if (inSetup(run)) pushWidgetRender(run, { widget, open: true, set: { changed: true, ...(supplierId ? { supplier_id: supplierId } : {}) } });
}

function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: MANAGE,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) {
      try {
        if (!(await can(auth(run), "platform.materials").catch(() => false))) return toolError("Materials are not on for this company, so it has no suppliers to set up.");
        return await execute(run, args, key);
      } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}

const act = async (run: AgentRun, action: string, input: JsonObject, key: string) => {
  const ctx = auth(run);
  const result = await invokeAction(userPublicationContext(ctx, { mode: "command", executionKind: "agent" }), { action, target: { scope: "organization", organizationId: ctx.orgId } }, input,
    { idempotencyKey: `assistant:${action}:${key}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}` }) as { value?: unknown };
  return asObject(result?.value ?? result);
};
const cents = (value: unknown) => { const number = Number(value); return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) : null; };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The guided supplier setup is done once the agentic one saved a supplier, so nothing asks to set suppliers up again. */
async function markSetupDone(ctx: PlatformAuthContext) {
  try { await (await import("../guided-experiences/service.js")).markGuidedCompleted(ctx, SUPPLIERS_SETUP_EXPERIENCE, { via: "agentic" }); }
  catch (error) { console.warn("[suppliers-setup] the guided setup could not be marked done", error instanceof Error ? error.message : error); }
}

async function findSupplier(run: AgentRun, id: string) {
  const rows = await listSuppliers(auth(run).orgId);
  const row = rows.find((entry) => entry.id === cleanText(id)) || rows.find((entry) => same(entry.name, cleanText(id)));
  if (!row) throw new Error(`No supplier ${cleanText(id) || "was named"}. Read the suppliers with suppliers_read for their ids.`);
  return row;
}

/** An attached price sheet: the media id given, else the newest file the person attached in this conversation. */
async function attachedFile(run: AgentRun, mediaId: string) {
  const attachments = (list: unknown) => (Array.isArray(list) ? list : []).map(asObject).filter((entry) => cleanText(entry.media_id));
  let found = attachments(run.input.attachments).filter((entry) => !mediaId || cleanText(entry.media_id) === mediaId).at(-1);
  if (!found && cleanText(run.scratch.threadId)) {
    const { listAgentMessages } = await import("../agents/storage.js");
    const messages = (await listAgentMessages(run.agentId, run.orgId, cleanText(run.scratch.threadId), { limit: 30 })).map(asObject).filter((message) => cleanText(message.role) === "user");
    for (const message of messages.reverse()) {
      found = attachments(asObject(message.data).attachments).filter((entry) => !mediaId || cleanText(entry.media_id) === mediaId).at(-1);
      if (found) break;
    }
  }
  if (!found) return null;
  const { readMediaFile } = await import("../platform/storage.js");
  const file = await readMediaFile(run.orgId, cleanText(found.media_id));
  return { name: file.fileName, contentType: file.contentType, bytes: file.bytes };
}

const str = { type: "string" };
const money = { type: "number", minimum: 0, description: "Dollars, what the company pays (a cost, never a sell price)." };
const supplierArg = { type: "string", description: "The supplier's id from suppliers_read (its name also works)." };

export const supplierTools: AgentTool[] = [
  tool("suppliers_read", "The company's suppliers as they stand: each one's id, name, order email, phone, address, delivery fee, how many price book products it carries and how many have a cost, how many typical prices are on file for it (typical_prices_available: a researched supplier's observed prices for items in this price book) and its locations. Also the suggested suppliers (researched distributors and stores) and whether price sheets can be read here. Read it before changing anything you have not read in this conversation.", {}, [], "read",
    async (run) => ({ ok: true, ...(await supplierSetupStatus(auth(run).orgId)) })),

  tool("suppliers_add", "Add suppliers by name: a distributor (ABC Supply), a store (The Home Depot), or anyone they buy from (\"Joe down the street\" is a supplier named as they call him). A name already saved is kept, not added twice. Optionally each one's order email (where Order Materials sends its orders), phone and address. Saved at once.", {
    suppliers: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: false, required: ["name"], properties: { name: str, order_email: str, phone: str, address: str } } }
  }, ["suppliers"], "write", async (run, args) => {
    const ctx = auth(run);
    const wanted = (Array.isArray(args.suppliers) ? args.suppliers : []).map(asObject).map((entry) => ({ name: cleanText(entry.name).replace(/[<>]/g, "").slice(0, 200), order_email: cleanText(entry.order_email), phone: cleanText(entry.phone).slice(0, 80), address: cleanText(entry.address).slice(0, 500) })).filter((entry) => entry.name);
    if (!wanted.length) return toolError("Give at least one supplier's name.");
    const bad = wanted.find((entry) => entry.order_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.order_email));
    if (bad) return toolError(`${bad.order_email} is not an email address. Ask for it again, or add ${bad.name} without one.`);
    const before = await listSuppliers(ctx.orgId);
    // A name already saved keeps its saved spelling ("abc supply" never renames ABC Supply); it is sent only to set an email.
    const apply = wanted.map((entry) => ({ ...entry, name: before.find((row) => same(row.name, entry.name))?.name || entry.name }))
      .filter((entry) => entry.order_email || !before.some((row) => same(row.name, entry.name)));
    if (apply.length) await act(run, "operations.suppliers.setup.apply", { suppliers: apply.map((entry) => ({ name: entry.name, ...(entry.order_email ? { order_email: entry.order_email } : {}) })) }, "add");
    const after = await listSuppliers(ctx.orgId);
    for (const entry of wanted.filter((item) => item.phone || item.address)) {
      const row = after.find((supplier) => same(supplier.name, entry.name));
      if (row) await act(run, "suppliers.supplier.save", { id: row.id, name: row.name, expected_revision: row.revision, ...(entry.phone ? { phone: entry.phone } : {}), ...(entry.address ? { address: entry.address } : {}) }, `contact:${row.id}`);
    }
    await markSetupDone(ctx);
    const added = wanted.filter((entry) => !before.some((row) => same(row.name, entry.name))).map((entry) => entry.name);
    changed(run, added.length ? `Added ${added.join(", ")} as ${added.length === 1 ? "a supplier" : "suppliers"}.` : "Updated your suppliers.", "supplier_picker");
    const items = new Set((await pricebookItems(ctx.orgId).catch(() => [])).map((item) => item.id));
    return { ok: true, added, already_saved: wanted.map((entry) => entry.name).filter((name) => !added.includes(name)), suppliers: (await listSuppliers(ctx.orgId)).map((row) => supplierSummary(row, items)) };
  }),

  tool("supplier_update", "Change one supplier: its name, order email (where Order Materials sends its orders; empty string clears it), phone, address, or delivery fee (amount per delivery and free_above, the order total over which delivery is free; delivery_fee null: no delivery fee, e.g. pickup only or always free). Only what is given changes.", {
    supplier_id: supplierArg, name: str, order_email: str, phone: str, address: str,
    delivery_fee: { type: ["object", "null"], additionalProperties: false, required: ["amount"], properties: { amount: money, free_above: { ...money, description: "Optional: orders over this many dollars deliver free." } } }
  }, ["supplier_id"], "write", async (run, args) => {
    const row = await findSupplier(run, cleanText(args.supplier_id));
    const input: JsonObject = { id: row.id, name: cleanText(args.name).slice(0, 200) || row.name, expected_revision: row.revision };
    const changes: string[] = [];
    if (typeof args.order_email === "string") {
      const email = cleanText(args.order_email);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toolError(`${email} is not an email address.`);
      input.order_email = email; changes.push(email ? `orders go to ${email}` : "no order email");
    }
    if (typeof args.phone === "string") { input.phone = cleanText(args.phone).slice(0, 80); changes.push("phone"); }
    if (typeof args.address === "string") { input.address = cleanText(args.address).slice(0, 500); changes.push("address"); }
    if (args.delivery_fee === null) { input.delivery_fee = null; changes.push("no delivery fee"); }
    else if (args.delivery_fee && typeof args.delivery_fee === "object") {
      const fee = asObject(args.delivery_fee), amount = cents(fee.amount), free = fee.free_above == null ? null : cents(fee.free_above);
      if (amount == null) return toolError("Give the delivery fee in dollars.");
      input.delivery_fee = { amount_cents: amount, free_above_cents: free }; changes.push("delivery fee");
    }
    if (input.name !== row.name) changes.push(`renamed ${input.name}`);
    if (!changes.length) return toolError("Nothing to change was given.");
    await act(run, "suppliers.supplier.save", input, `update:${row.id}`);
    changed(run, `${row.name}: ${changes.join(", ")}.`, "supplier_ordering", row.id);
    const items = new Set((await pricebookItems(run.orgId).catch(() => [])).map((item) => item.id));
    return { ok: true, supplier: supplierSummary(await findSupplier(run, row.id), items) };
  }),

  tool("supplier_remove", "Remove a supplier the person no longer buys from, or one added by mistake. Its costs go with it. Ask first when it has costs (priced > 0).", {
    supplier_id: supplierArg
  }, ["supplier_id"], "write", async (run, args) => {
    const row = await findSupplier(run, cleanText(args.supplier_id));
    await act(run, "suppliers.supplier.archive", { id: row.id }, `remove:${row.id}`);
    changed(run, `Removed ${row.name}.`, "supplier_picker");
    return { ok: true, removed: row.name };
  }),

  tool("supplier_prices_read", "One supplier's price list: each price book product it carries with its unit, its cost from this supplier (null: carried, no cost yet) and SKU, and the price book's own cost. query narrows it (and also lists price book products it does not carry yet that match, to add). In the supplier setup it shows that supplier's price list beside the conversation.", {
    supplier_id: supplierArg, query: str
  }, ["supplier_id"], "read", async (run, args) => {
    const row = await findSupplier(run, cleanText(args.supplier_id));
    const items = await pricebookItems(run.orgId);
    const query = cleanText(args.query).toLowerCase();
    const matches = (item: { name: string; code: string; manufacturer: string }) => !query || [item.name, item.code, item.manufacturer].some((field) => field.toLowerCase().includes(query));
    const byId = new Map(items.map((item) => [item.id, item]));
    const carried = row.offerings.map((offering) => ({ offering, item: byId.get(offering.item_id) })).filter((entry) => entry.item && matches(entry.item));
    const notCarried = query ? items.filter((item) => matches(item) && !row.offerings.some((offering) => offering.item_id === item.id)).slice(0, 40) : [];
    if (inSetup(run)) pushWidgetRender(run, { widget: "supplier_prices", open: true, set: { supplier_id: row.id } });
    return {
      ok: true, supplier: { id: row.id, name: row.name },
      products: carried.slice(0, 300).map(({ offering, item }) => ({ item_id: item!.id, name: item!.name, unit: item!.unit, cost: dollars(offering.price_cents), sku: offering.sku || null, price_book_cost: item!.cost })),
      ...(carried.length > 300 ? { more: carried.length - 300 } : {}),
      ...(notCarried.length ? { not_carried_yet: notCarried.map((item) => ({ item_id: item.id, name: item.name, unit: item.unit, price_book_cost: item.cost })) } : {}),
      price_book_items: items.length, typical_prices_available: typicalPrices(row.name, new Set(items.map((item) => item.id))).length
    };
  }),

  tool("supplier_prices_set", "Set what one supplier charges the company (costs, never a sell price or a markup), saved at once: prices for price book products by item_id (adds them to what it carries); new_items the price book does not have yet (added to the price book first, then priced for this supplier: show the person the list before adding); remove_item_ids it does not carry; copy_from_supplier: the same products and costs as another supplier; use_typical: the typical prices on file for a researched supplier (typical_prices_available). Confirm uncertain matches with the person before saving.", {
    supplier_id: supplierArg,
    prices: { type: "array", maxItems: 2000, items: { type: "object", additionalProperties: false, required: ["item_id", "cost"], properties: { item_id: str, cost: { type: ["number", "null"], minimum: 0, description: "Dollars per the price book item's unit; null: carried, cost not known." }, sku: str } } },
    new_items: { type: "array", maxItems: 300, items: { type: "object", additionalProperties: false, required: ["name", "unit", "cost"], properties: { name: str, unit: { type: "string", description: "As the price book writes it: sq, bundle, roll, ea, lf, box, pail." }, cost: money, sku: str, manufacturer: str,
      category: { type: "string", enum: ["misc", "shingle_roofs", "leak_barriers", "underlayments", "flashing", "accessories", "gutters", "flat_roofs", "flat_roof_accessories"] } } } },
    remove_item_ids: { type: "array", maxItems: 2000, items: str },
    copy_from_supplier: { type: "string", description: "Another supplier's id or name: its products and costs are copied to this one (this one's own costs for the same products are replaced)." },
    use_typical: { type: "boolean" }
  }, ["supplier_id"], "write", async (run, args) => {
    const ctx = auth(run);
    const row = await findSupplier(run, cleanText(args.supplier_id));
    const items = await pricebookItems(ctx.orgId);
    const known = new Set(items.map((item) => item.id));
    const prices = new Map<string, { item_id: string; price_cents: number | null; sku?: string; source?: string }>();
    const notes: string[] = [];
    if (args.use_typical === true) {
      const typical = typicalPrices(row.name, known);
      if (!typical.length) return toolError(`There are no typical prices on file for ${row.name} that match this price book. Ask for a price sheet or a few costs instead.`);
      for (const [id, price] of typical) prices.set(id, { item_id: id, price_cents: Math.round(Number(price) * 100), source: "typical" });
      notes.push(`${typical.length} typical prices`);
    }
    if (cleanText(args.copy_from_supplier)) {
      const from = await findSupplier(run, cleanText(args.copy_from_supplier));
      for (const offering of from.offerings) if (known.has(offering.item_id)) prices.set(offering.item_id, { item_id: offering.item_id, price_cents: offering.price_cents, source: `copied from ${from.name}` });
      notes.push(`copied ${from.offerings.length} from ${from.name}`);
    }
    const unknown: string[] = [];
    for (const entry of (Array.isArray(args.prices) ? args.prices : []).map(asObject)) {
      const id = cleanText(entry.item_id);
      if (!known.has(id)) { unknown.push(id); continue; }
      prices.set(id, { item_id: id, price_cents: entry.cost == null ? null : cents(entry.cost), ...(cleanText(entry.sku) ? { sku: cleanText(entry.sku).slice(0, 120) } : {}) });
    }
    if (unknown.length) return toolError(`These are not price book item ids: ${unknown.slice(0, 8).join(", ")}. Use the ids from supplier_prices_read (query finds products it does not carry yet), or add them as new_items.`);
    const fresh = (Array.isArray(args.new_items) ? args.new_items : []).map(asObject).filter((entry) => cleanText(entry.name) && cents(entry.cost) != null);
    if (fresh.length) {
      const result = await act(run, "pricebook.items.add", { items: fresh.map((entry) => ({ name: cleanText(entry.name).slice(0, 200), unit: cleanText(entry.unit).slice(0, 40) || "ea", internal_cost: Number(entry.cost),
        ...(cleanText(entry.category) ? { category: cleanText(entry.category) } : {}), ...(cleanText(entry.manufacturer) ? { manufacturer: cleanText(entry.manufacturer).slice(0, 120) } : {}), ...(cleanText(entry.sku) ? { code: cleanText(entry.sku).slice(0, 120) } : {}), source: `${row.name} price sheet` })) }, `items:${row.id}`);
      const ids = [...(Array.isArray(result.added) ? result.added : []), ...(Array.isArray(result.matched) ? result.matched : [])].map(asObject);
      for (const entry of fresh) {
        const id = cleanText(ids.find((added) => same(cleanText(added.name), cleanText(entry.name)))?.item_id);
        if (id) prices.set(id, { item_id: id, price_cents: cents(entry.cost), ...(cleanText(entry.sku) ? { sku: cleanText(entry.sku).slice(0, 120) } : {}), source: "price sheet" });
      }
      notes.push(`${fresh.length} new to the price book`);
    }
    const remove = new Set((Array.isArray(args.remove_item_ids) ? args.remove_item_ids : []).map(cleanText).filter(Boolean));
    if (!prices.size && !remove.size) return toolError("Nothing to change was given.");
    let changedRows: unknown[] = [];
    if (prices.size) {
      const result = await act(run, "suppliers.prices.update", { supplier_id: row.id, prices: [...prices.values()].map((entry) => ({ item_id: entry.item_id, price_cents: entry.price_cents, ...(entry.sku ? { sku: entry.sku } : {}), ...(entry.source ? { source: entry.source } : {}) })) }, `prices:${row.id}`);
      changedRows = Array.isArray(result.changed) ? result.changed : [];
    }
    if (remove.size) {
      const current = await findSupplier(run, row.id);
      await act(run, "suppliers.supplier.save", { id: current.id, name: current.name, expected_revision: current.revision, offerings: current.offerings.filter((offering) => !remove.has(offering.item_id)).map((offering) => ({ item_id: offering.item_id, sku: offering.sku, price_cents: offering.price_cents })) }, `remove-items:${row.id}`);
      notes.push(`${remove.size} removed`);
    }
    changed(run, `Updated ${row.name}'s prices.`, "supplier_prices", row.id);
    return { ok: true, supplier: row.name, priced: prices.size, removed: remove.size, ...(notes.length ? { notes } : {}), changed: changedRows.length };
  }),

  tool("supplier_price_sheet_read", "Read a price sheet the person attached in this conversation (a PDF, a spreadsheet .xlsx or .csv, or a photo) for one supplier: each row's product, SKU, unit and cost, matched to the price book item that is the same product where one clearly is (confidence 0-1, note when unsure or the unit differs). Nothing is saved: tell the person what it found (how many matched, which are new, which are unsure), then save what they agree to with supplier_prices_set (prices for matches, new_items for the rest). media_id: optional, a specific attachment; default the newest one.", {
    supplier_id: supplierArg, media_id: str
  }, ["supplier_id"], "read", async (run, args) => {
    const row = await findSupplier(run, cleanText(args.supplier_id));
    const file = await attachedFile(run, cleanText(args.media_id));
    if (!file) return toolError("No file is attached in this conversation yet. Ask them to attach the price sheet (the paperclip, or the price list's Price sheet button).");
    const textual = /^(text\/|application\/(csv|json|x-csv))/i.test(file.contentType) || /\.(csv|tsv|txt)$/i.test(file.name);
    const items = await pricebookItems(run.orgId);
    const { readSupplierPriceSheet } = await import("./supplier-price-sheet.js");
    const read = await readSupplierPriceSheet(run.orgId, row.id, {
      file: { name: file.name.slice(0, 300), content_type: file.contentType.slice(0, 200), ...(textual ? { text: file.bytes.toString("utf8").slice(0, 400_000) } : { data_base64: file.bytes.toString("base64") }) },
      items: items.slice(0, 3000).map((item) => ({ id: item.id, name: item.name.slice(0, 300), ...(item.code ? { code: item.code.slice(0, 120) } : {}), ...(item.unit ? { unit: item.unit.slice(0, 40) } : {}), ...(item.manufacturer ? { manufacturer: item.manufacturer.slice(0, 120) } : {}) }))
    });
    const byId = new Map(items.map((item) => [item.id, item]));
    const rows = read.rows.map((entry) => ({ name: entry.name, sku: entry.sku || null, unit: entry.unit || null, cost: dollars(entry.price_cents), item_id: entry.item_id || null, price_book_name: entry.item_id ? byId.get(entry.item_id)?.name || null : null, price_book_unit: entry.item_id ? byId.get(entry.item_id)?.unit || null : null, confidence: entry.confidence, note: entry.note || null }));
    const sure = rows.filter((entry) => entry.item_id && entry.confidence >= 0.75 && !entry.note);
    return { ok: true, supplier: { id: row.id, name: row.name }, file: read.file, rows: rows.slice(0, 400), ...(rows.length > 400 ? { more: rows.length - 400 } : {}),
      counts: { rows: rows.length, matched: sure.length, unsure: rows.filter((entry) => entry.item_id && !sure.includes(entry)).length, new: rows.filter((entry) => !entry.item_id).length, no_price: rows.filter((entry) => entry.cost == null).length },
      ...(read.warnings.length ? { warnings: read.warnings } : {}) };
  })
];

export const supplierInstructions = `## Suppliers
A supplier is anyone the company buys materials from: a distributor, a store, or a person ("Joe down the street"). Each one has what it carries from the price book with what it costs the company (costs, never sell prices or a markup), an order email (where Order Materials sends its orders), a phone, a delivery fee and branches. suppliers_read shows them all; suppliers_add adds them by name; supplier_update changes contact details and the delivery fee; supplier_remove removes one; supplier_prices_read shows one's price list; supplier_prices_set sets its costs (typed, a researched supplier's typical prices, copied from another supplier, or new products); supplier_price_sheet_read reads a price sheet the person attached and matches it to the price book, saving nothing until they agree. Talk about it in plain words, never ids or field names.`;

/** What the supplier setup's conversation knows each turn: the suppliers as they stand and what the price book holds. */
registerAgenticContext(SUPPLIERS_SETUP_FLOW_ID, async (ctx) => {
  if (!hasPermission(ctx, MANAGE)) return "## Suppliers\n- This person may not change company settings, so they cannot set suppliers up. Say so in one sentence and that someone who manages company settings can; ask nothing else.";
  const status = await supplierSetupStatus(ctx.orgId).catch(() => null);
  if (!status) return "";
  const line = (row: ReturnType<typeof supplierSummary>) => `${row.name} (id ${row.id}): ${row.products ? `${row.products} products, ${row.priced} with a cost` : "no products yet"}${row.typical_prices_available ? `, ${row.typical_prices_available} typical prices on file` : ""}; orders ${row.order_email ? `to ${row.order_email}` : "email not set"}${row.phone ? `, phone ${row.phone}` : ""}; delivery ${row.delivery_fee ? `$${row.delivery_fee.amount}${row.delivery_fee.free_above != null ? `, free over $${row.delivery_fee.free_above}` : ""}` : "fee not set"}${row.locations.length ? `; branches: ${row.locations.map((location) => location.name).join(", ")}` : ""}`;
  return [
    "## Suppliers as they stand now",
    status.suppliers.length ? status.suppliers.map((row) => `- ${line(row)}`).join("\n") : "- None yet.",
    `- Suggested (researched, shown in the picker): ${status.suggestions.map((entry) => `${entry.name}${entry.regions ? ` (${entry.regions})` : ""}`).join("; ") || "none"}.`,
    `- The price book has ${status.pricebook_items} products.${status.pricebook_items ? "" : " With none, a supplier's products come from its price sheet (added as new products) or are typed in."}`,
    `- Reading price sheets: ${status.price_sheets_readable ? "available" : "not available here (ask them to type the main costs instead)"}.`
  ].join("\n");
});
