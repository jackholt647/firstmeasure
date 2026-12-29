import { badRequest } from "../platform/errors.js";
import { cents, day, list, object, text } from "./project_money.js";
import { readReceivables, type Charge } from "./receivable_lines.js";

/**
 * Sales tax (docs/architecture/payments.md, "Sales tax"): what was invoiced and what was received over a period, by
 * rate. A payment carries the invoice's tax in proportion to what the invoice asks for; a credit takes its part off.
 */
type Rate = { tax_percent: number; invoice_count: number; sales_cents: number; taxable_cents: number; tax_cents: number; credited_tax_cents: number; net_tax_cents: number; received_cents: number; received_tax_cents: number };

/** What the invoice taxed: everything on it, or only its own charges (GP-104). */
function taxableCents(invoice: Record<string, unknown>) {
  if (!cents(invoice.tax_cents)) return 0;
  if (text(invoice.tax_base) !== "charges") return cents(invoice.subtotal_cents);
  return list(invoice.line_items).map(object).filter((line) => text(line.type) === "manual").reduce((sum, line) => sum + cents(line.amount_cents), 0);
}

/** The tax inside what was settled in the period: counted on running totals, so an invoice paid in parts adds up to its tax exactly. */
function taxSettled(charge: Charge, from: string, through: string) {
  const tax = cents(charge.invoice?.tax_cents), share = (amount: number) => charge.amount_cents > 0 ? Math.round(Math.max(0, Math.min(amount, charge.amount_cents)) * tax / charge.amount_cents) : 0;
  const result = { received_cents: 0, received_tax_cents: 0, credited_tax_cents: 0 };
  let running = 0;
  for (const row of charge.settlements) {
    const before = share(running), part = share(running += row.amount_cents) - before;
    if (row.date < from || row.date > through) continue;
    if (row.kind === "credit") result.credited_tax_cents += part;
    else { result.received_cents += row.amount_cents; result.received_tax_cents += part; }
  }
  return result;
}

export async function salesTaxReport(orgId: string, period: { from?: string; through?: string; branch_id?: string }, sees: (branchId: unknown) => boolean = () => true) {
  const { charges, today } = await readReceivables(orgId, () => true);
  const through = day(period.through) || today, from = day(period.from) || `${through.slice(0, 7)}-01`, branch = text(period.branch_id);
  if ((text(period.from) && !day(period.from)) || (text(period.through) && !day(period.through)) || from > through) throw badRequest("sales_tax_period_invalid", "Choose a start date on or before the end date.");
  const rates = new Map<number, Rate>(), invoices = [];
  for (const charge of charges) {
    const invoice = charge.invoice;
    if (!invoice || !sees(charge.branch_id) || (branch && charge.branch_id !== branch)) continue;
    const settled = taxSettled(charge, from, through), inPeriod = charge.date >= from && charge.date <= through;
    if (!inPeriod && !settled.received_cents && !settled.received_tax_cents && !settled.credited_tax_cents) continue;
    // Released retainage was sold, and taxed, on the invoice it was held back from.
    const release = list(invoice.obligation_ids).some((id) => text(id).startsWith("payment_obligation_retainage_"));
    const percent = cents(invoice.tax_cents) > 0 ? Number(invoice.tax_percent) || 0 : 0;
    const row = {
      invoice_id: charge.id, invoice_number: charge.label, project_id: charge.project_id, customer_name: text(object(invoice.customer).name), date: charge.date, tax_percent: percent,
      sales_cents: inPeriod && !release ? cents(invoice.subtotal_cents) : 0, taxable_cents: inPeriod ? taxableCents(invoice) : 0, tax_cents: inPeriod ? cents(invoice.tax_cents) : 0, ...settled
    };
    // An earlier invoice without tax that was paid in these days counts as received, and has no line of its own to show.
    if (inPeriod || row.received_tax_cents || row.credited_tax_cents) invoices.push(row);
    const rate = rates.get(percent) || { tax_percent: percent, invoice_count: 0, sales_cents: 0, taxable_cents: 0, tax_cents: 0, credited_tax_cents: 0, net_tax_cents: 0, received_cents: 0, received_tax_cents: 0 };
    rate.invoice_count += inPeriod ? 1 : 0;
    for (const key of ["sales_cents", "taxable_cents", "tax_cents", "credited_tax_cents", "received_cents", "received_tax_cents"] as const) rate[key] += row[key];
    rate.net_tax_cents = rate.tax_cents - rate.credited_tax_cents;
    rates.set(percent, rate);
  }
  const rows = [...rates.values()].sort((a, b) => b.tax_percent - a.tax_percent);
  const sum = (key: Exclude<keyof Rate, "tax_percent">) => rows.reduce((total, row) => total + row[key], 0);
  return {
    from, through, currency: "USD", rates: rows, invoices,
    totals: {
      invoice_count: sum("invoice_count"), sales_cents: sum("sales_cents"), taxable_cents: sum("taxable_cents"), tax_cents: sum("tax_cents"),
      credited_tax_cents: sum("credited_tax_cents"), net_tax_cents: sum("net_tax_cents"), received_cents: sum("received_cents"), received_tax_cents: sum("received_tax_cents")
    }
  };
}
