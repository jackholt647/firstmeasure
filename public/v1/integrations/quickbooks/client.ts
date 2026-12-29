import { createHash } from "node:crypto";
import { db, list, read, save } from "../storage.js";
import { requestExternal } from "../transport.js";
import { appAccessToken } from "../provider-apps.js";
import type { Obj } from "../contracts.js";

// The QuickBooks Online accounting API (v3), and a sample company that behaves like it for development hosts.
// docs/architecture/quickbooks.md.

export const QBO_MINOR_VERSION = "75";
/** Intuit's API hosts. Tests point them at a local server; nothing else changes them. */
export const QBO_HOSTS = { production: "https://quickbooks.api.intuit.com", sandbox: "https://sandbox-quickbooks.api.intuit.com" };
export type QboEnvironment = keyof typeof QBO_HOSTS;

/** An entity as QuickBooks returns it: always an `Id` and a `SyncToken`, which an update must send back. */
export type QboEntity = Obj & { Id: string; SyncToken: string };

/** The refusals people meet most, in plain words with what to do; anything else stays as QuickBooks says it. */
export function plainRefusal(message: string): string {
  const email = message.match(/Invalid Email Address[\s\S]*?(?:Supplied value:\s*(\S+))?$/i);
  if (email) return `QuickBooks doesn't accept this email address${email[1] ? `: ${email[1]}` : ""}. Correct it on the contact, then try again.`;
  if (/period closed|books (?:are|have been) closed|closing date/i.test(message)) return "The books are closed for this date in QuickBooks. Reopen the period there or change the date here, then try again.";
  if (/Duplicate Document Number/i.test(message)) return "Another record in QuickBooks already has this number. Change one of them, then try again.";
  return message;
}

export class QuickBooksError extends Error {
  constructor(public status: number, public code: string, public detail: string) {
    super(detail || `QuickBooks ${status}${code ? ` (${code})` : ""}`);
  }
  /** Worth trying again later without a change on our side. */
  get transient() { return this.status === 429 || this.status >= 500 || this.code === "network"; }
  get reconnect() { return this.status === 401 || this.code === "oauth_reconnect"; }
}

/** Kinds QuickBooks voids only as an update with `include=void`. */
const VOID_BY_UPDATE = new Set(["Payment", "BillPayment", "SalesReceipt"]);

export type QboClient = {
  companyInfo(): Promise<Obj>;
  /** Every row of a query (paged); `where` is a QuickBooks query condition such as `Active = true`. */
  query(entity: string, where?: string): Promise<QboEntity[]>;
  read(entity: string, id: string): Promise<QboEntity | null>;
  /** Creates; `requestId` makes a retry return the first result instead of a second entity. */
  create(entity: string, body: Obj, requestId: string): Promise<QboEntity>;
  /** A sparse update: only the fields sent change. `body` carries `Id` and `SyncToken`. */
  update(entity: string, body: Obj, requestId: string): Promise<QboEntity>;
  /** Voids a transaction (invoice, payment, bill payment, sales or refund receipt): it stays in the books with a zero amount. */
  void(entity: string, id: string, syncToken: string, requestId: string): Promise<QboEntity>;
  /** Deletes a transaction QuickBooks cannot void (estimate, purchase order, bill, expense). */
  delete(entity: string, id: string, syncToken: string, requestId: string): Promise<QboEntity>;
  /** Entities of these kinds changed since the time (QuickBooks looks back at most 30 days). */
  changes(entities: string[], since: string): Promise<Record<string, QboEntity[]>>;
};

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const path = (entity: string) => entity.toLowerCase();

function fault(status: number, body: string) {
  try {
    const parsed = object(JSON.parse(body));
    const error = object((Array.isArray(object(parsed.Fault).Error) ? object(parsed.Fault).Error : [])[0] || object(parsed.fault).error?.[0]);
    return new QuickBooksError(status, text(error.code), [text(error.Message || error.message), text(error.Detail || error.detail)].filter(Boolean).join(": ").slice(0, 400));
  } catch {
    return new QuickBooksError(status, "", status === 401 ? "QuickBooks sign-in expired." : `QuickBooks answered ${status}.`);
  }
}

export function quickbooksClient(org: string, connectionId: string, realmId: string, environment: QboEnvironment): QboClient {
  const base = `${QBO_HOSTS[environment] || QBO_HOSTS.production}/v3/company/${encodeURIComponent(realmId)}`;
  const call = async (method: string, route: string, params: Record<string, string> = {}, body?: Obj) => {
    const url = new URL(`${base}/${route}`);
    url.searchParams.set("minorversion", QBO_MINOR_VERSION);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    let token: string;
    try { token = await appAccessToken(org, "intuit", connectionId); }
    catch (error) { throw new QuickBooksError(401, "oauth_reconnect", error instanceof Error ? error.message : "Reconnect QuickBooks."); }
    let response;
    try {
      response = await requestExternal(url.href, { method, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), maxBytes: 20_000_000 });
    } catch (error) {
      throw new QuickBooksError(0, "network", error instanceof Error ? error.message.slice(0, 200) : "QuickBooks could not be reached.");
    }
    if (response.status < 200 || response.status >= 300) throw fault(response.status, response.body);
    return object(JSON.parse(response.body || "{}"));
  };
  return {
    async companyInfo() { return object(object(await call("GET", `companyinfo/${encodeURIComponent(realmId)}`)).CompanyInfo); },
    async query(entity, where = "") {
      const rows: QboEntity[] = [];
      for (let start = 1; start < 200_000; start += 1000) {
        const statement = `SELECT * FROM ${entity}${where ? ` WHERE ${where}` : ""} STARTPOSITION ${start} MAXRESULTS 1000`;
        const page = object(object(await call("GET", "query", { query: statement })).QueryResponse)[entity];
        const items = (Array.isArray(page) ? page : []).map(object) as QboEntity[];
        rows.push(...items);
        if (items.length < 1000) break;
      }
      return rows;
    },
    async read(entity, id) {
      try { return object(object(await call("GET", `${path(entity)}/${encodeURIComponent(id)}`))[entity]) as QboEntity; }
      catch (error) { if (error instanceof QuickBooksError && (error.status === 404 || error.code === "610")) return null; throw error; }
    },
    async create(entity, body, requestId) { return object((await call("POST", path(entity), { requestid: requestId }, body))[entity]) as QboEntity; },
    async update(entity, body, requestId) { return object((await call("POST", path(entity), { requestid: requestId }, { ...body, sparse: true }))[entity]) as QboEntity; },
    async void(entity, id, syncToken, requestId) {
      // Money received or paid out is voided through an update; `operation=void` is refused for it (GP-744, seen on Intuit's sandbox).
      const operation: Record<string, string> = VOID_BY_UPDATE.has(entity) ? { operation: "update", include: "void" } : { operation: "void" };
      return object((await call("POST", path(entity), { ...operation, requestid: requestId }, { Id: id, SyncToken: syncToken, ...(VOID_BY_UPDATE.has(entity) ? { sparse: true } : {}) }))[entity]) as QboEntity;
    },
    async delete(entity, id, syncToken, requestId) { return object((await call("POST", path(entity), { operation: "delete", requestid: requestId }, { Id: id, SyncToken: syncToken }))[entity]) as QboEntity; },
    async changes(entities, since) {
      const result: Record<string, QboEntity[]> = Object.fromEntries(entities.map(e => [e, []]));
      const response = object(await call("GET", "cdc", { entities: entities.join(","), changedSince: since }));
      for (const block of Array.isArray(response.CDCResponse) ? response.CDCResponse : [])
        for (const query of Array.isArray(object(block).QueryResponse) ? object(block).QueryResponse : [])
          for (const entity of entities) {
            const rows = object(query)[entity];
            if (Array.isArray(rows)) result[entity]!.push(...rows.map(object) as QboEntity[]);
          }
      return result;
    },
  };
}

// ── Sample company ────────────────────────────────────────────────────────────
//
// QuickBooks' behaviour over stored rows: ids, SyncToken checks, unique display names across customers and vendors,
// request ids that return the first result, sparse updates, LastUpdatedTime for change capture, invoice balances that
// payments reduce. It lets the whole sync run on a development host without an Intuit account. Never production.

const SAMPLE_KIND = "quickbooks-sample";
const NAMED = new Set(["Customer", "Vendor", "Employee"]);

function seed(): Array<[string, Obj]> {
  const account = (Id: string, Name: string, AccountType: string, AccountSubType: string) => ["Account", { Id, Name, AccountType, AccountSubType, Active: true, FullyQualifiedName: Name }] as [string, Obj];
  return [
    account("1", "Sales of Product Income", "Income", "SalesOfProductIncome"),
    account("2", "Services", "Income", "ServiceFeeIncome"),
    account("3", "Undeposited Funds", "Other Current Asset", "UndepositedFunds"),
    account("4", "Business Checking", "Bank", "Checking"),
    account("5", "Merchant Fees", "Expense", "BankCharges"),
    account("6", "Cost of Goods Sold", "Cost of Goods Sold", "SuppliesMaterialsCogs"),
    account("7", "Sales Tax Payable", "Other Current Liability", "SalesTaxPayable"),
    account("8", "Accounts Receivable (A/R)", "Accounts Receivable", "AccountsReceivable"),
    account("9", "Accounts Payable (A/P)", "Accounts Payable", "AccountsPayable"),
    account("10", "Job Expenses", "Cost of Goods Sold", "OtherCostsOfServiceCos"),
    account("11", "Company Credit Card", "Credit Card", "CreditCard"),
    ["Item", { Id: "1", Name: "Services", Type: "Service", Active: true, IncomeAccountRef: { value: "2", name: "Services" } }],
    ["Item", { Id: "2", Name: "Materials", Type: "NonInventory", Active: true, IncomeAccountRef: { value: "1", name: "Sales of Product Income" } }],
    ["Item", { Id: "3", Name: "Sales Tax Collected", Type: "Service", Active: true, IncomeAccountRef: { value: "7", name: "Sales Tax Payable" } }],
    ["TaxCode", { Id: "TAX", Name: "TAX", Active: true, Taxable: true }],
    ["TaxCode", { Id: "NON", Name: "NON", Active: true, Taxable: false }],
    ["PaymentMethod", { Id: "1", Name: "Cash", Type: "NON_CREDIT_CARD", Active: true }],
    ["PaymentMethod", { Id: "2", Name: "Check", Type: "NON_CREDIT_CARD", Active: true }],
    ["PaymentMethod", { Id: "3", Name: "Credit Card", Type: "CREDIT_CARD", Active: true }],
    ["Term", { Id: "1", Name: "Due on receipt", DueDays: 0, Active: true }],
    ["Term", { Id: "2", Name: "Net 30", DueDays: 30, Active: true }],
    // A customer already in the books, so first-connect matching has something to find.
    // A supplier already in the books, so purchase orders to it adopt it rather than make a second vendor.
    ["Vendor", { Id: "1", DisplayName: "Norton Lumber and Building Materials", CompanyName: "Norton Lumber and Building Materials", PrimaryEmailAddr: { Address: "materials@norton.test" }, PrimaryPhone: { FreeFormNumber: "(650) 555-1212" }, Active: true, Balance: 0 }],
    ["Customer", { Id: "1", DisplayName: "Amy's Bird Sanctuary", GivenName: "Amy", FamilyName: "Lauterbach", PrimaryEmailAddr: { Address: "birds@intuit.test" }, PrimaryPhone: { FreeFormNumber: "(650) 555-3311" }, Active: true, Balance: 0, Job: false }],
  ];
}

async function sampleNext(org: string, account: string, entity: string) {
  const key = `${account}:~seq:${entity}`, current = await read(org, SAMPLE_KIND, key);
  const next = Math.max(Number(current?.seq || 0), 100) + 1;
  await save(org, SAMPLE_KIND, key, { seq: next }, current ? Number(current.revision) : 0);
  return String(next);
}
const sampleKey = (account: string, entity: string, id: string) => `${account}:${entity}:${id}`;
function strip(row: Obj): QboEntity {
  const { id: _id, revision: _revision, entity: _entity, ...value } = row;
  return value as QboEntity;
}
export async function seedSampleCompany(org: string, account: string) {
  const stamp = new Date().toISOString();
  for (const [entity, value] of seed()) {
    const key = sampleKey(account, entity, text(value.Id));
    if (!(await read(org, SAMPLE_KIND, key))) await save(org, SAMPLE_KIND, key, { entity, ...value, SyncToken: "0", MetaData: { CreateTime: stamp, LastUpdatedTime: stamp } }, 0);
  }
}
export async function sampleRows(org: string, account: string, entity?: string, options: { deleted?: boolean } = {}) {
  const rows = (await list(org, SAMPLE_KIND)).filter(r => text(r.id).startsWith(`${account}:`) && !text(r.id).includes(":~") && (options.deleted || r.status !== "Deleted"));
  return rows.filter(r => !entity || r.entity === entity).map(r => ({ entity: text(r.entity), ...strip(r) }));
}
export async function clearSampleCompany(org: string, account: string) {
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id LIKE ?").run(org, SAMPLE_KIND, `${account}:%`);
}

function sampleAmounts(entity: string, body: Obj, prior: Obj | null) {
  const lines = Array.isArray(body.Line) ? body.Line.map(object) : [];
  const total = Math.round(lines.reduce((sum, l) => sum + (l.DetailType === "SubTotalLineDetail" ? 0 : Number(l.Amount || 0)), 0) * 100) / 100;
  if (["Invoice", "Estimate", "SalesReceipt", "RefundReceipt", "CreditMemo", "Bill", "Purchase", "PurchaseOrder", "Deposit"].includes(entity) && Array.isArray(body.Line)) {
    const out: Obj = { TotalAmt: total };
    if (entity === "Invoice") out.Balance = Math.round((total - Number(prior?.paid || 0)) * 100) / 100;
    if (entity === "CreditMemo") out.Balance = Math.round((total - Number(prior?.paid || 0)) * 100) / 100;
    if (entity === "Bill") out.Balance = Math.round((total - Number(prior?.paid || 0)) * 100) / 100;
    return out;
  }
  return {};
}

export function sampleClient(org: string, account: string): QboClient {
  const all = async (entity: string, deleted = false) => (await sampleRows(org, account, entity, { deleted })) as QboEntity[];
  const touch = (value: Obj, prior: Obj | null) => {
    const stamp = new Date().toISOString();
    return { ...value, MetaData: { CreateTime: object(prior?.MetaData).CreateTime || stamp, LastUpdatedTime: stamp } };
  };
  const remember = async (requestId: string, entity: string, id: string) => save(org, SAMPLE_KIND, `${account}:~request:${requestId}`, { entity, id }, 0);
  const replay = async (requestId: string) => {
    const seen = await read(org, SAMPLE_KIND, `${account}:~request:${requestId}`);
    return seen ? strip(await read(org, SAMPLE_KIND, sampleKey(account, text(seen.entity), text(seen.id))) || {}) : null;
  };
  const uniqueName = async (entity: string, body: Obj, selfId = "") => {
    if (!NAMED.has(entity) || !text(body.DisplayName)) return;
    const name = text(body.DisplayName).toLowerCase();
    for (const kind of NAMED) for (const row of await all(kind))
      if (row.Id !== selfId || kind !== entity) if (text(row.DisplayName).toLowerCase() === name && row.Active !== false)
        throw new QuickBooksError(400, "6240", `Duplicate Name Exists Error: The name supplied already exists. : Another customer, vendor or employee is already using this name.`);
  };
  const references = async (body: Obj) => {
    for (const email of [body.PrimaryEmailAddr, body.BillEmail, body.POEmail].map(e => text(object(e).Address)))
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new QuickBooksError(400, "2210", `Invalid Email Address format: Email Address does not conform to the syntax rules of RFC 822. Supplied value:${email}`);
    const exists = async (entity: string, id: string) => {
      if (id && !(await read(org, SAMPLE_KIND, sampleKey(account, entity, id)))) throw new QuickBooksError(400, "2500", `Invalid Reference Id: ${entity} ${id} does not exist`);
    };
    for (const line of Array.isArray(body.Line) ? body.Line.map(object) : []) {
      await exists("Item", text(object(object(line.SalesItemLineDetail).ItemRef).value));
      await exists("Item", text(object(object(line.ItemBasedExpenseLineDetail).ItemRef).value));
      await exists("Account", text(object(object(line.DepositLineDetail).AccountRef).value));
      const expense = object(line.AccountBasedExpenseLineDetail);
      await exists("Account", text(object(expense.AccountRef).value));
      await exists("Customer", text(object(expense.CustomerRef).value));
      for (const linked of Array.isArray(line.LinkedTxn) ? line.LinkedTxn.map(object) : [])
        if (["PurchaseOrder", "Estimate"].includes(text(linked.TxnType))) await exists(text(linked.TxnType), text(linked.TxnId));
    }
    for (const field of ["DepositToAccountRef", "AccountRef", "APAccountRef"]) await exists("Account", text(object(body[field]).value));
    await exists("Vendor", text(object(body.VendorRef).value));
    const entity = object(body.EntityRef);
    if (text(entity.value)) await exists(text(entity.type) || "Vendor", text(entity.value));
    await exists("Customer", text(object(body.CustomerRef).value || object(body.ParentRef).value));
  };
  // QuickBooks numbers each transaction line; an update keeps the ids of the lines it sends.
  const numberLines = (body: Obj) => Array.isArray(body.Line)
    ? { Line: body.Line.map((l: Obj, index: number) => ({ ...l, Id: text(l.Id) || String(index + 1) })) } : {};
  // A bill names its purchase order on itself and on each line; with only the lines QuickBooks refuses the bill.
  const purchaseOrders = async (entity: string, body: Obj) => {
    const orders = (rows: unknown) => (Array.isArray(rows) ? rows.map(object) : []).filter(l => l.TxnType === "PurchaseOrder").map(l => text(l.TxnId));
    const onLines = (Array.isArray(body.Line) ? body.Line.map(object) : []).flatMap(l => orders(l.LinkedTxn)), named = orders(body.LinkedTxn);
    if (entity === "Bill" && onLines.some(id => !named.includes(id))) throw new QuickBooksError(400, "6000", "A business validation error has occurred while processing your request: Business Validation Error: Add a line item to continue.");
  };
  const deposited = async (id: string) => (await all("Deposit")).some(d => (Array.isArray(d.Line) ? d.Line.map(object) : []).some(l => (Array.isArray(l.LinkedTxn) ? l.LinkedTxn.map(object) : []).some(t => t.TxnType === "Payment" && text(t.TxnId) === id)));
  /** Payments reduce the invoices they are applied to and use up the credit memos they carry; bill payments reduce bills. */
  const PAYS: Record<string, string[]> = { Payment: ["Invoice", "CreditMemo"], BillPayment: ["Bill"] };
  const applyPayment = async (payment: Obj, sign: 1 | -1, pays: string[]) => {
    const on = (type: string) => (Array.isArray(payment.Line) ? payment.Line.map(object) : []).filter(l => (Array.isArray(l.LinkedTxn) ? l.LinkedTxn.map(object) : []).some(t => t.TxnType === type)).reduce((sum, l) => sum + Number(l.Amount || 0), 0);
    if (sign === 1 && on("CreditMemo") > 0 && on("Invoice") - on("CreditMemo") > Number(payment.TotalAmt || 0) + 0.001) throw new QuickBooksError(400, "6000", "A business validation error has occurred while processing your request: Business Validation Error: The amount applied is more than the payment and its credits.");
    for (const line of Array.isArray(payment.Line) ? payment.Line.map(object) : [])
      for (const linked of Array.isArray(line.LinkedTxn) ? line.LinkedTxn.map(object) : []) {
        const type = text(linked.TxnType);
        if (!pays.includes(type)) continue;
        const key = sampleKey(account, type, text(linked.TxnId)), invoice = await read(org, SAMPLE_KIND, key);
        if (!invoice) throw new QuickBooksError(400, "610", "Object Not Found: what the payment is applied to does not exist.");
        const paid = Math.round((Number(invoice.paid || 0) + sign * Number(line.Amount || 0)) * 100) / 100;
        if (type === "CreditMemo" && sign === 1 && paid > Number(invoice.TotalAmt || 0) + 0.001) throw new QuickBooksError(400, "6000", "A business validation error has occurred while processing your request: Business Validation Error: The credit memo has less left than is applied.");
        const { id: _i, revision, ...rest } = invoice;
        await save(org, SAMPLE_KIND, key, touch({ ...rest, paid, Balance: Math.round((Number(invoice.TotalAmt || 0) - paid) * 100) / 100, SyncToken: String(Number(invoice.SyncToken || 0) + 1) }, invoice), Number(revision));
      }
  };
  return {
    async companyInfo() { return { CompanyName: "Sample Company (FirstMate)", Country: "US", LegalName: "Sample Company" }; },
    async query(entity, where = "") {
      const rows = await all(entity);
      return /Active\s*=\s*true/i.test(where) ? rows.filter(r => r.Active !== false) : rows;
    },
    async read(entity, id) { const row = await read(org, SAMPLE_KIND, sampleKey(account, entity, id)); return row && row.status !== "Deleted" ? strip(row) : null; },
    async create(entity, body, requestId) {
      return db().transaction(async () => {
        const again = await replay(requestId);
        if (again) return again;
        await uniqueName(entity, body);
        await references(body);
        await purchaseOrders(entity, body);
        const id = await sampleNext(org, account, entity);
        const value: Obj = touch({ entity, ...body, ...numberLines(body), ...sampleAmounts(entity, body, null), Id: id, SyncToken: "0", ...(NAMED.has(entity) && body.Active === undefined ? { Active: true } : {}) }, null);
        if (entity === "Invoice" && !value.DocNumber) value.DocNumber = String(1000 + Number(id));
        await save(org, SAMPLE_KIND, sampleKey(account, entity, id), value, 0);
        if (PAYS[entity]) await applyPayment(value, 1, PAYS[entity]!);
        await remember(requestId, entity, id);
        return strip(value);
      }, `quickbooks-sample:${org}:${account}`);
    },
    async update(entity, body, requestId) {
      return db().transaction(async () => {
        const again = await replay(requestId);
        if (again) return again;
        const key = sampleKey(account, entity, text(body.Id)), prior = await read(org, SAMPLE_KIND, key);
        if (!prior) throw new QuickBooksError(400, "610", "Object Not Found");
        if (text(prior.SyncToken) !== text(body.SyncToken)) throw new QuickBooksError(400, "5010", "Stale Object Error: You and someone else are editing the same thing.");
        await uniqueName(entity, { ...prior, ...body }, text(body.Id));
        await references({ ...prior, ...body });
        await purchaseOrders(entity, body);
        const { id: _i, revision, ...rest } = prior, { sparse: _s, ...changes } = body;
        if (PAYS[entity]) await applyPayment(rest, -1, PAYS[entity]!);
        const value = touch({ ...rest, ...changes, ...numberLines(changes), ...sampleAmounts(entity, { ...rest, ...changes }, rest), SyncToken: String(Number(prior.SyncToken || 0) + 1) }, prior);
        await save(org, SAMPLE_KIND, key, value, Number(revision));
        if (PAYS[entity]) await applyPayment(value, 1, PAYS[entity]!);
        await remember(requestId, entity, text(body.Id));
        return strip(value);
      }, `quickbooks-sample:${org}:${account}`);
    },
    async void(entity, id, syncToken, requestId) {
      return db().transaction(async () => {
        const again = await replay(requestId);
        if (again) return again;
        if (entity === "CreditMemo") throw new QuickBooksError(400, "4000", "Unsupported Operation: Operation void is not supported.");
        const key = sampleKey(account, entity, id), prior = await read(org, SAMPLE_KIND, key);
        if (!prior) throw new QuickBooksError(400, "610", "Object Not Found");
        if (text(prior.SyncToken) !== text(syncToken)) throw new QuickBooksError(400, "5010", "Stale Object Error: You and someone else are editing the same thing.");
        const { id: _i, revision, ...rest } = prior;
        if (entity === "Payment" && await deposited(id)) throw new QuickBooksError(400, "6540", "Deposited Transaction cannot be changed: This transaction has been deposited. If you want to change or delete it, you must edit the deposit it appears on and remove it first");
        if (PAYS[entity]) await applyPayment(rest, -1, PAYS[entity]!);
        const value = touch({ ...rest, TotalAmt: 0, Balance: 0, PrivateNote: `Voided${rest.PrivateNote ? ` ${rest.PrivateNote}` : ""}`, Line: PAYS[entity] ? [] : (Array.isArray(rest.Line) ? rest.Line : []).map((l: Obj) => ({ ...l, Amount: 0 })), SyncToken: String(Number(prior.SyncToken || 0) + 1) }, prior);
        await save(org, SAMPLE_KIND, key, value, Number(revision));
        await remember(requestId, entity, id);
        return strip(value);
      }, `quickbooks-sample:${org}:${account}`);
    },
    async delete(entity, id, syncToken, requestId) {
      return db().transaction(async () => {
        const again = await replay(requestId);
        if (again) return again;
        const key = sampleKey(account, entity, id), prior = await read(org, SAMPLE_KIND, key);
        if (!prior) throw new QuickBooksError(400, "610", "Object Not Found");
        if (text(prior.SyncToken) !== text(syncToken)) throw new QuickBooksError(400, "5010", "Stale Object Error: You and someone else are editing the same thing.");
        if (PAYS[entity]) await applyPayment(object(prior), -1, PAYS[entity]!);
        // QuickBooks keeps a deleted transaction out of every list; change data reports it as Deleted.
        const { id: _i, revision, ...rest } = prior;
        const token = String(Number(prior.SyncToken || 0) + 1);
        await save(org, SAMPLE_KIND, key, touch({ ...rest, status: "Deleted", SyncToken: token }, prior), Number(revision));
        await remember(requestId, entity, id);
        return { Id: id, SyncToken: token, status: "Deleted" } as QboEntity;
      }, `quickbooks-sample:${org}:${account}`);
    },
    async changes(entities, since) {
      const after = Date.parse(since);
      const result: Record<string, QboEntity[]> = {};
      for (const entity of entities) result[entity] = (await all(entity, true)).filter(r => Date.parse(text(object(r.MetaData).LastUpdatedTime)) > after);
      return result;
    },
  };
}

/** A stable request id for one write of one record's content, so a retry of the same write is recognised by QuickBooks. */
export function requestIdFor(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 36);
}
