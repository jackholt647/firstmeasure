/**
 * The money facts of an organization: every document the figures and the records are worked out from, reduced to what
 * they read and grouped by project. Nothing is calculated here (figures.ts does that) and nothing is written.
 *
 * On PostgreSQL an organization's facts are kept in this process with the write stamp of each document. A company read
 * asks for the ids and stamps only, reads again just the documents that changed, and rebuilds just the projects they
 * belong to. A project nothing changed on is the same object as before, so what was worked out from it is kept with it
 * (`remember`). A project read opens that project's documents alone, through an index, and keeps nothing.
 *
 * Facts are shared between requests: readers never change them.
 */
import { listPlannedCents, readExpenseCategories, type ExpenseCategory } from "../payments/expenses.js";
import { listPayrollProjectCosts } from "../payroll/storage.js";
import {
  listCollectionStamps, listDocuments, listProjectDocuments, readDocument, readDocumentFieldsStamped, readDocumentsStamped, type JsonObject, type PlatformCollection
} from "../platform/storage.js";
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { cents, dollars, object, objects, sum, text, texts, view } from "./values.js";

/** Where a job stands: its own dates from the calendar, or the dates typed on the project when nothing is scheduled. */
export type MoneyProject = {
  id: string; title: string; address: string; customer: string; contact_id: string; branch_id: string;
  open: boolean; status: string; created_at: string;
  window: { start: string; end: string; deliveries: string[]; scheduled: boolean };
  /** The part of its invoices held back until released. */
  retainage_percent: number;
  /** The fields the access checks read (branch scope, department access). */
  access: JsonObject;
};
export type PayrollCost = { type: "labor" | "commission"; state: "accrued" | "projected"; day: string; cents: number };
/** The money of one project, or (`project` null) the money that is on none. Each list is oldest first. */
export type ProjectMoney = {
  project: MoneyProject | null;
  schedules: JsonObject[]; obligations: JsonObject[]; payments: JsonObject[]; allocations: JsonObject[]; payables: JsonObject[]; disbursements: JsonObject[];
  invoices: JsonObject[]; credits: JsonObject[]; disputes: JsonObject[]; expenses: JsonObject[]; overrides: JsonObject[]; receipts: JsonObject[];
  lists: JsonObject[]; orders: JsonObject[]; payouts: JsonObject[];
  /** What homeowners said the company may know of their loans (financing/records.ts). Never money received. */
  financing: JsonObject[];
  payroll: PayrollCost[];
  categories: ExpenseCategory[];
  timeZone: string;
};
export type MoneyFacts = { projects: ProjectMoney[]; loose: ProjectMoney; timeZone: string };

type Part = Exclude<keyof ProjectMoney, "project" | "payroll" | "categories" | "timeZone">;
const PROJECT_PARTS = {
  payment_schedules: "schedules", payment_obligations: "obligations", payment_transactions: "payments", payment_allocations: "allocations", payment_payables: "payables",
  payment_disbursements: "disbursements", payment_invoices: "invoices", payment_credits: "credits", payment_disputes: "disputes", payment_expense_items: "expenses",
  payment_expense_overrides: "overrides", payment_receipts: "receipts", material_lists: "lists", material_orders: "orders", financing_applications: "financing"
} as const satisfies Partial<Record<PlatformCollection, Part>>;
const PARTS: Record<string, Part> = { ...PROJECT_PARTS, payment_payouts: "payouts" };
const PROJECT_COLLECTIONS = Object.keys(PROJECT_PARTS) as PlatformCollection[];
const COLLECTIONS = Object.keys(PARTS) as PlatformCollection[];
const PROJECT_FIELDS = [
  "id", "title", "project_title", "project_name", "address", "customer_name", "primary_contact_id", "primary_contact_name", "branch_id", "created_at", "status", "workflow_state", "lifecycle", "deleted_at", "trashed_at", "in_trash", "merged_into",
  "events", "start_at", "start_date", "scheduled_start_at", "end_at", "end_date", "scheduled_end_at", "completed_at", "money_settings",
  // hasResourcePermission's department check (workforce/department-access.ts).
  "organization_id", "department_ids", "department_id", "region_id", "branch_ids", "department_access"
];

// ── Documents reduced to what is read ────────────────────────────────────────

const receiptValue = (receipt: JsonObject, key: string) => {
  const typed = object(receipt.user_overrides);
  return Object.hasOwn(typed, key) ? typed[key] : object(receipt.extraction)[key];
};
/** Someone paid it themselves: the company's money goes out when they are paid back. */
const paidPersonally = (receipt: JsonObject) => {
  const request = object(receipt.reimbursement_request);
  return !!text(object(object(receipt.reimbursement).payee_ref).id) || (text(request.funding_source) === "personal" && !["rejected", "canceled"].includes(text(request.status)));
};
const REDUCE: Partial<Record<Part, (item: JsonObject) => JsonObject>> = {
  // A live copy of what it bills is saved into an invoice; the amounts themselves are read instead.
  invoices: ({ obligations: _copies, email_deliveries, ...invoice }) => {
    const sent = objects(email_deliveries).filter((email) => email.sent === true), last = (emails: JsonObject[]) => emails.map((email) => text(email.attempted_at)).sort().at(-1) || "";
    return { ...invoice, sent_at: last(sent), reminded_at: last(sent.filter((email) => email.reminder)) };
  },
  receipts: (receipt) => ({
    id: receipt.id, revision: receipt.revision, project_id: receipt.project_id, branch_id: receipt.branch_id, status: receipt.status, created_at: receipt.created_at, updated_at: receipt.updated_at,
    title: text(receiptValue(receipt, "title") || object(receipt.file).file_name) || "Receipt", total_cents: cents(receiptValue(receipt, "total_cents")),
    currency: text(receiptValue(receipt, "currency") || "USD").toUpperCase(), purchase_date: text(receiptValue(receipt, "purchase_date")), vendor_name: text(receiptValue(receipt, "vendor_name")),
    number: text(receiptValue(receipt, "document_number")), credit: text(object(receipt.extraction).amount_direction).toLowerCase() === "credit" || text(receiptValue(receipt, "document_kind")) === "credit_memo",
    target_keys: [receipt.attributed_target_keys, receipt.target_keys, object(receipt.attribution).target_keys].map(texts).find((keys) => keys.length) || [],
    suggested_target_keys: texts(receipt.suggested_target_keys), snapshots: objects(object(receipt.attribution).target_snapshots), matched_by_amount: text(object(receipt.attribution).method) === "suggested_confirmed", file: object(receipt.file), uploaded_by: object(receipt.uploaded_by),
    uploaded_at: text(receipt.uploaded_at), applied_at: text(receipt.applied_at), own_money: paidPersonally(receipt), pay_back: object(receipt.reimbursement_request), duplicate_of_receipt_id: text(receipt.duplicate_of_receipt_id)
  }),
  lists: (list) => ({
    id: list.id, project_id: list.project_id, status: list.status, title: list.title, resource_type: list.resource_type, created_at: list.created_at, updated_at: list.updated_at,
    items: objects(list.current_items).length, planned_cents: listPlannedCents(list), quoted_cents: sum(objects(list.current_items), (item) => dollars(item.quoted_total)), paid_cents: sum(objects(list.current_items), (item) => dollars(item.paid_total))
  }),
  orders: (order) => ({
    id: order.id, project_id: order.project_id, material_list_id: order.material_list_id, status: order.status, title: order.title, ordered_at: order.ordered_at, created_at: order.created_at, updated_at: order.updated_at,
    paid_cents: Math.max(cents(object(order.paid_price).amount_cents ?? object(order.paid_price).cents ?? Number(object(order.paid_price).amount) * 100), dollars(object(order.totals).paid_total))
  })
};
function reduced(part: Part, document: unknown) {
  const item = view(document), reduce = REDUCE[part];
  return reduce ? reduce(item) : item;
}

const CLOSED = /complete|closed|cancel|archive|lost|^won$/i;
const eventKind = (event: JsonObject) => text(event.schedule_item_kind || event.kind || event.type || event.event_type_default_id).toLowerCase();
const isDelivery = (event: JsonObject) => /material|deliver/i.test(`${eventKind(event)} ${text(event.title)}`);
const startOf = (event: JsonObject) => text(event.start_at || event.start || event.starts_at || event.start_date);
const endOf = (event: JsonObject) => text(event.end_at || event.end || event.ends_at || event.end_date) || startOf(event);

function moneyProject(document: { id: string; data: JsonObject }): MoneyProject {
  const data = document.data, lifecycle = text(object(data.lifecycle).status).toLowerCase(), status = text(data.status || data.workflow_state);
  const events = objects(data.events).filter((event) => !/cancel|void/i.test(text(event.status)));
  const work = events.filter((event) => !isDelivery(event)), production = work.filter((event) => !/sales|appointment|inspection|estimate/.test(eventKind(event)));
  const relevant = production.length ? production : work;
  const starts = relevant.map(startOf).filter(Boolean).sort(), ends = relevant.map(endOf).filter(Boolean).sort();
  const start = starts[0] || text(data.start_at || data.start_date || data.scheduled_start_at || data.created_at);
  return {
    id: document.id, title: text(data.title || data.project_title || data.project_name || data.address || data.customer_name) || "Untitled project", address: text(data.address),
    customer: text(data.primary_contact_name || data.customer_name), contact_id: text(data.primary_contact_id), branch_id: text(data.branch_id) || "default",
    open: lifecycle ? lifecycle === "open" : !CLOSED.test(status), status: lifecycle || status, created_at: text(data.created_at),
    window: { start, end: ends.at(-1) || text(data.end_at || data.end_date || data.scheduled_end_at || data.completed_at) || start, deliveries: events.filter(isDelivery).map(startOf).filter(Boolean).sort(), scheduled: starts.length > 0 },
    retainage_percent: Number(object(data.money_settings).retainage_percent) || 0,
    access: Object.fromEntries(["organization_id", "branch_id", "department_ids", "department_id", "region_id", "branch_ids", "department_access"].filter((key) => data[key] !== undefined).map((key) => [key, data[key]]))
  };
}

const LABOR = new Set(["hourly", "salary", "piece_rate"]);
/** Pay that is a job's cost: work done on it and commission, with their corrections. Bonuses and paid-back expenses are not. */
function payrollCost(row: { kind: string; subgroup: string; state: string; day: string; amount_cents: number }): PayrollCost[] {
  const corrects = row.kind === "adjustment" || row.kind === "clawback", earned = corrects ? row.subgroup : row.kind;
  const type = LABOR.has(earned) ? "labor" : earned === "commission" ? "commission" : null;
  return type ? [{ type, state: row.state === "projected" ? "projected" : "accrued", day: row.day, cents: row.amount_cents }] : [];
}

type Bag = Record<Part, JsonObject[]>;
const emptyBag = (): Bag => Object.fromEntries([...new Set(Object.values(PARTS))].map((part) => [part, []])) as unknown as Bag;
const oldestFirst = (a: JsonObject, b: JsonObject) => text(a.created_at).localeCompare(text(b.created_at)) || text(a.id).localeCompare(text(b.id));

// ── One project ──────────────────────────────────────────────────────────────

/** Only the project's own fields: its document also holds reports and measurements, megabytes on some. */
async function projectDocument(orgId: string, projectId: string): Promise<JsonObject | null> {
  if (isFirstMeasurePostgresEnabled()) return (await readDocumentFieldsStamped(orgId, "projects", [projectId], PROJECT_FIELDS))[0]?.document.data ?? null;
  return (await readDocument(orgId, "projects", projectId).catch(() => null))?.data as JsonObject | undefined ?? null;
}

/** The money of one project; null when there is no such project. */
export async function projectMoney(orgId: string, projectId: string): Promise<ProjectMoney | null> {
  const [document, documents, payroll, timeZone] = await Promise.all([
    projectDocument(orgId, projectId), listProjectDocuments(orgId, projectId, PROJECT_COLLECTIONS), listPayrollProjectCosts(orgId, projectId), resolveOrganizationTimezone(orgId, "default")
  ]);
  if (!document) return null;
  const project = moneyProject({ id: projectId, data: document }), bag = emptyBag();
  for (const item of documents) bag[PARTS[item.collection]!].push(reduced(PARTS[item.collection]!, item.document));
  // Payouts are the company's; a project's payments name the one they went out with.
  const payoutIds = new Set(bag.payments.map((payment) => text(payment.payout_id)).filter(Boolean));
  if (payoutIds.size) bag.payouts = (await listDocuments(orgId, "payment_payouts")).filter((payout) => payoutIds.has(payout.id)).map((payout) => reduced("payouts", payout));
  for (const items of Object.values(bag)) items.sort(oldestFirst);
  return { project, ...bag, payroll: payroll.flatMap(payrollCost), categories: await readExpenseCategories(orgId, project.branch_id), timeZone };
}

// ── The whole company ────────────────────────────────────────────────────────

type Kept = {
  documents: Map<string, { stamp: string; projectId: string; item: JsonObject }>;
  /** `project` null: in the trash or merged into another, so its money is not counted. */
  projects: Map<string, { stamp: string; project: MoneyProject | null }>;
  payroll: Map<string, string>;
  /** Projects ("" for none) to build again. Kept here so a read that fails half way loses nothing. */
  dirty: Set<string>;
  settings: string;
  facts: MoneyFacts;
  running: Promise<MoneyFacts> | null;
  waiting: Promise<MoneyFacts> | null;
};
const KEPT_ORGANIZATIONS = 8;
const kept = new Map<string, Kept>();
const newKept = (): Kept => ({ documents: new Map(), projects: new Map(), payroll: new Map(), dirty: new Set(), settings: "", facts: { projects: [], loose: null as unknown as ProjectMoney, timeZone: "" }, running: null, waiting: null });

/** The money of every project of the organization, oldest project first, and what is on no project. */
export async function companyMoney(orgId: string): Promise<MoneyFacts> {
  const state = kept.get(orgId) || newKept();
  kept.delete(orgId); kept.set(orgId, state);
  while (kept.size > KEPT_ORGANIZATIONS) kept.delete(kept.keys().next().value!);
  // One read at a time per organization. A request that comes while one runs waits for the next, which starts after it
  // and so sees whatever was written before it; everyone waiting shares that one.
  if (!state.running && !state.waiting) return state.running = refresh(orgId, state).finally(() => { state.running = null; });
  return state.waiting ??= Promise.resolve(state.running).catch(() => undefined).then(() => { state.waiting = null; return state.running = refresh(orgId, state).finally(() => { state.running = null; }); });
}

async function refresh(orgId: string, state: Kept): Promise<MoneyFacts> {
  const [stamps, payrollRows, timeZone] = await Promise.all([
    listCollectionStamps(orgId, ["projects", ...COLLECTIONS]), listPayrollProjectCosts(orgId), resolveOrganizationTimezone(orgId, "default")
  ]);
  const dirty = state.dirty;
  if (stamps) await readChanged(orgId, state, stamps);
  else await readAll(orgId, state);
  const payroll = new Map<string, PayrollCost[]>();
  for (const row of payrollRows) payroll.set(row.project_id, [...(payroll.get(row.project_id) || []), ...payrollCost(row)]);
  for (const id of new Set([...payroll.keys(), ...state.payroll.keys()])) {
    const now = JSON.stringify(payroll.get(id) || []);
    if (now !== (state.payroll.get(id) || "[]")) dirty.add(id);
    state.payroll.set(id, now);
  }
  const branches = [...new Set(["default", ...[...state.projects.values()].flatMap((entry) => entry.project ? [entry.project.branch_id] : [])])];
  const categories = new Map(await Promise.all(branches.map(async (id) => [id, await readExpenseCategories(orgId, id)] as const)));
  const settings = JSON.stringify([timeZone, ...categories]);
  const all = settings !== state.settings || !state.facts.loose;
  if (!all && !dirty.size) return state.facts;
  state.settings = settings;

  const bags = new Map<string, Bag>();
  for (const [key, entry] of state.documents) {
    const id = homeOf(state, entry.projectId);
    if (id === null || (!all && !dirty.has(id))) continue;
    let bag = bags.get(id);
    if (!bag) bags.set(id, bag = emptyBag());
    bag[PARTS[key.slice(0, key.indexOf("/"))]!].push(entry.item);
  }
  const build = (id: string, project: MoneyProject | null): ProjectMoney => {
    const bag = bags.get(id) || emptyBag();
    for (const items of Object.values(bag)) items.sort(oldestFirst);
    return { project, ...bag, payroll: payroll.get(id) || [], categories: categories.get(project?.branch_id || "default")!, timeZone };
  };
  const before = new Map(state.facts.projects.map((money) => [money.project!.id, money]));
  const projects = [...state.projects.values()].flatMap((entry) => entry.project ? [entry.project] : [])
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((project) => (!all && !dirty.has(project.id) && before.get(project.id)) || build(project.id, project));
  const loose = !all && !dirty.has("") ? state.facts.loose : build("", null);
  dirty.clear();
  return state.facts = { projects, loose, timeZone };
}

/** The project whose money a document is: "" when it names none, or one that no longer exists; null when it is not counted. */
function homeOf(state: Kept, projectId: string) {
  const entry = state.projects.get(projectId);
  return entry ? (entry.project ? projectId : null) : "";
}

async function readChanged(orgId: string, state: Kept, stamps: Array<{ collection: string; id: string; stamp: string }>) {
  const changed = new Map<string, string[]>(), present = new Set<string>();
  for (const { collection, id, stamp } of stamps) {
    const key = `${collection}/${id}`;
    present.add(key);
    if ((collection === "projects" ? state.projects.get(id) : state.documents.get(key))?.stamp !== stamp) changed.set(collection, [...(changed.get(collection) || []), id]);
  }
  for (const id of state.projects.keys()) if (!present.has(`projects/${id}`)) { state.projects.delete(id); state.dirty.add(""); }
  for (const [key, entry] of state.documents) if (!present.has(key)) { state.documents.delete(key); state.dirty.add(homeOf(state, entry.projectId) ?? ""); }
  await Promise.all([...changed].flatMap(([collection, ids]) => Array.from({ length: Math.ceil(ids.length / 500) }, async (_, page) => {
    const batch = ids.slice(page * 500, page * 500 + 500);
    if (collection === "projects") {
      for (const row of await readDocumentFieldsStamped(orgId, collection, batch, PROJECT_FIELDS)) keepProject(state, row.key, row.stamp, row.document.data);
    } else for (const row of await readDocumentsStamped(orgId, collection as PlatformCollection, batch)) keepDocument(state, collection, row.key, row.stamp, row.document);
  })));
}
/** File storage (tests, a laptop) has no stamps: everything is read each time. */
async function readAll(orgId: string, state: Kept) {
  const [projects, ...rest] = await Promise.all(["projects", ...COLLECTIONS].map((collection) => listDocuments(orgId, collection)));
  state.documents.clear(); state.projects.clear(); state.settings = "";
  for (const project of projects!) keepProject(state, project.id, "", object(project.data));
  rest.forEach((items, index) => { for (const item of items) keepDocument(state, COLLECTIONS[index]!, item.id, "", item); });
}
function keepProject(state: Kept, id: string, stamp: string, data: JsonObject) {
  const gone = data.deleted_at || data.trashed_at || data.in_trash || data.merged_into, before = state.projects.get(id);
  state.projects.set(id, { stamp, project: gone ? null : moneyProject({ id, data }) });
  state.dirty.add(id);
  // Its documents may have been read before it was, and counted as money on no project.
  if (!before) state.dirty.add("");
}
function keepDocument(state: Kept, collection: string, id: string, stamp: string, document: unknown) {
  const key = `${collection}/${id}`, item = reduced(PARTS[collection]!, document), projectId = text(item.project_id), before = state.documents.get(key)?.projectId;
  state.documents.set(key, { stamp, projectId, item });
  for (const project of [projectId, before]) if (project !== undefined) state.dirty.add(homeOf(state, project) ?? "");
}

// ── What was worked out from facts, kept with them ───────────────────────────

const remembered = new WeakMap<object, Map<string, unknown>>();
/** `make()` once for these facts and this question; forgotten with the facts. */
export function remember<T>(facts: object, question: string, make: () => T): T {
  let answers = remembered.get(facts);
  if (!answers) remembered.set(facts, answers = new Map());
  if (answers.has(question)) return answers.get(question) as T;
  // Questions differ by date and filters: a page left open for months must not fill the process.
  if (answers.size > 60) answers.clear();
  const answer = make();
  answers.set(question, answer);
  return answer;
}
