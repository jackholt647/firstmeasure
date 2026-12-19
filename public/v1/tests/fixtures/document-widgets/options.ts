// @ts-nocheck: a widget definition as data, checked by its own schema.
export default {
  title: "Options to choose from", icon: "fa-layer-group", category: "commerce",
  description: "Whole packages side by side, such as Good, Better and Best, each with its price and what makes it different.",
  inputs: {
    options: { type: "rows", label: "Options", required: true, source: { kind: "document", path: "coalesce(params.scope_packages, params.proposal_options)" }, description: "The packages the customer can choose between, with the price of each one and which is chosen.", fields: { name: "text", price_cents: "money", description: "text", highlights: "object", selected: "boolean", group_id: "text" } }
  },
  settings: [
    { key: "heading", label: "Heading", kind: "text", default: "", placeholder: "Choose your roof" },
    { key: "show_prices", label: "Prices", kind: "toggle", default: true },
    { key: "show_highlights", label: "What makes each one different", kind: "toggle", default: true },
    { key: "max_highlights", label: "Points for each option", kind: "range", min: 1, max: 10, default: 6, when: { key: "show_highlights", equals: true } },
    { key: "mark_selected", label: "Mark the chosen one", kind: "toggle", default: true },
    { key: "style", label: "Style", kind: "select", default: "cards", options: [{ value: "cards", label: "Cards" }, { value: "list", label: "List" }, { value: "simple", label: "Simple" }], advanced: true },
    { key: "selected_label", label: "Words on the chosen one", kind: "text", default: "Selected", advanced: true },
    { key: "accent", label: "Colour of the chosen one", kind: "color", default: "", advanced: true }
  ],
  looks: [{ id: "cards", title: "Cards", settings: { style: "cards" } }, { id: "list", title: "List", settings: { style: "list" } }, { id: "simple", title: "Simple", settings: { style: "simple" } }],
  samples: [
    { id: "three", title: "Good, Better, Best", inputs: { options: [
      { id: "good", name: "Good", price_cents: 1420000, highlights: ["Architectural shingles", "Synthetic underlayment", "30 year warranty"], selected: false },
      { id: "better", name: "Better", price_cents: 1675500, highlights: ["Lifetime shingles", "Full ice and water barrier", "New ridge vent"], selected: true },
      { id: "best", name: "Best", price_cents: 2110000, highlights: ["Impact-resistant shingles", "Full ice and water barrier", "Copper flashing", "Lifetime labor warranty"], selected: false }
    ] } },
    { id: "two", title: "Two options", inputs: { options: [
      { id: "repair", name: "Repair", price_cents: 186500, description: "Replace the damaged area and the flashing around it.", highlights: ["One day of work", "Two year labor warranty"], selected: false },
      { id: "replace", name: "Replace", price_cents: 1238000, description: "A new roof over the whole house.", highlights: ["Two days of work", "Lifetime shingles", "Ten year labor warranty"], selected: true }
    ] } },
    { id: "undecided", title: "Nothing chosen yet", inputs: { options: [
      { id: "five", name: "5 inch gutters", price_cents: 248000, highlights: ["Seamless aluminum", "Standard downspouts"], selected: false },
      { id: "six", name: "6 inch gutters", price_cents: 312000, highlights: ["Seamless aluminum", "Oversized downspouts", "Handles heavy rain"], selected: false },
      { id: "guards", name: "6 inch with guards", price_cents: 486000, highlights: ["Everything in 6 inch", "Steel mesh leaf guards", "No cleaning for ten years"], selected: false }
    ] } },
    { id: "long", title: "Long descriptions", inputs: { options: [
      { id: "standard", name: "Standard exterior package", price_cents: 3845000, description: "Vinyl siding on every wall, with new trim around the windows and doors.", highlights: ["Double 4 inch vinyl siding in any standard color", "House wrap behind every wall, taped at the seams"], selected: false },
      { id: "premium", name: "Premium exterior package", price_cents: 5290000, description: "Fiber cement siding on every wall, painted at the factory, with wide trim.", highlights: ["Fiber cement lap siding with a factory finish", "Insulated house wrap behind every wall", "Wide trim around every window and door"], selected: true }
    ] } }
  ],
  preview: [],
  outputs: { selected_name: { type: "text", label: "The chosen option" }, selected_cents: { type: "money", label: "Price of the chosen option" } },
  explain: ["The options come from the document. Each one is a package of lines, priced from your price book and the job's measurements.", "The customer chooses when they open the proposal. The lines, the total and the payments then follow that choice.", "A short point under an option comes from that option's highlights."],
  full_view: { title: "How options work", button: "See where options come from", sections: ["data", "price_book_lines", "settings", "outputs"] },
  frame: { w: 540, h: 170 },
  code: `
const s = settings, options = inputs.options, chosen = options.find((option) => option.selected);
const accent = s.accent || 'primary', cards = s.style === 'cards';
const on = (option) => s.mark_selected && !!option.selected;
const points = (option) => s.show_highlights && Array.isArray(option.highlights) ? option.highlights.filter(Boolean).slice(0, s.max_highlights) : [];
const words = (option) => [
  option.description ? ui.text(option.description, { size: 9, color: 'muted', line_height: 1.45 }) : null,
  ...points(option).map((point) => ui.row([ui.text('•', { width: 12, size: 9, weight: 800, color: accent, line_height: 1.4 }), ui.text(point, { grow: true, size: 9, line_height: 1.4 })], { gap: 0 }))
];
const mark = (option, o = {}) => on(option) ? ui.text(s.selected_label, { size: 8, weight: 750, color: accent, line_height: 1.3, ...o }) : null;
const price = (option, o) => s.show_prices ? ui.text(ui.money(option.price_cents, { cents: false }), { weight: 800, font: 'display', line_height: 1.2, ...o }) : null;
const card = (option) => ui.stack([
  ui.row([ui.text(option.name || 'Option', { grow: true, size: 12, weight: 750, line_height: 1.25 }), mark(option, { width: 50, align: 'right' })], { gap: 4, align: 'center' }),
  price(option, { size: 18, color: on(option) ? accent : 'text' }),
  ui.space(4), ...words(option)
], { gap: 3, pad: [12, 13, 14, 13], radius: 8, border: on(option) ? accent : true, border_width: on(option) ? 1.75 : 0.75, fill: on(option) ? 'tint' : 'white' });
const line = (option) => ui.row([
  ui.stack([mark(option), ui.text(option.name || 'Option', { size: 11.5, weight: 750 }), ...words(option)], { grow: true, gap: 2 }),
  price(option, { width: 110, align: 'right', size: 15, color: on(option) ? accent : 'text' })
], s.style === 'list' ? { gap: 14, pad: [11, 14], radius: 8, border: on(option) ? accent : true, fill: on(option) ? 'tint' : 'white' } : { gap: 14, pad: [10, 0] });
return {
  view: ui.stack([
    s.heading ? ui.text(s.heading, { size: 14, weight: 750, font: 'display' }) : null, s.heading ? ui.space(8) : null,
    cards ? ui.rows(options.map(card), { columns: options.length === 4 ? 2 : Math.min(3, Math.max(1, options.length)), gap: 10 })
      : ui.rows(options.map((option, i) => s.style === 'list' || i === options.length - 1 ? line(option) : ui.stack([line(option), ui.line()], {})), { gap: s.style === 'list' ? 8 : 0 })
  ], {}),
  outputs: { selected_name: chosen ? chosen.name || '' : '', selected_cents: chosen ? chosen.price_cents : null }
};`
};
