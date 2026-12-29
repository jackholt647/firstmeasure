/**
 * The Financials reads (docs/architecture/financials-app.md), each a person and typed arguments: the routes and the
 * published operations call the same function, so the app and the assistant answer alike. Every `from` and `through`
 * includes both days. A caller has checked `view_financials`; which projects the person sees is decided here.
 */
import type { z } from "zod";

// First, because the published operations are registered by modules these reads load, and need the arguments then.
export { attentionArgs, cashFlowArgs, jobsArgs, recordDetailArgs, recordsArgs, summaryArgs, viewsArgs } from "./query.js";
import { attentionArgs, cashFlowArgs, jobsArgs, recordDetailArgs, recordFiltersSchema, recordsArgs, summaryArgs, viewsArgs, type RecordFilters } from "./query.js";
import { libraryData, libraryEntries } from "../config-library/library.js";
import { COLLECTION_VIEW, type CollectionView } from "../config-library/kinds/collection_view.js";
import { reimbursementsManagedBy } from "../payments/reimbursements.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { readAttention } from "./attention.js";
import { cashFlow, cashMovements, payrollCash } from "./cashflow.js";
import { readRecord } from "./detail.js";
import { companyMoney, projectMoney, type ProjectMoney } from "./facts.js";
import { answerJobs } from "./jobs.js";
import { quickBooksMarks } from "./quickbooks.js";
import { answerRecords, countViews, moneyRows, page, publicRecord } from "./records.js";
import { seesProject, visibleMoney } from "./scope.js";
import { readCashSettings } from "./settings.js";
import { companySummary, projectSummary, readUsed } from "./summary.js";
import { addDays, dayIn, text } from "./values.js";

type Args<T extends z.ZodTypeAny> = z.infer<T>;

// ── What they share ──────────────────────────────────────────────────────────

const dayOf = (asked: string | undefined) => (timeZone: string) => asked || dayIn(new Date().toISOString(), timeZone);

function checkPeriod({ from, through }: { from?: string; through?: string }) {
  if (from && through && through < from) throw badRequest("financial_period_invalid", "The period ends before it starts.");
}

/** The money a question is about: one project's, read alone, or everything the person may see. */
async function moneyFor(auth: PlatformAuthContext, args: { project_id?: string; branch_id?: string; today?: string }): Promise<{ monies: ProjectMoney[]; today: string; timeZone: string }> {
  if (args.project_id) {
    const money = await projectMoney(auth.orgId, args.project_id);
    if (!money || !seesProject(auth, money)) throw notFound("project_not_found", "Project was not found.");
    return { monies: [money], today: dayOf(args.today)(money.timeZone), timeZone: money.timeZone };
  }
  const facts = await companyMoney(auth.orgId);
  return { monies: visibleMoney(auth, facts, args.branch_id), today: dayOf(args.today)(facts.timeZone), timeZone: facts.timeZone };
}

/** What a saved view asks for; null when the entry does not list money records. */
function viewFilters(view: { filters?: unknown } | null): RecordFilters | null {
  const filters = view && recordFiltersSchema.safeParse(view.filters ?? {});
  return filters?.success ? filters.data : null;
}
const MOST_VIEWS = 40;

// ── The reads ────────────────────────────────────────────────────────────────

export async function readRecords(auth: PlatformAuthContext, args: Args<typeof recordsArgs>) {
  checkPeriod(args);
  const views: Record<string, RecordFilters> = {};
  for (const name of text(args.counts_for).split(",").map(text).filter((entry) => entry.startsWith("finance.")).slice(0, MOST_VIEWS)) { const filters = viewFilters(libraryData(COLLECTION_VIEW, name)); if (filters) views[name] = filters; }
  const [{ monies, today }, reimburses] = await Promise.all([moneyFor(auth, args), reimbursementsManagedBy(auth)]);
  const { rows, ...answer } = answerRecords(monies, today, args, views), marks = await quickBooksMarks(auth.orgId, rows.map((row) => ({ id: row.record.id, part: row.books })));
  return { today, records: rows.map((row) => publicRecord(row, marks.get(row.record.id) ?? null, reimburses)), ...answer };
}

export async function readRecordDetail(auth: PlatformAuthContext, recordId: string, args: Args<typeof recordDetailArgs> = {}) {
  return readRecord(auth, recordId, dayOf(args.today), await reimbursementsManagedBy(auth));
}

export async function readSummary(auth: PlatformAuthContext, args: Args<typeof summaryArgs> = {}) {
  checkPeriod(args);
  if (!args.project_id) return companySummary(auth, { today: dayOf(args.today), from: args.from, through: args.through, branchId: args.branch_id });
  const { monies, today } = await moneyFor(auth, args);
  return projectSummary(auth.orgId, monies[0]!, today);
}

export async function readAttentionList(auth: PlatformAuthContext, args: Args<typeof attentionArgs> = {}) {
  const { monies, today } = await moneyFor(auth, args);
  return { today, ...await readAttention(auth, monies, today) };
}

export async function readJobs(auth: PlatformAuthContext, args: Args<typeof jobsArgs> = {}) {
  checkPeriod(args);
  const { monies, today } = await moneyFor(auth, args);
  return { today, ...answerJobs(monies, today, args) };
}

export async function readCashFlow(auth: PlatformAuthContext, args: Args<typeof cashFlowArgs> = {}) {
  checkPeriod(args);
  const [{ monies: seen, today, timeZone }, settings] = await Promise.all([moneyFor(auth, args), readCashSettings(auth.orgId)]);
  const month = args.from || today, from = args.from || `${today.slice(0, 7)}-01`, through = args.through || addDays(`${addDays(`${month.slice(0, 7)}-01`, 32).slice(0, 7)}-01`, -1);
  checkPeriod({ from, through });
  if (addDays(from, 366) < through) throw badRequest("financial_period_too_large", "Cash flow covers up to a year at a time.");
  const words = text(args.q).toLowerCase(), monies = words ? seen.filter(({ project }) => project && `${project.title}\n${project.address}\n${project.customer}`.toLowerCase().includes(words)) : seen;
  // Pay belongs to the company, not to one project, branch or search, and only to those who may see it.
  const withPay = !words && !args.project_id && !args.branch_id && args.payroll !== "exclude" && hasPermission(auth, "manage_payroll|manage_company_settings");
  const before = addDays(from, -1), saved = args.opening_balance_cents == null, opening = saved ? settings.opening_balance_cents : args.opening_balance_cents!, openingOn = saved && opening != null ? settings.opening_balance_on : before;
  const clearing = args.clearing_hours ?? settings.clearing_hours, payroll = withPay ? await payrollCash(auth.orgId, [from, today, openingOn].sort()[0]!, [through, today].sort()[1]!, today, timeZone) : [];
  const { movements, ...flow } = cashFlow(cashMovements(monies, payroll, today, clearing), { from, through, today, opening_cents: opening ?? 0, opening_on: openingOn });
  const limit = args.limit || 100, shown = page(movements, (item) => ({ key: item.date || null, id: item.id }), "asc", limit, args.cursor);
  return { ...flow, payroll_included: withPay, opening_balance_known: opening != null, clearing_hours: clearing, transactions: { items: shown.items, count: movements.length, limit, has_more: !!shown.next_cursor, next_cursor: shown.next_cursor } };
}

/** The saved views of a list, in their order, each with how many records it holds. One for something the organization does not use is left out. */
export async function readViews(auth: PlatformAuthContext, args: Args<typeof viewsArgs>) {
  const { monies, today } = await moneyFor(auth, args), used = await readUsed(auth.orgId, monies, today, args.project_id);
  const entries = libraryEntries<CollectionView>(COLLECTION_VIEW).filter(({ data }) => data.collection === args.collection && (!data.used || used[data.used]));
  const filters = Object.fromEntries(entries.flatMap((entry) => { const asked = viewFilters(entry.data); return asked ? [[entry.id, asked] as const] : []; }));
  const counts = countViews(monies.flatMap((money) => moneyRows(money, today)), {}, filters);
  return { today, views: entries.filter((entry) => entry.id in counts).sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0) || a.id.localeCompare(b.id)).map(({ id: viewId, data }) => ({ id: viewId, title: data.title, filters: filters[viewId]!, sort: data.sort ?? null, count: counts[viewId]! })) };
}

