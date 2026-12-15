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
    ["GET", `${base(orgId)}/records`], ["GET", `${base(orgId)}/matches`], ["POST", `${base(orgId)}/matches`], ["GET", `${base(orgId)}/sample/Invoice`], ["GET", `${base(orgId)}/reference`]] as const;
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
  const matches = await owner.request("GET", `${base(orgId)}/matches`);
  const amyRow = matches.customers.find((row: any) => row.quickbooks.id === "1");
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

  const [refund] = await books("RefundReceipt");
  assert.equal(refund.TotalAmt, 250);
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
  const grants: any[] = [], revoked: string[] = [];
  let refreshCount = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", chunk => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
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
