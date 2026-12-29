// QuickBooks Online (integrations/quickbooks/, docs/architecture/quickbooks.md) and the provider-app layer it is built
// on (integrations/provider-apps.ts, docs/architecture/provider-apps.md). Intuit is not called: the organization runs
// on the sample company, which keeps QuickBooks' ids, SyncTokens, unique names, request ids, balances and change data.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import { putProjectContacts } from "./helpers/project-contacts.js";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function sessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...headers, ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {}) } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), token = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || token) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", token || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((token || "").split("=")[1] || csrf);
    }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown): Promise<any> => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-qbo-test-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    INTUIT_WEBHOOK_VERIFIER: "test-verifier" });
  delete process.env.CONNECTIONS_PUBLIC_ORIGIN;
  delete process.env.INTUIT_CLIENT_ID;
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkforceDatabase } = await import("../workforce/storage.js");
  await closeWorkforceDatabase().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof sessionClient>, flags: Record<string, boolean> = { "platform.connections": true, "platform.quickbooks": true }) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "Books Test Org", organization_id: `org_qbo_${suffix}` });
  const orgId = String(data.organization.id);
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, proposals: true, money: true }, money: { invoices: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(orgId, flags);
  return { orgId, userId: String(data.user?.id || data.organization_user?.id || "") };
}
const base = (orgId: string) => `/v1/integrations/organizations/${encodeURIComponent(orgId)}/quickbooks`;
const money = (orgId: string) => `/v1/payments/organizations/${encodeURIComponent(orgId)}`;

test("QuickBooks routes refuse anonymous callers, other organizations and organizations with the switch off", async () => {
  const owner = sessionClient(), other = sessionClient(), anonymous = sessionClient(), off = sessionClient();
  const { orgId } = await register(owner);
  await register(other);
  const routes = [["GET", base(orgId)], ["POST", base(orgId)], ["PATCH", base(orgId)], ["DELETE", base(orgId)], ["POST", `${base(orgId)}/sync`], ["POST", `${base(orgId)}/authorize`],
    ["GET", `${base(orgId)}/records`], ["GET", `${base(orgId)}/customers`], ["GET", `${base(orgId)}/customers/choices?side=contact`], ["POST", `${base(orgId)}/customers/unmatch`], ["POST", `${base(orgId)}/customers/contacts`], ["POST", `${base(orgId)}/customers/send`], ["POST", `${base(orgId)}/matches`], ["GET", `${base(orgId)}/sample/Invoice`], ["GET", `${base(orgId)}/reference`]] as const;
  for (const [method, url] of routes) {
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    assert.equal((await anonymous.raw(method, url, body)).statusCode, 401, `${method} ${url} anonymous`);
    assert.equal((await other.raw(method, url, body)).statusCode, 403, `${method} ${url} another organization`);
  }
  const { orgId: offOrg } = await register(off, { "platform.connections": true, "platform.quickbooks": false });
  const refused = await off.raw("GET", base(offOrg));
  assert.equal(refused.statusCode, 403);
  assert.match(refused.body, /quickbooks/);
  // Signing in to Intuit needs the platform's app (client id, secret) and public origin.
  const unconfigured = await owner.raw("POST", base(orgId), { mode: "quickbooks" });
  assert.equal(unconfigured.statusCode, 409);
  assert.match(unconfigured.body, /not configured/);
  // The app-wide callback needs a live state; a made-up one is refused without touching any organization.
  const callback = await anonymous.raw("GET", "/v1/integrations/apps/intuit/oauth/callback?state=pa_aaaaaaaaaaaaaaaaaaaaaaaaaa&code=x&realmId=123");
  assert.equal(callback.statusCode, 200);
  assert.match(callback.body, /was not connected/);
  // App-wide webhooks are refused without the app's signature.
  const unsigned = await anonymous.raw("POST", "/v1/integrations/apps/intuit/webhook", JSON.stringify({ eventNotifications: [] }), { "content-type": "application/json" });
  assert.equal(unsigned.statusCode, 403);
});

test("the sample company receives customers, projects, invoices, payments, refunds and deposits, and sends balances and payments back", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const projectId = "proj_qbo_roof";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Smith roof", address: "12 Elm St, Springfield, IL 62704" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Pat Smith", email: "pat@example.test", phone: "(555) 010-2000" }]);

  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  assert.equal(account.status, "setup");
  assert.equal(account.companyName, "Sample Company (FirstMate)");
  // Setup guesses from the company's own lists: Undeposited Funds, the bank, merchant fees, the Services and tax items.
  assert.equal(account.settings.accounts.deposit, "3");
  assert.equal(account.settings.accounts.bank, "4");
  assert.equal(account.settings.accounts.fees, "5");
  assert.equal(account.settings.items.sales, "1");
  assert.equal(account.settings.items.tax, "3");
  const reference = (await owner.request("GET", `${base(orgId)}/reference`)).reference;
  assert.ok(reference.accounts.some((a: any) => a.subType === "UndepositedFunds"));

  // Matching offers the customer the books already have when a contact shares its email.
  const { listAllContacts } = await import("../contacts/records.js");
  const { createContact } = await import("../contacts/records.js");
  const amy = await createContact(orgId, { name: "Amy Lauterbach", email: "birds@intuit.test" });
  const offered = await owner.request("GET", `${base(orgId)}/customers?state=to_match`);
  const amyRow = offered.customers.find((row: any) => row.quickbooks.id === "1");
  assert.equal(amyRow.state, "suggested");
  assert.equal(offered.customers[0].state, "suggested", "suggestions come first");
  assert.equal(amyRow.contact.id, amy.id);
  assert.equal(amyRow.reason, "email");
  await owner.request("POST", `${base(orgId)}/matches`, { pairs: [{ quickbooksId: "1", contactId: amy.id }] });
  assert.ok((await listAllContacts(orgId)).length >= 2);

  // An invoice: one charge plus sales tax, marked due so it is a real receivable.
  const created = await owner.request("POST", `${money(orgId)}/projects/${projectId}/invoices`, {
    line_items: [{ type: "manual", description: "Roof replacement", amount_cents: 1_000_000 }], tax_enabled: true, tax_percent: 8.25,
  });
  const due = await owner.request("POST", `${money(orgId)}/invoices/${created.invoice.id}/mark-due`, {});
  assert.equal(due.invoice.status, "due");
  // A check against it, and a card payment refunded in part.
  const check = await owner.request("POST", `${money(orgId)}/payments`, { project_id: projectId, amount_cents: 400_000, method: { type: "check", label: "Check #1042" } });
  const card = await owner.request("POST", `${money(orgId)}/payments`, { project_id: projectId, amount_cents: 200_000, method: { type: "card", label: "Card", last4: "4242" } });
  await owner.request("POST", `${money(orgId)}/payments/${card.payment.id}/refunds`, { amount_cents: 25_000, reason: "Gutter guard not installed" });
  // The processor paid the card payment out, less its fee (a payout is only ever written by the processor's webhooks).
  const { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(orgId, "payment_payouts", { id: "payment_payout_po_1", data: { id: "payment_payout_po_1", provider: "forward", provider_payout_id: "po_1", status: "completed", amount_cents: 194_000, fee_cents: 6_000, currency: "USD", transaction_ids: [card.payment.id], arrived_at: new Date().toISOString(), created_at: new Date().toISOString() } }, { replace: true });

  // Sending cannot start until everything the setup screen asks is chosen; with the guesses it is.
  const enabled = await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01" } });
  assert.equal(enabled.account.enabled, true);
  const synced = (await owner.request("POST", `${base(orgId)}/sync`, {})).account;
  assert.equal(synced.lastError, "", synced.lastError);
  assert.equal(synced.status, "active");

  const books = async (entity: string) => (await owner.request("GET", `${base(orgId)}/sample/${entity}`)).rows as any[];
  const customers = await books("Customer");
  const pat = customers.find(c => c.DisplayName === "Pat Smith");
  assert.ok(pat, "the project's customer was created");
  assert.equal(pat.PrimaryEmailAddr.Address, "pat@example.test");
  assert.equal(pat.BillAddr, undefined);
  const job = customers.find(c => c.Job === true);
  assert.equal(job.DisplayName, "Smith roof");
  assert.equal(job.ParentRef.value, pat.Id, "the project is a sub-customer of its customer");
  assert.equal(job.ShipAddr.City, "Springfield");
  assert.equal(customers.filter(c => c.DisplayName === "Amy's Bird Sanctuary").length, 1, "the matched customer is not duplicated");

  const [invoice] = await books("Invoice");
  assert.equal(invoice.CustomerRef.value, job.Id);
  assert.equal(invoice.DocNumber, due.invoice.invoice_number);
  assert.deepEqual(invoice.BillAddr, { Line1: "Pat Smith", Line2: "12 Elm St", City: "Springfield", CountrySubDivisionCode: "IL", PostalCode: "62704" }, "billed to the person, not only the job");
  assert.equal(invoice.TotalAmt, 10_825, "our tax goes as its own line, so the totals match");
  assert.deepEqual(invoice.Line.map((l: any) => [l.SalesItemLineDetail.ItemRef.value, l.Amount]), [["1", 10_000], ["3", 825]]);

  const payments = await books("Payment");
  const checkPayment = payments.find(p => p.PrivateNote.includes(check.payment.id));
  assert.equal(checkPayment.TotalAmt, 4_000);
  assert.equal(checkPayment.PaymentRefNum, "1042");
  assert.equal(checkPayment.DepositToAccountRef.value, "3");
  assert.equal(checkPayment.Line[0].LinkedTxn[0].TxnId, invoice.Id, "applied to the invoice it paid");
  const cardPayment = payments.find(p => p.PrivateNote.includes(card.payment.id));
  assert.equal(cardPayment.TotalAmt, 2_000);
  assert.match(cardPayment.PrivateNote, /^Pat Smith, Card \(FirstMate /, "says whose payment it is");

  const [refund] = await books("RefundReceipt");
  assert.equal(refund.TotalAmt, 250);
  assert.equal(refund.Line[0].Description, "Refund: Gutter guard not installed");
  assert.equal(refund.DepositToAccountRef.value, "4");

  const [deposit] = await books("Deposit");
  assert.equal(deposit.DepositToAccountRef.value, "4");
  assert.equal(deposit.TotalAmt, 1_940, "the deposit equals what reached the bank");
  assert.deepEqual(deposit.Line.map((l: any) => l.LinkedTxn?.[0]?.TxnId || l.DepositLineDetail.AccountRef.value), [cardPayment.Id, "5"]);

  // The invoice's balance in QuickBooks: 10,825 less the two payments applied to it.
  const records = (await owner.request("GET", `${base(orgId)}/records?kind=invoice`)).records;
  assert.equal(records.length, 1);
  assert.equal(records[0].state, "synced");

  // A second pass writes nothing: nothing changed.
  const before = JSON.stringify(await books("Invoice")) + JSON.stringify(await books("Payment"));
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(JSON.stringify(await books("Invoice")) + JSON.stringify(await books("Payment")), before);

  // A payment entered in QuickBooks against our invoice comes back as a payment taken outside FirstMate.
  const { sampleClient } = await import("../integrations/quickbooks/client.js");
  const sample = sampleClient(orgId, String(account.id));
  const remaining = (await sample.read("Invoice", invoice.Id))!.Balance;
  assert.equal(remaining, 10_825 - 4_000 - 2_000);
  await sample.create("Payment", { CustomerRef: { value: job.Id }, TotalAmt: 1_000, TxnDate: "2026-12-14", PaymentMethodRef: { value: "1", name: "Cash" }, Line: [{ Amount: 1_000, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] }] }, "outside-1");
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const projectPayments = (await owner.request("GET", `${money(orgId)}/projects/${projectId}/payments`)).payments as any[];
  const outside = projectPayments.find(p => p.metadata?.source === "quickbooks");
  assert.ok(outside, "the QuickBooks payment was recorded here");
  assert.equal(outside.amount_cents, 100_000);
  assert.equal(outside.method.type, "cash");
  assert.match(outside.method.label, /Recorded in QuickBooks/);
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal((await owner.request("GET", `${money(orgId)}/projects/${projectId}/payments`)).payments.filter((p: any) => p.metadata?.source === "quickbooks").length, 1, "recorded once");
  assert.equal((await books("Payment")).length, 3, "and not sent back to QuickBooks");

  // Voiding the invoice here voids it there.
  await owner.request("POST", `${money(orgId)}/invoices/${created.invoice.id}/void`, { reason: "Wrong customer" });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const voided = (await books("Invoice"))[0];
  assert.equal(voided.TotalAmt, 0);
  assert.match(voided.PrivateNote, /^Voided/);
});

test("a company without a sales tax item gets one on request, kept as money owed", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  const { clientFor, requireAccount } = await import("../integrations/quickbooks/connection.js");
  const client = await clientFor(orgId, await requireAccount(orgId)), taxItems = async () => (await client.query("Item")).filter((i: any) => /sales tax/i.test(i.Name)) as any[];
  // Intuit's own sandbox company, like most real ones, has no such item: rename the sample company's.
  const [seeded] = await taxItems();
  await client.update("Item", { Id: seeded.Id, SyncToken: seeded.SyncToken, Name: "Delivery" }, "rename-tax-item");
  await owner.request("PATCH", base(orgId), { settings: { items: { tax: "" } } });
  assert.equal((await taxItems()).length, 0);
  const blocked = await owner.raw("PATCH", base(orgId), { enabled: true });
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.body, /sales tax lines/);

  const made = (await owner.request("POST", `${base(orgId)}/tax-item`, {})).account;
  const [item] = await taxItems();
  assert.equal(made.settings.items.tax, item.Id, "the new item is chosen");
  const liability = (await client.read("Account", item.IncomeAccountRef.value)) as any;
  assert.equal(liability.AccountType, "Other Current Liability");
  await owner.request("POST", `${base(orgId)}/tax-item`, {});
  assert.equal((await taxItems()).length, 1, "asked twice, added once");
  assert.equal((await owner.request("PATCH", base(orgId), { enabled: true })).account.status, "active");

  // A choice taken away later stops sending and says why; once it is chosen again nothing is left saying so.
  await owner.request("PATCH", base(orgId), { settings: { items: { tax: "" } } });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const stopped = (await owner.request("GET", base(orgId))).account;
  assert.equal(stopped.status, "setup");
  assert.match(stopped.problems[0], /sales tax lines/);
  await owner.request("POST", `${base(orgId)}/tax-item`, {});
  const fixed = (await owner.request("GET", base(orgId))).account;
  assert.deepEqual([fixed.problems, fixed.lastError], [[], ""]);
});

test("the cost side reaches the sample company: estimates, purchase orders, bills and expenses, each on the job", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const projectId = "proj_qbo_costs", today = new Date().toISOString();
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Garcia roof", address: "9 Oak Ave, Springfield, IL 62704" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Ana Garcia", email: "ana@example.test" }]);
  const { upsertDocument } = await import("../platform/storage.js");
  const { saveDocumentInstance } = await import("../documents/storage.js");

  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  // Setup guesses the cost side from the company's lists: the Services item for estimate lines, Supplies & Materials
  // (cost of goods sold) for orders and bills, Job Expenses for expenses, paid from the bank.
  assert.equal(account.settings.items.estimates, "1");
  assert.equal(account.settings.accounts.purchaseOrders, "6");
  assert.equal(account.settings.accounts.bills, "6");
  assert.equal(account.settings.accounts.expenses, "10");
  assert.equal(account.settings.accounts.expensesPaidFrom, "4");
  // The defaults are the config library's entry, not code.
  assert.deepEqual(account.settings.estimates, { when: "accepted", documentTypes: ["proposal", "change_order"] });
  assert.equal(account.settings.send.purchaseOrders, true);

  // A signed proposal (an estimate), and a draft that is not one yet.
  const proposal = { organization_id: orgId, project_id: projectId, document_type: "proposal", title: "Garcia roof proposal", status: "signed", delivery: { sent_at: today, signed_at: today },
    params: { scope_items: [{ name: "Tear-off", amount_cents: 300_000 }, { name: "Architectural shingles", amount_cents: 700_000 }], tax_percent: 0 }, created_at: today };
  await saveDocumentInstance(orgId, "doc_qbo_proposal", { id: "doc_qbo_proposal", ...proposal });
  await saveDocumentInstance(orgId, "doc_qbo_draft", { id: "doc_qbo_draft", ...proposal, status: "draft", delivery: {} });
  // A material list ordered from Norton (already a vendor in the books, found by its email), with its purchase order number.
  await upsertDocument(orgId, "material_lists", { id: "ml_qbo_shingles", data: { id: "ml_qbo_shingles", project_id: projectId, title: "Shingles", resource_type: "material", status: "ordered", current_items: [] } }, { replace: true });
  await upsertDocument(orgId, "material_orders", { id: "material_order_qbo_1", data: { id: "material_order_qbo_1", project_id: projectId, material_list_id: "ml_qbo_shingles", status: "ordered", ordered_at: today,
    vendor: { name: "Norton Lumber", email: "materials@norton.test" }, title: "Shingles", metadata: { po_number: "PO-1001" },
    items: [{ name: "Shingles", quantity: 30, unit: "bundle", projected_total: 1200 }, { name: "Starter strip", quantity: 2, unit: "bundle", projected_total: 80, quoted_total: 75 }] } }, { replace: true });
  // A generated set's order, kept on the project's materials ledger, to a supplier QuickBooks does not have yet.
  await upsertDocument(orgId, "materials_calculus_ledgers", { id: "ledger_qbo", data: { project_id: projectId, sets: [], deliveries: [], orders: [{ id: "order_qbo_gutters", supplier: "ABC Supply", reference: "Gutters", at: today,
    lines: [{ id: "a1", set_id: "set_gutters", line_id: "l1", quantity: 4, cancelled: 0, received: 0, returned: 0, unit_cost: 25, currency: "USD", line: { name: "Gutter", order_unit: "piece" } }] }] } }, { replace: true });
  // Norton's bill for the shingles, filed under the list; and a crew's labor bill, which is pay and never goes.
  const bill = (await owner.request("POST", `${money(orgId)}/payables`, { project_id: projectId, amount_cents: 127_500, kind: "material_order", due_at: "2030-01-15", notes: "Norton invoice 5521",
    payee_ref: { kind: "manual_payee", name: "Norton Lumber" }, expense_target_keys: ["scope_resource_list:ml_qbo_shingles"] })).payable;
  await owner.request("POST", `${money(orgId)}/payables`, { project_id: projectId, amount_cents: 400_000, kind: "labor", payee_ref: { kind: "manual_payee", name: "Joe's Roofing Crew" } });
  // A receipt from the hardware store, filed under the same list.
  await upsertDocument(orgId, "payment_receipts", { id: "receipt_qbo_1", data: { id: "receipt_qbo_1", project_id: projectId, status: "applied", uploaded_at: today,
    extraction: { vendor_name: "Home Depot", title: "Home Depot #4410", total_cents: 4_599, currency: "USD", document_number: "4410-22" }, attributed_target_keys: ["scope_resource_list:ml_qbo_shingles"] } }, { replace: true });
  // A dumpster paid for (actual entered), and a budget line with nothing spent yet.
  const dumpster = (await owner.request("POST", `${money(orgId)}/projects/${projectId}/expenses`, { title: "Dumpster rental", actual_cents: 35_000 })).expense;
  await owner.request("POST", `${money(orgId)}/projects/${projectId}/expenses`, { title: "Permit", projected_cents: 15_000 });

  await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01" } });
  const synced = (await owner.request("POST", `${base(orgId)}/sync`, {})).account;
  assert.equal(synced.lastError, "", synced.lastError);
  assert.equal(synced.waiting, 0);
  const books = async (entity: string) => (await owner.request("GET", `${base(orgId)}/sample/${entity}`)).rows as any[];
  const job = (await books("Customer")).find(c => c.Job === true && c.DisplayName === "Garcia roof");
  assert.ok(job, "the project is a sub-customer");

  const estimates = await books("Estimate");
  assert.equal(estimates.length, 1, "the draft is not an estimate yet");
  assert.equal(estimates[0].CustomerRef.value, job.Id);
  assert.equal(estimates[0].TxnStatus, "Accepted");
  assert.equal(estimates[0].TotalAmt, 10_000);
  assert.deepEqual(estimates[0].Line.map((l: any) => [l.Description, l.SalesItemLineDetail.ItemRef.value, l.Amount]), [["Tear-off", "1", 3_000], ["Architectural shingles", "1", 7_000]]);

  const vendors = await books("Vendor");
  assert.equal(vendors.filter(v => /Norton/.test(v.DisplayName)).length, 1, "Norton is adopted by its email, not made twice");
  assert.ok(vendors.some(v => v.DisplayName === "ABC Supply"));
  assert.ok(vendors.some(v => v.DisplayName === "Home Depot"));
  assert.ok(!vendors.some(v => /Joe's/.test(v.DisplayName)), "a labor bill is pay and does not go");

  const orders = await books("PurchaseOrder");
  const norton = orders.find(o => o.VendorRef.value === "1");
  assert.equal(norton.DocNumber, "PO-1001");
  assert.equal(norton.TotalAmt, 1_275, "the supplier's quote wins over the projected price");
  for (const line of norton.Line) {
    assert.equal(line.AccountBasedExpenseLineDetail.AccountRef.value, "6");
    assert.equal(line.AccountBasedExpenseLineDetail.CustomerRef.value, job.Id, "every cost line is on the job");
  }
  const gutters = orders.find(o => o.VendorRef.value !== "1");
  assert.equal(gutters.TotalAmt, 100);
  assert.match(gutters.Line[0].Description, /Gutter · 4 piece/);

  const bills = await books("Bill");
  assert.equal(bills.length, 1, "a receipt is already paid, so it is not a bill");
  const nortonBill = bills.find(b => b.VendorRef.value === "1");
  assert.equal(nortonBill.TotalAmt, 1_275);
  assert.equal(nortonBill.DueDate, "2030-01-15");
  assert.equal(nortonBill.Line[0].LinkedTxn[0].TxnId, norton.Id, "the bill names the purchase order it bills");
  assert.equal(nortonBill.Line[0].LinkedTxn[0].TxnType, "PurchaseOrder");
  assert.deepEqual(nortonBill.LinkedTxn, [{ TxnId: norton.Id, TxnType: "PurchaseOrder" }], "and on the bill itself, or QuickBooks refuses it");
  assert.deepEqual(nortonBill.Line.map((l: any) => [l.Amount, l.LinkedTxn[0].TxnLineId]), [[1_200, "1"], [75, "2"]], "a bill for the whole order bills each of its lines");

  const purchases = await books("Purchase");
  assert.equal(purchases.length, 2, "only what was spent goes");
  const rental = purchases.find(p => p.TotalAmt === 350), store = purchases.find(p => p.TotalAmt === 45.99);
  assert.equal(rental.AccountRef.value, "4");
  assert.equal(rental.PaymentType, "Cash");
  assert.equal(rental.Line[0].AccountBasedExpenseLineDetail.AccountRef.value, "10");
  assert.equal(rental.Line[0].AccountBasedExpenseLineDetail.CustomerRef.value, job.Id);
  // The receipt: an expense already paid, to the store, on the job's material costs.
  assert.equal(store.DocNumber, "4410-22");
  assert.equal(store.AccountRef.value, "4");
  assert.equal(vendors.find(v => v.Id === store.EntityRef.value).DisplayName, "Home Depot");
  assert.equal(store.Line[0].AccountBasedExpenseLineDetail.AccountRef.value, "6");
  assert.equal(store.Line[0].AccountBasedExpenseLineDetail.CustomerRef.value, job.Id);

  // The view counts each kind of record.
  for (const kind of ["estimate", "purchase_order", "bill", "receipt", "expense", "vendor"]) assert.ok(synced.counts[kind]?.synced || synced.counts[kind]?.matched, `${kind} is counted`);

  // A second pass writes nothing.
  const snapshot = async () => JSON.stringify(await Promise.all(["Estimate", "PurchaseOrder", "Bill", "Purchase", "Vendor"].map(books)));
  const before = await snapshot();
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal(await snapshot(), before);

  // Removed here, removed there: a voided bill and an archived expense are deleted in QuickBooks.
  await owner.request("DELETE", `${money(orgId)}/payables/${bill.id}`);
  await owner.request("PATCH", `${money(orgId)}/projects/${projectId}/expenses/${dumpster.id}`, { status: "archived" });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  assert.equal((await books("Bill")).length, 0);
  assert.deepEqual((await books("Purchase")).map(p => p.TotalAmt), [45.99]);

  // A cost-side choice left empty holds back only its own records; everything else keeps going.
  await owner.request("PATCH", base(orgId), { settings: { accounts: { expenses: "" } } });
  const state = (await owner.request("GET", base(orgId))).account;
  assert.deepEqual(state.problems, []);
  assert.ok(state.waitingOn.some((w: any) => w.kind === "expenses"));
  await owner.request("POST", `${money(orgId)}/projects/${projectId}/expenses`, { title: "Porta-john", actual_cents: 9_000 });
  const after = (await owner.request("POST", `${base(orgId)}/sync`, {})).account;
  assert.equal(after.status, "active");
  assert.equal(after.enabled, true);
  assert.equal((await books("Purchase")).length, 1, "expenses wait for their account");
});

test("bills are paid in step both ways, and payments changed in QuickBooks are followed here", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const projectId = "proj_qbo_paid";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Lopez roof" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Rosa Lopez", email: "rosa@example.test" }]);
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  assert.equal(account.settings.accounts.billsPaidFrom, "4", "guessed: the bank");
  assert.equal(account.settings.send.billPayments, true);
  await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01" } });
  const { sampleClient } = await import("../integrations/quickbooks/client.js");
  const sample = sampleClient(orgId, String(account.id));
  const sync = async () => { const a = (await owner.request("POST", `${base(orgId)}/sync`, {})).account; assert.equal(a.lastError, "", a.lastError); return a; };
  const books = async (entity: string) => (await owner.request("GET", `${base(orgId)}/sample/${entity}`)).rows as any[];
  const records = async (kind: string) => (await owner.request("GET", `${base(orgId)}/records?kind=${kind}`)).records as any[];
  const payable = async (id: string) => ((await owner.request("GET", `${money(orgId)}/payables`)).payables as any[]).find(p => p.id === id);
  const makeBill = async (cents: number, notes: string) => (await owner.request("POST", `${money(orgId)}/payables`, { project_id: projectId, amount_cents: cents, kind: "material_order", notes, payee_ref: { kind: "manual_payee", name: "ABC Supply" } })).payable;

  // One payment here covers a whole bill and part of the next: QuickBooks gets a payment on each.
  const first = await makeBill(100_000, "Shingles"), second = await makeBill(50_000, "Gutters");
  await owner.request("POST", `${money(orgId)}/disbursements`, { project_id: projectId, amount_cents: 120_000, payable_ids: [first.id, second.id], method: { type: "check", label: "Check #2201" } });
  await sync();
  const bill = async (p: any) => (await books("Bill")).find(b => b.PrivateNote.includes(p.id));
  assert.deepEqual([(await bill(first)).Balance, (await bill(second)).Balance], [0, 300]);
  const paid = await books("BillPayment");
  assert.deepEqual(paid.map(p => [p.TotalAmt, p.PayType, p.CheckPayment.BankAccountRef.value, p.DocNumber]).sort((a, b) => b[0] - a[0]), [[1_000, "Check", "4", "2201"], [200, "Check", "4", "2201"]]);
  await sync();
  assert.equal((await books("BillPayment")).length, 2, "sent once");

  // The rest is paid in QuickBooks: it is paid here too, once, and not sent back.
  const secondBill = await bill(second);
  const outside = await sample.create("BillPayment", { VendorRef: secondBill.VendorRef, PayType: "Check", CheckPayment: { BankAccountRef: { value: "4" } }, DocNumber: "2202", TotalAmt: 300, TxnDate: "2026-12-27", Line: [{ Amount: 300, LinkedTxn: [{ TxnId: secondBill.Id, TxnType: "Bill" }] }] }, "outside-bill-1");
  await sync(); await sync();
  assert.deepEqual([(await payable(second.id)).status, (await payable(second.id)).paid_cents], ["paid", 50_000]);
  assert.equal((await books("BillPayment")).length, 3);
  assert.equal((await records("bill_payment_in"))[0].title, "Bill paid in QuickBooks");
  // Changed there to 100, then deleted: what is owed here follows.
  await sample.update("BillPayment", { Id: outside.Id, SyncToken: (await sample.read("BillPayment", outside.Id))!.SyncToken, TotalAmt: 100, Line: [{ Amount: 100, LinkedTxn: [{ TxnId: secondBill.Id, TxnType: "Bill" }] }] }, "outside-bill-2");
  await sync();
  assert.deepEqual([(await payable(second.id)).status, (await payable(second.id)).paid_cents], ["partially_paid", 30_000]);
  await sample.delete("BillPayment", outside.Id, (await sample.read("BillPayment", outside.Id))!.SyncToken, "outside-bill-3");
  await sync();
  assert.deepEqual([(await payable(second.id)).status, (await payable(second.id)).paid_cents], ["partially_paid", 20_000]);
  assert.equal((await books("BillPayment")).length, 2, "nothing of ours was touched there");

  // The same for a customer's payment entered in QuickBooks.
  const created = await owner.request("POST", `${money(orgId)}/projects/${projectId}/invoices`, { line_items: [{ type: "manual", description: "Roof", amount_cents: 500_000 }], tax_enabled: false });
  await owner.request("POST", `${money(orgId)}/invoices/${created.invoice.id}/mark-due`, {});
  await sync();
  const [invoice] = await books("Invoice");
  const due = async () => ((await owner.request("GET", `${money(orgId)}/projects/${projectId}/invoices`)).invoices as any[])[0].balance_due_cents;
  const entered = await sample.create("Payment", { CustomerRef: invoice.CustomerRef, TotalAmt: 5_000, TxnDate: "2026-12-27", Line: [{ Amount: 5_000, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] }] }, "outside-pay-1");
  await sync();
  assert.equal(await due(), 0);
  await sample.update("Payment", { Id: entered.Id, SyncToken: (await sample.read("Payment", entered.Id))!.SyncToken, TotalAmt: 2_000, Line: [{ Amount: 2_000, LinkedTxn: [{ TxnId: invoice.Id, TxnType: "Invoice" }] }] }, "outside-pay-2");
  await sync();
  assert.equal(await due(), 300_000);
  await sample.void("Payment", entered.Id, (await sample.read("Payment", entered.Id))!.SyncToken, "outside-pay-3");
  await sync();
  assert.equal(await due(), 500_000, "voided there, owed again here");
  await sync();
  assert.equal(await due(), 500_000);

  // Money's mark says what is in QuickBooks, to anyone who sees the money.
  const marks = await owner.request("GET", `${base(orgId)}/marks?ids=invoice:${created.invoice.id},bill:${first.id},invoice:nothing`);
  assert.deepEqual(Object.keys(marks.marks).sort(), [`bill:${first.id}`, `invoice:${created.invoice.id}`].sort());

  // Deleted in QuickBooks by a person: said on the record, left alone by the sync, and sent again only when asked.
  await sample.delete("Invoice", invoice.Id, (await sample.read("Invoice", invoice.Id))!.SyncToken, "outside-inv-1");
  await sync(); await sync();
  assert.equal((await books("Invoice")).length, 0);
  const [gone] = await records("invoice");
  assert.equal(gone.gone, true);
  assert.match(gone.warning, /Deleted in QuickBooks/);
  await owner.request("POST", `${base(orgId)}/records/invoice/${gone.id}/retry`, {});
  await sync();
  const [again] = await books("Invoice");
  assert.equal(again.TotalAmt, 5_000);
  assert.equal((await records("invoice"))[0].warning, "");
});

test("credits, write-offs and retainage leave QuickBooks owing what we say is due, and a bill goes with its own fields", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const projectId = "proj_qbo_credit";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Nguyen roof" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Kim Nguyen", email: "kim@example.test" }]);
  const { account } = await owner.request("POST", base(orgId), { mode: "sample" });
  await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01" } });
  const { sampleClient } = await import("../integrations/quickbooks/client.js");
  const sample = sampleClient(orgId, String(account.id));
  const sync = async () => { const a = (await owner.request("POST", `${base(orgId)}/sync`, {})).account; assert.equal(a.lastError, "", a.lastError); };
  const books = async (entity: string) => (await owner.request("GET", `${base(orgId)}/sample/${entity}`)).rows as any[];
  const records = async (kind: string) => (await owner.request("GET", `${base(orgId)}/records?kind=${kind}`)).records as any[];
  const issue = async (cents: number, extra: Record<string, unknown> = {}) => {
    const { invoice } = await owner.request("POST", `${money(orgId)}/projects/${projectId}/invoices`, { line_items: [{ type: "manual", description: "Roof", amount_cents: cents }], ...extra });
    return (await owner.request("POST", `${money(orgId)}/invoices/${invoice.id}/mark-due`, {})).invoice;
  };
  const ours = async (id: string) => (await owner.request("GET", `${money(orgId)}/invoices/${id}`)).invoice.balance_due_cents / 100;
  const theirs = async (invoice: any) => (await books("Invoice")).find(i => i.DocNumber === invoice.invoice_number);
  const agrees = async (invoice: any, balance: number) => assert.deepEqual([await ours(invoice.id), (await theirs(invoice)).Balance], [balance, balance]);

  // A credit on a taxed invoice takes its part of the tax back too.
  const taxed = await issue(100_000, { tax_enabled: true, tax_percent: 10 });
  const credit = (await owner.request("POST", `${money(orgId)}/credits`, { kind: "credit", invoice_id: taxed.id, amount_cents: 22_000, reason: "Late start" })).credit;
  await sync();
  await agrees(taxed, 880);
  const [memo] = await books("CreditMemo");
  assert.deepEqual([memo.TotalAmt, memo.Balance, memo.Line.map((l: any) => [l.SalesItemLineDetail.ItemRef.value, l.Amount])], [220, 0, [["1", 200], ["3", 20]]]);
  await sync();
  assert.deepEqual([(await books("CreditMemo")).length, (await books("Payment")).length], [1, 1], "sent once");
  assert.equal((await owner.request("GET", `${money(orgId)}/projects/${projectId}/payments`)).payments.length, 0, "a credit never comes back as money received");
  const row = (await records("credit"))[0];
  assert.deepEqual([row.id, row.title, row.state, row.amountCents], [credit.id, "Credit", "synced", 22_000]);

  // A write-off closes the rest; voiding it owes the rest again, on both sides.
  const writeoff = (await owner.request("POST", `${money(orgId)}/credits`, { kind: "writeoff", invoice_id: taxed.id, reason: "Not collectable" })).credit;
  await sync();
  await agrees(taxed, 0);
  await owner.request("POST", `${money(orgId)}/credits/${writeoff.id}/void`, {});
  await sync();
  await agrees(taxed, 880);
  assert.equal((await books("CreditMemo")).length, 1);

  // A project's credit waits as an open credit memo until it is used on an invoice.
  const open = (await owner.request("POST", `${money(orgId)}/credits`, { kind: "credit", project_id: projectId, amount_cents: 5_000 })).credit;
  await sync();
  assert.equal((await books("CreditMemo")).find(m => m.PrivateNote.includes(open.id)).Balance, 50);
  const plain = await issue(40_000);
  await owner.request("POST", `${money(orgId)}/credits/${open.id}/apply`, { invoice_id: plain.id, amount_cents: 3_000 });
  await sync();
  await agrees(plain, 370);
  assert.equal((await books("CreditMemo")).find(m => m.PrivateNote.includes(open.id)).Balance, 20);

  // Money given back that is no longer owed is one refund there, never a credit as well: income comes down once.
  const finished = await issue(60_000), memos = (await books("CreditMemo")).length;
  const paid = (await owner.request("POST", `${money(orgId)}/payments`, { project_id: projectId, amount_cents: 60_000, method: { type: "check" }, allocation_obligation_ids: finished.obligation_ids })).payment;
  await owner.request("POST", `${money(orgId)}/payments/${paid.id}/refunds`, { amount_cents: 15_000, reason: "Gutter left out", credit_invoices: true });
  await sync();
  await agrees(finished, 0);
  assert.deepEqual([(await books("RefundReceipt")).map(r => r.TotalAmt), (await books("CreditMemo")).length], [[150], memos]);

  // Retainage: due without it, and billed in full by the invoice that releases it.
  await owner.request("PUT", `${money(orgId)}/projects/${projectId}/retainage`, { retainage_percent: 10 });
  const held = await issue(200_000);
  await sync();
  await agrees(held, 1_800);
  assert.equal((await records("invoice")).find(r => r.id === held.id).warning, "", "the totals agree");
  const released = (await owner.request("POST", `${money(orgId)}/projects/${projectId}/retainage/release`, {})).invoice;
  await sync();
  await agrees(released, 200);

  // A vendor bill with its own date, number and due date; one refused is sent again by its id alone.
  const { bill } = await owner.request("POST", `${money(orgId)}/bills`, { vendor: { name: "Summit Supply" }, amount_cents: 45_000, bill_number: "SS-104", bill_date: "2026-03-02", due_date: "2026-04-01", memo: "Shingles", project_id: projectId });
  await sync();
  const [sent] = await books("Bill");
  assert.deepEqual([sent.TxnDate, sent.DueDate, sent.DocNumber, sent.TotalAmt, sent.Line[0].Description], ["2026-03-02", "2026-04-01", "SS-104", 450, "Shingles"]);
  await owner.request("PATCH", `${money(orgId)}/bills/${bill.id}`, { due_date: "2026-04-15", bill_number: "SS-104-A" });
  await sync();
  assert.deepEqual([(await books("Bill"))[0].DueDate, (await books("Bill"))[0].DocNumber], ["2026-04-15", "SS-104-A"]);

  // An expense goes on the day it was paid, to whom it was paid; without a project it is on no job.
  const { expense } = await owner.request("POST", `${money(orgId)}/expenses`, { amount_cents: 6_400, vendor: { name: "Corner Hardware" }, expense_date: "2026-03-20", memo: "Drill bits" });
  await sync();
  const [bought] = await books("Purchase"), payee = (await books("Vendor")).find(row => row.Id === bought.EntityRef.value);
  assert.deepEqual([bought.TxnDate, bought.TotalAmt, payee.DisplayName, bought.Line[0].Description], ["2026-03-20", 64, "Corner Hardware", "Drill bits"]);
  await owner.request("POST", `${money(orgId)}/expenses/${expense.id}/void`, {});
  await sync();
  assert.equal((await books("Purchase")).filter(row => row.Id === bought.Id).length, 0, "a voided one is taken out");
  await sample.delete("CreditMemo", memo.Id, (await sample.read("CreditMemo", memo.Id))!.SyncToken, "outside-memo-1");
  await sync();
  assert.equal((await records("credit")).find(r => r.id === credit.id).gone, true);
  const retried = await owner.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action: "quickbooks.records.retry", target: { scope: "organization", organizationId: orgId }, input: { record_id: credit.id }, idempotencyKey: "retry-credit" });
  assert.equal(retried.value.queued, true);
  await sync();
  await agrees(taxed, 880);
  assert.equal((await records("credit")).find(r => r.id === credit.id).gone, false);
});

test("an order QuickBooks already billed keeps its lines, and a supplier's unpaid invoice filed as a receipt is a bill", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  const projectId = "proj_qbo_orders", today = new Date().toISOString();
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Kim roof" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Jin Kim" }]);
  const { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(orgId, "material_lists", { id: "ml_kim", data: { id: "ml_kim", project_id: projectId, title: "Roof", resource_type: "material", status: "ordered", current_items: [] } }, { replace: true });
  const order = (items: any[], metadata: any = {}) => upsertDocument(orgId, "material_orders", { id: "order_kim", data: { id: "order_kim", project_id: projectId, material_list_id: "ml_kim", status: "ordered", ordered_at: today, vendor: { name: "ABC Supply" }, metadata: { po_number: "PO-7", ...metadata }, items } }, { replace: true });
  await order([{ name: "Shingles", quantity: 1, quoted_total: 200 }, { name: "Nails", quantity: 1, quoted_total: 50 }]);
  await upsertDocument(orgId, "payment_receipts", { id: "receipt_kim", data: { id: "receipt_kim", project_id: projectId, status: "applied", uploaded_at: today,
    extraction: { document_kind: "invoice", vendor_name: "ABC Supply", title: "ABC invoice 88", total_cents: 30_000, currency: "USD", due_date: "2030-02-01" }, attributed_target_keys: ["scope_resource_list:ml_kim"] } }, { replace: true });
  await owner.request("POST", base(orgId), { mode: "sample" });
  await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01" } });
  const sync = () => owner.request("POST", `${base(orgId)}/sync`, {});
  const books = async (entity: string) => (await owner.request("GET", `${base(orgId)}/sample/${entity}`)).rows as any[];
  await sync();
  const [bill] = await books("Bill");
  assert.deepEqual(bill.Line.map((l: any) => [l.Amount, l.LinkedTxn?.[0]?.TxnLineId || ""]), [[200, "1"], [50, "2"], [50, ""]], "what is above the order is a line of its own");
  assert.equal((await books("Purchase")).length, 0);
  await order([{ name: "Shingles, darker", quantity: 1, quoted_total: 200 }, { name: "Nails", quantity: 1, quoted_total: 50 }]);
  await sync();
  const [po] = await books("PurchaseOrder");
  assert.match(po.Line[0].Description, /darker/);
  assert.deepEqual(po.Line.map((l: any) => l.Id), ["1", "2"]);
  // Its document is made afterwards, with prices off: still the same order there, at what the order costs.
  const { saveDocumentInstance } = await import("../documents/storage.js");
  await saveDocumentInstance(orgId, "doc_kim_po", { id: "doc_kim_po", organization_id: orgId, project_id: projectId, document_type: "purchase_order", title: "PO-7", status: "draft", created_at: today,
    params: { po_number: "PO-7", supplier: { name: "ABC Supply" }, lines: [{ name: "Shingles", quantity: 1, total_cents: null }, { name: "Nails", quantity: 1, total_cents: null }] } });
  await order([{ name: "Shingles", quantity: 1, quoted_total: 210 }, { name: "Nails", quantity: 1, quoted_total: 50 }], { po_document_id: "doc_kim_po" });
  await sync(); await sync();
  assert.deepEqual((await books("PurchaseOrder")).map(o => [o.Id, o.TotalAmt]), [[po.Id, 260]]);
  // No prices anywhere: it goes, and the record says why it is 0.
  await order([{ name: "Shingles", quantity: 1 }, { name: "Nails", quantity: 1 }], { po_document_id: "doc_kim_po" });
  await sync(); await sync();
  const orders = (await owner.request("GET", `${base(orgId)}/records?kind=purchase_order`)).records;
  assert.equal(orders.length, 1);
  assert.match(orders[0].warning, /no prices/);
});

test("an invoice for an amount that is due goes as Finance shows it, with nobody marking it; a real draft waits", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  await owner.request("POST", base(orgId), { mode: "sample" });
  await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01" } });
  const projectId = "proj_qbo_deposit";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Hart roof" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Olive Hart" }]);
  const { saveObligation } = await import("../payments/storage.js");
  const owed = { project_id: projectId, direction: "inbound", allocated_cents: 0, currency: "USD", status: "scheduled", source: { type: "proposal", id: "prop_hart" } };
  await saveObligation(orgId, { ...owed, id: "obl_deposit", label: "Deposit", amount_cents: 420_000, due_at: new Date(Date.now() - 3_600_000).toISOString() });
  await saveObligation(orgId, { ...owed, id: "obl_final", label: "Final payment", amount_cents: 980_000, due_at: "" });
  const invoice = async (id: string) => (await owner.request("POST", `${money(orgId)}/projects/${projectId}/invoices`, { obligation_ids: [id], tax_enabled: false })).invoice;
  const deposit = await invoice("obl_deposit"), final = await invoice("obl_final");
  const shown = (await owner.request("GET", `${money(orgId)}/projects/${projectId}/invoices`)).invoices as any[];
  assert.equal(shown.find(i => i.id === deposit.id).status, "due");
  assert.equal(shown.find(i => i.id === final.id).status, "draft");
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const records = (await owner.request("GET", `${base(orgId)}/records`)).records as any[];
  const sent = records.find(r => r.id === deposit.id), held = records.find(r => r.id === final.id);
  assert.equal(sent.state, "synced");
  assert.equal(sent.status, "due");
  assert.equal(sent.qbBalance, 4200);
  assert.equal(held.state, "not_sent");
  assert.match(held.reason, /Still a draft/);
});

test("a record QuickBooks refuses is kept with its reason and retried without holding up the rest", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  await owner.request("POST", base(orgId), { mode: "sample" });
  // An item the company does not have: QuickBooks refuses the invoice lines that name it.
  await owner.request("PATCH", base(orgId), { enabled: true, settings: { startDate: "2020-01-01", items: { sales: "999" } } });
  const projectId = "proj_qbo_refused";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Jones siding" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Lee Jones" }]);
  const created = await owner.request("POST", `${money(orgId)}/projects/${projectId}/invoices`, { line_items: [{ type: "manual", description: "Siding", amount_cents: 500_000 }], tax_enabled: false });
  await owner.request("POST", `${money(orgId)}/invoices/${created.invoice.id}/mark-due`, {});
  const synced = (await owner.request("POST", `${base(orgId)}/sync`, {})).account;
  assert.equal(synced.lastError, "", "one refused record does not fail the pass");
  let records = (await owner.request("GET", `${base(orgId)}/records`)).records as any[];
  const failed = records.find(r => r.kind === "invoice");
  assert.equal(failed.state, "failed");
  assert.match(failed.error, /Invalid Reference Id/);
  assert.ok(records.some(r => r.kind === "customer" && r.state === "synced"), "its customer still went");
  assert.equal(synced.counts.invoice.failed, 1);
  // Fixed in setup and retried now, it goes.
  await owner.request("PATCH", base(orgId), { settings: { items: { sales: "1" } } });
  await owner.request("POST", `${base(orgId)}/records/invoice/${failed.id}/retry`, {});
  await owner.request("POST", `${base(orgId)}/sync`, {});
  records = (await owner.request("GET", `${base(orgId)}/records?kind=invoice`)).records as any[];
  assert.equal(records[0].state, "synced");
  assert.equal(records[0].error, "");
  assert.equal(((await owner.request("GET", `${base(orgId)}/sample/Invoice`)).rows as any[]).length, 1);
  // An invoice whose customer was refused is not said to be on its way: it names what holds it up.
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/proj_qbo_held`, { data: { id: "proj_qbo_held", title: "Marlow repair" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, "proj_qbo_held", [{ primary: true, name: "Lee Marlow", email: "lee.marlow@example" }]);
  const held = await owner.request("POST", `${money(orgId)}/projects/proj_qbo_held/invoices`, { line_items: [{ type: "manual", description: "Repair", amount_cents: 45_000 }], tax_enabled: false });
  await owner.request("POST", `${money(orgId)}/invoices/${held.invoice.id}/mark-due`, {});
  await owner.request("POST", `${base(orgId)}/sync`, {});
  records = (await owner.request("GET", `${base(orgId)}/records?project_id=proj_qbo_held`)).records as any[];
  assert.match(records.find(r => r.kind === "invoice").reason, /Waits for its customer/);
  assert.match(((await owner.request("GET", `${base(orgId)}/records?kind=customer&state=attention`)).records as any[])[0].error, /^QuickBooks doesn't accept this email address: lee\.marlow@example\. Correct it on the contact/);
  // Corrected on the contact and tried again: the customer goes, and the invoice issued with the old address goes with it.
  const lee = (await (await import("../contacts/records.js")).listAllContacts(orgId)).find((c: any) => c.name === "Lee Marlow") as any;
  await owner.request("PATCH", `/v1/platform/organizations/${orgId}/contacts/${lee.id}`, { email: "lee.marlow@example.test", emails: ["lee.marlow@example.test"] });
  const failedCustomer = ((await owner.request("GET", `${base(orgId)}/records?kind=customer&state=attention`)).records as any[])[0];
  await owner.request("POST", `${base(orgId)}/records/customer/${failedCustomer.id}/retry`, {});
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const sentHeld = ((await owner.request("GET", `${base(orgId)}/records?project_id=proj_qbo_held`)).records as any[]).find(r => r.kind === "invoice");
  assert.equal(sentHeld.state, "synced", sentHeld.error);
  const heldThere = ((await owner.request("GET", `${base(orgId)}/sample/Invoice`)).rows as any[]).find(i => i.Id === sentHeld.qbId);
  assert.equal(heldThere.BillEmail.Address, "lee.marlow@example.test");
});

test("customers are matched by hand, unmatched, added as contacts and sent; records say where each one stands", async () => {
  const owner = sessionClient();
  const { orgId } = await register(owner);
  await owner.request("POST", base(orgId), { mode: "sample" });
  const { createContact, readContact } = await import("../contacts/records.js");
  const { clientFor, requireAccount } = await import("../integrations/quickbooks/connection.js");
  const client = await clientFor(orgId, await requireAccount(orgId));
  const made = await client.create("Customer", { DisplayName: "Harbor Dental", GivenName: "Dana", FamilyName: "Reed", CompanyName: "Harbor Dental", PrimaryEmailAddr: { Address: "dana@harbor.test" }, PrimaryPhone: { FreeFormNumber: "(555) 010-7788" }, BillAddr: { Line1: "4 Pier Rd", City: "Salem", CountrySubDivisionCode: "MA", PostalCode: "01970" } }, "harbor");
  const wrong = await createContact(orgId, { name: "Harbor Dental" }), right = await createContact(orgId, { name: "Dr. Reed", email: "reed@example.test" });
  const list = (query = "") => owner.request("GET", `${base(orgId)}/customers?${query}`);

  // Suggested by name, searched by the email QuickBooks holds; any other contact can be chosen instead.
  const [suggested] = (await list("text=dana%40harbor&refresh=true")).customers;
  assert.deepEqual([suggested.state, suggested.reason, suggested.contact.id], ["suggested", "name", wrong.id]);
  const choices = (await owner.request("GET", `${base(orgId)}/customers/choices?side=contact&text=reed`)).choices;
  assert.deepEqual(choices.map((c: any) => c.id), [right.id]);
  await owner.request("POST", `${base(orgId)}/matches`, { pairs: [{ quickbooksId: made.Id, contactId: wrong.id }] });
  const pairRow = (await list(`contact_id=${wrong.id}`)).customers[0];
  assert.deepEqual([pairRow.state, pairRow.canUnmatch], ["matched", true]);
  // Undone, the same pair is not offered or made again; then matched to the right contact.
  await owner.request("POST", `${base(orgId)}/customers/unmatch`, { contactId: wrong.id });
  const open = (await list("text=harbor&state=to_match")).customers[0];
  assert.deepEqual([open.state, open.contact], ["quickbooks_only", null]);
  await owner.request("POST", `${base(orgId)}/matches`, { pairs: [{ quickbooksId: made.Id, contactId: right.id }] });

  // A customer only in QuickBooks becomes a contact, with what QuickBooks holds.
  const walkIn = await client.create("Customer", { DisplayName: "Ray Cole", GivenName: "Ray", FamilyName: "Cole", PrimaryPhone: { FreeFormNumber: "(555) 010-3344" } }, "ray");
  const { added } = await owner.request("POST", `${base(orgId)}/customers/contacts`, { quickbooksIds: [walkIn.Id] });
  const ray = await readContact(orgId, added[0].contactId);
  assert.equal(ray.name, "Ray Cole");
  assert.equal((await owner.raw("POST", `${base(orgId)}/customers/contacts`, { quickbooksIds: [walkIn.Id] })).statusCode, 409, "added once");

  // Sending a contact waits for sending to be on; then it is a customer there, and the unmatched pair stays apart.
  assert.equal((await owner.raw("POST", `${base(orgId)}/customers/send`, { contactIds: [wrong.id] })).statusCode, 409);
  await owner.request("PATCH", base(orgId), { enabled: true });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  const { results } = await owner.request("POST", `${base(orgId)}/customers/send`, { contactIds: [wrong.id] });
  assert.equal(results[0].state, "synced");
  assert.notEqual(results[0].qbId, made.Id);
  assert.equal((await owner.raw("POST", `${base(orgId)}/customers/unmatch`, { contactId: wrong.id })).statusCode, 409, "a customer we made is not unmatched");
  assert.equal((await list(`contact_id=${wrong.id}`)).customers[0].canUnmatch, false);
  const counts = (await list()).counts;
  assert.equal(counts.all, counts.matched + counts.suggested + counts.quickbooks_only + counts.here_only);

  // Records: a draft says why it is not there, a dated-before one too, and one issued now goes with the next sync.
  const projectId = "proj_qbo_states";
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Reed clinic" }, metadata: { kind: "platform_project" } });
  await putProjectContacts(owner, orgId, projectId, [{ primary: true, name: "Pat Lane", email: "pat.lane@example.test" }]);
  const invoice = (await owner.request("POST", `${money(orgId)}/projects/${projectId}/invoices`, { line_items: [{ type: "manual", description: "Roof", amount_cents: 120_000 }], tax_enabled: false })).invoice;
  const find = async () => (await owner.request("GET", `${base(orgId)}/records?record_id=${invoice.id}`)).records[0];
  let record = await find();
  assert.equal(record.state, "not_sent");
  assert.match(record.reason, /draft/i);
  await owner.request("POST", `${money(orgId)}/invoices/${invoice.id}/mark-due`, {});
  assert.equal((await find()).state, "waiting");
  await owner.request("PATCH", base(orgId), { settings: { startDate: "2090-01-01" } });
  assert.match((await find()).reason, /Dated before 2090-01-01/);
  await owner.request("PATCH", base(orgId), { settings: { startDate: "2020-01-01" } });
  await owner.request("POST", `${base(orgId)}/sync`, {});
  record = await find();
  assert.deepEqual([record.state, record.projectName, record.contactName, record.amountCents], ["synced", "Reed clinic", "Pat Lane", 120_000]);
  const page = await owner.request("GET", `${base(orgId)}/records?kind=invoice&state=connected&text=reed+clinic&limit=1`);
  assert.deepEqual([page.total, page.counts.kinds.invoice.total, page.counts.states.connected], [1, 1, 1]);
  assert.equal((await owner.request("GET", `${base(orgId)}/records?kind=invoice&state=attention`)).total, 0);
  assert.equal((await owner.raw("GET", `${base(orgId)}/records?kind=nonsense`)).statusCode, 400);

  // The assistant and widgets read the same lists through the published data, and the workspace's tool filters them.
  const read = (name: string, args: unknown) => owner.request("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "quickbooks", export: name, target: { scope: "organization", organizationId: orgId }, args });
  const published = JSON.stringify(await read("records", { kind: "invoice", record_id: invoice.id }));
  assert.match(published, /"state":"synced"/);
  assert.match(JSON.stringify(await read("customers", { contact_id: right.id })), /"state":"matched"/);
  const status = JSON.stringify(await read("status", undefined));
  assert.match(status, /"connected":true/);
  assert.doesNotMatch(status, /token|secret/i);
  const { quickbooksTools, QUICKBOOKS_FLOW_ID } = await import("../integrations/quickbooks/flow.js");
  const tool = quickbooksTools[0]!;
  const run = (subject: string) => ({ orgId, subjectId: subject, settings: {}, scratch: {} as any, renders: [] as any[], widgetRenders: [] as any[] }) as any;
  assert.equal(typeof tool.gate!(run("general")), "string", "only in its own workspace");
  const here = run(`agentic-flow:${QUICKBOOKS_FLOW_ID}:u1.quickbooks`);
  assert.equal(tool.gate!(here), true);
  const shown = await tool.execute(here, { view: "records", kind: "invoice", state: "connected" }) as any;
  assert.deepEqual([shown.shown, shown.filters], ["records", { kind: "invoice", state: "connected" }]);
  assert.match(JSON.stringify(here), /"set":\{"filtered":"yes","kind":"invoice","state":"connected"\}/);
  assert.equal((await tool.execute(here, { view: "customers", kind: "invoice" }) as any).ok, false);
});

test("app-wide webhooks reach only the connections linked to the account they name", async () => {
  const pa = await import("../integrations/provider-apps.js");
  const { save } = await import("../integrations/storage.js");
  // Two organizations, each with its own QuickBooks account record; only the first is linked to realm 777.
  const one = sessionClient(), two = sessionClient();
  const { orgId: orgOne } = await register(one), { orgId: orgTwo } = await register(two);
  for (const org of [orgOne, orgTwo]) await save(org, "quickbooks", "qbo_hook", { mode: "quickbooks", status: "active", enabled: true, nextSyncAt: "2999-01-01T00:00:00.000Z", settings: {} }, 0);
  await save(orgOne, "provider-app-context", "intuit:qbo_hook", { kind: "quickbooks", values: { realmId: "777" } }, 0);
  await save("__system__", "provider-app-account", "intuit:777", { app: "intuit", account: "777", links: [{ org: orgOne, kind: "quickbooks", connection: "qbo_hook" }, { org: orgTwo, kind: "quickbooks", connection: "qbo_hook" }] }, 0);
  const body = JSON.stringify({ eventNotifications: [{ realmId: "777", dataChangeEvent: { entities: [{ name: "Invoice", id: "9", operation: "Update", lastUpdated: "2026-12-14T00:00:00Z" }] } }] });
  const signature = createHmac("sha256", "test-verifier").update(body).digest("base64");
  const response = await one.raw("POST", "/v1/integrations/apps/intuit/webhook", body, { "content-type": "application/json", "intuit-signature": signature });
  assert.equal(response.statusCode, 200, response.body);
  // The index names orgTwo too, but its connection does not hold realm 777, so nothing reaches it.
  assert.equal(JSON.parse(response.body).delivered, 1);
  const { read } = await import("../integrations/storage.js");
  assert.ok(Date.parse((await read(orgOne, "quickbooks", "qbo_hook"))!.nextSyncAt) < Date.now() + 1000, "the linked company syncs now");
  assert.equal((await read(orgTwo, "quickbooks", "qbo_hook"))!.nextSyncAt, "2999-01-01T00:00:00.000Z", "the other organization is untouched");
  // Parsing both of Intuit's delivery shapes.
  assert.deepEqual(pa.INTUIT_APP.webhook!.parse([{ type: "qbo.invoice.updated.v1", intuitaccountid: "42", intuitentityid: "7", time: "t" }]), [{ account: "42", events: [{ entity: "invoice", id: "7", operation: "updated", at: "t" }] }]);
});

test("signing in through the Intuit app keeps the realm id on the connection, refuses another company and rotates refresh tokens", async () => {
  const http = await import("node:http");
  const pa = await import("../integrations/provider-apps.js");
  const { allowFixtureOrigin } = await import("../integrations/transport.js");
  const { read } = await import("../integrations/storage.js");
  const grants: any[] = [], revoked: string[] = [], writes: Array<{ url: URL; body: any }> = [];
  let refreshCount = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", chunk => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url!.startsWith("/v3/company/")) { writes.push({ url: new URL(req.url!, "http://x"), body: JSON.parse(body) }); return res.end("{}"); }
      if (req.url!.startsWith("/v3/company/")) return res.end(JSON.stringify({ CompanyInfo: { CompanyName: "Holt Roofing LLC", Country: "US" } }));
      if (req.url === "/revoke") { revoked.push(JSON.parse(body).token); return res.end("{}"); }
      const form = Object.fromEntries(new URLSearchParams(body));
      grants.push({ ...form, authorization: req.headers.authorization });
      if (form.grant_type === "refresh_token") {
        refreshCount++;
        res.end(JSON.stringify({ access_token: `access-${refreshCount + 1}`, refresh_token: `refresh-${refreshCount + 1}`, expires_in: 3600, x_refresh_token_expires_in: 8_640_000 }));
      } else res.end(JSON.stringify({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  allowFixtureOrigin(origin);
  const { QBO_HOSTS } = await import("../integrations/quickbooks/client.js");
  const saved = { tokenUrl: pa.INTUIT_APP.tokenUrl, revokeUrl: pa.INTUIT_APP.revokeUrl, hosts: { ...QBO_HOSTS } };
  pa.INTUIT_APP.tokenUrl = `${origin}/oauth2/v1/tokens/bearer`;
  pa.INTUIT_APP.revokeUrl = `${origin}/revoke`;
  Object.assign(QBO_HOSTS, { production: origin, sandbox: origin });
  Object.assign(process.env, { CONNECTIONS_PUBLIC_ORIGIN: "https://portal.example.test", INTUIT_CLIENT_ID: "client-1", INTUIT_CLIENT_SECRET: "secret-1" });
  try {
    const owner = sessionClient();
    const { orgId } = await register(owner);
    const connected = await owner.request("POST", base(orgId), { mode: "quickbooks" });
    assert.equal(connected.account.status, "authorizing");
    const url = new URL(connected.authorizeUrl);
    assert.equal(url.origin + url.pathname, "https://appcenter.intuit.com/connect/oauth2");
    assert.equal(url.searchParams.get("client_id"), "client-1");
    assert.equal(url.searchParams.get("scope"), "com.intuit.quickbooks.accounting");
    assert.equal(url.searchParams.get("redirect_uri"), "https://portal.example.test/v1/integrations/apps/intuit/oauth/callback");
    const state = url.searchParams.get("state")!;
    // Another person (another organization's session) cannot finish this sign-in.
    const stranger = sessionClient();
    await register(stranger);
    const stolen = await stranger.raw("GET", `/v1/integrations/apps/intuit/oauth/callback?state=${state}&code=c1&realmId=4620816365`);
    assert.match(stolen.body, /was not connected/);
    const done = await owner.raw("GET", `/v1/integrations/apps/intuit/oauth/callback?state=${state}&code=c1&realmId=4620816365`);
    assert.match(done.body, /connected/);
    assert.doesNotMatch(done.body, /was not connected/);
    assert.equal(grants[0].grant_type, "authorization_code");
    assert.equal(grants[0].authorization, `Basic ${Buffer.from("client-1:secret-1").toString("base64")}`, "Intuit takes the client in a Basic header");
    const state1 = (await owner.request("GET", base(orgId))).account;
    assert.equal(state1.realmId, "4620816365");
    assert.equal(state1.companyName, "Holt Roofing LLC", "the company is read with the new token and realm");
    assert.equal(state1.status, "setup");
    assert.deepEqual(await pa.connectionContext(orgId, "intuit", state1.id), { realmId: "4620816365" });
    // The state is single-use.
    const replay = await owner.raw("GET", `/v1/integrations/apps/intuit/oauth/callback?state=${state}&code=c1&realmId=4620816365`);
    assert.match(replay.body, /was not connected/);
    // Reconnecting to a different company is refused: this organization's records would go into the wrong books.
    const again = (await owner.request("POST", `${base(orgId)}/authorize`, {})).url;
    const otherRealm = await owner.raw("GET", `/v1/integrations/apps/intuit/oauth/callback?state=${new URL(again).searchParams.get("state")}&code=c2&realmId=999`);
    assert.match(otherRealm.body, /different QuickBooks company/);
    assert.deepEqual(await pa.connectionContext(orgId, "intuit", state1.id), { realmId: "4620816365" }, "the refused company replaced nothing");
    assert.equal(await read("__system__", "provider-app-account", "intuit:999"), null);
    // An expired access token is refreshed once, and the rotated refresh token replaces the old one.
    const { storeCredentials, secrets } = await import("../integrations/credentials.js");
    const vault = pa.appVault(pa.INTUIT_APP);
    await storeCredentials(orgId, state1.id, vault, { ...(await secrets(orgId, state1.id, vault)), expiresAt: Date.now() - 1000 });
    assert.equal(await pa.appAccessToken(orgId, "intuit", state1.id), "access-2");
    assert.equal(grants.at(-1).refresh_token, "refresh-1");
    assert.equal((await secrets(orgId, state1.id, vault)).refreshToken, "refresh-2");
    assert.equal(await pa.appAccessToken(orgId, "intuit", state1.id), "access-2", "a fresh token is not refreshed again");
    // QuickBooks voids money received or paid out only as an update; everything else has a void of its own.
    const { clientFor, requireAccount } = await import("../integrations/quickbooks/connection.js");
    const client = await clientFor(orgId, await requireAccount(orgId));
    for (const entity of ["Payment", "BillPayment", "Invoice", "RefundReceipt"]) await client.void(entity, "7", "2", "void-7");
    assert.deepEqual(writes.map(w => [w.url.pathname.split("/").at(-1), w.url.searchParams.get("operation"), w.url.searchParams.get("include"), w.body.sparse === true]),
      [["payment", "update", "void", true], ["billpayment", "update", "void", true], ["invoice", "void", null, false], ["refundreceipt", "void", null, false]]);
    // Disconnecting forgets the tokens and unlinks the account from app-wide webhooks.
    await owner.request("DELETE", base(orgId));
    assert.deepEqual(revoked, ["refresh-2"], "the tokens are revoked at Intuit");
    assert.equal(await pa.connectionContext(orgId, "intuit", state1.id), null);
    assert.equal(await read("__system__", "provider-app-account", "intuit:4620816365"), null);
  } finally {
    Object.assign(pa.INTUIT_APP, { tokenUrl: saved.tokenUrl, revokeUrl: saved.revokeUrl });
    Object.assign(QBO_HOSTS, saved.hosts);
    for (const key of ["CONNECTIONS_PUBLIC_ORIGIN", "INTUIT_CLIENT_ID", "INTUIT_CLIENT_SECRET"]) delete process.env[key];
    await new Promise(resolve => server.close(resolve));
  }
});
