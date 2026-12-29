import type { PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";
import { organizationToday } from "../platform/timezone.js";
import { normalizeScheduleRows, resolveScheduleItems } from "../payments/schedule_terms.js";
import { listProjectDocuments, readDocumentInstance, saveDocumentInstance } from "./storage.js";

/**
 * The project's account, for the production documents that speak about money
 * already agreed: a change order adds to the contract, an invoice bills what
 * is owed, a completion certificate collects what is left.
 *
 * A template opts in by declaring `account: { type: "object", source:
 * "project_account" }`. The account then rides on params.account, read from
 * the project's receivables (what signed documents minted and what payments
 * were applied), together with the few figures each document type derives
 * from it. It is refreshed until the document is sent and frozen from then
 * on, so a sent document keeps the numbers the customer was shown.
 */
export const PROJECT_ACCOUNT_SOURCE = "project_account";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function cents(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function stableId(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 150);
}

/** The receivable an invoice's own charges (not in the contract) become when it is sent. */
export function invoiceChargesObligationId(documentId: string) {
  // A Financials invoice's document is `doc_invoice_<invoice id>` (payments/invoices.ts); its charges carry the invoice's id.
  return `payment_obligation_${stableId(documentId.replace(/^doc_invoice_/, ""))}`;
}

type AccountRow = { id: string; label: string; kind: string; amount_cents: number; paid_cents: number; credited_cents: number; balance_cents: number; retained: boolean; due_rule: string; due_at: string; status: string; due_text: string };

function dueText(row: Omit<AccountRow, "due_text">) {
  if (cleanText(row.status) === "paid") return "Paid";
  const dueAt = cleanText(row.due_at).slice(0, 10);
  if (dueAt) return `Due ${dueAt}`;
  const rule = cleanText(row.due_rule);
  if (rule === "on_receipt") return "Due on receipt";
  if (rule === "on_signature") return "Due at signing";
  if (rule === "project_completion") return "Due on completion";
  if (rule === "on_invoice" || rule === "invoice") return "Due when invoiced";
  return "Not yet scheduled";
}

/** `pick`: which agreement the account is read from (a template's choice, variables/references.ts AGREEMENT_PICKS); "" is all of them together. */
type AccountOptions = { documentId?: string; sourceDocumentId?: string; pick?: string };

/** When a signed document was signed; one that never said is dated from when it went out. */
export function documentSignedAt(document: JsonObject) {
  return cleanText(asObject(document.delivery).signed_at) || cleanText(asObject(document.delivery).sent_at) || cleanText(document.created_at);
}
/** Signed proposals and contracts, the latest signed first. */
function signedAgreements(documents: JsonObject[]) {
  return documents.filter((document) => ["signed", "completed"].includes(cleanText(document.status)) && ["proposal", "contract"].includes(cleanText(document.document_type)))
    .sort((a, b) => documentSignedAt(b).localeCompare(documentSignedAt(a)));
}

/** A signed proposal or contract on the project, for projects whose receivables were never minted. */
async function signedAgreement(orgId: string, projectId: string, options: AccountOptions) {
  const signed = (await listProjectDocuments(orgId, projectId).catch(() => [] as JsonObject[]))
    .filter((document) => ["signed", "completed"].includes(cleanText(document.status)))
    .filter((document) => ["proposal", "contract"].includes(cleanText(document.document_type)));
  return signed.find((document) => cleanText(document.id) === cleanText(options.sourceDocumentId)) || signed[0] || null;
}

/** The one agreement a template's account is about, and the documents whose receivables belong to it: its own and its change orders'. */
async function pickedAgreement(orgId: string, projectId: string, options: AccountOptions) {
  const documents = (await listProjectDocuments(orgId, projectId).catch(() => [] as JsonObject[])).filter((document) => cleanText(document.id) !== cleanText(options.documentId));
  const signed = signedAgreements(documents);
  const [order = "", , type = ""] = cleanText(options.pick).split("_");
  const listed = type ? signed.filter((document) => cleanText(document.document_type) === type) : signed;
  // The agreement this document was made for stays its agreement, whatever is signed later.
  const agreement = signed.find((document) => cleanText(document.id) === cleanText(options.sourceDocumentId)) || (order === "first" ? listed[listed.length - 1] : listed[0]) || null;
  if (!agreement) return null;
  const changes = documents.filter((document) => cleanText(document.document_type) === "change_order" && cleanText(asObject(document.params).source_document_id) === cleanText(agreement.id));
  return { agreement, documentIds: new Set([agreement, ...changes].map((document) => cleanText(document.id))) };
}

export async function agreementTotalCents(orgId: string, document: JsonObject) {
  const { documentCheckoutPricing } = await import("./service.js");
  const params = asObject(document.params);
  const pricing = await documentCheckoutPricing(orgId, document, params, {}).catch(() => null);
  if (!pricing) return cents(params.amount_cents);
  const subtotal = cents(pricing.totals.subtotal_cents) - Math.round(Number(pricing.totals.adjustments_cents || 0));
  return Math.max(0, subtotal + Math.round(subtotal * (Number(params.tax_percent) || 0) / 100)) || cents(params.amount_cents);
}

export async function projectAccount(orgId: string, projectId: string, options: AccountOptions = {}): Promise<JsonObject> {
  const empty: JsonObject = {
    has_contract: false, contract_title: "", contract_document_id: "", contract_cents: 0, change_orders_cents: 0,
    total_cents: 0, paid_cents: 0, credited_cents: 0, balance_cents: 0, schedule: [], bill_options: []
  };
  if (!projectId) return empty;
  const payments = await import("../payments/storage.js");
  const [obligations, schedules] = await Promise.all([
    payments.listProjectObligations(orgId, projectId, { skipFlag: true }).catch(() => [] as JsonObject[]),
    payments.listProjectPaymentSchedules(orgId, projectId, { skipFlag: true }).catch(() => [] as JsonObject[])
  ]);
  const picked = cleanText(options.pick) ? await pickedAgreement(orgId, projectId, options) : null;
  if (cleanText(options.pick) && !picked) return empty;
  const belongs = (item: JsonObject) => !picked || picked.documentIds.has(cleanText(asObject(item.source).id));
  const liveSchedules = new Set(schedules.map((schedule) => cleanText(schedule.id)));
  // The document's own receivables are what it adds to the account, never part of it.
  const rows = obligations
    .filter((item) => cleanText(item.direction || "inbound") !== "outbound" && cleanText(item.status) !== "void")
    .filter((item) => !cleanText(item.schedule_id) || liveSchedules.has(cleanText(item.schedule_id)))
    .filter((item) => !options.documentId || (cleanText(asObject(item.source).id) !== options.documentId && cleanText(item.id) !== invoiceChargesObligationId(options.documentId)))
    .filter(belongs)
    // Dated payments first, then the order they were agreed in.
    .sort((a, b) => (cleanText(a.due_at) || "9999").localeCompare(cleanText(b.due_at) || "9999") || cleanText(a.created_at).localeCompare(cleanText(b.created_at)) || Number(a.sequence || 0) - Number(b.sequence || 0))
    .map((item): AccountRow => {
      const amount = cents(item.amount_cents);
      const settled = Math.min(amount, cents(item.allocated_cents));
      // A credit or a write-off lowers what is owed; it is not a payment.
      const credited = Math.min(settled, cents(item.credited_cents));
      const row = {
        id: cleanText(item.id), label: cleanText(item.label || "Payment"), kind: cleanText(item.kind),
        amount_cents: amount, paid_cents: settled - credited, credited_cents: credited, balance_cents: amount - settled,
        retained: !!cleanText(asObject(item.metadata).retainage_of),
        due_rule: cleanText(item.due_rule), due_at: cleanText(item.due_at), status: cleanText(item.status)
      };
      return { ...row, due_text: dueText(row) };
    });
  if (!rows.length) {
    const agreement = picked ? picked.agreement : await signedAgreement(orgId, projectId, options);
    if (!agreement) return empty;
    const total = await agreementTotalCents(orgId, agreement);
    return { ...empty, has_contract: true, contract_title: cleanText(agreement.title), contract_document_id: cleanText(agreement.id), contract_cents: total, total_cents: total, balance_cents: total };
  }
  const sum = (list: AccountRow[], key: "amount_cents" | "paid_cents" | "credited_cents" | "balance_cents") => list.reduce((total, row) => total + row[key], 0);
  const total = sum(rows, "amount_cents");
  const paid = sum(rows, "paid_cents");
  const changeOrders = sum(rows.filter((row) => row.kind === "change_order"), "amount_cents");
  const base = schedules.find((schedule) => cleanText(schedule.schedule_mode) !== "append" && cleanText(asObject(schedule.source).type) !== "invoice") || schedules[0] || {};
  // Retainage is billed by releasing it (payments/retainage.ts).
  const open = rows.filter((row) => row.balance_cents > 0 && !row.retained);
  return {
    has_contract: true,
    contract_title: cleanText(picked ? picked.agreement.title : base.title),
    contract_document_id: cleanText(picked ? picked.agreement.id : asObject(base.source).id),
    contract_cents: total - changeOrders,
    change_orders_cents: changeOrders,
    total_cents: total,
    paid_cents: paid,
    credited_cents: sum(rows, "credited_cents"),
    balance_cents: sum(rows, "balance_cents"),
    schedule: rows,
    // What an invoice can bill: each open payment, everything that is open, or a payment already paid (an invoice that
    // reads paid in full, GP-104). Billing none of them bills only its own charges (GP-157).
    bill_options: [
      ...open.map((row) => ({ value: row.id, label: row.label, description: row.due_text, price_cents: row.balance_cents })),
      ...(open.length > 1 ? [{ value: "balance", label: "Remaining balance", description: `All ${open.length} open payments`, price_cents: sum(open, "balance_cents") }] : []),
      ...rows.filter((row) => row.balance_cents <= 0 && row.amount_cents > 0).map((row) => ({ value: row.id, label: row.label, description: "Paid", price_cents: row.amount_cents }))
    ]
  };
}

function usesAccount(document: JsonObject) {
  return cleanText(asObject(asObject(document.param_defs).account).source) === PROJECT_ACCOUNT_SOURCE;
}

/** Sent documents keep the account they were sent with. */
function accountFrozen(document: JsonObject) {
  return !["", "draft", "issued"].includes(cleanText(document.status));
}

function lineAmountCents(line: JsonObject) {
  const price = Number(line.unit_price ?? line.unitPrice);
  if (Number.isFinite(price)) return Math.round((Number(line.quantity ?? 1) || 0) * price * 100);
  return Math.round(Number(line.amount_cents) || 0);
}

async function changeOrderFigures(orgId: string, document: JsonObject, params: JsonObject, account: JsonObject) {
  const change = await agreementTotalCents(orgId, { ...document, params });
  const schedule = resolveScheduleItems(normalizeScheduleRows(params.payment_schedule), { total_cents: change });
  return {
    change_cents: change,
    new_total_cents: cents(account.total_cents) + change,
    due_now_cents: schedule.filter((item) => item.due_rule === "on_signature").reduce((total, item) => total + item.amount_cents, 0)
  };
}

function invoiceFigures(params: JsonObject, account: JsonObject) {
  const schedule = asArray(account.schedule).map(asObject);
  const bill = cleanText(params.bill);
  // One payment, several (their ids with commas between, from Financials' invoice form) or everything open but what is held back.
  const chosen = new Set(bill.split(",").map(cleanText));
  const billed = bill === "balance" ? schedule.filter((row) => cents(row.balance_cents) > 0 && row.retained !== true) : schedule.filter((row) => chosen.has(cleanText(row.id)));
  // source_path: a charge on the page is the document's own line, typed over where it shows (documents/inputs.ts).
  const charges = asArray(params.line_items).map(asObject)
    .map((line, index) => ({ source_path: `params.line_items.${index}`, label: cleanText(line.display_name || line.name || line.description) || "Charge", detail: cleanText(line.name || line.display_name) && cleanText(line.description) !== cleanText(line.display_name || line.name) ? cleanText(line.description) : "", amount_cents: lineAmountCents(line) }))
    .filter((line) => line.amount_cents > 0);
  const chargesCents = charges.reduce((total, line) => total + line.amount_cents, 0);
  // An invoice rendered for the Money app arrives with its amount already settled there. An amount this derived itself
  // (it wrote billing.lines beside it) is not settled: an invoice that bills only its charges recomputes it (GP-157).
  const settledByMoney = !bill && params.settled_by === "payments";
  const explicit = settledByMoney || !bill && !Array.isArray(asObject(params.billing).lines) && params.amount_due_cents !== undefined && params.amount_due_cents !== null && params.amount_due_cents !== "";
  // Sales tax (GP-104): on the other charges, unless switched off; one the Money app settled is shown as it was.
  const settledTax = explicit && params.tax_cents !== undefined && params.tax_cents !== null && params.tax_cents !== "";
  const tax = settledTax ? cents(params.tax_cents) : (params.tax_enabled === false ? 0 : Math.round(chargesCents * (Number(params.tax_percent) || 0) / 100));
  // A payment already paid is shown at its amount and owes nothing.
  const paidRows = billed.filter((row) => cents(row.balance_cents) <= 0);
  const lines = [
    ...billed.map((row) => cents(row.balance_cents) <= 0
      ? { label: row.label, detail: "Paid", amount_cents: cents(row.amount_cents) }
      : { label: row.label, detail: cents(row.paid_cents) > 0 ? `Balance of ${cleanText(row.label).toLowerCase()}` : "", amount_cents: cents(row.balance_cents) }),
    ...charges,
    ...(tax > 0 ? [{ label: `Sales tax (${Number(params.tax_percent)}%)`, detail: "", amount_cents: tax }] : [])
  ];
  const billedTotal = lines.reduce((total, line) => total + line.amount_cents, 0);
  const due = billedTotal - paidRows.reduce((total, row) => total + cents(row.amount_cents), 0);
  // Between an invoice's total and what it asks for (payments/retainage.ts, credits.ts): held back, credited, already paid.
  if (settledByMoney && params.render_paid_in_full !== true) {
    const retained = cents(params.retained_cents), credited = cents(params.credited_cents), paid = cents(params.amount_paid_cents);
    if (retained > 0) lines.push({ label: `Retainage held (${Number(params.retainage_percent) || 0}%)`, detail: "Due when released", amount_cents: -retained });
    if (credited > 0) lines.push({ label: "Credit", detail: "", amount_cents: -credited });
    if (paid > 0) lines.push({ label: "Paid", detail: "", amount_cents: -paid });
  }
  const explicitObligations = asArray(asObject(params.billing).obligation_ids).map(cleanText).filter(Boolean);
  // Paid in full (GP-104) only changes how the invoice reads: nothing is owed on it and it says so.
  const paidInFull = params.render_paid_in_full === true;
  const status = typeof params.render_paid_in_full === "boolean"
    ? { status: paidInFull ? "Paid in full" : (cleanText(params.status) === "Paid in full" ? "" : params.status) }
    : {};
  return {
    billing: {
      lines,
      obligation_ids: explicit && explicitObligations.length ? explicitObligations : billed.map((row) => row.id),
      charges_cents: chargesCents + tax,
      total_cents: billedTotal
    },
    amount_due_cents: paidInFull ? 0 : (explicit ? cents(params.amount_due_cents) : due),
    ...status
  };
}

/**
 * Params with the project account and the figures the document type derives
 * from it. Also fills the dates and numbers a new document starts with.
 */
export async function deriveAccountParams(orgId: string, document: JsonObject, paramsValue: JsonObject, options: { creating?: boolean } = {}): Promise<JsonObject> {
  if (!usesAccount(document) || accountFrozen(document)) return paramsValue;
  const params = { ...paramsValue };
  const documentId = cleanText(document.id);
  const projectId = cleanText(document.project_id);
  const account = await projectAccount(orgId, projectId, { documentId, sourceDocumentId: cleanText(params.source_document_id), pick: cleanText(asObject(asObject(document.param_defs).account).pick) });
  params.account = account;
  const type = cleanText(document.document_type);
  if (type === "change_order") {
    if (!cleanText(params.source_document_id) && cleanText(account.contract_document_id)) params.source_document_id = account.contract_document_id;
    if (!cleanText(params.change_date)) params.change_date = await organizationToday(orgId);
    Object.assign(params, await changeOrderFigures(orgId, document, params, account));
  } else if (type === "invoice") {
    if (!cleanText(params.issue_date)) params.issue_date = await organizationToday(orgId);
    if (!cleanText(params.invoice_number)) params.invoice_number = `INV-${cleanText(params.issue_date).replace(/-/g, "").slice(2, 8)}-${documentId.slice(-5).toUpperCase()}`;
    // A new invoice starts from the organization's invoice settings: its due days and its sales tax (GP-104).
    const startsTax = options.creating === true && typeof params.tax_enabled !== "boolean";
    if (!cleanText(params.due_date) || startsTax) {
      const { invoicePaymentSettingsForProject } = await import("../payments/invoices.js");
      const settings = asObject(await invoicePaymentSettingsForProject(orgId, projectId).catch(() => ({})));
      if (!cleanText(params.due_date)) {
        const days = Number(settings.default_due_days) || 0;
        params.due_date = new Date(Date.parse(`${cleanText(params.issue_date)}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
      }
      // The words the organization puts on every invoice.
      if (startsTax && params.notes === undefined && cleanText(settings.note)) params.notes = cleanText(settings.note);
      if (startsTax) {
        // Sales tax turned off for the organization: the invoice has none and does not ask.
        params.sales_tax_available = settings.sales_tax_enabled !== false;
        params.tax_enabled = params.sales_tax_available;
        if (!(Number(params.tax_percent) > 0)) params.tax_percent = Math.min(100, Math.max(0, Number(settings.default_sales_tax_percent) || 0));
      }
    }
    Object.assign(params, invoiceFigures(params, account));
  } else if (type === "completion_certificate") {
    if (!cleanText(params.completed_at)) params.completed_at = await organizationToday(orgId);
    if (!cleanText(params.warranty_start)) params.warranty_start = params.completed_at;
    params.amount_due_cents = params.collect_final_payment === false ? 0 : cents(account.balance_cents);
  }
  return params;
}

/** Freeze the account onto the document as it goes out. */
export async function persistAccountParams(orgId: string, document: JsonObject): Promise<JsonObject> {
  if (!usesAccount(document) || accountFrozen(document)) return document;
  const params = await deriveAccountParams(orgId, document, asObject(document.params));
  if (JSON.stringify(params) === JSON.stringify(document.params)) return document;
  return saveDocumentInstance(orgId, cleanText(document.id), { ...document, params });
}

/**
 * Sending an invoice makes what it bills due: the contract payments it names
 * get the invoice's due date, and its own charges become a receivable.
 */
export async function applyInvoiceOnSend(orgId: string, document: JsonObject, ctx: PlatformAuthContext) {
  if (cleanText(document.document_type) !== "invoice" || !usesAccount(document)) return;
  const params = asObject(document.params);
  const billing = asObject(params.billing);
  const documentId = cleanText(document.id);
  const projectId = cleanText(document.project_id);
  const dueAt = cleanText(params.due_date).slice(0, 10);
  const payments = await import("../payments/storage.js");
  try {
    for (const id of asArray(billing.obligation_ids).map(cleanText).filter(Boolean)) {
      await payments.markPaymentObligationDue(orgId, id, dueAt, documentId, ctx).catch(() => null);
    }
    if (cents(billing.charges_cents) > 0) {
      await payments.ensureInvoiceReceivable(orgId, {
        invoice_id: documentId, project_id: projectId, branch_id: cleanText(document.branch_id), amount_cents: cents(billing.charges_cents),
        due_at: dueAt, label: `Invoice ${cleanText(params.invoice_number)}`.trim(), source: { type: "document", id: documentId }
      }, ctx);
    }
  } catch (error) {
    // Money app off: the invoice still goes out, with nothing behind it to mark due.
    if (cleanText(asObject(error).code) !== "app_flag_disabled") throw error;
  }
}

/**
 * What a payment made from the document pays. `amount_cents` is the open
 * balance of the receivables it bills (null when the document prices its own
 * payment, as a change order does from its schedule); `obligation_ids` are
 * the receivables the payment is applied to; `hold` keeps a payment for
 * receivables that signing has not minted yet.
 */
export type DocumentPaymentTarget = { amount_cents: number | null; obligation_ids: string[]; hold?: boolean; open_cents?: number };

/**
 * The same for an invoice made in the Financials app, or a document that does not read the project's account: a
 * signed contract whose payments were made from its schedule. What was paid any other way (a check, a card in the
 * office, another document) counts, so nobody is asked or charged twice. `open_cents` is the most a contract may still
 * take; the document prices its payment itself. Null when nothing recorded is behind the document.
 */
async function recordedPaymentTarget(orgId: string, document: JsonObject): Promise<DocumentPaymentTarget | null> {
  const documentId = cleanText(document.id);
  const invoiceId = cleanText(asObject(document.metadata).source_invoice_id);
  if (invoiceId) {
    const invoice = await (await import("../payments/invoices.js")).readInvoice(orgId, invoiceId).catch(() => null);
    if (!invoice) return { amount_cents: cents(asObject(document.params).amount_due_cents), obligation_ids: [] };
    const open = asArray(invoice.obligations).map(asObject).filter((item) => !["paid", "void"].includes(cleanText(item.status)));
    return { amount_cents: invoice.render_paid_in_full === true ? 0 : cents(invoice.balance_due_cents), obligation_ids: open.map((item) => cleanText(item.id)) };
  }
  const payments = await import("../payments/storage.js");
  const own = (await payments.listProjectObligations(orgId, cleanText(document.project_id), { skipFlag: true }).catch(() => [] as JsonObject[]))
    .filter((item) => cleanText(item.direction || "inbound") !== "outbound" && cleanText(item.status) !== "void" && cents(item.amount_cents) > 0
      && cleanText(asObject(item.source).type) === "document" && cleanText(asObject(item.source).id) === documentId)
    .sort((left, right) => Number(left.sequence || 0) - Number(right.sequence || 0));
  // The amount its Pay button is for: the one due at signing, else the deposit, else the first (documentPaymentDue).
  const asked = own.find((item) => cleanText(item.due_rule) === "on_signature") || own.find((item) => cleanText(item.kind) === "deposit") || own[0];
  if (!asked) return null;
  const allocated = cents(asked.allocated_cents);
  return { amount_cents: null, obligation_ids: [cleanText(asked.id)], ...(allocated > 0 ? { open_cents: Math.max(0, cents(asked.amount_cents) - allocated) } : {}) };
}

export async function documentPaymentTarget(orgId: string, documentId: string): Promise<DocumentPaymentTarget | null> {
  const document = await readDocumentInstance(orgId, documentId);
  // An invoice made in Financials knows its own balance, whatever its document was saved with.
  if (!usesAccount(document) || cleanText(asObject(document.metadata).source_invoice_id)) return recordedPaymentTarget(orgId, document);
  const type = cleanText(document.document_type);
  const params = asObject(document.params);
  const projectId = cleanText(document.project_id);
  const payments = await import("../payments/storage.js");
  const receivables = (await payments.listProjectObligations(orgId, projectId, { skipFlag: true }).catch(() => [] as JsonObject[]))
    .filter((item) => cleanText(item.direction || "inbound") !== "outbound" && cleanText(item.status) !== "void");
  const open = receivables.filter((item) => cleanText(item.status) !== "paid");
  const balance = (list: JsonObject[]) => list.reduce((total, item) => total + Math.max(0, cents(item.amount_cents) - cents(item.allocated_cents)), 0);
  if (type === "change_order") {
    const own = open.filter((item) => cleanText(asObject(item.source).id) === documentId);
    return { amount_cents: null, obligation_ids: own.map((item) => cleanText(item.id)), hold: !own.length };
  }
  if (type === "invoice") {
    const ids = new Set([...asArray(asObject(params.billing).obligation_ids).map(cleanText), invoiceChargesObligationId(documentId)]);
    const billed = open.filter((item) => ids.has(cleanText(item.id)));
    // Nothing behind the invoice (Money app off): the amount it was sent with stands.
    const tracked = receivables.some((item) => ids.has(cleanText(item.id)));
    return { amount_cents: tracked ? balance(billed) : cents(params.amount_due_cents), obligation_ids: billed.map((item) => cleanText(item.id)) };
  }
  if (type === "completion_certificate") {
    return { amount_cents: receivables.length ? balance(open) : cents(params.amount_due_cents), obligation_ids: open.map((item) => cleanText(item.id)) };
  }
  return null;
}
