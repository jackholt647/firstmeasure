/** The figures at the top of a screen, and what the organization uses: a view, figure or menu item for what it does not is not drawn. */
import type { PlatformAuthContext } from "../platform/auth.js";
import { hasPermission } from "../platform/auth.js";
import { listDocuments } from "../platform/storage.js";
import { getInvoicePaymentSettings } from "../payments/invoices.js";
import { paymentsReadiness } from "../payments/readiness.js";
import { companyMoney, type ProjectMoney } from "./facts.js";
import { companyFigures, projectFigures, receivables, type ProjectFigures } from "./figures.js";
import { cashMovements, cashOn, payrollCash } from "./cashflow.js";
import type { USED } from "./query.js";
import { quickBooksConnected } from "./quickbooks.js";
import { visibleMoney } from "./scope.js";
import { readCashSettings } from "./settings.js";
import { addDays, cents, object, text } from "./values.js";

export type Used = Record<typeof USED[number], boolean>;

export async function readUsed(orgId: string, monies: ProjectMoney[], today: string, projectId = ""): Promise<Used> {
  const [autopay, quickbooks, readiness, tax] = await Promise.all([listDocuments(orgId, "payment_autopay"), quickBooksConnected(orgId), paymentsReadiness(orgId).catch(() => null), getInvoicePaymentSettings(orgId)]);
  const some = (matches: (money: ProjectMoney) => boolean) => monies.some(matches);
  return {
    payouts: !projectId && some((money) => !money.project && money.payouts.length > 0), disputes: some((money) => money.disputes.length > 0), bills: some((money) => money.payables.some((bill) => text(bill.status) !== "void")),
    receipts: some((money) => money.receipts.some((receipt) => text(receipt.status) !== "void")), scheduled: some((money) => receivables(money, today).scheduled.length > 0),
    recurring: some((money) => money.obligations.some((amount) => text(amount.due_rule) === "recurring")), retainage: some((money) => money.invoices.some((invoice) => cents(invoice.retained_cents) > 0) || (money.project?.retainage_percent || 0) > 0),
    credits: some((money) => money.credits.some((credit) => text(credit.status) !== "void")), quickbooks, autopay: autopay.some((record) => { const data = object(record.data); return text(data.status) !== "paused" && (!projectId || text(data.project_id) === projectId); }),
    tax: (tax.sales_tax_enabled && tax.default_sales_tax_percent > 0) || some((money) => money.invoices.some((invoice) => cents(invoice.tax_cents) > 0)), payments_ready: readiness?.ready === true
  };
}

export type CashFigures = { cash_cents: number | null; cash_projected_cents: number | null; cash_projected_on: string; cash_unknown: "" | "opening_balance" | "payroll" };
/** Days ahead the balance is carried when the period asked about is over or has no end. */
const AHEAD = 30;
/** Not known without a balance to start from, nor for someone who may not see payroll when there are pay runs in it. */
async function cashFigures(ctx: PlatformAuthContext, monies: ProjectMoney[], today: string, timeZone: string, through: string): Promise<CashFigures> {
  const settings = await readCashSettings(ctx.orgId), on = through > today && through <= addDays(today, 366) ? through : addDays(today, AHEAD);
  const unknown = (why: CashFigures["cash_unknown"]): CashFigures => ({ cash_cents: null, cash_projected_cents: null, cash_projected_on: on, cash_unknown: why });
  if (settings.opening_balance_cents == null) return unknown("opening_balance");
  const payroll = await payrollCash(ctx.orgId, settings.opening_balance_on < today ? settings.opening_balance_on : today, on, today, timeZone);
  if (payroll.length && !hasPermission(ctx, "manage_payroll|manage_company_settings")) return unknown("payroll");
  const movements = cashMovements(monies, payroll, today, settings.clearing_hours), from = { opening_cents: settings.opening_balance_cents, opening_on: settings.opening_balance_on };
  return { cash_cents: cashOn(movements, today, from), cash_projected_cents: cashOn(movements, on, from, true), cash_projected_on: on, cash_unknown: "" };
}

export async function companySummary(ctx: PlatformAuthContext, options: { today: (timeZone: string) => string; from?: string; through?: string; branchId?: string }) {
  const facts = await companyMoney(ctx.orgId), today = options.today(facts.timeZone), monies = visibleMoney(ctx, facts, options.branchId);
  const [used, cash, settings] = await Promise.all([readUsed(ctx.orgId, monies, today), cashFigures(ctx, monies, today, facts.timeZone, options.through || ""), readCashSettings(ctx.orgId)]);
  return { today, figures: { ...companyFigures(monies, today, options), ...cash }, used, currency: "USD", settings };
}
export type PublicProjectFigures = Omit<ProjectFigures, "tax_collected_cents" | "remaining_cents">;
export const publicFigures = ({ tax_collected_cents: _tax, remaining_cents: _remaining, ...figures }: ProjectFigures): PublicProjectFigures => figures;

export async function projectSummary(orgId: string, money: ProjectMoney, today: string) {
  const [used, settings] = await Promise.all([readUsed(orgId, [money], today, money.project!.id), readCashSettings(orgId)]);
  return { today, figures: publicFigures(projectFigures(money, today)), used, currency: "USD", settings };
}
