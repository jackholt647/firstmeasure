// @ts-nocheck: a widget definition as data, checked by its own schema.
const L = (id, name, quantity, unit, dollars, extra = {}) => ({ id, name, quantity, unit, amount_cents: Math.round(dollars * 100), depth: 0, variant: "", show_amount: true, ...extra });
const C = (id, name, quantity, unit, extra = {}) => L(id, name, quantity, unit, 0, { depth: 1, variant: "child", show_amount: false, ...extra });
export default {
  title: "Line items", icon: "fa-table-list", category: "data",
  description: "The work and materials in a job, with quantities, prices and the total. Breaks cleanly across pages.",
  inputs: { items: { type: "rows", label: "Line items", required: true, description: "The priced lines of the job. Lines inside a package come after it, one level in.",
    source: { kind: "document", path: "coalesce(params.scope_rows, params.scope_items)" },
    fields: { name: "text", description: "text", quantity: "number", unit: "text", amount_cents: "money", depth: "number", badge: "text" } } },
  settings: [
    { key: "heading", label: "Heading", kind: "text", default: "", placeholder: "Your project" },
    { key: "prices", label: "Prices", kind: "select", default: "lines", options: [{ value: "all", label: "On every line" }, { value: "lines", label: "On every line, except included work" }, { value: "total", label: "Only the total" }, { value: "none", label: "None" }] },
    { key: "show_quantity", label: "Quantities", kind: "toggle", default: true },
    { key: "show_descriptions", label: "Descriptions", kind: "toggle", default: true },
    { key: "show_package_descriptions", label: "Descriptions of packages", kind: "toggle", default: true, when: { key: "show_descriptions", equals: true }, advanced: true },
    { key: "show_package_lines", label: "Lines inside a package", kind: "toggle", default: true },
    { key: "style", label: "Style", kind: "select", default: "table", options: [{ value: "table", label: "Table" }, { value: "simple", label: "Simple" }, { value: "cards", label: "Cards" }], advanced: true },
    { key: "header_color", label: "Header colour", kind: "color", default: "", when: { key: "style", equals: "table" }, advanced: true },
    { key: "item_label", label: "Name of the first column", kind: "text", default: "Description", advanced: true },
    { key: "total_label", label: "Name of the total", kind: "text", default: "Project total", advanced: true },
    { key: "stripes", label: "Shade every other line", kind: "toggle", default: false, when: { key: "style", equals: "table" }, advanced: true }
  ],
  looks: [
    { id: "table", title: "Table", settings: { style: "table" } },
    { id: "simple", title: "Simple", settings: { style: "simple" } },
    { id: "cards", title: "Cards", settings: { style: "cards" } }
  ],
  samples: [
    { id: "full_roof", title: "A full re-roof", inputs: { items: [
      L("a", "Tear off and haul away", 28, "sq", 3360, { description: "Remove the existing roof down to the deck and dispose of it." }),
      L("b", "Architectural shingles", 31, "sq", 9145, { description: "GAF Timberline HDZ, Charcoal. Lifetime limited warranty." }),
      L("c", "Synthetic underlayment", 28, "sq", 1260),
      L("d", "Ice and water shield", 6, "sq", 870, { description: "Eaves, valleys and around every penetration." }),
      L("e", "Drip edge and flashing", 240, "ft", 1080),
      L("f", "Ridge vent", 46, "ft", 690),
      L("g", "Final cleanup and magnetic sweep", 1, "job", 350)
    ] } },
    { id: "short", title: "A small repair", inputs: { items: [
      L("a", "Replace damaged shingles", 2, "sq", 640, { description: "Match the existing shingle as closely as possible." }),
      L("b", "Reseal pipe boots", 3, "each", 225)
    ] } },
    { id: "packages", title: "Packages with lines inside", inputs: { items: [
      L("p1", "Roof replacement", 1, "job", 15840, { variant: "group", description: "Everything to take the old roof off and put the new one on." }),
      C("p1a", "Tear off and haul away", 28, "sq"), C("p1b", "Architectural shingles, Charcoal", 31, "sq"), C("p1c", "Underlayment and ice shield", 34, "sq"), C("p1d", "Ridge vent and flashing", 286, "ft"),
      L("p2", "Seamless gutters", 1, "job", 2460, { variant: "group" }),
      C("p2a", "5 inch aluminum gutters, White", 164, "ft"), C("p2b", "Downspouts", 6, "each"), C("p2c", "Gutter guards", 164, "ft")
    ] } },
    { id: "options", title: "With options chosen", inputs: { items: [
      L("a", "Roof replacement", 31, "sq", 14200, { description: "Architectural shingles, installed to the manufacturer's specification." }),
      L("b", "Upgrade to impact-resistant shingles", 31, "sq", 2480, { badge: "Option you chose", description: "Class 4. Many insurers give a discount for it." }),
      L("c", "Two skylights", 2, "each", 2190, { badge: "Option you chose" }),
      L("d", "Loyalty discount", 1, "", -500)
    ] } },
    { id: "long", title: "Long descriptions", inputs: { items: [
      L("a", "Siding replacement", 2140, "sq ft", 21400, { description: "Remove the existing siding on all four elevations, inspect the sheathing and replace up to two sheets of damaged OSB at no charge. Install a weather-resistant barrier with taped seams, then fiber cement lap siding with a 6 inch exposure, blind nailed and caulked at every joint." }),
      L("b", "Trim, soffit and fascia", 380, "ft", 5320, { description: "Aluminum-wrapped fascia with vented soffit. Corner boards and window trim in a smooth composite, painted to match the siding colour you choose." }),
      L("c", "Paint and caulk", 1, "job", 2650, { description: "Two coats of exterior acrylic on all trim, with colour-matched sealant. Includes masking, protection of plants and walkways, and a final walk-through with you." })
    ] } }
  ],
  preview: [{ key: "count", kind: "range", label: "Number of lines", input: "items", min: 1, max: 40 }],
  outputs: { total_cents: { type: "money", label: "Total", description: "The sum of the lines, from our pricing." }, line_count: { type: "number", label: "Number of lines" } },
  explain: [
    "The lines come from the document. On a proposal they are made from the work you choose, your price book and the job's measurements.",
    "Lines inside a package are shown under it. The package carries the price.",
    "Our pricing adds the lines up. The document’s discounts and tax are shown when there are any."
  ],
  full_view: { title: "How line items work", button: "See how lines are made", sections: ["data", "price_book_lines", "settings", "calculation", "outputs"] },
  frame: { w: 540, h: 260 },
  code: `
const s = settings, items = inputs.items.filter((item) => s.show_package_lines || !(item.depth > 0));
const each = s.prices === 'lines' || s.prices === 'all', cards = s.style === 'cards', table = s.style === 'table';
const total = await pricing.total(inputs.items), doc = await pricing.document();
const deep = (item) => Number(item.depth) || 0;
// A line that holds the lines after it (an option inside a package too).
const holds = (item) => { const next = items[items.indexOf(item) + 1]; return !!next && deep(next) > deep(item); };
const qty = (item) => item.quantity === null || item.quantity === undefined || item.quantity === '' || (Number(item.quantity) === 1 && (!item.unit || /^(ea|each|job)$/i.test(item.unit) && holds(item))) ? '' : ui.number(item.quantity) + (item.unit ? ' ' + item.unit : '');
const row = (item, index) => {
  const child = deep(item) > 0, group = holds(item), before = items.slice(0, index).reverse().find((other) => deep(other) < deep(item)), name = item.display_name || item.name || 'Item';
  const words = ui.stack([
    item.badge ? ui.text(item.badge, { size: 7.5, weight: 700, color: 'primary', upper: true }) : null,
    ui.text(name, { size: child ? 9.5 : 10.5, weight: group ? 700 : child ? 400 : 650, color: child && !group ? 'muted' : 'text', of: [item, item.display_name ? 'display_name' : 'name'] }),
    item.variant_summary ? ui.text(item.variant_summary, { size: 9, color: 'muted' }) : null,
    s.show_descriptions && item.description && (!group || s.show_package_descriptions) ? ui.text(item.description, { size: 9, color: 'muted', line_height: 1.45, of: [item, 'description'] }) : null
  ], { grow: true, gap: 2 });
  // The only option inside a package costs what the package does: its price is said once.
  const said = child && group && before && before.amount_cents === item.amount_cents, included = item.show_amount === false && s.prices !== 'all';
  const amount = said ? '' : included ? (group ? '' : 'Included') : ui.money(item.amount_cents);
  const cells = [words, s.show_quantity ? ui.text(qty(item), { width: 74, align: 'right', size: child ? 9.5 : 10, color: 'muted', of: [item, 'quantity', 'qty'] }) : null, each ? ui.text(amount, { width: 92, align: 'right', size: included ? 9.5 : 10.5, weight: included ? 400 : group ? 750 : 600, color: included ? 'muted' : 'text', ...(said ? {} : { of: [item, 'amount_cents', 'money'] }) }) : null];
  if (cards && !child) return ui.row(cells, { gap: 12, pad: [11, 14], border: true, radius: 8, fill: 'white' });
  const pad = child ? [group ? 6 : 3, 10, 3, 10 + 14 * deep(item)] : table ? [8, 10] : [9, 0];
  const line = ui.row(cells, { gap: 12, pad, fill: table && s.stripes && index % 2 ? 'soft' : undefined });
  const next = items[index + 1];
  return cards || (next && next.depth > 0) ? line : ui.stack([line, ui.line()], {});
};
const head = table ? ui.row([
  ui.text(s.item_label, { grow: true, size: 8.5, weight: 700, color: 'white' }),
  s.show_quantity ? ui.text('Quantity', { width: 74, align: 'right', size: 8.5, weight: 700, color: 'white' }) : null,
  each ? ui.text('Price', { width: 92, align: 'right', size: 8.5, weight: 700, color: 'white' }) : null
], { gap: 12, pad: [7, 10], fill: s.header_color || 'primary', radius: 3 }) : null;
// The document's own total (with its discounts and tax) when it is the total of these lines.
const own = doc.subtotal_cents === total || doc.subtotal_cents - doc.adjustments_cents === total, adjusted = own && doc.adjustments_cents !== 0, taxed = own && doc.tax_cents > 0;
const sum = (label, cents) => ui.row([ui.text(label, { grow: true, align: 'right', color: 'muted' }), ui.text(ui.money(cents), { width: 110, align: 'right' })], {});
const sums = s.prices === 'none' ? null : ui.stack([
  adjusted || taxed ? sum('Subtotal', total) : null,
  adjusted ? sum('Discounts and adjustments', doc.adjustments_cents) : null,
  taxed ? sum('Tax', doc.tax_cents) : null,
  ui.row([ui.text(s.total_label, { grow: true, align: 'right', size: 11, weight: 650 }), ui.text(ui.money(own ? doc.total_cents : total), { width: 130, align: 'right', size: 16, weight: 800, font: 'display' })], { align: 'center' })
], { gap: 4, pad: [12, table ? 10 : 0, 4, 0] });
return {
  view: ui.stack([
    s.heading ? ui.text(s.heading, { size: 14, weight: 750, font: 'display' }) : null,
    s.heading ? ui.space(8) : null,
    ui.rows([head, ...items.map(row)], { header: table, gap: cards ? 7 : 0 }),
    sums
  ], {}),
  outputs: { total_cents: total, line_count: inputs.items.length }
};`
};
