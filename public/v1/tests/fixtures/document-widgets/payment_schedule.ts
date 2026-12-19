// @ts-nocheck: a widget definition as data, checked by its own schema.
export default {
  title: "Payment schedule", icon: "fa-calendar-check", category: "commerce",
  description: "When each payment is due and how much it is, worked out from the job's total.",
  inputs: {
    payments: { type: "rows", label: "Payments", required: true, source: { kind: "document", path: "params.payment_schedule" }, description: "Each payment: a percent of the total or a fixed amount, and when it is due.", fields: { label: "text", percent: "number", amount_cents: "money", due_rule: "text", due_at: "date" } },
    total: { type: "money", label: "Total the percents are taken of", required: true, source: { kind: "document", path: "computed.total_cents" } }
  },
  settings: [
    { key: "heading", label: "Heading", kind: "text", default: "", placeholder: "Payments" },
    { key: "show_percent", label: "Percent of the total", kind: "toggle", default: true },
    { key: "show_total", label: "Total under the payments", kind: "toggle", default: false },
    { key: "style", label: "Style", kind: "select", default: "steps", options: [{ value: "steps", label: "Steps" }, { value: "table", label: "Table" }, { value: "cards", label: "Cards" }], advanced: true },
    { key: "signing_words", label: "Words for “due when you sign”", kind: "text", default: "When you approve this proposal", advanced: true },
    { key: "completion_words", label: "Words for “due when the work is done”", kind: "text", default: "When the work is complete", advanced: true }
  ],
  looks: [{ id: "steps", title: "Steps", settings: { style: "steps" } }, { id: "table", title: "Table", settings: { style: "table" } }, { id: "cards", title: "Cards", settings: { style: "cards" } }],
  samples: [
    { id: "deposit_final", title: "Deposit and a final payment", inputs: { total: 1675500, payments: [{ id: "a", label: "Deposit", percent: 30, due_rule: "on_signature" }, { id: "b", label: "Final payment", percent: 70, due_rule: "project_completion" }] } },
    { id: "milestones", title: "Several milestones", inputs: { total: 4280000, payments: [{ id: "a", label: "Deposit", percent: 20, due_rule: "on_signature" }, { id: "b", label: "Materials delivered", percent: 30, due_rule: "on_date", due_at: "2027-03-15" }, { id: "c", label: "Siding complete", percent: 30, due_rule: "on_invoice" }, { id: "d", label: "Final walk-through", percent: 20, due_rule: "project_completion" }] } },
    { id: "single", title: "One payment", inputs: { total: 86500, payments: [{ id: "a", label: "Payment in full", percent: 100, due_rule: "project_completion" }] } },
    { id: "fixed", title: "A fixed deposit", inputs: { total: 1240000, payments: [{ id: "a", label: "Deposit", amount_cents: 250000, due_rule: "on_signature" }, { id: "b", label: "Balance", amount_cents: 990000, due_rule: "on_date", due_at: "2027-05-01" }] } }
  ],
  preview: [],
  outputs: { payments: { type: "rows", label: "Payments", description: "Each payment with its amount." }, first_payment_cents: { type: "money", label: "First payment" } },
  explain: ["The payments come from the document. A template's own defaults are set below, in Default payments.", "Our pricing turns each percent into an amount. The last one takes any odd cent, so they always add up to the total.", "How a payment is collected is not decided here. Pay now does that."],
  full_view: { title: "How the payment schedule works", button: "See the data and calculation", sections: ["data", "settings", "calculation", "outputs"] },
  frame: { w: 540, h: 150 },
  code: `
const s = settings, rows = await pricing.schedule(inputs.payments, inputs.total);
const due = (row) => row.due_label || (row.due_rule === 'on_signature' ? s.signing_words : row.due_rule === 'project_completion' ? s.completion_words : row.due_at || row.due_date ? 'Due ' + ui.date(row.due_at || row.due_date) : row.due_rule === 'on_invoice' ? 'When we send the invoice' : row.due_rule === 'manual' ? '' : 'We will agree the date with you');
const name = (row, i) => row.label || row.name || 'Payment ' + (i + 1);
const percent = (row) => s.show_percent && Number(row.percent) > 0 ? ui.number(row.percent) + '%' : '';
const last = rows.length - 1;
const step = (row, i) => ui.row([
  ui.stack([ui.text(String(i + 1), { align: 'center', size: 9, weight: 750, color: i ? 'primary' : 'white', line_height: 1.2 })], { width: 22, pad: [5, 0], radius: 11, fill: i ? 'tint' : 'primary' }),
  ui.stack([ui.text(name(row, i), { size: 10.5, weight: 650 }), due(row) ? ui.text(due(row), { size: 9, color: 'muted' }) : null], { grow: true, gap: 1 }),
  percent(row) ? ui.text(percent(row), { width: 42, align: 'right', size: 9.5, color: 'muted' }) : null,
  ui.text(ui.money(row.amount_cents), { width: 92, align: 'right', size: 11.5, weight: 750 })
], { gap: 12, pad: [9, 0], align: 'center' });
const line = (row, i) => ui.stack([ui.row([
  ui.text(name(row, i), { grow: true, weight: 600 }), ui.text(due(row), { width: 190, size: 9.5, color: 'muted' }), percent(row) ? ui.text(percent(row), { width: 42, align: 'right', color: 'muted' }) : null, ui.text(ui.money(row.amount_cents), { width: 92, align: 'right', weight: 700 })
], { gap: 12, pad: [8, 10] }), ui.line()], {});
const head = ui.row([ui.text('Payment', { grow: true, size: 8.5, weight: 700, color: 'white' }), ui.text('Due', { width: 190, size: 8.5, weight: 700, color: 'white' }), rows.some(percent) ? ui.text('', { width: 42 }) : null, ui.text('Amount', { width: 92, align: 'right', size: 8.5, weight: 700, color: 'white' })], { gap: 12, pad: [7, 10], fill: 'primary', radius: 3 });
const card = (row, i) => ui.stack([ui.text(name(row, i), { size: 9.5, weight: 650, color: i ? 'muted' : 'primary' }), ui.text(ui.money(row.amount_cents), { size: 17, weight: 800, font: 'display' }), ui.text([percent(row), due(row)].filter(Boolean).join('  ·  '), { size: 8.5, color: 'muted' })], { gap: 3, pad: [12, 14], border: true, radius: 8, fill: i ? 'white' : 'tint' });
const body = s.style === 'table' ? ui.rows([head, ...rows.map(line)], { header: true })
  : s.style === 'cards' ? ui.rows(rows.map(card), { columns: Math.min(3, Math.max(1, rows.length)), gap: 10 })
  : ui.rows(rows.map((row, i) => i === last ? step(row, i) : ui.stack([step(row, i), ui.line()], {})), {});
return {
  view: ui.stack([
    s.heading ? ui.text(s.heading, { size: 14, weight: 750, font: 'display' }) : null, s.heading ? ui.space(6) : null,
    body,
    s.show_total ? ui.row([ui.text('Total', { grow: true, align: 'right', weight: 650 }), ui.text(ui.money(inputs.total), { width: 110, align: 'right', size: 13, weight: 800 })], { pad: [10, s.style === 'table' ? 10 : 0, 0, 0] }) : null
  ], {}),
  outputs: { payments: rows, first_payment_cents: rows.length ? rows[0].amount_cents : 0 }
};`
};
