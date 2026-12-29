import { createHash } from "node:crypto";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { backgroundAuthContext } from "../../platform/auth.js";
import { isCapabilityEnabled } from "../../platform/capabilities.js";
import { listDocuments, readDocument } from "../../platform/storage.js";
import { runPlatformTask } from "../../platform/worker_tasks.js";
import { conflict } from "../../platform/errors.js";
import { deriveInvoiceStatus, invoiceDueCents } from "../../payments/storage.js";
import { db, list, read, save, now } from "../storage.js";
import type { Obj } from "../contracts.js";
import { QuickBooksError, requestIdFor, type QboClient, type QboEntity } from "./client.js";
import { CAPABILITY, QUICKBOOKS_KIND, clientFor, effectiveSettings, publicAccount, requireAccount, saveAccount, type QuickBooksSettings } from "./connection.js";
import { day, inOrganizationDays } from "./days.js";
import { refreshReference, setupProblems, waitingChoices } from "./setup.js";

// Keeping one organization's records and its QuickBooks company in step (docs/architecture/quickbooks.md).
//
// Out (ours → QuickBooks): customers (contacts), projects (as sub-customers), invoices, payments applied to them,
// credits and write-offs as credit memos, refunds, and processor payouts as bank deposits with the fees split out; and the cost side: estimates (proposals and
// other estimate documents), purchase orders (material orders, suppliers as vendors), supplier bills and the payments made
// on them, and receipts and project expenses as expenses, each cost line on the project's sub-customer so QuickBooks can
// cost the job. In (QuickBooks → ours): balances, payments entered in QuickBooks against an invoice or a bill we sent,
// what is later changed or removed of those, and a word on any record of ours voided or deleted there.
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

export type Kind = "customer" | "project" | "invoice" | "payment" | "refund" | "deposit" | "credit" | "credit_use" | "payment_in" | "vendor" | "estimate" | "purchase_order" | "bill" | "receipt" | "bill_payment" | "bill_payment_in" | "expense";
export const ENTITY: Record<Kind, string> = { customer: "Customer", project: "Customer", invoice: "Invoice", payment: "Payment", refund: "RefundReceipt", deposit: "Deposit", credit: "CreditMemo", credit_use: "Payment", payment_in: "Payment",
  vendor: "Vendor", estimate: "Estimate", purchase_order: "PurchaseOrder", bill: "Bill", receipt: "Purchase", bill_payment: "BillPayment", bill_payment_in: "BillPayment", expense: "Purchase" };

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const dollars = (cents: unknown) => Math.round(Number(cents || 0)) / 100;
const cents = (amount: unknown) => Math.round(Number(amount || 0) * 100);
const digits = (value: unknown) => text(value).replace(/\D/g, "").slice(-10);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
export function view(doc: unknown): Obj {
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
  // A link that moved to another record (adoptOrderLink) says nothing any more.
  return (await list(org, LINK)).filter(l => text(l.id).startsWith(`${acct}:`) && l.state !== "moved");
}

// ── One pass ──────────────────────────────────────────────────────────────────

class Budget { left = WRITE_BUDGET; spend() { if (this.left <= 0) throw new OutOfBudget(); this.left--; } }
class OutOfBudget extends Error {}
class Waiting extends Error { constructor(public reason: string) { super(reason); } }

export type Pass = {
  org: string; acct: string; account: Obj; settings: QuickBooksSettings; client: QboClient; budget: Budget;
  ctx: () => Promise<PlatformAuthContext>;
  invoices: Obj[]; obligationInvoice: Map<string, Obj>; allocations: Map<string, Obj[]>; transactions: Obj[]; payouts: Obj[]; credits: Obj[];
  projects: Map<string, Obj | null>; contacts: Map<string, Obj | null>; qbCustomers: QboEntity[] | null;
  done: Set<string>;
  /** The cost side's records, read once a pass needs them (loadCosts). */
  costs: Costs | null; qbVendors: QboEntity[] | null;
};

export async function loadPass(org: string, account: Obj, client: QboClient, options: { records?: boolean } = {}): Promise<Pass> {
  // `records: false`: a customer alone needs none of the money records.
  const [invoiceDocs, allocationDocs, transactionDocs, payoutDocs, obligationDocs, creditDocs] = await Promise.all(["payment_invoices", "payment_allocations", "payment_transactions", "payment_payouts", "payment_obligations", "payment_credits"].map(c => options.records === false ? [] : listDocuments(org, c).catch(() => [])));
  // The status people see in Finance (an invoice for an amount that is due is due), not the stored word.
  const obligations = new Map(obligationDocs!.map(view).map(o => [text(o.id), o]));
  const invoices = invoiceDocs!.map(view).map((i): Obj => ({ ...i, status: deriveInvoiceStatus(i, array(i.obligation_ids).map(id => obligations.get(text(id))).filter((o): o is Obj => !!o)) }));
  const obligationInvoice = new Map<string, Obj>();
  for (const invoice of invoices) for (const id of array(invoice.obligation_ids)) obligationInvoice.set(text(id), invoice);
  const allocations = new Map<string, Obj[]>();
  // What was paid on an amount before it was invoiced is not in the invoice's total, so it is not applied to it there.
  const early = new Map(invoices.filter(i => text(i.status) !== "void").flatMap(i => array(i.line_items).map(object)).filter(l => Number(l.paid_before_cents) > 0).map(l => [text(l.obligation_id), Math.round(Number(l.paid_before_cents))]));
  for (const a of allocationDocs!.map(view).sort((x, y) => text(x.created_at).localeCompare(text(y.created_at)))) {
    if (["void", "reversed"].includes(text(a.status).toLowerCase())) continue;
    const before = Math.min(early.get(text(a.obligation_id)) || 0, Math.max(0, Math.round(Number(a.amount_cents || 0))));
    if (before) { early.set(text(a.obligation_id), early.get(text(a.obligation_id))! - before); a.amount_cents = Number(a.amount_cents) - before; }
    allocations.set(text(a.payment_id), [...(allocations.get(text(a.payment_id)) || []), a]);
  }
  let author: PlatformAuthContext | null = null;
  return {
    org, acct: text(account.id), account, settings: effectiveSettings(account), client, budget: new Budget(),
    ctx: async () => author ||= await backgroundAuthContext(org, text(account.connectedBy)),
    invoices, obligationInvoice, allocations, transactions: transactionDocs!.map(view), payouts: payoutDocs!.map(view), credits: creditDocs!.map(view),
    projects: new Map(), contacts: new Map(), qbCustomers: null, done: new Set(), costs: null, qbVendors: null,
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

const KEEP_LINES = new Set<Kind>(["purchase_order", "bill"]);
/** Writes one record: create, or a sparse update of what changed; a stale SyncToken is read again once. */
async function put(pass: Pass, kind: Kind, ourId: string, payload: Obj, given: Obj | null): Promise<Obj> {
  const entity = ENTITY[kind], digest = hash(payload);
  // A record we deleted there and that is back here (an expense restored) is created again, as a new write.
  // One deleted in QuickBooks by a person stays deleted until someone here asks for it again (retryRecord).
  if (given?.qbDeleted && !given.manual) return given;
  const again = given?.state === "deleted" || given?.qbDeleted ? text(given.at) : "";
  const link = again ? { ...given, qbId: "" } : given;
  if (link?.qbId && link.hash === digest && ["synced", "matched"].includes(text(link.state))) return link;
  pass.budget.spend();
  let saved: QboEntity;
  if (link?.qbId) {
    let token = text(link.syncToken);
    // A line sent without its id is a new line to QuickBooks, which drops what was linked to the old one: an order
    // changed after it was billed would lose its bill. Whether an order is open is QuickBooks' to say after that.
    const ids = array(link.qbLineIds), rows = array(payload.Line).map(object);
    if (KEEP_LINES.has(kind) && ids.length) payload = { ...payload, Line: rows.map((l, i) => ids[i] ? { ...l, Id: text(ids[i]) } : l) };
    if (kind === "purchase_order") { const { POStatus: _status, ...rest } = payload; payload = rest; }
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
    saved = await pass.client.create(entity, payload, requestIdFor(pass.acct, kind, ourId, digest, ...(again ? [again] : [])));
  }
  // The line ids QuickBooks gave, so a bill can name the purchase order line it bills.
  const savedLines = array(saved.Line).map(object).filter(l => text(l.Id)), lineIds = savedLines.map(l => text(l.Id));
  return writeLink(pass.org, pass.acct, kind, ourId, { entity, label: text(saved.DisplayName || saved.DocNumber), qbId: text(saved.Id), syncToken: text(saved.SyncToken), hash: digest, state: "synced", error: "", tries: 0, retryAt: "", warning: "", qbDeleted: false, manual: false, qbTotal: saved.TotalAmt ?? link?.qbTotal ?? null, qbBalance: saved.Balance ?? link?.qbBalance ?? null,
    ...(lineIds.length ? { qbLineIds: lineIds, qbLineCents: savedLines.map(l => cents(l.Amount)) } : {}) });
}

/** Deletes a transaction QuickBooks cannot void (estimates, purchase orders, bills, expenses). */
async function removeRecord(pass: Pass, kind: Kind, ourId: string, link: Obj) {
  if (link.state === "deleted") return link;
  pass.budget.spend();
  const current = await pass.client.read(ENTITY[kind], text(link.qbId));
  if (current) await pass.client.delete(ENTITY[kind], text(link.qbId), text(current.SyncToken), requestIdFor(pass.acct, kind, ourId, "delete"));
  return writeLink(pass.org, pass.acct, kind, ourId, { state: "deleted", error: "", qbTotal: 0, qbBalance: 0 });
}
/** Takes a record we sent out of QuickBooks, when there is one there. */
async function removeIfSent(pass: Pass, kind: Kind, ourId: string) {
  const link = await readLink(pass.org, pass.acct, kind, ourId);
  if (link?.qbId && link.state !== "deleted") return step(pass, kind, ourId, () => removeRecord(pass, kind, ourId, link));
  return link;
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
/** An address QuickBooks takes, or "". */
const mailable = (value: unknown) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(text(value)) ? text(value).slice(0, 100) : "";
/** Where a document's copy would be mailed: the address it was issued with, or the contact's now when QuickBooks can't take that one. A bad address never holds a document up. */
async function billEmail(pass: Pass, customer: Obj): Promise<Obj> {
  const Address = mailable(customer.email) || mailable((await contact(pass, text(customer.contact_id || customer.id)))?.email);
  return Address ? { BillEmail: { Address } } : {};
}
/** "Bill to" on QuickBooks' own copy: the person and their address. Left out, a job's invoice prints only the job's name. */
function billToAddress(customer: Obj): Obj {
  const name = text(customer.name), where: Obj = address(customer.address) || {}, { Line1, ...rest } = where;
  return name ? { BillAddr: { Line1: name.slice(0, 500), ...(Line1 ? { Line2: Line1 } : {}), ...rest } } : where.Line1 ? { BillAddr: where } : {};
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
async function existingCustomer(pass: Pass, payload: Obj, byName: boolean, refused: string[] = []) {
  const email = text(object(payload.PrimaryEmailAddr).Address).toLowerCase(), name = text(payload.DisplayName).toLowerCase();
  const phone = digits(object(payload.PrimaryPhone).FreeFormNumber);
  // The same name is the same customer only when nothing they hold disagrees: no other email, no other phone.
  const agrees = (c: QboEntity) => {
    const theirEmail = text(object(c.PrimaryEmailAddr).Address).toLowerCase(), theirPhone = digits(object(c.PrimaryPhone).FreeFormNumber);
    return (!theirEmail || !email || theirEmail === email) && (!theirPhone || !phone || theirPhone === phone);
  };
  const candidates = (await qbCustomers(pass)).filter(c => c.Job !== true && c.Active !== false && (
    (email && text(object(c.PrimaryEmailAddr).Address).toLowerCase() === email) || (byName && text(c.DisplayName).toLowerCase() === name && agrees(c))));
  for (const candidate of candidates) if (!refused.includes(text(candidate.Id)) && !(await readRef(pass.org, pass.acct, "Customer", text(candidate.Id)))) return candidate;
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
      // Adopt the customer the books already have rather than make a second one, except one a person said it is not.
      const existing = await existingCustomer(pass, payload, true, array(link?.notQbIds).map(text));
      if (existing) return writeLink(pass.org, pass.acct, "customer", ourId, { entity: "Customer", label: text(existing.DisplayName), qbId: text(existing.Id), syncToken: text(existing.SyncToken), hash: hash(payload), state: "matched", error: "", matchedBy: "sync" });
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

export function invoiceEligible(pass: Pass, invoice: Obj) {
  const status = text(invoice.status);
  return !!status && status !== "draft" && day(invoice.issue_date || invoice.created_at) >= pass.settings.startDate;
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
    // Held back until the job is accepted, and billed by the invoice that releases it: QuickBooks' balance is what is due now.
    if (Number(invoice.retained_cents) > 0)
      lines.push({ DetailType: "SalesItemLineDetail", Amount: -dollars(invoice.retained_cents), Description: `Retainage held${Number(invoice.retainage_percent) ? ` (${Number(invoice.retainage_percent)}%)` : ""}, due when released`,
        SalesItemLineDetail: { ItemRef: { value: pass.settings.items.retainage || pass.settings.items.sales }, Qty: 1, UnitPrice: -dollars(invoice.retained_cents), ...(us ? { TaxCodeRef: { value: "NON" } } : {}) } });
    const payload: Obj = {
      CustomerRef: { value: text(target.qbId) }, DocNumber: text(invoice.invoice_number).slice(0, 21), TxnDate: day(invoice.issue_date || invoice.created_at),
      ...(day(invoice.due_date) ? { DueDate: day(invoice.due_date) } : {}), Line: lines,
      ...billToAddress(customer),
      ...await billEmail(pass, customer),
      ...(text(invoice.notes) ? { CustomerMemo: { value: text(invoice.notes).slice(0, 1000) } } : {}),
      PrivateNote: `FirstMate invoice ${text(invoice.invoice_number)}`.slice(0, 4000),
      ...placement(pass, text(invoice.branch_id)),
    };
    const saved = await put(pass, "invoice", ourId, payload, link);
    // With our tax as a line, QuickBooks' total must be ours; say so on the record when it is not.
    const mismatch = pass.settings.tax === "line" && saved.qbTotal != null && cents(saved.qbTotal) !== invoiceDueCents(invoice);
    const warning = saved.qbDeleted ? text(saved.warning) : mismatch && !Number(saved.qbTotal) ? "Voided in QuickBooks. Void it here too." : mismatch ? `QuickBooks totals this invoice ${Number(saved.qbTotal).toFixed(2)}; FirstMate totals ${dollars(invoiceDueCents(invoice)).toFixed(2)}.` : "";
    return warning === text(saved.warning) ? saved : writeLink(pass.org, pass.acct, "invoice", ourId, { warning });
  });
}

// ── Payments and refunds ──────────────────────────────────────────────────────

export const PAYMENT_DONE = new Set(["settled", "partially_refunded", "refunded"]);
export const PAYMENT_UNDONE = new Set(["failed", "returned", "voided"]);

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

const payerName = (payment: Obj, invoice: Obj | null) => object(invoice?.customer).name || object(payment.contact_ref).name;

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
      // QuickBooks copies this onto the payment's line in the bank deposit, so it says whose payment it is.
      PrivateNote: `${[text(payerName(payment, customerSource)), text(object(payment.method).label)].filter(Boolean).join(", ") || "Payment"} (FirstMate ${ourId})`.slice(0, 4000),
    };
    return put(pass, "payment", ourId, payload, link);
  });
}

/** What a credit took off each invoice, in cents. */
export function creditUses(credit: Obj) {
  const uses = new Map<string, number>();
  if (text(credit.status) !== "void") for (const a of array(credit.applications).map(object)) uses.set(text(a.invoice_id), (uses.get(text(a.invoice_id)) || 0) + Math.round(Number(a.amount_cents || 0)));
  return uses;
}

/**
 * A credit or write-off: a credit memo, applied to its invoice by a payment of nothing that joins the two, which is how
 * QuickBooks applies one. Its part of the invoice's sales tax goes back to the tax item. A void one is taken out again.
 */
async function syncCredit(pass: Pass, credit: Obj) {
  const ourId = text(credit.id), link = await readLink(pass.org, pass.acct, "credit", ourId), used = await readLink(pass.org, pass.acct, "credit_use", ourId);
  const inUse = !!used?.qbId && used.state !== "deleted";
  if (text(credit.status) === "void") {
    if (!link?.qbId || link.state === "deleted") return link;
    return step(pass, "credit", ourId, async () => {
      if (inUse) await removeRecord(pass, "credit_use", ourId, used);
      return removeRecord(pass, "credit", ourId, link);
    });
  }
  // It settles a refund: QuickBooks already has that as less income, and its invoice is still paid there.
  if (text(credit.refund_id)) return null;
  if (!pass.settings.send.invoices && !link?.qbId) return null;
  const applied: Array<{ qbId: string; cents: number; invoice: Obj }> = [], uses = creditUses(credit);
  for (const [invoiceId, amount] of uses) {
    const invoice = pass.invoices.find(i => text(i.id) === invoiceId);
    if (!invoice || amount <= 0 || !invoiceEligible(pass, invoice)) continue;
    const invoiceLink = await syncInvoice(pass, invoice);
    if (!invoiceLink?.qbId || invoiceLink.state === "failed") throw new Waiting("invoice");
    applied.push({ qbId: text(invoiceLink.qbId), cents: amount, invoice });
  }
  // Every invoice it was used on is older than the records that are sent: there is nothing there to take it off.
  if (uses.size && !applied.length && !link?.qbId) return null;
  const customer = object(applied[0]?.invoice.customer || credit.contact_ref);
  const target = await first(pass, "credit", ourId, () => billTo(pass, text(customer.contact_id || customer.id), customer, text(credit.project_id)));
  return step(pass, "credit", ourId, async () => {
    const us = text(pass.account.country || "US").toUpperCase() === "US", total = Math.round(Number(credit.amount_cents || 0)), writeoff = text(credit.kind) === "writeoff";
    const tax = pass.settings.tax === "line" ? applied.reduce((sum, a) => sum + (invoiceDueCents(a.invoice) > 0 ? Math.round(a.cents * Math.round(Number(a.invoice.tax_cents || 0)) / invoiceDueCents(a.invoice)) : 0), 0) : 0;
    const label = `${writeoff ? "Write-off" : "Credit"}${text(credit.reason) ? `: ${text(credit.reason)}` : ""}`.slice(0, 4000);
    const line = (amount: number, item: unknown, Description: string): Obj => ({ DetailType: "SalesItemLineDetail", Amount: dollars(amount), Description, SalesItemLineDetail: { ItemRef: { value: text(item) }, Qty: 1, UnitPrice: dollars(amount), ...(us ? { TaxCodeRef: { value: "NON" } } : {}) } });
    const TxnDate = day(credit.created_at);
    const memo = await put(pass, "credit", ourId, {
      CustomerRef: { value: text(target.qbId) }, TxnDate,
      Line: [...(total > tax ? [line(total - tax, writeoff && pass.settings.items.writeOffs ? pass.settings.items.writeOffs : pass.settings.items.sales, label)] : []), ...(tax > 0 ? [line(tax, pass.settings.items.tax, "Sales tax credited")] : [])],
      PrivateNote: `FirstMate ${writeoff ? "write-off" : "credit"} ${ourId}`.slice(0, 4000), ...placement(pass, text(credit.branch_id)),
    }, link);
    if (memo.qbDeleted) return memo;
    const taken = applied.reduce((sum, a) => sum + a.cents, 0);
    if (!taken) { if (inUse) await removeRecord(pass, "credit_use", ourId, used); return memo; }
    // A company set to apply credits by itself has already used this one, on whichever invoice it chose.
    if (!inUse && memo.qbBalance != null && cents(memo.qbBalance) < taken) {
      const warning = "QuickBooks applied this credit by itself. Turn off automatic credits there to keep credits on their own invoice.";
      return memo.warning === warning ? memo : writeLink(pass.org, pass.acct, "credit", ourId, { warning });
    }
    await put(pass, "credit_use", ourId, {
      CustomerRef: { value: text(target.qbId) }, TotalAmt: 0, TxnDate,
      Line: [...applied.map(a => ({ Amount: dollars(a.cents), LinkedTxn: [{ TxnId: a.qbId, TxnType: "Invoice" }] })), { Amount: dollars(taken), LinkedTxn: [{ TxnId: text(memo.qbId), TxnType: "CreditMemo" }] }],
      PrivateNote: `Applies FirstMate ${writeoff ? "write-off" : "credit"} ${ourId}`.slice(0, 4000),
    }, used);
    return memo;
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
  const reason = text(object(refund.metadata).refund_reason || refund.notes);
  return step(pass, "refund", ourId, async () => {
    const payload: Obj = {
      CustomerRef: { value: text(target.qbId) }, TxnDate: day(refund.received_at || refund.created_at), DepositToAccountRef: { value: pass.settings.accounts.refunds },
      Line: [{ DetailType: "SalesItemLineDetail", Amount: dollars(refund.amount_cents), Description: `Refund${reason ? `: ${reason}` : ""}`.slice(0, 4000), SalesItemLineDetail: { ItemRef: { value: pass.settings.items.sales }, Qty: 1, UnitPrice: dollars(refund.amount_cents) } }],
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

// ── The cost side ─────────────────────────────────────────────────────────────
//
// What a job costs goes to QuickBooks with every line on the project's sub-customer (or its customer), so QuickBooks'
// job costing reports read it. Nothing here pays anyone: subcontractor bills, hours and payroll are not sent (pay
// reaches QuickBooks only as the payroll CSV exports).

/** A material order, from either store, in one shape. Amounts are cents. */
type CostOrder = {
  id: string; projectId: string; branchId: string; orderedAt: string; title: string; vendor: Obj; metadata: Obj; cancelled: boolean;
  listIds: string[]; lines: Array<{ description: string; cents: number }>;
};
type Costs = {
  orders: CostOrder[]; payables: Obj[]; billPayments: BillPaymentMade[]; receipts: Obj[]; expenses: Obj[]; documents: Obj[];
  suppliers: Map<string, Obj>; poDocuments: Map<string, Obj | null>;
};

/** What one payment out put on one bill. Amounts are cents. */
export type BillPaymentMade = { id: string; payable: Obj; disbursement: Obj; cents: number; date: string; fromQuickBooks: boolean; undone: boolean };
/**
 * The payments made on bills. A payment out names the bills it covers and fills them in order (createDisbursement), so
 * what each bill got is worked out the same way, from the first payment on.
 */
export function billPaymentsMade(payables: Obj[], disbursements: Obj[]): BillPaymentMade[] {
  const byId = new Map(payables.map(p => [text(p.id), p])), paid = new Map<string, number>(), made: BillPaymentMade[] = [];
  for (const d of [...disbursements].sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)))) {
    let left = Math.round(Number(d.amount_cents || 0));
    const undone = text(d.status) === "voided";
    for (const id of array(d.payable_ids).map(text)) {
      const payable = byId.get(id);
      if (!payable || left <= 0) continue;
      const open = Math.max(0, Math.round(Number(payable.amount_cents || 0)) - (paid.get(id) || 0)), amount = Math.min(open, left);
      left -= amount;
      if (!amount) continue;
      if (!undone) paid.set(id, (paid.get(id) || 0) + amount);
      made.push({ id: `${text(d.id)}.${id}`, payable, disbursement: d, cents: amount, date: day(d.paid_at || d.created_at), fromQuickBooks: text(object(d.metadata).source) === "quickbooks", undone });
    }
  }
  return made;
}

const quantityText = (quantity: unknown, unit: unknown) => Number.isFinite(Number(quantity)) && Number(quantity) ? `${Number(Number(quantity).toFixed(4))} ${text(unit)}`.trim() : "";

/** Orders written by the order window (`material_orders`) and the generated sets' orders kept on each project's ledger. */
function costOrders(orderDocs: Obj[], ledgerDocs: Obj[]): CostOrder[] {
  const orders: CostOrder[] = [];
  for (const order of orderDocs.map(view)) {
    const lines = array(order.items).map(object).map(item => {
      const total = Number.isFinite(Number(item.quoted_total)) && item.quoted_total !== null ? Number(item.quoted_total) : Number(item.projected_total || 0);
      return { description: [text(item.name), quantityText(item.order_quantity ?? item.quantity, item.order_unit || item.unit), text(item.code) ? `SKU ${text(item.code)}` : ""].filter(Boolean).join(" · "), cents: cents(total) };
    });
    orders.push({ id: text(order.id), projectId: text(order.project_id), branchId: text(order.branch_id), orderedAt: text(order.ordered_at || order.created_at), title: text(order.title),
      vendor: object(order.vendor), metadata: object(order.metadata), cancelled: text(order.status) === "cancelled" || text(order.delivery_status) === "cancelled",
      listIds: [...new Set([text(order.material_list_id), ...array(object(order.metadata).combined_list_ids).map(text)].filter(Boolean))], lines });
  }
  for (const ledger of ledgerDocs.map(view)) {
    for (const order of array(ledger.orders).map(object)) {
      const presentation = object(order.presentation), allocations = array(order.lines).map(object);
      const open = (a: Obj) => Math.max(0, Number(a.quantity || 0) - Number(a.cancelled || 0) - Number(a.returned || 0));
      orders.push({ id: text(order.id), projectId: text(ledger.project_id), branchId: "", orderedAt: text(order.at), title: text(order.reference || presentation.title),
        vendor: { name: text(order.supplier), ...object(presentation.vendor) }, metadata: object(presentation.metadata), cancelled: allocations.length > 0 && allocations.every(a => open(a) === 0),
        listIds: [...new Set(allocations.map(a => text(a.set_id)).filter(Boolean))],
        lines: allocations.filter(a => open(a) > 0).map(a => ({ description: [text(object(a.line).name), quantityText(open(a), object(a.line).order_unit || object(a.line).unit)].filter(Boolean).join(" · "), cents: cents(open(a) * Number(a.unit_cost || 0)) })) });
    }
  }
  return orders;
}

export async function loadCosts(pass: Pass): Promise<Costs> {
  if (pass.costs) return pass.costs;
  const read = (collection: string) => listDocuments(pass.org, collection).catch(() => []);
  const [orderDocs, ledgerDocs, payableDocs, receiptDocs, expenseDocs, documentDocs, disbursementDocs] = await Promise.all(
    ["material_orders", "materials_calculus_ledgers", "payment_payables", "payment_receipts", "payment_expense_items", "documents", "payment_disbursements"].map(read));
  const suppliers = new Map<string, Obj>();
  try {
    const { listSuppliers } = await import("../../materials/suppliers.js");
    for (const supplier of await listSuppliers(pass.org)) suppliers.set(supplier.id, supplier as unknown as Obj);
  } catch { /* Materials off: suppliers are known by name only. */ }
  return pass.costs = { orders: costOrders(orderDocs!, ledgerDocs!), payables: payableDocs!.map(view), billPayments: billPaymentsMade(payableDocs!.map(view), disbursementDocs!.map(view)), receipts: receiptDocs!.map(view), expenses: expenseDocs!.map(view), documents: documentDocs!.map(view), suppliers, poDocuments: new Map() };
}

/**
 * The QuickBooks customer a cost is charged to (the project's sub-customer, or its customer), or null when the project
 * has no customer: the cost is still recorded, without job costing.
 */
async function jobFor(pass: Pass, projectId: string) {
  if (!projectId) return null;
  try { return await billTo(pass, "", {}, projectId); }
  catch (error) { if (error instanceof Waiting || error instanceof OutOfBudget || error instanceof QuickBooksError) throw error; return null; }
}
function costLine(cents: number, description: string, account: unknown, job: Obj | null, extra: Obj = {}): Obj {
  return { DetailType: "AccountBasedExpenseLineDetail", Amount: dollars(cents), Description: description.slice(0, 4000),
    AccountBasedExpenseLineDetail: { AccountRef: { value: text(account) }, ...(job?.qbId ? { CustomerRef: { value: text(job.qbId) }, BillableStatus: "NotBillable" } : {}) }, ...extra };
}
/**
 * Runs what a record needs before its own write (its customer, its vendor). A plain refusal there (no supplier named,
 * no customer) is recorded on the record itself, with its reason, rather than stopping the pass.
 */
async function first<T>(pass: Pass, kind: Kind, ourId: string, run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (error instanceof Waiting || error instanceof OutOfBudget || error instanceof QuickBooksError) throw error;
    await step(pass, kind, ourId, async () => { throw error; });
    throw new Waiting(`${kind} ${ourId} failed`);
  }
}
/** Whether a cost-side kind may go: switched on, and its choices made (setup.ts waitingChoices). */
function costKindReady(pass: Pass, kind: "estimates" | "purchaseOrders" | "bills" | "receipts" | "billPayments" | "expenses") {
  return pass.settings.send[kind === "receipts" ? "bills" : kind] && !waitingChoices(pass.account).some(w => w.kind === kind);
}

// ── Vendors ───────────────────────────────────────────────────────────────────

type Supplier = { supplierId: string; name: string; email?: string; phone?: string; address?: string };

async function qbVendors(pass: Pass) {
  return pass.qbVendors ||= await pass.client.query("Vendor");
}

/** A vendor already in QuickBooks and not linked to another of ours: same email, then same phone, then the same name where nothing disagrees. */
async function existingVendor(pass: Pass, payload: Obj) {
  const email = text(object(payload.PrimaryEmailAddr).Address).toLowerCase(), phone = digits(object(payload.PrimaryPhone).FreeFormNumber), name = text(payload.DisplayName).toLowerCase();
  const free = async (rows: QboEntity[]) => { for (const v of rows) if (!(await readRef(pass.org, pass.acct, "Vendor", text(v.Id)))) return v; return null; };
  const vendors = (await qbVendors(pass)).filter(v => v.Active !== false);
  const theirEmail = (v: QboEntity) => text(object(v.PrimaryEmailAddr).Address).toLowerCase(), theirPhone = (v: QboEntity) => digits(object(v.PrimaryPhone).FreeFormNumber);
  return (email ? await free(vendors.filter(v => theirEmail(v) === email)) : null)
    || (phone.length >= 7 ? await free(vendors.filter(v => theirPhone(v) === phone)) : null)
    || await free(vendors.filter(v => text(v.DisplayName).toLowerCase() === name && (!theirEmail(v) || !email || theirEmail(v) === email) && (!theirPhone(v) || !phone || theirPhone(v) === phone)));
}

/** The supplier's vendor, made or adopted as needed. A supplier we keep is one vendor; one known only by name is one per name. */
async function vendorFor(pass: Pass, given: Supplier) {
  const costs = await loadCosts(pass), known = given.supplierId ? costs.suppliers.get(given.supplierId) : undefined;
  const supplier: Supplier = known ? { supplierId: given.supplierId, name: text(known.name) || given.name, email: text(known.order_email) || given.email, phone: text(known.phone) || given.phone, address: text(known.address) || given.address } : given;
  const name = text(supplier.name);
  if (!name) throw new Error("This record names no supplier. Add the supplier in FirstMate and it is sent.");
  const ourId = known ? `sup_${given.supplierId}` : `name_${hash(name.toLowerCase()).slice(0, 16)}`;
  const vendor = await step(pass, "vendor", ourId, async () => {
    const email = text(supplier.email).includes("@") ? text(supplier.email) : "";
    const payload: Obj = {
      DisplayName: cleanName(name), CompanyName: name.slice(0, 100),
      ...(email ? { PrimaryEmailAddr: { Address: email.slice(0, 100) } } : {}),
      ...(text(supplier.phone) ? { PrimaryPhone: { FreeFormNumber: text(supplier.phone).slice(0, 30) } } : {}),
      ...(text(supplier.address) ? { BillAddr: address(supplier.address) } : {}),
    };
    const link = await readLink(pass.org, pass.acct, "vendor", ourId);
    if (!link?.qbId) {
      const existing = await existingVendor(pass, payload);
      if (existing) return writeLink(pass.org, pass.acct, "vendor", ourId, { entity: "Vendor", label: text(existing.DisplayName), qbId: text(existing.Id), syncToken: text(existing.SyncToken), hash: hash(payload), state: "matched", error: "", matchedBy: "sync" });
    }
    return createNamed(pass, "vendor", ourId, payload, link, ourId.slice(-6));
  });
  if (!vendor?.qbId) throw new Waiting("vendor");
  return vendor;
}

// ── Estimates ─────────────────────────────────────────────────────────────────

const ACCEPTED = new Set(["signed", "completed"]);
const SENT = new Set(["issued", "sent", "viewed"]);

/** What an estimate document is in QuickBooks now: its status there, or null when it is not to be there. */
export function estimateStatus(pass: Pass, document: Obj): string | null {
  const status = text(document.status), linked = pass.settings.estimates.when === "sent";
  if (ACCEPTED.has(status)) return "Accepted";
  if (SENT.has(status) || status === "needs_review") return linked ? "Pending" : null;
  if (status === "declined") return "Rejected";
  if (status === "expired") return "Closed";
  return null;
}
export function estimateDate(document: Obj) {
  const delivery = object(document.delivery);
  return day(delivery.signed_at || delivery.sent_at || document.created_at);
}

async function syncEstimate(pass: Pass, document: Obj) {
  const ourId = text(document.id), link = await readLink(pass.org, pass.acct, "estimate", ourId);
  const status = text(document.status) === "void" ? null : estimateStatus(pass, document);
  // Taken back here (void, or no longer an estimate that goes): taken out of QuickBooks too.
  if (!status) return link?.qbId ? removeIfSent(pass, "estimate", ourId) : link;
  if (["Rejected", "Closed"].includes(status) && !link?.qbId) return null; // never sent: nothing to mark
  if (!costKindReady(pass, "estimates") && !link?.qbId) return null;
  const projectId = text(document.project_id), params = object(document.params);
  const customer = object(params.customer);
  const target = await first(pass, "estimate", ourId, () => billTo(pass, text(customer.id || customer.contact_id || array(document.contact_ids)[0]), customer, projectId));
  return step(pass, "estimate", ourId, async () => {
    const snapshotId = text(object(document.delivery).current_snapshot_id);
    const { readDocumentSnapshot } = await import("../../documents/storage.js");
    const snapshot = snapshotId ? await readDocumentSnapshot(pass.org, snapshotId).catch(() => null) : null;
    // What the customer saw (the sent snapshot's params), priced by the same engine the portal checkout uses; payment
    // method adjustments belong to a payment, not to the estimate.
    const signed = object(snapshot?.params ?? params);
    const { documentCheckoutPricing } = await import("../../documents/service.js");
    const pricing = await documentCheckoutPricing(pass.org, document, { ...signed, pricing_adjustments: [] }, {});
    const us = text(pass.account.country || "US").toUpperCase() === "US", taxPercent = Number(signed.tax_percent) || 0;
    const code = () => !us ? {} : { TaxCodeRef: { value: pass.settings.tax === "quickbooks" && taxPercent > 0 ? "TAX" : "NON" } };
    const lines: Obj[] = array(pricing.rows).map(object).filter(row => Number(row.depth || 0) === 0 && Math.round(Number(row.amount_cents || 0)) !== 0).map(row => {
      const amount = Math.round(Number(row.amount_cents));
      return { DetailType: "SalesItemLineDetail", Amount: dollars(amount), Description: [text(row.name || row.label || row.title), text(row.description)].filter(Boolean).join(" - ").slice(0, 4000),
        SalesItemLineDetail: { ItemRef: { value: pass.settings.items.estimates }, Qty: 1, UnitPrice: dollars(amount), ...code() } };
    });
    if (!lines.length && Math.round(Number(signed.amount_cents || 0)) > 0)
      lines.push({ DetailType: "SalesItemLineDetail", Amount: dollars(signed.amount_cents), Description: text(document.title).slice(0, 4000), SalesItemLineDetail: { ItemRef: { value: pass.settings.items.estimates }, Qty: 1, UnitPrice: dollars(signed.amount_cents), ...code() } });
    const tax = Math.round(Number(object(pricing.totals).tax_cents || 0));
    if (pass.settings.tax === "line" && tax > 0)
      lines.push({ DetailType: "SalesItemLineDetail", Amount: dollars(tax), Description: `Sales tax (${taxPercent}%)`, SalesItemLineDetail: { ItemRef: { value: pass.settings.items.tax || pass.settings.items.estimates }, Qty: 1, UnitPrice: dollars(tax), ...(us ? { TaxCodeRef: { value: "NON" } } : {}) } });
    if (!lines.length) throw new Error("The estimate has no lines with an amount.");
    const payload: Obj = {
      CustomerRef: { value: text(target.qbId) }, TxnDate: estimateDate(document), TxnStatus: status, Line: lines,
      ...(status === "Accepted" && day(object(document.delivery).signed_at) ? { AcceptedDate: day(object(document.delivery).signed_at) } : {}),
      ...(text(document.number || document.document_number) ? { DocNumber: text(document.number || document.document_number).slice(0, 21) } : {}),
      ...billToAddress(customer),
      ...await billEmail(pass, customer),
      PrivateNote: `FirstMate ${text(document.document_type).replace(/_/g, " ")} ${text(document.title)}`.slice(0, 4000),
      ...placement(pass, text(document.branch_id)),
    };
    return put(pass, "estimate", ourId, payload, link);
  });
}

// ── Purchase orders ───────────────────────────────────────────────────────────

/** The `purchase_order` document an order was sent as, when it had one: what the supplier was sent, for every list on it. */
async function poDocument(pass: Pass, id: string) {
  const costs = await loadCosts(pass);
  if (!id) return null;
  if (!costs.poDocuments.has(id)) costs.poDocuments.set(id, costs.documents.find(d => text(d.id) === id) || null);
  return costs.poDocuments.get(id) || null;
}
/** One purchase order per purchase order document (an order for several lists shares one); otherwise one per order. */
export function purchaseOrderKey(order: CostOrder) {
  return text(order.metadata.po_document_id) || order.id;
}

/**
 * What a purchase order is made of: its document's lines and delivery fee when it had one, otherwise each order's own.
 * A document made with prices off names none (materials.prices); the orders behind it still know what they cost.
 */
export function purchaseOrderLines(document: Obj | null, orders: CostOrder[]): Array<{ cents: number; description: string }> {
  const params = object(document?.params), rows = array(params.lines).map(object), own = orders.filter(o => !o.cancelled).flatMap(o => o.lines);
  const written = rows.map(l => ({ cents: Math.round(Number(l.total_cents ?? 0)) || 0, description: [text(l.name), quantityText(l.quantity, l.unit), text(l.sku) ? `SKU ${text(l.sku)}` : ""].filter(Boolean).join(" · ") }));
  if (!document || (rows.every(l => l.total_cents == null) && own.some(l => l.cents > 0))) return own;
  const delivery = Math.round(Number(params.delivery_cents || 0));
  return [...written, ...(delivery > 0 ? [{ cents: delivery, description: "Delivery" }] : [])];
}
/** An order sent before it had its purchase order document is the same order: the document takes over what was sent. */
async function adoptOrderLink(pass: Pass, ourId: string, orders: CostOrder[]) {
  const link = await readLink(pass.org, pass.acct, "purchase_order", ourId);
  if (link?.qbId) return link;
  for (const o of orders) {
    const prior = o.id === ourId ? null : await readLink(pass.org, pass.acct, "purchase_order", o.id);
    if (!prior?.qbId || prior.state === "deleted") continue;
    const { id: _i, revision: _r, kind: _k, ourId: _o, at: _a, ...sent } = prior;
    await writeLink(pass.org, pass.acct, "purchase_order", o.id, { qbId: "", state: "moved", error: "", warning: "" });
    return writeLink(pass.org, pass.acct, "purchase_order", ourId, sent);
  }
  return link;
}

async function syncPurchaseOrder(pass: Pass, order: CostOrder) {
  const ourId = purchaseOrderKey(order);
  const costs = await loadCosts(pass), together = costs.orders.filter(o => purchaseOrderKey(o) === ourId);
  const link = await adoptOrderLink(pass, ourId, together);
  // Orders sent on their own before one document covered them all are now lines of that one.
  for (const o of together) if (o.id !== ourId) await removeIfSent(pass, "purchase_order", o.id);
  if (together.every(o => o.cancelled)) return removeIfSent(pass, "purchase_order", ourId);
  if (!costKindReady(pass, "purchaseOrders") && !link?.qbId) return null;
  const document = await poDocument(pass, text(order.metadata.po_document_id));
  const params = object(document?.params), supplier = object(params.supplier);
  const vendor = await first(pass, "purchase_order", ourId, () => vendorFor(pass, { supplierId: text(order.metadata.supplier_id), name: text(order.vendor.name) || text(supplier.name), email: text(order.vendor.email) || text(supplier.email) }));
  const job = await jobFor(pass, order.projectId);
  return step(pass, "purchase_order", ourId, async () => {
    const account = pass.settings.accounts.purchaseOrders;
    const lines = purchaseOrderLines(document, together).map(l => costLine(l.cents, l.description, account, job));
    if (!lines.length) throw new Error("The purchase order has no lines.");
    const number = text(order.metadata.po_number || params.po_number);
    const payload: Obj = {
      VendorRef: { value: text(vendor.qbId) }, TxnDate: day(order.orderedAt), POStatus: "Open", Line: lines,
      ...(number ? { DocNumber: number.slice(0, 21) } : {}),
      ...(mailable(order.vendor.email) ? { POEmail: { Address: mailable(order.vendor.email) } } : {}),
      ...(text(params.notes) ? { Memo: text(params.notes).slice(0, 4000) } : {}),
      PrivateNote: `FirstMate purchase order${number ? ` ${number}` : ""}${order.title ? `: ${order.title}` : ""}`.slice(0, 4000),
      ...placement(pass, order.branchId),
    };
    const saved = await put(pass, "purchase_order", ourId, payload, link), unpriced = "This order has no prices, so QuickBooks shows it at 0.00. Add prices to the order here.";
    const priced = lines.some(l => Number(object(l).Amount) > 0);
    return !priced && !text(saved?.warning) ? writeLink(pass.org, pass.acct, "purchase_order", ourId, { warning: unpriced }) : priced && saved?.warning === unpriced ? writeLink(pass.org, pass.acct, "purchase_order", ourId, { warning: "" }) : saved;
  });
}

/** The purchase order a cost filed under a material list was bought on, when exactly one order of that list is there. */
async function purchaseOrderFor(pass: Pass, targetKeys: string[]) {
  const costs = await loadCosts(pass);
  const lists = targetKeys.filter(k => k.startsWith("scope_resource_list:")).map(k => k.slice("scope_resource_list:".length));
  const keys = [...new Set(costs.orders.filter(o => !o.cancelled && o.listIds.some(id => lists.includes(id))).map(purchaseOrderKey))];
  if (keys.length !== 1) return null;
  const order = costs.orders.find(o => purchaseOrderKey(o) === keys[0])!;
  const link = await syncPurchaseOrder(pass, order);
  if (link?.state === "failed") throw new Waiting("purchase_order");
  return link?.qbId && link.state !== "deleted" ? link : null;
}
/**
 * A bill's lines and the order it is billed against. QuickBooks wants the order named on the bill and on each line that
 * bills one of its lines. A bill for the order's whole amount bills every line, so the order closes; a smaller one is
 * put on the first line and leaves it open; anything above the order is a line of its own.
 */
function billLines(po: Obj | null, total: number, description: string, account: unknown, job: Obj | null): Obj {
  const ids = array(po?.qbLineIds).map(text), amounts = array(po?.qbLineCents).map(Number), ordered = amounts.reduce((sum, c) => sum + c, 0);
  if (!po || !ids.length) return { Line: [costLine(total, description, account, job)] };
  const on = (TxnLineId: string) => ({ LinkedTxn: [{ TxnId: text(po.qbId), TxnType: "PurchaseOrder", TxnLineId }] });
  const whole = amounts.length === ids.length && ordered > 0 && total >= ordered && amounts.every(c => c > 0);
  return { LinkedTxn: [{ TxnId: text(po.qbId), TxnType: "PurchaseOrder" }],
    Line: whole ? [...ids.map((id, i) => costLine(amounts[i]!, description, account, job, on(id))), ...(total > ordered ? [costLine(total - ordered, `${description} (above the order)`, account, job)] : [])]
      : [costLine(total, description, account, job, on(ids[0]!))] };
}
/** Writes a bill on its order; an order QuickBooks will not take it on (already billed, closed there) leaves the bill on its own. */
async function putBill(pass: Pass, ourId: string, build: (po: Obj | null) => Obj, po: Obj | null, link: Obj | null) {
  // Tried again once the order changed there: one without prices takes no bill, and does once it has them.
  const tried = `${text(po?.qbId)}:${text(po?.hash)}`, refused = text(link?.noOrder) === tried && !!po;
  if (!po || refused) return put(pass, "bill", ourId, build(null), link);
  try { return await put(pass, "bill", ourId, build(po), link); }
  catch (error) {
    if (!(error instanceof QuickBooksError) || error.transient || error.reconnect || error.code === "5010") throw error;
    await put(pass, "bill", ourId, build(null), link);
    return writeLink(pass.org, pass.acct, "bill", ourId, { noOrder: tried });
  }
}

// ── Bills, what was paid on them, and receipts ────────────────────────────────

/** Payables that are not supplier bills: pay (out of scope), work bought from a subcontractor, and money owed to our own people. */
const NOT_SUPPLIER_BILLS = new Set(["contractor_payroll", "payroll", "labor", "reimbursement"]);
const PEOPLE = new Set(["organization_user", "user", "resource_group", "crew", "group", "assignee"]);

/** The day a bill counts from: the date on it, or the day it was entered when it has none. */
export const billDate = (payable: Obj) => day(payable.bill_date) || day(payable.created_at);

/** The supplier a payable is owed to, or null when it is not a supplier bill. */
export function payableSupplier(costs: Costs, payable: Obj): Supplier | null {
  // Entered as a vendor bill (payments/bills.ts): always the vendor's, whatever it is filed under.
  const vendor = object(payable.vendor);
  if (text(vendor.name)) return { supplierId: costs.suppliers.has(text(vendor.id)) ? text(vendor.id) : "", name: text(vendor.name) };
  if (NOT_SUPPLIER_BILLS.has(text(payable.kind)) || text(object(payable.source).type) === "receipt") return null;
  const payee = object(payable.payee_ref), vendorRef = object(payable.vendor_ref), kind = text(payee.kind);
  if (PEOPLE.has(kind)) return null;
  if (kind === "organization_connection") {
    // An outside company that is not one of our suppliers is a subcontractor: its bills are pay.
    return costs.suppliers.has(text(payee.id)) ? { supplierId: text(payee.id), name: text(payee.name) } : null;
  }
  const name = text(payee.name || vendorRef.name);
  return name ? { supplierId: text(vendorRef.id && costs.suppliers.has(text(vendorRef.id)) ? vendorRef.id : ""), name } : null;
}

async function syncPayableBill(pass: Pass, payable: Obj) {
  const ourId = text(payable.id), link = await readLink(pass.org, pass.acct, "bill", ourId);
  if (text(payable.status) === "void") return removeIfSent(pass, "bill", ourId);
  if (!costKindReady(pass, "bills") && !link?.qbId) return null;
  const supplier = payableSupplier(await loadCosts(pass), payable);
  if (!supplier) return null;
  const vendor = await first(pass, "bill", ourId, () => vendorFor(pass, supplier));
  const job = await jobFor(pass, text(payable.project_id));
  const targets = array(payable.expense_target_keys).map(text);
  const po = await purchaseOrderFor(pass, targets);
  return step(pass, "bill", ourId, async () => {
    const description = text(payable.memo ?? payable.notes) || `Bill from ${supplier.name}`, number = text(payable.bill_number || object(payable.metadata).document_number);
    const build = (order: Obj | null): Obj => ({
      VendorRef: { value: text(vendor.qbId) }, TxnDate: billDate(payable), ...(day(payable.due_at) ? { DueDate: day(payable.due_at) } : {}),
      ...billLines(order, Math.round(Number(payable.amount_cents || 0)), description, pass.settings.accounts.bills, job),
      ...(number ? { DocNumber: number.slice(0, 21) } : {}),
      PrivateNote: `FirstMate bill ${ourId}`.slice(0, 4000), ...placement(pass, text(payable.branch_id)),
    });
    return putBill(pass, ourId, build, po, link);
  });
}

/** The account a payment comes out of, as QuickBooks asks for it: a bank account (cash, check) or a credit card. */
function paidFromCard(pass: Pass, account: string) {
  return text(array(object(pass.account.reference).accounts).map(object).find(a => text(a.id) === account)?.type) === "Credit Card";
}

async function syncBillPayment(pass: Pass, made: BillPaymentMade) {
  const ourId = made.id, link = await readLink(pass.org, pass.acct, "bill_payment", ourId);
  if (made.undone) return link?.qbId && !["voided", "deleted"].includes(text(link.state)) ? step(pass, "bill_payment", ourId, () => voidRecord(pass, "bill_payment", ourId, link)) : link;
  if (!costKindReady(pass, "billPayments") && !link?.qbId) return null;
  // Only a bill that is in QuickBooks can be paid there: one that never goes (pay, before the start date) takes its payments with it.
  const payableId = text(made.payable.id);
  if (!(await readLink(pass.org, pass.acct, "bill", payableId)) && billDate(made.payable) < pass.settings.startDate) return null;
  const bill = await syncPayableBill(pass, made.payable);
  if (!bill) return null;
  if (!bill.qbId || bill.qbDeleted || ["failed", "deleted"].includes(text(bill.state))) throw new Waiting("bill");
  const supplier = payableSupplier(await loadCosts(pass), made.payable);
  if (!supplier) return null;
  const vendor = await first(pass, "bill_payment", ourId, () => vendorFor(pass, supplier));
  return step(pass, "bill_payment", ourId, async () => {
    const from = text(pass.settings.accounts.billsPaidFrom), number = referenceNumber(made.disbursement);
    const payload: Obj = {
      VendorRef: { value: text(vendor.qbId) }, TxnDate: made.date, TotalAmt: dollars(made.cents),
      ...(paidFromCard(pass, from) ? { PayType: "CreditCard", CreditCardPayment: { CCAccountRef: { value: from } } } : { PayType: "Check", CheckPayment: { BankAccountRef: { value: from } } }),
      ...(number ? { DocNumber: number } : {}),
      Line: [{ Amount: dollars(made.cents), LinkedTxn: [{ TxnId: text(bill.qbId), TxnType: "Bill" }] }],
      PrivateNote: `FirstMate bill payment ${text(made.disbursement.id)}`.slice(0, 4000),
    };
    return put(pass, "bill_payment", ourId, payload, link);
  });
}

/** A receipt as Money shows it: the person's corrections over what was read from it. */
export function receiptFacts(receipt: Obj) {
  const extraction = object(receipt.extraction), overrides = object(receipt.user_overrides);
  const pick = (key: string) => Object.hasOwn(overrides, key) ? overrides[key] : extraction[key];
  const attribution = object(receipt.attribution);
  return {
    total: Math.max(0, Math.round(Number(pick("total_cents") || 0))), currency: text(pick("currency") || "USD").toUpperCase(),
    vendor: text(pick("vendor_name")), title: text(pick("title") || object(receipt.file).file_name || "Receipt"), date: day(pick("purchase_date") || receipt.uploaded_at || receipt.created_at),
    dueDate: day(pick("due_date")), number: text(pick("document_number")), owed: text(pick("document_kind")) === "invoice" && !!day(pick("due_date")), credit: text(extraction.amount_direction).toLowerCase() === "credit" || text(pick("document_kind")) === "credit_memo",
    targets: [...new Set(array(receipt.attributed_target_keys).length ? array(receipt.attributed_target_keys) : array(receipt.target_keys).length ? array(receipt.target_keys) : array(attribution.target_keys))].map(text).filter(Boolean),
  };
}
/** A receipt counted on a project: applied, a purchase (not a credit), in dollars, filed under something. Same as Money counts it. */
export function receiptCounts(receipt: Obj) {
  const facts = receiptFacts(receipt);
  return text(receipt.status) === "applied" && facts.total > 0 && facts.currency === "USD" && !facts.credit && facts.targets.length > 0;
}

/**
 * How a receipt goes: as a paid expense, because the money is already spent. A supplier's invoice with a due date is
 * still owed, so it is a bill, and so is a receipt sent as one before receipts were expenses (it may be paid there).
 */
export function receiptKind(receipt: Obj, wasBill: boolean): "receipt" | "bill" {
  return wasBill || receiptFacts(receipt).owed ? "bill" : "receipt";
}
async function syncReceipt(pass: Pass, receipt: Obj) {
  const ourId = text(receipt.id), billLink = await readLink(pass.org, pass.acct, "bill", ourId), sent = await readLink(pass.org, pass.acct, "receipt", ourId);
  const isBill = !sent?.qbId && receiptKind(receipt, !!billLink?.qbId && billLink.state !== "deleted") === "bill";
  return isBill ? syncReceiptBill(pass, receipt) : syncReceiptExpense(pass, receipt);
}

async function syncReceiptExpense(pass: Pass, receipt: Obj) {
  const ourId = text(receipt.id), link = await readLink(pass.org, pass.acct, "receipt", ourId);
  if (!receiptCounts(receipt)) return link?.qbId ? removeIfSent(pass, "receipt", ourId) : link;
  if ((!costKindReady(pass, "bills") || !costKindReady(pass, "receipts")) && !link?.qbId) return null;
  const facts = receiptFacts(receipt);
  const vendor = await first(pass, "receipt", ourId, () => vendorFor(pass, { supplierId: "", name: facts.vendor }));
  const job = await jobFor(pass, text(receipt.project_id));
  return step(pass, "receipt", ourId, async () => {
    const from = text(pass.settings.accounts.expensesPaidFrom);
    const payload: Obj = {
      PaymentType: paidFromCard(pass, from) ? "CreditCard" : "Cash", AccountRef: { value: from }, EntityRef: { value: text(vendor.qbId), type: "Vendor" }, TxnDate: facts.date,
      Line: [costLine(facts.total, facts.title, pass.settings.accounts.bills, job)],
      ...(facts.number ? { DocNumber: facts.number.slice(0, 21) } : {}),
      PrivateNote: `FirstMate receipt ${ourId}`.slice(0, 4000), ...placement(pass, text(receipt.branch_id)),
    };
    return put(pass, "receipt", ourId, payload, link);
  });
}

async function syncReceiptBill(pass: Pass, receipt: Obj) {
  const ourId = text(receipt.id), link = await readLink(pass.org, pass.acct, "bill", ourId);
  if (!receiptCounts(receipt)) return link?.qbId ? removeIfSent(pass, "bill", ourId) : link;
  if (!costKindReady(pass, "bills") && !link?.qbId) return null;
  const facts = receiptFacts(receipt);
  const vendor = await first(pass, "bill", ourId, () => vendorFor(pass, { supplierId: "", name: facts.vendor }));
  const job = await jobFor(pass, text(receipt.project_id));
  const po = await purchaseOrderFor(pass, facts.targets);
  return step(pass, "bill", ourId, async () => {
    const build = (order: Obj | null): Obj => ({
      VendorRef: { value: text(vendor.qbId) }, TxnDate: facts.date, ...(facts.dueDate ? { DueDate: facts.dueDate } : {}),
      ...billLines(order, facts.total, facts.title, pass.settings.accounts.bills, job),
      ...(facts.number ? { DocNumber: facts.number.slice(0, 21) } : {}),
      PrivateNote: `FirstMate receipt ${ourId}`.slice(0, 4000), ...placement(pass, text(receipt.branch_id)),
    });
    return putBill(pass, ourId, build, po, link);
  });
}

// ── Expenses (supplemental project expenses) ──────────────────────────────────

/**
 * A supplemental expense is spent once its actual amount is entered. Where receipts are filed under it, the receipts
 * are the record (each a bill), so the expense itself is not sent as well.
 */
export function expenseSpent(costs: Costs, expense: Obj) {
  if (text(expense.status || "active") !== "active" || expense.actual_override_cents === null || expense.actual_override_cents === undefined) return 0;
  const key = `supplemental_expense:${text(expense.id)}`;
  if (costs.receipts.some(r => receiptCounts(r) && receiptFacts(r).targets.includes(key))) return 0;
  return Math.max(0, Math.round(Number(expense.actual_override_cents || 0)));
}

/** The day it was paid; expenses entered before they had one count from when they were entered. */
export const expenseDate = (expense: Obj) => day(expense.spent_at || expense.created_at);

async function syncExpense(pass: Pass, expense: Obj) {
  const ourId = text(expense.id), link = await readLink(pass.org, pass.acct, "expense", ourId);
  const spent = expenseSpent(await loadCosts(pass), expense);
  if (!spent) return link?.qbId ? removeIfSent(pass, "expense", ourId) : link;
  if (!costKindReady(pass, "expenses") && !link?.qbId) return null;
  const supplier = object(expense.vendor), vendor = text(supplier.name) ? await first(pass, "expense", ourId, () => vendorFor(pass, { supplierId: text(supplier.id), name: text(supplier.name) })) : null;
  const job = await jobFor(pass, text(expense.project_id));
  return step(pass, "expense", ourId, async () => {
    const paidFrom = text(pass.settings.accounts.expensesPaidFrom);
    const payload: Obj = {
      PaymentType: paidFromCard(pass, paidFrom) ? "CreditCard" : "Cash", AccountRef: { value: paidFrom }, ...(vendor?.qbId ? { EntityRef: { value: text(vendor.qbId), type: "Vendor" } } : {}), TxnDate: expenseDate(expense),
      Line: [costLine(spent, [...new Set([text(expense.title), text(expense.notes)])].filter(Boolean).join(" - ") || text(supplier.name) || "Expense", pass.settings.accounts.expenses, job)],
      PrivateNote: `FirstMate expense ${ourId}`.slice(0, 4000), ...placement(pass, text(expense.branch_id)),
    };
    return put(pass, "expense", ourId, payload, link);
  });
}

/** The cost side's work for one pass, in the order records depend on each other: estimates, orders, bills, what was paid on them, expenses. */
async function costWork(pass: Pass): Promise<Array<() => Promise<unknown>>> {
  const s = pass.settings, start = s.startDate;
  // A kind that is off is still read when something of it was sent, so a removal here reaches QuickBooks.
  const sent = new Set((await listLinks(pass.org, pass.acct)).filter(l => ["estimate", "purchase_order", "bill", "receipt", "bill_payment", "expense"].includes(text(l.kind)) && l.qbId).map(l => `${l.kind}:${l.ourId}`));
  const any = s.send.estimates || s.send.purchaseOrders || s.send.bills || s.send.billPayments || s.send.expenses || sent.size > 0;
  if (!any) return [];
  const costs = await loadCosts(pass);
  const was = (kind: string, id: string) => sent.has(`${kind}:${id}`);
  const types = new Set(s.estimates.documentTypes);
  const estimates = costs.documents.filter(d => (types.has(text(d.document_type)) && text(d.project_id) && estimateDate(d) >= start) || was("estimate", text(d.id)));
  const orderKeys = new Set<string>();
  const orders = costs.orders.filter(o => (o.projectId && day(o.orderedAt) >= start) || was("purchase_order", purchaseOrderKey(o))).filter(o => !orderKeys.has(purchaseOrderKey(o)) && orderKeys.add(purchaseOrderKey(o)));
  const payables = costs.payables.filter(p => billDate(p) >= start || was("bill", text(p.id)));
  const receipts = costs.receipts.filter(r => day(receiptFacts(r).date) >= start || was("bill", text(r.id)) || was("receipt", text(r.id)));
  const billPayments = costs.billPayments.filter(b => !b.fromQuickBooks && (b.date >= start || was("bill_payment", b.id)));
  const expenses = costs.expenses.filter(e => expenseDate(e) >= start || was("expense", text(e.id)));
  return [
    ...estimates.map(d => () => syncEstimate(pass, d)),
    ...orders.map(o => () => syncPurchaseOrder(pass, o)),
    ...payables.map(p => () => syncPayableBill(pass, p)),
    ...billPayments.map(b => () => syncBillPayment(pass, b)),
    ...receipts.map(r => () => syncReceipt(pass, r)),
    ...expenses.map(e => () => syncExpense(pass, e)),
  ];
}

// ── In: what changed in QuickBooks ────────────────────────────────────────────

/** Kinds of ours a person may void or delete in QuickBooks; what they did is said on the record here. */
const WATCHED = ["Invoice", "Payment", "CreditMemo", "Bill", "BillPayment", "RefundReceipt", "Estimate", "PurchaseOrder", "Purchase", "Deposit"];

async function pullChanges(pass: Pass) {
  const since = new Date(Math.max(Date.parse(text(pass.account.changesSince)) || 0, Date.now() - CDC_MAX_DAYS * 86_400_000)).toISOString();
  const started = now();
  const changed = await pass.client.changes(WATCHED, since);
  for (const entity of WATCHED)
    for (const row of changed[entity] || []) {
      const ref = await readRef(pass.org, pass.acct, entity, text(row.Id)), kind = text(ref?.kind) as Kind;
      if (kind === "payment_in" || kind === "bill_payment_in") { if (pass.settings.paymentsFromQuickBooks === "record") await followRecorded(pass, kind, row); }
      else if (ref) await noteChange(pass, kind, text(ref.ourId), row);
      else if (pass.settings.paymentsFromQuickBooks === "record" && text(row.status) !== "Deleted" && Number(row.TotalAmt) > 0) {
        if (entity === "Payment") await recordQuickBooksPayment(pass, row);
        if (entity === "BillPayment") await recordQuickBooksBillPayment(pass, row);
      }
    }
  return started;
}

/** A record of ours that changed in QuickBooks: its balance and total there, and a word when a person voided, deleted or changed it. */
async function noteChange(pass: Pass, kind: Kind, ourId: string, row: QboEntity) {
  const link = await readLink(pass.org, pass.acct, kind, ourId);
  // Voided or deleted by us (or already said): QuickBooks is only telling us what we did.
  if (!link || ["voided", "deleted"].includes(text(link.state)) || text(link.qbId) !== text(row.Id)) return;
  if (text(row.status) === "Deleted") { await writeLink(pass.org, pass.acct, kind, ourId, { qbDeleted: true, warning: "Deleted in QuickBooks. Send it again, or remove it here too." }); return; }
  const had = Number(link.qbTotal || 0), total = Number(row.TotalAmt || 0);
  const warning = had > 0 && row.TotalAmt !== undefined && cents(total) !== cents(had)
    ? total === 0 ? "Voided in QuickBooks. Void it here too." : kind === "invoice" ? text(link.warning) : `Changed in QuickBooks: it is ${total.toFixed(2)} there and was sent as ${had.toFixed(2)}.` : /^(Voided|Changed) in QuickBooks/.test(text(link.warning)) && kind !== "invoice" ? "" : text(link.warning);
  await writeLink(pass.org, pass.acct, kind, ourId, { syncToken: text(row.SyncToken), ...(kind === "invoice" || kind === "bill" ? { qbBalance: row.Balance ?? null } : {}), ...(kind === "invoice" ? { qbTotal: row.TotalAmt ?? null } : {}), ...(warning !== text(link.warning) ? { warning } : {}) });
}

/** What a payment in QuickBooks is applied to of ours: the invoices, or the bills, and how much of each. */
async function applications(pass: Pass, payment: QboEntity, pays: "Invoice" | "Bill") {
  const found = new Map<string, number>();
  if (text(payment.status) === "Deleted" || Number(payment.TotalAmt || 0) <= 0) return found;
  for (const line of array(payment.Line).map(object))
    for (const linked of array(line.LinkedTxn).map(object)) {
      if (text(linked.TxnType) !== pays) continue;
      const ref = await readRef(pass.org, pass.acct, pays, text(linked.TxnId)), id = text(ref?.ourId);
      if (id && cents(line.Amount) > 0) found.set(id, (found.get(id) || 0) + cents(line.Amount));
    }
  return found;
}
const methodOf = (name: string) => /cash/i.test(name) ? "cash" : /check|cheque/i.test(name) ? "check" : "other";
const same = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([id, amount]) => b.get(id) === amount);
const paidAt = (row: QboEntity) => `${day(row.TxnDate) || day(now())}T12:00:00.000Z`;

/** A payment entered in QuickBooks against invoices we sent, recorded here as a payment taken outside FirstMate. */
async function recordQuickBooksPayment(pass: Pass, payment: QboEntity) {
  const recorded: string[] = [], applied = await applications(pass, payment, "Invoice");
  const invoices = [...applied].map(([id, amount]) => ({ invoice: pass.invoices.find(i => text(i.id) === id), amount })).filter(a => a.invoice);
  if (!invoices.length) return;
  const ctx = await pass.ctx();
  const { createPayment } = await import("../../payments/storage.js");
  const methodName = text(object(payment.PaymentMethodRef).name)
    || text(array(object(pass.account.reference).paymentMethods).map(object).find(m => text(m.id) === text(object(payment.PaymentMethodRef).value))?.name);
  for (const { invoice, amount } of invoices as Array<{ invoice: Obj; amount: number }>) {
    const result = await createPayment(pass.org, {
      project_id: text(invoice.project_id), amount_cents: amount, currency: "USD", received_at: paidAt(payment),
      method: { type: methodOf(methodName), label: `Recorded in QuickBooks${methodName ? ` (${methodName})` : ""}${text(payment.PaymentRefNum) ? ` #${text(payment.PaymentRefNum)}` : ""}` },
      contact_ref: { id: text(object(invoice.customer).contact_id), name: text(object(invoice.customer).name) },
      allocation_obligation_ids: array(invoice.obligation_ids).map(text), branch_id: text(invoice.branch_id) || "default",
      notes: "Entered in QuickBooks.", metadata: { source: "quickbooks", quickbooks_payment_id: text(payment.Id), invoice_id: text(invoice.id) },
    }, ctx);
    recorded.push(text(result.payment.id));
  }
  await writeLink(pass.org, pass.acct, "payment_in", text(payment.Id), { entity: "Payment", qbId: text(payment.Id), syncToken: text(payment.SyncToken), state: "synced", payments: recorded, error: "", warning: "" });
}

/** A bill of ours paid in QuickBooks, recorded here as a payment out on that bill, up to what is still owed on it. */
async function recordQuickBooksBillPayment(pass: Pass, payment: QboEntity) {
  const recorded: string[] = [], applied = await applications(pass, payment, "Bill");
  if (!applied.size) return;
  const ctx = await pass.ctx(), { createDisbursement } = await import("../../payments/storage.js");
  let asked = 0, short = 0;
  for (const [id, amount] of applied) {
    const payable = await readDocument(pass.org, "payment_payables", id).then(view).catch(() => null);
    if (!payable || text(payable.status) === "void") continue; // a receipt sent as a bill has no payable here
    const owed = Math.max(0, Math.round(Number(payable.amount_cents || 0)) - Math.round(Number(payable.paid_cents || 0))), take = Math.min(owed, amount);
    asked += amount; short += amount - take;
    if (!take) continue;
    const number = text(payment.DocNumber);
    const result = await createDisbursement(pass.org, {
      project_id: text(payable.project_id), branch_id: text(payable.branch_id) || "default", payable_ids: [id], amount_cents: take, currency: "USD", paid_at: paidAt(payment), kind: "disbursement",
      method: { type: text(payment.PayType) === "CreditCard" ? "card" : "check", label: `Paid in QuickBooks${number ? ` #${number}` : ""}` },
      notes: "Entered in QuickBooks.", metadata: { source: "quickbooks", quickbooks_bill_payment_id: text(payment.Id), payable_id: id, applied_cents: amount },
    }, ctx);
    recorded.push(text(object(result.disbursement).id));
  }
  if (!asked) return;
  await writeLink(pass.org, pass.acct, "bill_payment_in", text(payment.Id), { entity: "BillPayment", qbId: text(payment.Id), syncToken: text(payment.SyncToken), state: "synced", payments: recorded, error: "",
    warning: short ? `QuickBooks paid ${dollars(short).toFixed(2)} more than was still owed here.` : "" });
}

/**
 * A payment recorded from QuickBooks that was changed there. Removed or voided: taken back here, so the invoice or the
 * bill is owed again. Applied to something else or for another amount: taken back and recorded as it is now.
 */
async function followRecorded(pass: Pass, kind: "payment_in" | "bill_payment_in", row: QboEntity) {
  const link = await readLink(pass.org, pass.acct, kind, text(row.Id));
  if (!link) return;
  const bills = kind === "bill_payment_in", collection = bills ? "payment_disbursements" : "payment_transactions";
  const records = (await Promise.all(array(link.payments).map(id => readDocument(pass.org, collection, text(id)).then(view).catch(() => null)))).filter((r): r is Obj => !!r && !PAYMENT_UNDONE.has(text(r.status)));
  const was = new Map<string, number>();
  for (const r of records) { const m = object(r.metadata), id = text(bills ? m.payable_id : m.invoice_id); was.set(id, (was.get(id) || 0) + Math.round(Number(m.applied_cents ?? r.amount_cents ?? 0))); }
  const is = await applications(pass, row, bills ? "Bill" : "Invoice");
  if (same(was, is)) return;
  const reason = text(row.status) === "Deleted" ? "Deleted in QuickBooks." : is.size ? "Changed in QuickBooks." : "Voided in QuickBooks.";
  const { failRecordedPayment, voidDisbursement } = await import("../../payments/storage.js"), ctx = await pass.ctx();
  for (const r of records) {
    if (bills) await voidDisbursement(pass.org, text(r.id), reason, ctx);
    // `quiet`: a bookkeeper's correction, not a charge that failed, so nothing goes to the customer over it.
    else await failRecordedPayment(pass.org, text(r.id), { status: "voided", reason, quiet: true });
  }
  await writeLink(pass.org, pass.acct, kind, text(row.Id), { payments: [], state: is.size ? "synced" : text(row.status) === "Deleted" ? "deleted" : "voided", syncToken: text(row.SyncToken), warning: "" });
  if (!is.size) return;
  if (bills) await recordQuickBooksBillPayment(pass, row); else await recordQuickBooksPayment(pass, row);
}

// ── The pass ──────────────────────────────────────────────────────────────────

async function runPass(org: string, account: Obj) {
  const acct = text(account.id);
  let current = account;
  if (!object(current.reference).at || Date.now() - Date.parse(text(object(current.reference).at)) > REFERENCE_HOURS * 3600_000)
    current = await refreshReference(org, current).catch(() => current);
  const problems = setupProblems(current);
  // What is missing is worked out whenever the account is read (`problems`), so it goes away once it is chosen.
  if (problems.length) return saveAccount(org, current, { lastError: "", status: "setup", enabled: false, lastSyncAt: now() });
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
  const sentCredits = new Set((await listLinks(org, acct)).filter(l => l.kind === "credit" && l.qbId).map(l => text(l.ourId)));
  const work: Array<() => Promise<unknown>> = [
    ...pass.invoices.filter(i => invoiceEligible(pass, i)).sort((a, b) => text(a.issue_date).localeCompare(text(b.issue_date))).map(i => () => syncInvoice(pass, i)),
    ...transactions.filter(t => text(t.kind) === "customer_payment" && text(t.direction) === "inbound" && text(object(t.metadata).source) !== "quickbooks" && (PAYMENT_DONE.has(text(t.status)) || PAYMENT_UNDONE.has(text(t.status)))).map(t => () => syncPayment(pass, t)),
    ...pass.credits.filter(c => day(c.created_at) >= pass.settings.startDate || sentCredits.has(text(c.id))).map(c => () => syncCredit(pass, c)),
    ...transactions.filter(t => text(t.kind) === "customer_refund").map(t => () => syncRefund(pass, t)),
    ...pass.payouts.filter(p => ["paid", "completed", "arrived"].includes(text(p.status).toLowerCase()) && day(p.arrived_at || p.created_at) >= pass.settings.startDate).map(p => () => syncDeposit(pass, p)),
    ...await costWork(pass),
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
    if (link.state === "unmatched" || link.kind === "credit_use") continue;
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
      return await inOrganizationDays(org, () => runPass(org, account));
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

/**
 * Sends contacts to QuickBooks as customers now, without waiting for an invoice. Each is adopted from the customers
 * already there when one is plainly the same, as in any pass. Answers what became of each.
 */
export async function sendCustomers(ctx: PlatformAuthContext, contactIds: string[]) {
  const account = await requireAccount(ctx.orgId), acct = text(account.id);
  if (!account.enabled || account.status !== "active") throw conflict("quickbooks_paused", "Turn on sending to QuickBooks first.");
  const { readContact } = await import("../../contacts/records.js");
  // The account's own lease, as a pass takes: two writers never send the same customer.
  const ran = await runPlatformTask(`quickbooks:${ctx.orgId}:${acct}`, 0, async () => {
    const pass = await loadPass(ctx.orgId, account, await clientFor(ctx.orgId, account), { records: false });
    const results: Array<{ contactId: string; state: string; qbId: string; error: string }> = [];
    for (const contactId of [...new Set(contactIds)]) {
      const record = await readContact(ctx.orgId, contactId) as unknown as Obj, ourId = text(record.id);
      const link = await readLink(ctx.orgId, acct, "customer", ourId);
      if (link?.state === "failed") await writeLink(ctx.orgId, acct, "customer", ourId, { manual: true });
      try { await ensureCustomer(pass, personFromContact(record)); }
      catch (error) { if (!(error instanceof Waiting)) throw error; }
      const after = await readLink(ctx.orgId, acct, "customer", ourId);
      results.push({ contactId: ourId, state: text(after?.state) || "waiting", qbId: text(after?.qbId), error: text(after?.error) });
    }
    return results;
  });
  if (!ran.ran) throw conflict("quickbooks_syncing", "QuickBooks is syncing right now. Try again in a minute.");
  const latest = await requireAccount(ctx.orgId);
  await saveAccount(ctx.orgId, latest, { counts: await countLinks(ctx.orgId, acct) });
  return ran.value;
}

/** Tries a failed record again on the next pass, now. Without its kind it is found by its id, the refused one first. */
export async function retryRecord(ctx: PlatformAuthContext, kind: string, ourId: string) {
  const account = await requireAccount(ctx.orgId), acct = text(account.id);
  if (!kind) {
    const found = (await listLinks(ctx.orgId, acct)).filter(l => l.ourId === ourId && l.kind !== "credit_use" && l.state !== "unmatched");
    kind = text((found.find(l => l.state === "failed") || found[0])?.kind);
    if (!kind) throw conflict("quickbooks_record", "That record has not been sent to QuickBooks.");
  }
  if (!Object.hasOwn(ENTITY, kind)) throw conflict("quickbooks_kind", "Unknown kind of record.");
  const link = await readLink(ctx.orgId, acct, kind as Kind, ourId);
  if (!link || link.state === "unmatched") throw conflict("quickbooks_record", "That record has not been sent to QuickBooks.");
  await writeLink(ctx.orgId, acct, kind as Kind, ourId, { retryAt: "", manual: true, hash: link.state === "failed" || link.qbDeleted ? "" : link.hash });
  await saveAccount(ctx.orgId, account, { nextSyncAt: now() });
  return { queued: true };
}
