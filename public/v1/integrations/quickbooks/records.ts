import { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { listDocumentFields } from "../../platform/storage.js";
import { db } from "../storage.js";
import type { Obj } from "../contracts.js";
import { plainRefusal, type QboClient } from "./client.js";
import { currentAccount, requireAccount } from "./connection.js";
import { day, inOrganizationDays } from "./days.js";
import type { SendKind } from "./defaults.js";
import { waitingChoices } from "./setup.js";
import {
  PAYMENT_DONE, PAYMENT_UNDONE, billDate, creditUses, estimateDate, estimateStatus, expenseDate, expenseSpent, listLinks, loadCosts, loadPass, payableSupplier, purchaseOrderKey, purchaseOrderLines,
  receiptCounts, receiptFacts, receiptKind, view, type Kind, type Pass,
} from "./sync.js";

// Every record QuickBooks could hold, and where each stands (docs/architecture/quickbooks.md, "The widgets"): what was
// sent, what did not go, what goes with the next pass and what is not sent, with the reason in plain words. The Sync
// widget, the assistant and the publication `quickbooks.records` all read this one list. It reads our own records and the
// links only, never QuickBooks, and writes nothing. The reasons follow the same rules a pass uses (sync.ts).

export const RECORD_KINDS = ["invoice", "payment", "payment_in", "credit", "refund", "deposit", "estimate", "purchase_order", "bill", "bill_payment", "bill_payment_in", "receipt", "expense", "customer", "project", "vendor"] as const satisfies readonly Kind[];
export const RECORD_STATES = ["synced", "failed", "waiting", "not_sent", "removed"] as const;
export type RecordState = typeof RECORD_STATES[number];
export type QuickBooksRecord = {
  kind: Kind; id: string; title: string; detail: string; number: string; date: string; amountCents: number | null; status: string;
  projectId: string; projectName: string; contactId: string; contactName: string;
  /** synced | failed (QuickBooks refused it) | waiting (goes with the next pass) | not_sent (with `reason`) | removed (voided or deleted there). */
  state: RecordState; reason: string; error: string; warning: string; retryAt: string; /** Deleted by someone in QuickBooks: it can be sent again. */ gone: boolean; at: string; matched: boolean;
  qbId: string; qbUrl: string; qbBalance: number | null; qbTotal: number | null;
};

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const round = (value: unknown) => Math.round(Number(value || 0));

// Where each record opens in QuickBooks Online, for the company the person is signed in to there.
const PAGES: Record<Kind, string> = { customer: "customerdetail?nameId=", project: "customerdetail?nameId=", vendor: "vendordetail?nameId=", invoice: "invoice?txnId=", payment: "recvpayment?txnId=", payment_in: "recvpayment?txnId=",
  credit: "creditmemo?txnId=", credit_use: "recvpayment?txnId=", refund: "refundreceipt?txnId=", deposit: "deposit?txnId=", estimate: "estimate?txnId=", purchase_order: "purchaseorder?txnId=", bill: "bill?txnId=", receipt: "expense?txnId=", bill_payment: "billpayment?txnId=", bill_payment_in: "billpayment?txnId=", expense: "expense?txnId=" };
export function quickbooksUrl(account: Obj, kind: Kind, qbId: unknown) {
  const id = text(qbId);
  if (!id || account.mode !== "quickbooks") return "";
  return `https://${account.environment === "sandbox" ? "sandbox" : "app"}.qbo.intuit.com/app/${PAGES[kind]}${encodeURIComponent(id)}`;
}

const SENT_BY: Partial<Record<Kind, SendKind>> = { invoice: "invoices", payment: "payments", credit: "invoices", refund: "refunds", deposit: "deposits", estimate: "estimates", purchase_order: "purchaseOrders", bill: "bills", receipt: "bills", bill_payment: "billPayments", expense: "expenses" };
const PLURAL: Partial<Record<Kind, string>> = { invoice: "Invoices", payment: "Payments", credit: "Invoices, and the credits on them,", refund: "Refunds", deposit: "Deposits", estimate: "Estimates", purchase_order: "Purchase orders", bill: "Bills and receipts", receipt: "Bills and receipts", bill_payment: "Bill payments", expense: "Expenses" };

type Draft = Partial<QuickBooksRecord> & { kind: Kind; id: string; title: string; hold?: string };

/** Every record with its state, newest first. */
export const quickbooksRecords = (org: string, account: Obj): Promise<QuickBooksRecord[]> => inOrganizationDays(org, () => readRecords(org, account));
async function readRecords(org: string, account: Obj): Promise<QuickBooksRecord[]> {
  // Nothing here calls QuickBooks, so the pass has no client.
  const pass: Pass = await loadPass(org, account, null as unknown as QboClient);
  const [links, projectRows, costs] = await Promise.all([listLinks(org, pass.acct), listDocumentFields(org, "projects", ["title", "address", "customer_name", "primary_contact_id", "contact_ids"]).catch(() => []), loadCosts(pass)]);
  const linkOf = new Map(links.map(l => [`${l.kind}:${l.ourId}`, l]));
  const projects = new Map(projectRows.map(r => [r.id, text(r.data.title) || text(r.data.address) || text(r.data.customer_name)]));
  const customerOf = new Map(projectRows.map(r => [r.id, text(r.data.primary_contact_id) || text(array(r.data.contact_ids)[0])]));
  /** What QuickBooks refused that this record cannot go without: the customer or the project it belongs under. */
  const heldBy = (draft: Draft) => draft.kind === "customer" ? ""
    : [draft.contactId, customerOf.get(draft.projectId || "")].some(id => id && linkOf.get(`customer:${id}`)?.state === "failed") ? "Waits for its customer, which QuickBooks didn't accept."
    : draft.kind !== "project" && linkOf.get(`project:${draft.projectId}`)?.state === "failed" ? "Waits for its project, which QuickBooks didn't accept." : "";
  const choices = waitingChoices(account), started = pass.settings.startDate, seen = new Set<string>(), records: QuickBooksRecord[] = [];

  const add = (draft: Draft) => {
    const key = `${draft.kind}:${draft.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const link = linkOf.get(key), sends = SENT_BY[draft.kind];
    let state: RecordState, reason = "";
    if (link?.state === "failed") state = "failed";
    else if (link && ["voided", "deleted"].includes(text(link.state))) state = "removed";
    else if (link?.qbId) state = "synced";
    else {
      const waitsFor = choices.find(c => c.kind === sends || (draft.kind === "receipt" && c.kind === "receipts"))?.message;
      reason = draft.hold
        || (sends && !pass.settings.send[sends] ? `${PLURAL[draft.kind]} are switched off in QuickBooks settings.` : "")
        || (draft.date && draft.date < started ? `Dated before ${started}, the day sending starts from.` : "")
        || waitsFor || "";
      state = reason ? "not_sent" : "waiting";
      if (!reason) reason = account.enabled ? heldBy(draft) || "Goes with the next sync." : "Goes once sending is turned on.";
    }
    const { hold: _hold, ...facts } = draft, projectId = text(draft.projectId);
    records.push({
      detail: "", number: "", date: "", amountCents: null, status: "", contactId: "", contactName: "", ...facts, projectId, projectName: projects.get(projectId) || "",
      state, reason, error: state === "failed" ? plainRefusal(text(link?.error)) : "", warning: text(link?.warning) || (link?.qbDeleted ? "Deleted in QuickBooks." : ""), gone: link?.qbDeleted === true, retryAt: state === "failed" ? text(link?.retryAt) : "", at: text(link?.at), matched: link?.state === "matched",
      qbId: text(link?.qbId), qbUrl: state === "removed" && link?.state === "deleted" ? "" : quickbooksUrl(account, draft.kind, link?.qbId), qbBalance: (link?.qbBalance as number) ?? null, qbTotal: (link?.qbTotal as number) ?? null,
    });
  };

  for (const i of pass.invoices) {
    const status = text(i.status), customer = object(i.customer);
    add({ kind: "invoice", id: text(i.id), title: text(i.invoice_number) ? `Invoice ${text(i.invoice_number)}` : text(i.title) || "Invoice", number: text(i.invoice_number), date: day(i.issue_date || i.created_at), amountCents: round(i.total_cents), status,
      projectId: text(i.project_id), contactId: text(customer.contact_id || customer.id), contactName: text(customer.name),
      hold: status === "void" ? "Voided before it was sent." : status && status !== "draft" ? "" : "Still a draft. It goes once it's issued." });
  }
  for (const t of pass.transactions) {
    const kind = text(t.kind), status = text(t.status), person = object(t.contact_ref), method = object(t.method);
    const base = { id: text(t.id), date: day(t.received_at || t.created_at), amountCents: round(t.amount_cents), status, projectId: text(t.project_id), contactId: text(person.id || t.customer_id), contactName: text(person.name), detail: text(method.label || method.type) };
    if (kind === "customer_payment" && text(t.direction) === "inbound") {
      const outside = text(object(t.metadata).quickbooks_payment_id);
      if (text(object(t.metadata).source) === "quickbooks") { if (outside && linkOf.has(`payment_in:${outside}`)) add({ ...base, kind: "payment_in", id: outside, title: "Payment entered in QuickBooks" }); continue; }
      add({ ...base, kind: "payment", title: "Payment", hold: PAYMENT_UNDONE.has(status) ? `The payment ${status === "voided" ? "was voided" : status === "returned" ? "was returned" : "failed"}.` : PAYMENT_DONE.has(status) ? "" : "Not settled yet. It goes once the money is received." });
    } else if (kind === "customer_refund") add({ ...base, kind: "refund", title: "Refund", detail: text(t.notes) || base.detail, hold: PAYMENT_UNDONE.has(status) ? "The refund did not go through." : "" });
  }
  for (const c of pass.credits) {
    const invoices = [...creditUses(c).keys()].map(id => pass.invoices.find(i => text(i.id) === id)).filter((i): i is Obj => !!i), person = object(invoices[0]?.customer || c.contact_ref);
    add({ kind: "credit", id: text(c.id), title: text(c.kind) === "writeoff" ? "Write-off" : "Credit", detail: text(c.reason), number: text(invoices[0]?.invoice_number), date: day(c.created_at), amountCents: round(c.amount_cents), status: text(c.status),
      projectId: text(c.project_id), contactId: text(person.contact_id || person.id), contactName: text(person.name),
      hold: text(c.status) === "void" ? "Voided before it was sent." : invoices.length && invoices.every(i => day(i.issue_date || i.created_at) < started) ? "Its invoice isn't in QuickBooks." : "" });
  }
  for (const p of pass.payouts)
    add({ kind: "deposit", id: text(p.id), title: "Card payout", date: day(p.arrived_at || p.expected_arrival_at || p.created_at), amountCents: round(p.amount_cents), status: text(p.status), detail: round(p.fee_cents) ? `Fees ${(round(p.fee_cents) / 100).toFixed(2)}` : "",
      hold: ["paid", "completed", "arrived"].includes(text(p.status).toLowerCase()) ? "" : "Not in the bank yet." });

  const types = new Set(pass.settings.estimates.documentTypes);
  for (const d of costs.documents) {
    if (!types.has(text(d.document_type)) && !linkOf.has(`estimate:${d.id}`)) continue;
    const params = object(d.params), customer = object(params.customer), status = estimateStatus(pass, d);
    add({ kind: "estimate", id: text(d.id), title: text(d.title) || "Estimate", number: text(d.number || d.document_number), date: estimateDate(d), amountCents: params.amount_cents == null ? null : round(params.amount_cents), status: text(d.status),
      projectId: text(d.project_id), contactId: text(customer.id || customer.contact_id || array(d.contact_ids)[0]), contactName: text(customer.name),
      hold: !text(d.project_id) ? "Not on a project." : status && !["Rejected", "Closed"].includes(status) ? "" : ["declined", "expired", "void"].includes(text(d.status)) ? `The estimate was ${text(d.status) === "void" ? "voided" : text(d.status)} before it was sent.` : `It goes once it's ${pass.settings.estimates.when === "sent" ? "sent to the customer" : "accepted"}.` });
  }
  for (const o of costs.orders) {
    const id = purchaseOrderKey(o), together = costs.orders.filter(x => purchaseOrderKey(x) === id), number = text(o.metadata.po_number);
    add({ kind: "purchase_order", id, title: number ? `Purchase order ${number}` : o.title || "Purchase order", number, detail: text(o.vendor.name), date: day(o.orderedAt), amountCents: purchaseOrderLines(costs.documents.find(d => text(d.id) === text(o.metadata.po_document_id)) || null, together).reduce((sum, l) => sum + l.cents, 0), projectId: o.projectId,
      status: together.every(x => x.cancelled) ? "cancelled" : "ordered", hold: together.every(x => x.cancelled) ? "The order was cancelled." : !o.projectId ? "Not on a project." : "" });
  }
  for (const p of costs.payables) {
    const supplier = payableSupplier(costs, p);
    if (!supplier && !linkOf.has(`bill:${p.id}`)) continue; // pay, or a subcontractor's: never goes to QuickBooks
    add({ kind: "bill", id: text(p.id), title: text(p.memo ?? p.notes) || `Bill from ${supplier?.name || "a supplier"}`, number: text(p.bill_number || object(p.metadata).document_number), detail: supplier?.name || "", date: billDate(p), amountCents: round(p.amount_cents), status: text(p.status), projectId: text(p.project_id),
      hold: text(p.status) === "void" ? "Voided before it was sent." : "" });
  }
  for (const r of costs.receipts) {
    const facts = receiptFacts(r), bill = linkOf.get(`bill:${r.id}`);
    add({ kind: linkOf.get(`receipt:${r.id}`)?.qbId ? "receipt" : receiptKind(r, !!bill?.qbId && bill.state !== "deleted"), id: text(r.id), title: facts.title, number: facts.number, detail: facts.vendor, date: facts.date, amountCents: facts.total, status: text(r.status), projectId: text(r.project_id),
      hold: receiptCounts(r) ? "" : facts.credit ? "A credit, not a purchase." : "The receipt isn't filed on a project yet." });
  }
  for (const b of costs.billPayments) {
    const supplier = payableSupplier(costs, b.payable), outside = text(object(b.disbursement.metadata).quickbooks_bill_payment_id);
    if (!supplier && !linkOf.has(`bill_payment:${b.id}`)) continue; // pay, or a subcontractor's
    const facts = { detail: supplier?.name || "", date: b.date, amountCents: b.cents, status: text(b.disbursement.status), projectId: text(b.payable.project_id) };
    if (b.fromQuickBooks) { if (linkOf.has(`bill_payment_in:${outside}`)) add({ ...facts, kind: "bill_payment_in", id: outside, title: "Bill paid in QuickBooks" }); continue; }
    const bill = linkOf.get(`bill:${b.payable.id}`);
    add({ ...facts, kind: "bill_payment", id: b.id, title: "Bill payment", hold: b.undone ? "The payment was taken back before it was sent." : !bill?.qbId && billDate(b.payable) < started ? "Its bill isn't in QuickBooks." : "" });
  }
  for (const e of costs.expenses) {
    if (text(e.status || "active") !== "active" && !linkOf.has(`expense:${e.id}`)) continue;
    const spent = expenseSpent(costs, e);
    add({ kind: "expense", id: text(e.id), title: text(e.title) || "Expense", detail: text(object(e.vendor).name), date: expenseDate(e), amountCents: spent || round(e.actual_override_cents), status: text(e.status || "active"), projectId: text(e.project_id), hold: spent ? "" : "Nothing spent yet, or its receipts are sent instead." });
  }
  // Customers, projects and suppliers go with the first record that needs them, so only the ones already there or refused
  // are listed (the Customers widget has every contact). Anything else with a link is listed by what it was sent as.
  const contactIds = links.filter(l => l.kind === "customer" && l.state !== "unmatched").map(l => text(l.ourId)), contacts = new Map<string, Obj>();
  if (contactIds.length) {
    const { listContacts } = await import("../../contacts/records.js");
    for (let at = 0; at < contactIds.length; at += 200)
      for (const c of (await listContacts(org, { ids: contactIds.slice(at, at + 200), limit: 200 })).items) contacts.set(c.id, c as unknown as Obj);
  }
  const NAMES: Record<string, string> = { customer: "Customer", project: "Project", vendor: "Supplier", payment_in: "Payment entered in QuickBooks", bill_payment_in: "Bill paid in QuickBooks" };
  for (const l of links) {
    const kind = text(l.kind) as Kind, id = text(l.ourId), contact = kind === "customer" ? contacts.get(id) : undefined;
    if (l.state === "unmatched" || kind === "credit_use") continue;
    const supplier = kind === "vendor" && id.startsWith("sup_") ? text(costs.suppliers.get(id.slice(4))?.name) : "";
    add({ kind, id, title: text(contact?.name) || supplier || (kind === "project" ? projects.get(id) : "") || text(l.label) || NAMES[kind] || PLURAL[kind] || kind, detail: text(contact?.email) || text(contact?.phone), contactId: contact ? id : "", contactName: text(contact?.name), projectId: kind === "project" ? id : "" });
  }
  return records.sort((a, b) => (b.date || b.at).localeCompare(a.date || a.at) || a.id.localeCompare(b.id));
}

/**
 * Whether the invoices, payments and costs on a Money screen are in QuickBooks, for the mark beside each. Anyone who may
 * see the money may see it, so it says only that and where to open it; the reasons and settings stay with the connection.
 */
export async function quickbooksMarks(org: string, raw: unknown) {
  const { ids } = z.object({ ids: z.string().max(12_000).default("") }).parse(raw ?? {});
  const wanted = [...new Set(ids.split(",").map(text))].filter(k => /^(invoice|payment|payment_in|credit|bill|receipt|expense):[\w.-]{1,160}$/.test(k)).slice(0, 200);
  const account = await currentAccount(org);
  if (!account || account.enabled !== true || !wanted.length) return { connected: account?.enabled === true, marks: {} };
  const marks: Record<string, { state: "synced" | "failed"; url: string }> = {}, acct = text(account.id);
  const keys = wanted.flatMap(k => k.startsWith("receipt:") ? [k, k.replace("receipt:", "bill:")] : [k]);
  for (let at = 0; at < keys.length; at += 100) {
    const part = keys.slice(at, at + 100).map(k => `${acct}:${k}`);
    const rows = await db().prepare(`SELECT id,value_json FROM integration_objects WHERE organization_id=? AND kind=? AND id IN (${part.map(() => "?").join(",")})`).all(org, "quickbooks-link", ...part);
    for (const row of rows) {
      const link = object(JSON.parse(String(row.value_json))), kind = text(link.kind) as Kind, id = text(row.id).slice(acct.length + 1), key = wanted.includes(id) ? id : id.replace("bill:", "receipt:");
      if (link.state === "failed") marks[key] = { state: "failed", url: "" };
      else if (link.qbId && !link.qbDeleted && ["synced", "matched"].includes(text(link.state))) marks[key] = { state: "synced", url: quickbooksUrl(account, kind, link.qbId) };
    }
  }
  return { connected: true, marks };
}

const flag = z.enum(RECORD_STATES);
/** One contract for the route's query, the publication's arguments and the widget's configuration. */
export const recordQuerySchema = z.object({
  kind: z.enum(RECORD_KINDS).optional(),
  state: z.union([flag, z.literal("attention"), z.literal("connected")]).optional(),
  text: z.string().trim().max(120).optional(),
  project_id: z.string().trim().max(160).optional(),
  contact_id: z.string().trim().max(160).optional(),
  record_id: z.string().trim().max(160).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

/** "attention": refused, or sent with a warning. "connected": in QuickBooks now. */
const inState = (r: QuickBooksRecord, state: string | undefined) => !state || (state === "attention" ? r.state === "failed" || !!r.warning : state === "connected" ? !!r.qbId && r.state !== "removed" : r.state === state);

export async function queryRecords(ctx: PlatformAuthContext, raw: unknown) {
  const q = recordQuerySchema.parse(raw ?? {}), account = await requireAccount(ctx.orgId);
  const words = text(q.text).toLowerCase().split(/\s+/).filter(Boolean);
  const matching = (await quickbooksRecords(ctx.orgId, account)).filter(r => (!q.project_id || r.projectId === q.project_id) && (!q.contact_id || r.contactId === q.contact_id) && (!q.record_id || r.id === q.record_id)
    && (!q.from || r.date >= q.from) && (!q.to || (!!r.date && r.date <= q.to))
    && words.every(w => `${r.title} ${r.number} ${r.detail} ${r.projectName} ${r.contactName} ${r.amountCents == null ? "" : (r.amountCents / 100).toFixed(2)}`.toLowerCase().includes(w)));
  // Counted over everything the other filters leave, so each category says how many it holds before it is opened.
  const kinds: Record<string, { total: number; connected: number; attention: number }> = {}, states: Record<string, number> = { all: 0, connected: 0, attention: 0 };
  for (const r of matching) {
    if (inState(r, q.state)) { const k = kinds[r.kind] ||= { total: 0, connected: 0, attention: 0 }; k.total++; if (inState(r, "connected")) k.connected++; if (inState(r, "attention")) k.attention++; }
    if (q.kind && r.kind !== q.kind) continue;
    states.all!++; states[r.state] = (states[r.state] || 0) + 1;
    if (inState(r, "connected")) states.connected!++;
    if (inState(r, "attention")) states.attention!++;
  }
  const rows = matching.filter(r => (!q.kind || r.kind === q.kind) && inState(r, q.state));
  const pages = Math.max(1, Math.ceil(rows.length / q.limit)), page = Math.min(q.page, pages);
  return { records: rows.slice((page - 1) * q.limit, page * q.limit), total: rows.length, page, pages, limit: q.limit, counts: { kinds, states }, enabled: account.enabled === true, lastSyncAt: text(account.lastSyncAt) };
}

/** The connection in a few facts, for the assistant: never tokens or the account lists. */
export async function quickbooksSummary(ctx: PlatformAuthContext) {
  const account = await currentAccount(ctx.orgId);
  if (!account || account.status === "authorizing") return { connected: false };
  const { publicAccount } = await import("./connection.js");
  const { setupProblems } = await import("./setup.js");
  const a = publicAccount(account);
  return { connected: true, company: a.companyName, test_company: a.mode === "sample" || a.environment === "sandbox", sending: a.enabled, status: a.status, last_sync_at: a.lastSyncAt, error: a.lastError, missing_choices: setupProblems(account), waiting_on: waitingChoices(account),
    sends_records_dated_from: a.settings.startDate, sends: a.settings.send, counts: a.counts };
}
