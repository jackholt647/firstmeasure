import type { PlatformAuthContext } from "../platform/auth.js";
import { companyMoney, projectMoney, type ProjectMoney } from "../financials/facts.js";
import { RECORD_STATES, RECORD_TYPES, type RecordState, type RecordType } from "../financials/query.js";
import { moneyRows } from "../financials/records.js";
import { seesProject, visibleMoney } from "../financials/scope.js";
import { dayIn } from "../financials/values.js";
import { readStructureBranches } from "../workforce/organization-structure.js";
import type { KindScope } from "./kinds/contracts.js";
import type { CollectionResult, CrmField, CrmRow } from "./records.js";

// The rows of the `money` kind (docs/architecture/crm.md, "People, money and documents"): the records Financials shows,
// for whoever may see each one there. Every figure is the record's own; nothing here is added up or worked out, and no
// field is called `value_cents`, which is what a view sums.

const GOOD = "#16a34a", SOON = "#d97706", BAD = "#dc2626", MOVING = "#2563eb", QUIET = "#667085";
const TYPES: Record<RecordType, { label: string; icon: string }> = {
  invoice: { label: "Invoice", icon: "fa-file-invoice-dollar" }, scheduled: { label: "Scheduled payment", icon: "fa-calendar-day" }, payment: { label: "Payment", icon: "fa-arrow-down" },
  refund: { label: "Refund", icon: "fa-rotate-left" }, credit: { label: "Credit", icon: "fa-tag" }, payout: { label: "Payout", icon: "fa-building-columns" }, dispute: { label: "Dispute", icon: "fa-scale-balanced" },
  bill: { label: "Bill", icon: "fa-file-lines" }, expense: { label: "Expense", icon: "fa-arrow-up" }, receipt: { label: "Receipt", icon: "fa-receipt" }, financing: { label: "Financing", icon: "fa-hand-holding-dollar" }
};
/** The words and colours Financials uses (apps/finance/core.js STATES). */
const STATES: Record<RecordState, [string, string]> = {
  draft: ["Draft", QUIET], due: ["Due", MOVING], partial: ["Part paid", MOVING], overdue: ["Overdue", BAD], paid: ["Paid", GOOD], void: ["Void", QUIET], upcoming: ["Upcoming", QUIET], ready: ["Ready to invoice", SOON],
  pending: ["Pending", MOVING], received: ["Received", GOOD], cleared: ["Cleared", GOOD], refunded: ["Refunded", QUIET], part_refunded: ["Part refunded", QUIET], failed: ["Failed", BAD], done: ["Done", GOOD],
  applied: ["Applied", GOOD], open: ["Open", MOVING], on_the_way: ["On the way", MOVING], arrived: ["In the bank", GOOD], needs_response: ["Needs a response", BAD], won: ["Won", GOOD], lost: ["Lost", QUIET],
  planned: ["Planned", QUIET], reading: ["Reading", MOVING], review: ["To review", SOON], opened: ["Opened", QUIET], submitted: ["Applied for", MOVING], funded: ["Funded", MOVING], check: ["To check", SOON]
};
const METHODS: Record<string, string> = { card: "Card", ach: "Bank transfer", check: "Check", cash: "Cash", wire: "Wire", financing: "Financing", other: "Other" };
// The same as Financials' own lists: Open and Overdue under Money in, To pay under Money out.
const OWED = new Set<RecordState>(["due", "partial", "overdue"]), TO_PAY = new Set<RecordState>(["open", "partial", "overdue"]);

export async function recordRows(ctx: PlatformAuthContext | null, orgId: string, scope?: KindScope): Promise<CollectionResult> {
  let monies: ProjectMoney[], timeZone: string;
  if (scope?.project_id) {
    const money = await projectMoney(orgId, scope.project_id);
    monies = money && (!ctx || seesProject(ctx, money)) ? [money] : [];
    timeZone = money?.timeZone || "UTC";
  } else {
    const facts = await companyMoney(orgId);
    monies = ctx ? visibleMoney(ctx, facts) : [...facts.projects, facts.loose];
    timeZone = facts.timeZone;
  }
  const today = dayIn(new Date().toISOString(), timeZone), month = today.slice(0, 7);
  const branches = new Map((await readStructureBranches(orgId)).map(branch => [branch.id, branch.name]));
  const rows: CrmRow[] = [], used = { branches: new Set<string>(), categories: new Map<string, string>(), methods: new Set<string>(), currencies: new Set<string>(), states: new Set<string>(), types: new Set<string>() };
  for (const money of monies) for (const { record } of moneyRows(money, today)) {
    if (scope?.contact_id && record.party?.contact_id !== scope.contact_id) continue;
    const category = record.category_key || record.category;
    used.branches.add(record.branch_id); used.currencies.add(record.currency); used.states.add(record.state); used.types.add(record.type);
    if (category) used.categories.set(category, record.category || category);
    if (record.method) used.methods.add(record.method);
    rows.push({
      id: record.id, type: record.type, direction: record.direction, number: record.number, title: record.title || record.memo, party: record.party?.name || "",
      project_id: record.project?.id || "", project_title: record.project?.title || record.project?.address || "",
      amount_cents: record.amount_cents, open_cents: record.open_cents || null, state: record.state,
      owed: record.direction === "in" && (record.type === "invoice" || record.type === "scheduled") && OWED.has(record.state),
      overdue: record.state === "overdue", to_pay: record.type === "bill" && TO_PAY.has(record.state),
      date: record.date, due_date: record.due_date, days_late: record.days_late || null, this_month: !!record.date && record.date.slice(0, 7) === month,
      method: record.method, category, branch_id: record.branch_id, currency: record.currency, memo: record.memo
    });
  }
  const label = (value: string) => value.replace(/_/g, " ").replace(/^\w/, letter => letter.toUpperCase());
  const fields: CrmField[] = [
    { key: "party", label: "Customer or vendor", type: "text", column: true, sub: "title" },
    { key: "type", label: "Kind", type: "select", column: true, options: RECORD_TYPES.filter(value => used.types.has(value)).map(value => ({ value, ...TYPES[value] })) },
    { key: "number", label: "Number", type: "text", column: true, groupable: false },
    { key: "project_title", label: "Project", term: "projects.project", type: "text", column: true },
    { key: "amount_cents", label: "Amount", type: "money", column: true, groupable: false },
    { key: "open_cents", label: "Still open", type: "money", column: true, groupable: false },
    { key: "state", label: "Status", type: "select", column: true, options: RECORD_STATES.filter(value => used.states.has(value)).map(value => ({ value, label: STATES[value][0], color: STATES[value][1] })) },
    { key: "date", label: "Date", type: "date", column: true, groupable: false },
    { key: "due_date", label: "Due", type: "date", column: true, groupable: false },
    { key: "days_late", label: "Days overdue", type: "number", groupable: false },
    { key: "direction", label: "In or out", type: "select", options: [{ value: "in", label: "Money in", color: GOOD }, { value: "out", label: "Money out", color: QUIET }] },
    { key: "owed", label: "Owed to you", type: "bool" },
    { key: "overdue", label: "Overdue", type: "bool" },
    { key: "to_pay", label: "Bill to pay", type: "bool" },
    { key: "this_month", label: "This month", type: "bool" },
    { key: "title", label: "What for", type: "text", groupable: false },
    { key: "method", label: "Method", type: "select", options: [...used.methods].sort().map(value => ({ value, label: METHODS[value] || label(value) })) },
    { key: "category", label: "Category", type: "select", options: [...used.categories].map(([value, name]) => ({ value, label: name })).sort((a, b) => a.label.localeCompare(b.label)) },
    { key: "memo", label: "Note", type: "text", groupable: false }
  ];
  if (used.branches.size > 1) fields.push({ key: "branch_id", label: "Branch", term: "branches.branch", type: "select", options: [...used.branches].map(value => ({ value, label: branches.get(value) || value })) });
  if (used.currencies.size > 1) fields.push({ key: "currency", label: "Currency", type: "select", options: [...used.currencies].sort().map(value => ({ value, label: value })) });
  return { rows, fields, labels: {} };
}
