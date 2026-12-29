/**
 * The reports of Financials › Export (docs/architecture/financials-app.md, "Reports"): each is a question over a period
 * with one answer, as data for the page and as a CSV or a PDF of the same data. The amounts are the lists' own
 * (reads.ts), the customer's statement and the sales tax those of payments/.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { renderUnsavedTemplatePdf } from "../documents/artifacts.js";
import { seesBranch } from "../payments/receivables_access.js";
import { salesTaxReport } from "../payments/sales_tax.js";
import { customerStatement } from "../payments/statements.js";
import { hasPermission, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { companyMoney, projectMoney, type ProjectMoney } from "./facts.js";
import { costLabel, projectCosts } from "./figures.js";
import type { FinanceRecord } from "./records.js";
import type { RecordState, RecordType } from "./query.js";
import { file, METHODS, money, spoken, STATES } from "./csv.js";
import { day } from "./query.js";
import { readJobs, readRecords, readSummary } from "./reads.js";
import { seesProject, visibleMoney } from "./scope.js";
import { sum, text } from "./values.js";

export const REPORT_KINDS = ["profit", "invoices", "payments", "costs", "tax", "statement"] as const;
export type ReportKind = typeof REPORT_KINDS[number];
type Value = string | number | null;
type Column = { id: string; label: string; type: "money" | "percent" | "number" | "date" | "state" | "text" };
/** A null value is one that is not known. `record_id` or `project_id` is what a row opens. */
export type Report = {
  kind: ReportKind; currency: string;
  figures: Array<{ id: string; label: string; type: Column["type"]; value: Value; tone?: string }>;
  bars: Array<{ id: string; label: string; amount_cents: number; tone?: string }>;
  columns: Column[]; rows: Array<{ id: string; record_id?: string; project_id?: string } & Record<string, Value | undefined>>; total: Record<string, Value> | null; count: number;
};

const id = z.string().trim().max(200).optional();
export const reportArgs = z.object({ from: day.optional(), through: day.optional(), project_id: id, branch_id: id, contact_id: id, today: day.optional() }).strip();
export type ReportArgs = z.infer<typeof reportArgs>;

const TITLES: Record<ReportKind, string> = { profit: "Profit", invoices: "Invoices and aging", payments: "Payments", costs: "Costs", tax: "Sales tax", statement: "Customer statement" };
const col = (columnId: string, label: string, type: Column["type"] = "text"): Column => ({ id: columnId, label, type });
const cash = (figureId: string, label: string, value: number | null, tone = "") => ({ id: figureId, label, type: "money" as const, value, ...(tone ? { tone } : {}) });
const ALL = { limit: 50_000, cursor: "" };

async function records(auth: PlatformAuthContext, { contact_id: _contact, ...args }: ReportArgs, types: RecordType[], leave: RecordState[]) {
  const { records: found } = await readRecords(auth, { ...args, types, sort: "date", dir: "desc", ...ALL });
  return found.filter((record) => !leave.includes(record.state));
}
const amount = (record: FinanceRecord) => record.amount_cents || 0;
const where = (record: FinanceRecord) => ({ record_id: record.id, ...(record.project ? { project_id: record.project.id } : {}) });

const largest = (amounts: Map<string, number>) => [...amounts].map(([label, amount_cents]) => ({ id: label, label, amount_cents })).sort((a, b) => Math.abs(b.amount_cents) - Math.abs(a.amount_cents));
/** The money a report of costs is about: one project's, or everything the person may see. */
async function moneyOf(auth: PlatformAuthContext, args: ReportArgs): Promise<ProjectMoney[]> {
  if (!args.project_id) return visibleMoney(auth, await companyMoney(auth.orgId), args.branch_id);
  const money = await projectMoney(auth.orgId, args.project_id);
  if (!money || !seesProject(auth, money)) throw notFound("project_not_found", "Project was not found.");
  return [money];
}

/** Amounts by a word of the record, largest first. */
function barsBy(found: FinanceRecord[], word: (record: FinanceRecord) => string) {
  const amounts = new Map<string, number>();
  for (const record of found) amounts.set(word(record), (amounts.get(word(record)) || 0) + amount(record));
  return largest(amounts);
}

// ── The reports ──────────────────────────────────────────────────────────────

type Made = Omit<Report, "kind" | "currency" | "count">;
const REPORTS: Record<ReportKind, (auth: PlatformAuthContext, args: ReportArgs) => Promise<Made>> = {
  /** The company: every job whose dates touch the period. One project: what it costs, by kind, planned beside actual. */
  async profit(auth, args) {
    if (args.project_id) {
      const { figures } = await readSummary(auth, { project_id: args.project_id, today: args.today }) as Awaited<ReturnType<typeof import("./summary.js").projectSummary>>;
      return {
        figures: [cash("contract", "Contract", figures.contract_cents), cash("cost", "Expected costs", figures.cost_cents), cash("profit", "Expected profit", figures.profit_cents, (figures.profit_cents || 0) < 0 ? "danger" : ""), { id: "margin", label: "Margin", type: "percent", value: figures.margin }, cash("profit_to_date", "Profit to date", figures.profit_to_date_cents)],
        bars: [], columns: [col("kind", "Cost"), col("planned", "Planned", "money"), col("actual", "Actual", "money")],
        rows: figures.costs.map((cost) => ({ id: cost.key, kind: cost.label, planned: cost.planned_cents, actual: cost.actual_cents })),
        total: null
      };
    }
    const { items, totals } = await readJobs(auth, { from: args.from, through: args.through, branch_id: args.branch_id, today: args.today, sort: "profit", dir: "desc", ...ALL });
    // The margin of the jobs that have both figures; the others would make it look better than it is.
    const contracts = sum(items.filter((job) => job.profit_cents != null), (job) => job.contract_cents);
    return {
      figures: [cash("contract", "Contracts", totals.contract_cents), cash("cost", "Expected costs", totals.cost_cents), cash("profit", "Expected profit", totals.profit_cents, (totals.profit_cents || 0) < 0 ? "danger" : ""), { id: "margin", label: "Margin", type: "percent", value: totals.profit_cents != null && contracts > 0 ? totals.profit_cents / contracts : null }],
      bars: [], columns: [col("project", "Project"), col("contract", "Contract", "money"), col("cost", "Expected costs", "money"), col("margin", "Margin", "percent"), col("profit", "Expected profit", "money")],
      rows: items.map((job) => ({ id: job.id, project_id: job.project.id, project: job.project.title, contract: job.contract_cents, cost: job.cost_cents, margin: job.margin, profit: job.profit_cents })),
      total: { contract: totals.contract_cents, cost: totals.cost_cents, profit: totals.profit_cents }
    };
  },
  async invoices(auth, args) {
    const found = await records(auth, args, ["invoice"], ["draft", "void"]), open = found.filter((record) => record.open_cents > 0), late = open.filter((record) => record.days_late > 0);
    const bucket = (key: string, label: string, from: number, through: number, tone = "") => ({ id: key, label, amount_cents: sum(open.filter((record) => record.days_late >= from && record.days_late <= through), (record) => record.open_cents), ...(tone ? { tone } : {}) });
    const owed = sum(open, (record) => record.open_cents), overdue = sum(late, (record) => record.open_cents);
    return {
      figures: [cash("invoiced", "Invoiced", sum(found, amount)), cash("open", "Open", owed), cash("overdue", "Overdue", overdue, overdue ? "danger" : "")],
      bars: owed ? [bucket("current", "Not due", 0, 0), bucket("30", "1 to 30 days late", 1, 30, "warn"), bucket("60", "31 to 60 days late", 31, 60, "danger"), bucket("90", "61 to 90 days late", 61, 90, "danger"), bucket("over", "Over 90 days late", 91, Infinity, "danger")] : [],
      columns: [col("customer", "Customer"), col("number", "Invoice"), col("due", "Due", "date"), col("state", "Status", "state"), col("amount", "Amount", "money"), col("open", "Open", "money")],
      // What is owed first, the latest first, then what is paid.
      rows: [...late.sort((a, b) => b.days_late - a.days_late), ...open.filter((record) => record.days_late <= 0), ...found.filter((record) => record.open_cents <= 0)]
        .map((record) => ({ id: record.id, ...where(record), customer: record.party?.name || record.title, number: record.number, due: record.due_date, state: record.state, amount: record.amount_cents, open: record.open_cents })),
      total: { amount: sum(found, amount), open: owed }
    };
  },
  async payments(auth, args) {
    const found = await records(auth, args, ["payment", "refund"], ["void", "failed", "pending"]), paid = found.filter((record) => record.type === "payment"), back = found.filter((record) => record.type === "refund");
    const word = (record: FinanceRecord) => METHODS[record.method] || spoken(record.method) || "Not known";
    return {
      figures: [cash("received", "Received", sum(paid, amount)), ...(back.length ? [cash("refunded", "Refunded", sum(back, amount)), cash("kept", "Kept", sum(found, amount))] : [])],
      bars: barsBy(paid, word), columns: [col("customer", "Customer"), col("date", "Date", "date"), col("method", "Method"), col("project", "Project"), col("amount", "Amount", "money")],
      rows: found.map((record) => ({ id: record.id, ...where(record), customer: record.party?.name || record.title, date: record.date, method: record.type === "refund" ? "Refund" : word(record), project: record.project?.title || "", amount: record.amount_cents })),
      total: { amount: sum(found, amount) }
    };
  },
  /** Each cost once, on the day it was recorded: a bill, its receipt and the list they are for are one purchase, so papers are never added up here. */
  async costs(auth, args) {
    const found = (await moneyOf(auth, args)).flatMap((money) => projectCosts(money).movements
      .filter((item) => item.cents && (!args.from || item.day >= args.from) && (!args.through || item.day <= args.through))
      .map((item) => ({ day: item.day, cost: costLabel(item.kind, money), project: money.project, cents: item.cents }))).sort((a, b) => b.day.localeCompare(a.day));
    const kinds = new Map<string, number>(), total = sum(found, (item) => item.cents);
    for (const item of found) kinds.set(item.cost, (kinds.get(item.cost) || 0) + item.cents);
    return {
      figures: [cash("costs", "Costs", total)], bars: largest(kinds), columns: [col("cost", "Cost"), col("date", "Date", "date"), ...(args.project_id ? [] : [col("project", "Project")]), col("amount", "Amount", "money")],
      rows: found.map((item, index) => ({ id: String(index), ...(item.project ? { project_id: item.project.id } : {}), cost: item.cost, date: item.day, project: item.project?.title || "", amount: item.cents })),
      total: { amount: total }
    };
  },
  async tax(auth, args) {
    // It is the whole company's or a branch's: someone who sees money in one department only sees none of it.
    if (!hasPermission(auth, "view_financials")) throw forbidden("financials_company_required", "Sales tax needs access to the company's Financials.");
    const report = await salesTaxReport(auth.orgId, args, (branchId) => seesBranch(auth, branchId)), { totals } = report;
    return {
      figures: [cash("sales", "Sales", totals.sales_cents), cash("tax", "Tax invoiced", totals.net_tax_cents), cash("received", "Tax received", totals.received_tax_cents)],
      bars: report.rates.filter((rate) => rate.net_tax_cents > 0).map((rate) => ({ id: String(rate.tax_percent), label: `${rate.tax_percent}%`, amount_cents: rate.net_tax_cents })),
      columns: [col("customer", "Customer"), col("number", "Invoice"), col("date", "Date", "date"), col("rate", "Rate", "percent"), col("sales", "Sales", "money"), col("received", "Tax received", "money"), col("tax", "Tax invoiced", "money")],
      rows: report.invoices.map((invoice) => ({ id: invoice.invoice_id, record_id: `invoice:${invoice.invoice_id}`, project_id: invoice.project_id, customer: invoice.customer_name, number: invoice.invoice_number, date: invoice.date, rate: invoice.tax_percent / 100, sales: invoice.sales_cents, received: invoice.received_tax_cents, tax: invoice.tax_cents - invoice.credited_tax_cents })),
      total: { sales: totals.sales_cents, received: totals.received_tax_cents, tax: totals.net_tax_cents }
    };
  },
  async statement(auth, args) {
    // One project: whether the person sees it is the project's own read to say.
    if (args.project_id) await readSummary(auth, { project_id: args.project_id }); else if (!hasPermission(auth, "view_financials")) throw forbidden("financials_company_required", "A customer's statement needs access to the company's Financials.");
    const target = args.project_id ? { project_id: args.project_id } : { contact_id: args.contact_id };
    const statement = await customerStatement(auth.orgId, { ...target, from: args.from, through: args.through }, (branchId) => seesBranch(auth, branchId)), { totals } = statement;
    return {
      figures: [...(statement.from ? [cash("opening", "Opening balance", statement.opening_balance_cents)] : []), cash("charged", "Charged", totals.charged_cents), cash("paid", "Paid", totals.paid_cents), cash("closing", "Balance", statement.closing_balance_cents)],
      bars: [], columns: [col("what", "What"), col("date", "Date", "date"), col("charged", "Charged", "money"), col("paid", "Paid", "money"), col("balance", "Balance", "money")],
      rows: statement.lines.map((line) => ({ id: `${line.type}:${line.id}`, ...(["invoice", "payment", "refund", "credit"].includes(line.type) ? { record_id: `${line.type}:${line.id}` } : {}), project_id: line.project_id, what: [line.label, line.detail].filter(Boolean).join(" · "), date: line.date, charged: line.charge_cents || "", paid: line.credit_cents || "", balance: line.balance_cents })),
      total: null
    };
  }
};

export async function readReport(auth: PlatformAuthContext, kind: ReportKind, args: ReportArgs): Promise<Report> {
  if (args.from && args.through && args.through < args.from) throw badRequest("financial_period_invalid", "The period ends before it starts.");
  if (kind === "statement" && !args.project_id && !args.contact_id) throw badRequest("statement_target_required", "Choose a customer.");
  const made = await REPORTS[kind](auth, args);
  return { kind, currency: "USD", ...made, count: made.rows.length };
}

// ── As a file ────────────────────────────────────────────────────────────────

const shortDate = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const percentWord = (value: number) => `${Math.round(value * 1000) / 10}%`;
const stateWord = (value: Value) => STATES[value as RecordState] || spoken(text(value));

/** One value in words, as the PDF prints it. */
function said(type: Column["type"], value: Value | undefined, currency: string) {
  if (value === null) return "Not known";
  if (value === undefined || value === "") return "";
  if (type === "money") return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(value) / 100);
  return type === "percent" ? percentWord(Number(value)) : type === "date" ? shortDate(String(value)) : type === "state" ? stateWord(value) : String(value);
}

export const reportCsv = (report: Report) => file(
  report.columns.map((column) => column.label),
  report.rows.map((row) => report.columns.map(({ id: key, type }) => {
    const value = row[key] ?? null;
    if (value === null || value === "") return "";
    return type === "money" ? money(Number(value)) : type === "percent" ? percentWord(Number(value)) : type === "state" ? stateWord(value) : value;
  }))
);

const periodWord = ({ from, through }: ReportArgs) => from && through ? `${shortDate(from)} to ${shortDate(through)}` : from ? `From ${shortDate(from)}` : through ? `Through ${shortDate(through)}` : "Any time";

/** The same page on paper: the documents library's report table, saved nowhere. */
export function reportPdf(auth: PlatformAuthContext, report: Report, args: ReportArgs) {
  const total = report.total, title = TITLES[report.kind];
  const words = (row: Record<string, Value | undefined>) => Object.fromEntries(report.columns.map(({ id: key, type }) => [key, said(type, row[key], report.currency)]));
  return renderUnsavedTemplatePdf({
    orgId: auth.orgId, templateId: "tpl_money_report_table", documentType: "report", projectId: args.project_id || "", branchId: args.branch_id || "default", title, fileName: `${report.kind}-report.pdf`,
    params: {
      report_title: title, report_kind: report.kind, coverage_label: report.kind === "profit" && args.project_id ? "" : periodWord(args), generated_at: new Date().toISOString(),
      figure_columns: [{ key: "label", label: "Summary" }, { key: "value", label: "Amount" }], figures: report.figures.map((figure) => ({ label: figure.label, value: said(figure.type, figure.value, report.currency) })),
      rows_title: "Details", columns: report.columns.map(({ id: key, label }) => ({ key, label })),
      rows: [...report.rows.map(words), ...(total && report.rows.length ? [{ ...words(total), [report.columns[0]!.id]: "Total" }] : [])]
    }
  });
}

export function registerReports(app: FastifyInstance) {
  app.get("/organizations/:orgId/reports/:kind", async (request: FastifyRequest, reply) => {
    const params = request.params as { orgId: string; kind: string }, auth = await requirePlatformAuth(request, { orgId: text(params.orgId), permission: "view_financials", allowScopedPermission: true });
    const kind = REPORT_KINDS.find((one) => one === params.kind);
    if (!kind) throw notFound("report_not_found", "There is no report of that name.");
    const { format, ...args } = reportArgs.extend({ format: z.enum(["json", "csv", "pdf"]).optional() }).parse(request.query ?? {}), report = await readReport(auth, kind, args);
    if (!format || format === "json") return { ok: true, report };
    const made = format === "pdf" ? (await reportPdf(auth, report, args)).bytes : reportCsv(report);
    return reply.header("content-type", format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${kind}-report.${format}"`).header("cache-control", "no-store").send(made);
  });
}
