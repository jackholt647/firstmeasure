import { createHash } from "node:crypto";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { backgroundAuthContext } from "../../platform/auth.js";
import { isCapabilityEnabled } from "../../platform/capabilities.js";
import { listDocuments, readDocument } from "../../platform/storage.js";
import { runPlatformTask } from "../../platform/worker_tasks.js";
import { conflict } from "../../platform/errors.js";
import { db, list, read, save, now } from "../storage.js";
import type { Obj } from "../contracts.js";
import { QuickBooksError, requestIdFor, type QboClient, type QboEntity } from "./client.js";
import { CAPABILITY, QUICKBOOKS_KIND, clientFor, effectiveSettings, publicAccount, requireAccount, saveAccount, type QuickBooksSettings } from "./connection.js";
import { refreshReference, setupProblems } from "./setup.js";

// Keeping one organization's records and its QuickBooks company in step (docs/architecture/quickbooks.md).
//
// Out (ours → QuickBooks): customers (contacts), projects (as sub-customers), invoices, payments applied to them,
// refunds, and processor payouts as bank deposits with the fees split out. In (QuickBooks → ours): invoice balances,
// and payments entered in QuickBooks against an invoice we sent.
//
// Every record we send has a **link** (`quickbooks-link`, `<account>:<kind>:<our id>`) holding the QuickBooks id, the
// SyncToken it last had, a hash of what we sent and its state: `synced`, `failed` (with QuickBooks' own message and a
// retry time), `waiting` (on another record) or `matched` (linked to a record that was already in QuickBooks). A
// **ref** (`quickbooks-ref`, `<account>:<entity>:<QuickBooks id>`) is the way back. A record is sent again only when
// what we would send changes, so a pass over unchanged records writes nothing.

const LINK = "quickbooks-link";
const REF = "quickbooks-ref";
const SYNC_MINUTES = 5;
const WRITE_BUDGET = 60;
const REFERENCE_HOURS = 12;
const CDC_MAX_DAYS = 29;

type Kind = "customer" | "project" | "invoice" | "payment" | "refund" | "deposit" | "payment_in";
const ENTITY: Record<Kind, string> = { customer: "Customer", project: "Customer", invoice: "Invoice", payment: "Payment", refund: "RefundReceipt", deposit: "Deposit", payment_in: "Payment" };

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const dollars = (cents: unknown) => Math.round(Number(cents || 0)) / 100;
const cents = (amount: unknown) => Math.round(Number(amount || 0) * 100);
const day = (value: unknown) => text(value).slice(0, 10);
const digits = (value: unknown) => text(value).replace(/\D/g, "").slice(-10);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
function view(doc: unknown): Obj {
  const source = object(doc), data = object(source.data);
  return { ...data, id: text(data.id || source.id), created_at: text(source.created_at || data.created_at), updated_at: text(source.updated_at || data.updated_at) };
}

// ── Links ─────────────────────────────────────────────────────────────────────

export async function readLink(org: string, acct: string, kind: Kind, ourId: string) {
  return read(org, LINK, `${acct}:${kind}:${ourId}`);
}
async function writeLink(org: string, acct: string, kind: Kind, ourId: string, value: Obj): Promise<Obj> {
  const key = `${acct}:${kind}:${ourId}`, prior = await read(org, LINK, key);
  const { id: _i, revision: _r, ...rest } = prior || {};
  const next: Obj = { ...rest, kind, ourId, ...value, at: now() };
  await save(org, LINK, key, next, prior ? Number(prior.revision) : 0);
  if (next.qbId) {
    const refKey = `${acct}:${ENTITY[kind]}:${next.qbId}`, ref = await read(org, REF, refKey);
    if (!ref || ref.ourId !== ourId || ref.kind !== kind) await save(org, REF, refKey, { kind, ourId }, ref ? Number(ref.revision) : 0);
  }
  return next;
}
export async function readRef(org: string, acct: string, entity: string, qbId: string) {
  return read(org, REF, `${acct}:${entity}:${qbId}`);
}
export async function listLinks(org: string, acct: string) {
  return (await list(org, LINK)).filter(l => text(l.id).startsWith(`${acct}:`));
}

// ── One pass ──────────────────────────────────────────────────────────────────

class Budget { left = WRITE_BUDGET; spend() { if (this.left <= 0) throw new OutOfBudget(); this.left--; } }
class OutOfBudget extends Error {}
class Waiting extends Error { constructor(public reason: string) { super(reason); } }

type Pass = {
  org: string; acct: string; account: Obj; settings: QuickBooksSettings; client: QboClient; budget: Budget;
  ctx: () => Promise<PlatformAuthContext>;
  invoices: Obj[]; obligationInvoice: Map<string, Obj>; allocations: Map<string, Obj[]>; transactions: Obj[]; payouts: Obj[];
  projects: Map<string, Obj | null>; contacts: Map<string, Obj | null>; qbCustomers: QboEntity[] | null;
  done: Set<string>;
};

async function loadPass(org: string, account: Obj, client: QboClient): Promise<Pass> {
  const [invoiceDocs, allocationDocs, transactionDocs, payoutDocs] = await Promise.all(["payment_invoices", "payment_allocations", "payment_transactions", "payment_payouts"].map(c => listDocuments(org, c).catch(() => [])));
  const invoices = invoiceDocs!.map(view), obligationInvoice = new Map<string, Obj>();
  for (const invoice of invoices) for (const id of array(invoice.obligation_ids)) obligationInvoice.set(text(id), invoice);
  const allocations = new Map<string, Obj[]>();
  for (const a of allocationDocs!.map(view)) {
    if (["void", "reversed"].includes(text(a.status).toLowerCase())) continue;
    allocations.set(text(a.payment_id), [...(allocations.get(text(a.payment_id)) || []), a]);
  }
  let author: PlatformAuthContext | null = null;
  return {
    org, acct: text(account.id), account, settings: effectiveSettings(account), client, budget: new Budget(),
    ctx: async () => author ||= await backgroundAuthContext(org, text(account.connectedBy)),
    invoices, obligationInvoice, allocations, transactions: transactionDocs!.map(view), payouts: payoutDocs!.map(view),
    projects: new Map(), contacts: new Map(), qbCustomers: null, done: new Set(),
  };
}

async function project(pass: Pass, id: string) {
  if (!id) return null;
  if (!pass.projects.has(id)) pass.projects.set(id, await readDocument(pass.org, "projects", id).then(view).catch(() => null));
  return pass.projects.get(id) || null;
}
async function contact(pass: Pass, id: string) {
  if (!id) return null;
  if (!pass.contacts.has(id)) {
    const { readContact } = await import("../../contacts/records.js");
    pass.contacts.set(id, await readContact(pass.org, id).then(c => c as unknown as Obj).catch(() => null));
  }
  return pass.contacts.get(id) || null;
}

/** Writes one record: create, or a sparse update of what changed; a stale SyncToken is read again once. */
async function put(pass: Pass, kind: Kind, ourId: string, payload: Obj, link: Obj | null): Promise<Obj> {
  const entity = ENTITY[kind], digest = hash(payload);
  if (link?.qbId && link.hash === digest && ["synced", "matched"].includes(text(link.state))) return link;
  pass.budget.spend();
  let saved: QboEntity;
  if (link?.qbId) {
    let token = text(link.syncToken);
    for (let attempt = 0; ; attempt++) {
      try { saved = await pass.client.update(entity, { ...payload, Id: link.qbId, SyncToken: token }, requestIdFor(pass.acct, kind, ourId, digest, token)); break; }
      catch (error) {
        if (attempt || !(error instanceof QuickBooksError && error.code === "5010")) throw error;
        const current = await pass.client.read(entity, text(link.qbId));
        if (!current) throw error;
        token = text(current.SyncToken);
      }
    }
  } else {
    saved = await pass.client.create(entity, payload, requestIdFor(pass.acct, kind, ourId, digest));
  }
  return writeLink(pass.org, pass.acct, kind, ourId, { entity, qbId: text(saved.Id), syncToken: text(saved.SyncToken), hash: digest, state: "synced", error: "", tries: 0, retryAt: "", qbTotal: saved.TotalAmt ?? link?.qbTotal ?? null, qbBalance: saved.Balance ?? link?.qbBalance ?? null });
}

async function voidRecord(pass: Pass, kind: Kind, ourId: string, link: Obj) {
  if (link.state === "voided") return link;
  pass.budget.spend();
  let token = text(link.syncToken);
  const current = await pass.client.read(ENTITY[kind], text(link.qbId));
  if (!current) return writeLink(pass.org, pass.acct, kind, ourId, { state: "voided", error: "" });
  token = text(current.SyncToken) || token;
  const saved = await pass.client.void(ENTITY[kind], text(link.qbId), token, requestIdFor(pass.acct, kind, ourId, "void"));
  return writeLink(pass.org, pass.acct, kind, ourId, { syncToken: text(saved.SyncToken), state: "voided", error: "", qbTotal: 0, qbBalance: 0 });
}

/** Runs one record's step; a failure is recorded on its link and the pass goes on with the next record. */
async function step(pass: Pass, kind: Kind, ourId: string, run: () => Promise<Obj | null>) {
  const key = `${kind}:${ourId}`;
  if (pass.done.has(key)) return readLink(pass.org, pass.acct, kind, ourId);
  const link = await readLink(pass.org, pass.acct, kind, ourId);
  if (link?.state === "failed" && link.retryAt && Date.parse(text(link.retryAt)) > Date.now() && link.manual !== true) throw new Waiting(`${kind} ${ourId} is waiting to be retried`);
  try {
    const result = await run();
    pass.done.add(key);
    return result;
  } catch (error) {
    if (error instanceof OutOfBudget || error instanceof Waiting) throw error;
    if (error instanceof QuickBooksError && (error.transient || error.reconnect)) throw error;
    const tries = Number(link?.tries || 0) + 1;
    await writeLink(pass.org, pass.acct, kind, ourId, { entity: ENTITY[kind], state: "failed", error: (error instanceof Error ? error.message : "QuickBooks refused this record.").slice(0, 500), tries, manual: false, retryAt: new Date(Date.now() + Math.min(24 * 3600_000, 15 * 60_000 * 2 ** (tries - 1))).toISOString() });
    pass.done.add(key);
    throw new Waiting(`${kind} ${ourId} failed`);
  }
}

// ── Customers and projects ────────────────────────────────────────────────────

function cleanName(value: unknown) {
  // QuickBooks names cannot hold a colon (it separates a sub-customer from its parent) or line breaks.
  return text(value).replace(/[:\t\r\n]+/g, " - ").replace(/\s+/g, " ").slice(0, 100);
}
function address(raw: unknown) {
  const value = text(raw);
  if (!value) return undefined;
  // "123 Main St, Springfield, IL 62704" → its parts when it reads that way; otherwise the whole line.
  const match = value.match(/^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)(?:,\s*(.+))?$/);
  return match ? { Line1: match[1]!.slice(0, 500), City: match[2]!.slice(0, 255), CountrySubDivisionCode: match[3]!.toUpperCase(), PostalCode: match[4], ...(match[5] ? { Country: match[5].slice(0, 255) } : {}) } : { Line1: value.slice(0, 500) };
}
type Person = { key: string; name: string; first?: string; last?: string; company?: string; email?: string; phone?: string; address?: string };
function personFromContact(c: Obj): Person {
  const org = text(c.contact_kind) === "org";
  return { key: text(c.id), name: text(c.name) || [text(c.first_name), text(c.last_name)].filter(Boolean).join(" "), first: org ? "" : text(c.first_name), last: org ? "" : text(c.last_name), company: org ? text(c.name) : text(c.company), email: text(c.email), phone: text(c.phone), address: text(c.address) };
}
function customerPayload(p: Person): Obj {
  return {
    DisplayName: cleanName(p.name || p.company || p.email || "Customer"),
    ...(p.first ? { GivenName: p.first.slice(0, 100) } : {}), ...(p.last ? { FamilyName: p.last.slice(0, 100) } : {}),
    ...(p.company ? { CompanyName: p.company.slice(0, 100) } : {}),
    ...(p.email ? { PrimaryEmailAddr: { Address: p.email.slice(0, 100) } } : {}),
    ...(p.phone ? { PrimaryPhone: { FreeFormNumber: p.phone.slice(0, 30) } } : {}),
    ...(p.address ? { BillAddr: address(p.address) } : {}),
  };
}

/** What a confirmed match would send for the contact now, so the match writes nothing until the contact changes. */
export function customerHashFor(contactRecord: Obj) {
  return hash(customerPayload(personFromContact(contactRecord)));
}

async function qbCustomers(pass: Pass) {
  return pass.qbCustomers ||= await pass.client.query("Customer");
}

/** A customer that is already in QuickBooks and not yet linked to another of ours: same email, or the same name. */
async function existingCustomer(pass: Pass, payload: Obj, byName: boolean) {
  const email = text(object(payload.PrimaryEmailAddr).Address).toLowerCase(), name = text(payload.DisplayName).toLowerCase();
  const phone = digits(object(payload.PrimaryPhone).FreeFormNumber);
  // The same name is the same customer only when nothing they hold disagrees: no other email, no other phone.
  const agrees = (c: QboEntity) => {
    const theirEmail = text(object(c.PrimaryEmailAddr).Address).toLowerCase(), theirPhone = digits(object(c.PrimaryPhone).FreeFormNumber);
    return (!theirEmail || !email || theirEmail === email) && (!theirPhone || !phone || theirPhone === phone);
  };
  const candidates = (await qbCustomers(pass)).filter(c => c.Job !== true && c.Active !== false && (
    (email && text(object(c.PrimaryEmailAddr).Address).toLowerCase() === email) || (byName && text(c.DisplayName).toLowerCase() === name && agrees(c))));
  for (const candidate of candidates) if (!(await readRef(pass.org, pass.acct, "Customer", text(candidate.Id)))) return candidate;
  return null;
}

/** Creates a named record, choosing another name when QuickBooks already uses it for something else. */
async function createNamed(pass: Pass, kind: Kind, ourId: string, payload: Obj, link: Obj | null, suffix: string) {
  try { return await put(pass, kind, ourId, payload, link); }
  catch (error) {
    if (!(error instanceof QuickBooksError && error.code === "6240") || link?.qbId) throw error;
    return put(pass, kind, ourId, { ...payload, DisplayName: cleanName(`${text(payload.DisplayName).slice(0, 88)} (${suffix})`) }, link);
  }
}

async function ensureCustomer(pass: Pass, person: Person) {
  const ourId = person.key;
  return step(pass, "customer", ourId, async () => {
    const payload = customerPayload(person), link = await readLink(pass.org, pass.acct, "customer", ourId);
    if (!link?.qbId) {
      // Adopt the customer the books already have rather than make a second one.
      const existing = await existingCustomer(pass, payload, true);
      if (existing) return writeLink(pass.org, pass.acct, "customer", ourId, { entity: "Customer", qbId: text(existing.Id), syncToken: text(existing.SyncToken), hash: hash(payload), state: "matched", error: "", matchedBy: "sync" });
    }
    if (link?.qbId && !pass.settings.send.customers) return link;
    return createNamed(pass, "customer", ourId, payload, link, ourId.slice(-6));
  });
}

async function customerFor(pass: Pass, contactId: string, fallback: Obj, projectId = "") {
  const c = await contact(pass, contactId);
  if (c) return ensureCustomer(pass, personFromContact(c));
  const p = projectId ? await project(pass, projectId) : null;
  if (!contactId && p) {
    const primary = text(p.primary_contact_id) || text(array(p.contact_ids)[0]);
    const pc = await contact(pass, primary);
    if (pc) return ensureCustomer(pass, personFromContact(pc));
  }
  const name = text(fallback.name) || text(p?.customer_name);
  if (!name) throw new Error("This record has no customer to send to QuickBooks.");
  return ensureCustomer(pass, { key: `name_${hash(name.toLowerCase()).slice(0, 16)}`, name, email: text(fallback.email) || text(p?.customer_email), phone: text(fallback.phone) || text(p?.customer_phone), address: text(fallback.address) });
}

async function ensureProject(pass: Pass, projectId: string, customerLink: Obj) {
  return step(pass, "project", projectId, async () => {
    const p = await project(pass, projectId);
    if (!p) throw new Error("The project is no longer available.");
    const title = cleanName(text(p.title) || text(p.address) || `Project ${projectId.slice(-6)}`);
    const payload = { DisplayName: title, Job: true, BillWithParent: true, ParentRef: { value: text(customerLink.qbId) }, ...(text(p.address) ? { ShipAddr: address(p.address) } : {}) };
    return createNamed(pass, "project", projectId, payload, await readLink(pass.org, pass.acct, "project", projectId), projectId.slice(-6));
  });
}

/** The QuickBooks customer a project's money goes to: its sub-customer, or the customer itself. */
async function billTo(pass: Pass, contactId: string, fallback: Obj, projectId: string) {
  const customer = await customerFor(pass, contactId, fallback, projectId);
  if (!customer?.qbId) throw new Waiting("customer");
  if (pass.settings.projects === "sub_customer" && projectId) {
    const job = await ensureProject(pass, projectId, customer);
    if (!job?.qbId) throw new Waiting("project");
    return job;
  }
  return customer;
}

function placement(pass: Pass, branchId: string): Obj {
  const target = text(pass.settings.locations[branchId || "default"]);
  if (!target) return {};
  return pass.settings.branches === "location" ? { DepartmentRef: { value: target } } : pass.settings.branches === "class" ? { ClassRef: { value: target } } : {};
}

// ── Invoices ──────────────────────────────────────────────────────────────────

function invoiceEligible(pass: Pass, invoice: Obj) {
  const status = text(invoice.status);
  return (status === "due" || status === "void") && day(invoice.issue_date || invoice.created_at) >= pass.settings.startDate;
}

async function syncInvoice(pass: Pass, invoice: Obj) {
  const ourId = text(invoice.id), link = await readLink(pass.org, pass.acct, "invoice", ourId);
  if (text(invoice.status) === "void") {
    if (link?.qbId && link.state !== "voided") return step(pass, "invoice", ourId, () => voidRecord(pass, "invoice", ourId, link));
    return link;
  }
  if (!pass.settings.send.invoices && !link?.qbId) return null;
  const customer = object(invoice.customer);
  const target = await billTo(pass, text(customer.contact_id || customer.id), customer, text(invoice.project_id));
  return step(pass, "invoice", ourId, async () => {
    const us = text(pass.account.country || "US").toUpperCase() === "US";
    const taxable = (line: Obj) => invoice.tax_enabled === true && (text(invoice.tax_base) !== "charges" || text(line.type) === "manual");
    const code = (line: Obj) => !us ? {} : { TaxCodeRef: { value: pass.settings.tax === "quickbooks" && taxable(line) ? "TAX" : "NON" } };
    const lines: Obj[] = array(invoice.line_items).map(object).filter(l => Number(l.amount_cents)).map(l => ({
      DetailType: "SalesItemLineDetail", Amount: dollars(l.amount_cents), Description: text(l.description).slice(0, 4000),
      SalesItemLineDetail: { ItemRef: { value: pass.settings.items.sales }, Qty: 1, UnitPrice: dollars(l.amount_cents), ...code(l) },
    }));
    if (pass.settings.tax === "line" && Number(invoice.tax_cents) > 0)
      lines.push({ DetailType: "SalesItemLineDetail", Amount: dollars(invoice.tax_cents), Description: `Sales tax${Number(invoice.tax_percent) ? ` (${Number(invoice.tax_percent)}%)` : ""}`,
        SalesItemLineDetail: { ItemRef: { value: pass.settings.items.tax }, Qty: 1, UnitPrice: dollars(invoice.tax_cents), ...(us ? { TaxCodeRef: { value: "NON" } } : {}) } });
    if (!lines.length) throw new Error("The invoice has no lines with an amount.");
    const payload: Obj = {
      CustomerRef: { value: text(target.qbId) }, DocNumber: text(invoice.invoice_number).slice(0, 21), TxnDate: day(invoice.issue_date || invoice.created_at),
      ...(day(invoice.due_date) ? { DueDate: day(invoice.due_date) } : {}), Line: lines,
      ...(text(customer.email) ? { BillEmail: { Address: text(customer.email).slice(0, 100) } } : {}),
      ...(text(invoice.notes) ? { CustomerMemo: { value: text(invoice.notes).slice(0, 1000) } } : {}),
      PrivateNote: `FirstMate invoice ${text(invoice.invoice_number)}`.slice(0, 4000),
      ...placement(pass, text(invoice.branch_id)),
    };
    const saved = await put(pass, "invoice", ourId, payload, link);
    // With our tax as a line, QuickBooks' total must be ours; say so on the record when it is not.
    const mismatch = pass.settings.tax === "line" && saved.qbTotal != null && cents(saved.qbTotal) !== Math.round(Number(invoice.total_cents || 0));
    return mismatch ? writeLink(pass.org, pass.acct, "invoice", ourId, { warning: `QuickBooks totals this invoice ${Number(saved.qbTotal).toFixed(2)}; FirstMate totals ${dollars(invoice.total_cents).toFixed(2)}.` }) : saved.warning ? writeLink(pass.org, pass.acct, "invoice", ourId, { warning: "" }) : saved;
  });
}

// ── Payments and refunds ──────────────────────────────────────────────────────

const PAYMENT_DONE = new Set(["settled", "partially_refunded", "refunded"]);
const PAYMENT_UNDONE = new Set(["failed", "returned", "voided"]);

function paymentMethod(pass: Pass, method: Obj) {
  const type = text(method.type).toLowerCase(), methods = array(object(pass.account.reference).paymentMethods).map(object);
  const wanted = /card/.test(type) ? /credit|card|visa/i : /ach|bank/.test(type) ? /ach|bank|e-?check|transfer/i : type === "check" ? /check|cheque/i : type === "cash" ? /cash/i : null;
  const found = wanted ? methods.find(m => wanted.test(text(m.name))) : null;
  return found ? { PaymentMethodRef: { value: text(found.id) } } : {};
}
function referenceNumber(payment: Obj) {
  const method = object(payment.method), label = text(method.label);
  const check = label.match(/#\s*([A-Za-z0-9-]{1,21})/);
  return text(check?.[1] || method.last4 || "").slice(0, 21);
}

async function syncPayment(pass: Pass, payment: Obj) {
  const ourId = text(payment.id), link = await readLink(pass.org, pass.acct, "payment", ourId), status = text(payment.status);
  if (PAYMENT_UNDONE.has(status)) {
    if (link?.qbId && link.state !== "voided") return step(pass, "payment", ourId, () => voidRecord(pass, "payment", ourId, link));
    return link;
  }
  if (!pass.settings.send.payments && !link?.qbId) return null;
  // Applied to the invoices its allocations belong to; each must be in QuickBooks first, or the payment waits.
  const applied = new Map<string, number>();
  for (const allocation of pass.allocations.get(ourId) || []) {
    const invoice = pass.obligationInvoice.get(text(allocation.obligation_id));
    if (!invoice || text(invoice.status) === "void") continue;
    applied.set(text(invoice.id), (applied.get(text(invoice.id)) || 0) + Math.round(Number(allocation.amount_cents || 0)));
  }
  const lines: Obj[] = [];
  let customerSource: Obj | null = null;
  for (const [invoiceId, amount] of applied) {
    const invoice = pass.invoices.find(i => text(i.id) === invoiceId)!;
    if (!invoiceEligible(pass, invoice)) continue;
    const invoiceLink = await syncInvoice(pass, invoice);
    if (!invoiceLink?.qbId || invoiceLink.state === "failed") throw new Waiting("invoice");
    if (amount > 0) lines.push({ Amount: dollars(amount), LinkedTxn: [{ TxnId: text(invoiceLink.qbId), TxnType: "Invoice" }] });
    customerSource ||= invoice;
  }
  const projectId = text(payment.project_id || customerSource?.project_id);
  const target = customerSource
    ? await billTo(pass, text(object(customerSource.customer).contact_id), object(customerSource.customer), text(customerSource.project_id))
    : await billTo(pass, text(object(payment.contact_ref).id || payment.customer_id), object(payment.contact_ref), projectId);
  return step(pass, "payment", ourId, async () => {
    // A payment applied to nothing (a deposit before any invoice) stays on the customer as a credit to apply later.
    const payload: Obj = {
      CustomerRef: { value: text(target.qbId) }, TotalAmt: dollars(payment.amount_cents), TxnDate: day(payment.received_at || payment.created_at),
      DepositToAccountRef: { value: pass.settings.accounts.deposit }, Line: lines, ...paymentMethod(pass, object(payment.method)),
      ...(referenceNumber(payment) ? { PaymentRefNum: referenceNumber(payment) } : {}),
      PrivateNote: `FirstMate payment ${ourId}`.slice(0, 4000),
    };
    return put(pass, "payment", ourId, payload, link);
  });
}

async function syncRefund(pass: Pass, refund: Obj) {
  const ourId = text(refund.id), link = await readLink(pass.org, pass.acct, "refund", ourId);
  if (PAYMENT_UNDONE.has(text(refund.status))) {
    if (link?.qbId && link.state !== "voided") return step(pass, "refund", ourId, () => voidRecord(pass, "refund", ourId, link));
    return link;
  }
  if (!pass.settings.send.refunds && !link?.qbId) return null;
  const original = pass.transactions.find(t => text(t.id) === text(object(refund.metadata).related_payment_id));
  const source = original || refund;
  const target = await billTo(pass, text(object(source.contact_ref).id || source.customer_id), object(source.contact_ref), text(source.project_id || refund.project_id));
  return step(pass, "refund", ourId, async () => {
    const payload: Obj = {
      CustomerRef: { value: text(target.qbId) }, TxnDate: day(refund.received_at || refund.created_at), DepositToAccountRef: { value: pass.settings.accounts.refunds },
      Line: [{ DetailType: "SalesItemLineDetail", Amount: dollars(refund.amount_cents), Description: text(refund.notes || "Refund").slice(0, 4000), SalesItemLineDetail: { ItemRef: { value: pass.settings.items.sales }, Qty: 1, UnitPrice: dollars(refund.amount_cents) } }],
      ...paymentMethod(pass, object(refund.method)), PrivateNote: `FirstMate refund ${ourId}`.slice(0, 4000),
    };
    return put(pass, "refund", ourId, payload, link);
  });
}

// ── Deposits (processor payouts) ──────────────────────────────────────────────

async function syncDeposit(pass: Pass, payout: Obj) {
  const ourId = text(payout.id), link = await readLink(pass.org, pass.acct, "deposit", ourId);
  if (!pass.settings.send.deposits && !link?.qbId) return null;
  const members = array(payout.transaction_ids).map(text).map(id => pass.transactions.find(t => text(t.id) === id)).filter(Boolean) as Obj[];
  const lines: Obj[] = [];
  let total = 0;
  for (const payment of members.filter(t => text(t.kind) === "customer_payment" && text(t.direction) === "inbound")) {
    const paymentLink = await syncPayment(pass, payment);
    if (!paymentLink?.qbId || paymentLink.state === "failed") throw new Waiting("payment");
    lines.push({ Amount: dollars(payment.amount_cents), LinkedTxn: [{ TxnId: text(paymentLink.qbId), TxnType: "Payment", TxnLineId: "0" }] });
    total += Math.round(Number(payment.amount_cents || 0));
  }
  if (!lines.length) return null;
  return step(pass, "deposit", ourId, async () => {
    const fees = Math.round(Number(payout.fee_cents || 0)) || members.reduce((sum, t) => sum + Math.round(Number(t.fee_cents || 0)), 0);
    const other = Math.round(Number(payout.amount_cents || 0)) - (total - fees);
    const accountLine = (amount: number, description: string) => ({ Amount: dollars(amount), DetailType: "DepositLineDetail", Description: description, DepositLineDetail: { AccountRef: { value: pass.settings.accounts.fees } } });
    if (fees) lines.push(accountLine(-fees, "Processing fees"));
    // Whatever else the processor took or added (refunds, disputes) so the deposit equals what reached the bank.
    if (other && Math.round(Number(payout.amount_cents || 0))) lines.push(accountLine(other, "Other processor adjustments (refunds, disputes)"));
    const payload: Obj = { DepositToAccountRef: { value: pass.settings.accounts.bank }, TxnDate: day(payout.arrived_at || payout.expected_arrival_at || payout.created_at), Line: lines, PrivateNote: `Payout ${text(payout.provider_payout_id || ourId)}`.slice(0, 4000) };
    return put(pass, "deposit", ourId, payload, link);
  });
}

// ── In: what changed in QuickBooks ────────────────────────────────────────────

async function pullChanges(pass: Pass) {
  const since = new Date(Math.max(Date.parse(text(pass.account.changesSince)) || 0, Date.now() - CDC_MAX_DAYS * 86_400_000)).toISOString();
  const started = now();
  const changed = await pass.client.changes(["Invoice", "Payment"], since);
  for (const invoice of changed.Invoice || []) {
    const ref = await readRef(pass.org, pass.acct, "Invoice", text(invoice.Id));
    if (!ref) continue;
    const deleted = text(invoice.status) === "Deleted";
    await writeLink(pass.org, pass.acct, "invoice", text(ref.ourId), deleted ? { qbDeleted: true } : { qbBalance: invoice.Balance ?? null, qbTotal: invoice.TotalAmt ?? null, syncToken: text(invoice.SyncToken) });
  }
  if (pass.settings.paymentsFromQuickBooks === "record") {
    for (const payment of changed.Payment || []) {
      if (text(payment.status) === "Deleted" || Number(payment.TotalAmt) <= 0) continue;
      if (await readRef(pass.org, pass.acct, "Payment", text(payment.Id))) continue; // ours, or already recorded here
      await recordQuickBooksPayment(pass, payment);
    }
  }
  return started;
}

/** A payment entered in QuickBooks against invoices we sent, recorded here as a payment taken outside FirstMate. */
async function recordQuickBooksPayment(pass: Pass, payment: QboEntity) {
  const applications: Array<{ invoice: Obj; amount: number }> = [];
  for (const line of array(payment.Line).map(object))
    for (const linked of array(line.LinkedTxn).map(object)) {
      if (text(linked.TxnType) !== "Invoice") continue;
      const ref = await readRef(pass.org, pass.acct, "Invoice", text(linked.TxnId));
      const invoice = ref && pass.invoices.find(i => text(i.id) === text(ref.ourId));
      if (invoice) applications.push({ invoice, amount: cents(line.Amount) });
    }
  if (!applications.length) return;
  const ctx = await pass.ctx();
  const { createPayment } = await import("../../payments/storage.js");
  const methodName = text(object(payment.PaymentMethodRef).name);
  const type = /cash/i.test(methodName) ? "cash" : /check|cheque/i.test(methodName) ? "check" : "other";
  const recorded: string[] = [];
  for (const { invoice, amount } of applications) {
    if (amount <= 0) continue;
    const result = await createPayment(pass.org, {
      project_id: text(invoice.project_id), amount_cents: amount, currency: "USD", received_at: `${day(payment.TxnDate) || day(now())}T12:00:00.000Z`,
      method: { type, label: `Recorded in QuickBooks${methodName ? ` (${methodName})` : ""}${text(payment.PaymentRefNum) ? ` #${text(payment.PaymentRefNum)}` : ""}` },
      contact_ref: { id: text(object(invoice.customer).contact_id), name: text(object(invoice.customer).name) },
      allocation_obligation_ids: array(invoice.obligation_ids).map(text), branch_id: text(invoice.branch_id) || "default",
      notes: "Entered in QuickBooks.", metadata: { source: "quickbooks", quickbooks_payment_id: text(payment.Id), invoice_id: text(invoice.id) },
    }, ctx);
    recorded.push(text(result.payment.id));
  }
  await writeLink(pass.org, pass.acct, "payment_in", text(payment.Id), { entity: "Payment", qbId: text(payment.Id), syncToken: text(payment.SyncToken), state: "synced", payments: recorded, error: "" });
}

// ── The pass ──────────────────────────────────────────────────────────────────

async function runPass(org: string, account: Obj) {
  const acct = text(account.id);
  let current = account;
  if (!object(current.reference).at || Date.now() - Date.parse(text(object(current.reference).at)) > REFERENCE_HOURS * 3600_000)
    current = await refreshReference(org, current).catch(() => current);
  const problems = setupProblems(current);
  if (problems.length) return saveAccount(org, current, { lastError: problems[0], status: "setup", enabled: false, lastSyncAt: now() });
  const pass = await loadPass(org, current, await clientFor(org, current));
  const changesSince = await pullChanges(pass);
  let exhausted = false, waiting = 0;
  const attempt = async (run: () => Promise<unknown>) => {
    try { await run(); } catch (error) {
      if (error instanceof OutOfBudget) { exhausted = true; return; }
      if (error instanceof Waiting) { waiting++; return; }
      throw error;
    }
  };
  const transactions = pass.transactions.filter(t => day(t.received_at || t.created_at) >= pass.settings.startDate);
  const work: Array<() => Promise<unknown>> = [
    ...pass.invoices.filter(i => invoiceEligible(pass, i)).sort((a, b) => text(a.issue_date).localeCompare(text(b.issue_date))).map(i => () => syncInvoice(pass, i)),
    ...transactions.filter(t => text(t.kind) === "customer_payment" && text(t.direction) === "inbound" && text(object(t.metadata).source) !== "quickbooks" && (PAYMENT_DONE.has(text(t.status)) || PAYMENT_UNDONE.has(text(t.status)))).map(t => () => syncPayment(pass, t)),
    ...transactions.filter(t => text(t.kind) === "customer_refund").map(t => () => syncRefund(pass, t)),
    ...pass.payouts.filter(p => ["paid", "completed", "arrived"].includes(text(p.status).toLowerCase()) && day(p.arrived_at || p.created_at) >= pass.settings.startDate).map(p => () => syncDeposit(pass, p)),
  ];
  for (const run of work) { if (exhausted) break; await attempt(run); }
  const counts = await countLinks(org, acct);
  return saveAccount(org, await requireAccount(org), {
    status: "active", lastError: "", failures: 0, lastSyncAt: now(), changesSince, counts, waiting,
    nextSyncAt: new Date(Date.now() + (exhausted ? 15_000 : SYNC_MINUTES * 60_000)).toISOString(),
  });
}

async function countLinks(org: string, acct: string) {
  const counts: Record<string, Record<string, number>> = {};
  for (const link of await listLinks(org, acct)) {
    const kind = text(link.kind), state = text(link.state) || "synced";
    (counts[kind] ||= {})[state] = (counts[kind]![state] || 0) + 1;
  }
  return counts;
}

function safeMessage(error: unknown) {
  if (error instanceof QuickBooksError) {
    if (error.reconnect) return "QuickBooks sign-in expired. Reconnect QuickBooks in Settings.";
    return `QuickBooks: ${error.message}`.slice(0, 400);
  }
  return error instanceof Error ? error.message.slice(0, 300) : "The sync failed.";
}

export async function syncAccount(org: string, key: string) {
  return runPlatformTask(`quickbooks:${org}:${key}`, 0, async () => {
    const account = await read(org, QUICKBOOKS_KIND, key);
    if (!account || account.status === "disconnected" || !account.enabled) return null;
    try {
      return await runPass(org, account);
    } catch (error) {
      const latest = (await read(org, QUICKBOOKS_KIND, key)) || account, failures = Number(latest.failures || 0) + 1;
      const reconnect = error instanceof QuickBooksError && error.reconnect;
      return saveAccount(org, latest, { status: "error", lastError: safeMessage(error), failures, lastSyncAt: now(),
        nextSyncAt: new Date(Date.now() + (reconnect ? 6 * 3600_000 : Math.min(6 * 3600_000, 60_000 * 2 ** Math.min(failures, 9)))).toISOString() });
    }
  });
}

/** The platform worker's tick: accounts that are due, a few at a time. */
export async function quickbooksTick() {
  const rows = await db().prepare("SELECT organization_id,id,value_json FROM integration_objects WHERE kind=?").all(QUICKBOOKS_KIND);
  const due = rows.map(r => ({ org: text(r.organization_id), key: text(r.id), value: object(JSON.parse(String(r.value_json))) }))
    .filter(r => r.value.enabled === true && r.value.status !== "disconnected" && Date.parse(text(r.value.nextSyncAt) || "1970-01-01") <= Date.now())
    .sort((a, b) => text(a.value.nextSyncAt).localeCompare(text(b.value.nextSyncAt)));
  let ran = 0;
  for (const row of due) {
    if (ran >= 5) break;
    if (!(await isCapabilityEnabled(row.org, CAPABILITY).catch(() => false))) continue;
    await syncAccount(row.org, row.key).catch(() => undefined);
    ran++;
  }
  return { ran };
}

export async function syncNow(ctx: PlatformAuthContext) {
  const account = await requireAccount(ctx.orgId);
  if (!account.enabled) throw conflict("quickbooks_paused", "Turn on sending to QuickBooks first.");
  await syncAccount(ctx.orgId, text(account.id));
  return publicAccount(await requireAccount(ctx.orgId));
}

/** Records that did not go, and the ones waiting, with QuickBooks' own reason. */
export async function listRecords(ctx: PlatformAuthContext, filter: Obj = {}) {
  const account = await requireAccount(ctx.orgId), acct = text(account.id);
  const kind = text(filter.kind), state = text(filter.state), id = text(filter.id);
  const links = (await listLinks(ctx.orgId, acct)).filter(l => (!kind || l.kind === kind) && (!state || l.state === state) && (!id || l.ourId === id));
  return links.slice(0, 500).map(l => ({ kind: l.kind, id: l.ourId, state: l.state, qbId: l.qbId || "", error: l.error || "", warning: l.warning || "", retryAt: l.retryAt || "", at: l.at || "", qbBalance: l.qbBalance ?? null, qbTotal: l.qbTotal ?? null, matchedBy: l.matchedBy || "" }));
}

/** Tries a failed record again on the next pass, now. */
export async function retryRecord(ctx: PlatformAuthContext, kind: string, ourId: string) {
  const account = await requireAccount(ctx.orgId), acct = text(account.id);
  if (!Object.hasOwn(ENTITY, kind)) throw conflict("quickbooks_kind", "Unknown kind of record.");
  const link = await readLink(ctx.orgId, acct, kind as Kind, ourId);
  if (!link) throw conflict("quickbooks_record", "That record has not been sent to QuickBooks.");
  await writeLink(ctx.orgId, acct, kind as Kind, ourId, { retryAt: "", manual: true, hash: link.state === "failed" ? "" : link.hash });
  await saveAccount(ctx.orgId, account, { nextSyncAt: now() });
  return { queued: true };
}
