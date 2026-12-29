/** The figures at the top of a screen, and what the organization uses: a view, figure or menu item for what it does not is not drawn. */
import type { PlatformAuthContext } from "../platform/auth.js";
import { listDocuments } from "../platform/storage.js";
import { getInvoicePaymentSettings } from "../payments/invoices.js";
import { paymentsReadiness } from "../payments/readiness.js";
import { companyMoney, type ProjectMoney } from "./facts.js";
import { companyFigures, projectFigures, receivables, type ProjectFigures } from "./figures.js";
import { cashOn, readCash, type CashUnknown } from "./cashflow.js";
import { answerJobs, jobRow } from "./jobs.js";
import type { USED } from "./query.js";
import { quickBooksConnected } from "./quickbooks.js";
import { moneyRows } from "./records.js";
import { seesCompany, visibleMoney } from "./scope.js";
import { readCashSettings } from "./settings.js";
import { addDays, cents, object, sum, text } from "./values.js";

export type Used = Record<typeof USED[number], boolean>;

export async function readUsed(orgId: string, monies: ProjectMoney[], today: string, projectId = ""): Promise<Used> {
  const [autopay, quickbooks, readiness, tax] = await Promise.all([listDocuments(orgId, "payment_autopay"), quickBooksConnected(orgId), paymentsReadiness(orgId).catch(() => null), getInvoicePaymentSettings(orgId)]);
  const some = (matches: (money: ProjectMoney) => boolean) => monies.some(matches);
  return {
    payouts: !projectId && some((money) => !money.project && money.payouts.length > 0), disputes: some((money) => money.disputes.length > 0), bills: some((money) => money.payables.some((bill) => text(bill.status) !== "void")),
    receipts: some((money) => money.receipts.some((receipt) => text(receipt.status) !== "void")), scheduled: some((money) => { const owed = receivables(money, today); return owed.scheduled.length > 0 || owed.invoices.some((item) => item.state === "draft"); }),
    recurring: some((money) => money.obligations.some((amount) => text(amount.due_rule) === "recurring")), retainage: some((money) => money.invoices.some((invoice) => cents(invoice.retained_cents) > 0) || (money.project?.retainage_percent || 0) > 0),
    credits: some((money) => money.credits.some((credit) => text(credit.status) !== "void")), quickbooks, autopay: autopay.some((record) => { const data = object(record.data); return text(data.status) !== "paused" && (!projectId || text(data.project_id) === projectId); }),
    tax: (tax.sales_tax_enabled && tax.default_sales_tax_percent > 0) || some((money) => money.invoices.some((invoice) => cents(invoice.tax_cents) > 0)), payments_ready: readiness?.ready === true,
    financing: some((money) => money.financing.length > 0)
  };
}

export type CashFigures = { cash_cents: number | null; cash_projected_cents: number | null; cash_projected_on: string; cash_unknown: CashUnknown };
/** Days ahead the balance is carried when the period asked about is over or has no end. */
const AHEAD = 30;
async function cashFigures(ctx: PlatformAuthContext, monies: ProjectMoney[], days: { today: string; timeZone: string; through?: string }, whole: boolean): Promise<CashFigures> {
  const { today, through = "" } = days, on = through > today && through <= addDays(today, 366) ? through : addDays(today, AHEAD);
  const { movements, opening, unknown } = await readCash(ctx, monies, { from: today, through: on, today, timeZone: days.timeZone }, whole);
  return { cash_cents: opening && cashOn(movements, today, opening), cash_projected_cents: opening && cashOn(movements, on, opening, true), cash_projected_on: on, cash_unknown: unknown };
}

export async function companySummary(ctx: PlatformAuthContext, options: { today: (timeZone: string) => string; from?: string; through?: string; branchId?: string }) {
  const facts = await companyMoney(ctx.orgId), today = options.today(facts.timeZone), monies = visibleMoney(ctx, facts, options.branchId);
  const [used, cash, settings] = await Promise.all([readUsed(ctx.orgId, monies, today), cashFigures(ctx, monies, { today, timeZone: facts.timeZone, through: options.through }, seesCompany(ctx, options.branchId)), readCashSettings(ctx.orgId)]);
  // What the open jobs in Jobs add up to: the figure opens that list, so it is that list's own total.
  const open = answerJobs(monies, today, { state: "open" }).totals;
  return { today, figures: { ...companyFigures(monies, today, options), ...cash, open_jobs_profit_cents: open.profit_cents, open_jobs_without_costs: open.cost_unknown, open_jobs_unpriced: open.unpriced, open_jobs_so_far: open.so_far }, used, currency: "USD", settings };
}
export type PublicProjectFigures = Omit<ProjectFigures, "tax_collected_cents" | "overpaid_cents" | "remaining_cents">;
export const publicFigures = ({ tax_collected_cents: _tax, overpaid_cents: _over, remaining_cents: _remaining, ...figures }: ProjectFigures): PublicProjectFigures => figures;

export async function projectSummary(orgId: string, money: ProjectMoney, today: string) {
  const [used, settings] = await Promise.all([readUsed(orgId, [money], today, money.project!.id), readCashSettings(orgId)]);
  const figures = publicFigures(projectFigures(money, today)), records = new Map<string, string[]>();
  const rows = moneyRows(money, today), loose = rows.filter(({ record }) => (record.type === "payment" || record.type === "credit") && record.unapplied_cents);
  for (const { record } of rows) if (record.direction === "out" && record.state !== "void") records.set(record.category_key, [...(records.get(record.category_key) || []), record.id]);
  return {
    today, used,
    /** `records`: how many bills, receipts and expenses are behind a cost, and `record_id` which one when there is one. `finished`: as the Jobs list has it. */
    // `unapplied_cents`: money and credits of this project on no invoice yet, and which one when it is one.
    figures: { ...figures, unapplied_cents: sum(loose, ({ record }) => record.unapplied_cents || 0), unapplied_id: loose.length === 1 ? loose[0]!.record.id : "", finished: jobRow(money, today).state === "closed", costs: figures.costs.map((cost) => { const behind = records.get(cost.key) || []; return { ...cost, records: behind.length, record_id: behind.length === 1 ? behind[0]! : "" }; }) },
    currency: "USD", settings, ...(used.financing ? { financing: loansOf(money, today) } : {})
  };
}
/** Where the customer's loans stand, newest first, beside what is owed. One put away is not in it. */
const loansOf = (money: ProjectMoney, today: string) => moneyRows(money, today).filter(({ record }) => record.type === "financing" && record.state !== "void").sort((a, b) => b.record.date.localeCompare(a.record.date))
  .map(({ record }) => ({ id: record.id, title: record.title, state: record.state, date: record.date }));
