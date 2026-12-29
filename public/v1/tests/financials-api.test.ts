import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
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

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie, csrfCookie].filter(Boolean).join("; ") || cookie;
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, session: () => ({ cookie, csrf }) };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-financials-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.V1_LOG_LEVEL = "error";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
}, { timeout: 120_000 });

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const [{ closePayrollDatabase }, { closeWorkforceDatabase }, { closeWorkDatabase }] = await Promise.all([
    import("../payroll/storage.js"),
    import("../workforce/storage.js"),
    import("../work/storage.js")
  ]);
  (await closePayrollDatabase());
  (await closeWorkforceDatabase());
  (await closeWorkDatabase());
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => null);
});

/** An organization with the platform on, its owner signed in, and `ask`: any request, answering its status too. */
async function organization(label: string) {
  const client = createSessionClient(), suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `${label}-${suffix}@example.test`, password: "correct horse battery staple", name: "Financials Owner", company: "Financials Test Org", organization_id: `org_${label}_${suffix}` });
  await enableExpandedPlatformFixture(registered.organization.id);
  const orgId = String(registered.organization.id), get = (path: string) => client.request("GET", `/v1/financials/organizations/${orgId}/${path}`);
  return { client, orgId, get, userId: String(registered.user?.id || registered.identity?.id || "") };
}

/** Someone else in the organization: `person(permissions)` signs them in holding only those. */
async function member(orgId: string) {
  const { createHmac } = await import("node:crypto"), { env } = await import("../src/config/env.js"), storage = await import("../platform/storage.js");
  const userId = "fin_member", identity = await storage.createIdentity({ email: `${userId}-${orgId}@example.test`, name: "Sam Ortiz", memberships: [{ organization_id: orgId, user_id: userId }] });
  return async (items: Record<string, boolean>) => {
    await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email: identity.email, name: "Sam Ortiz", status: "active", access_role_ids: [], org_permissions: { level: "custom", items } } }, { replace: true });
    const { sessionId, session } = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: "custom" });
    const headers = { cookie: `fm_platform_session=${sessionId}.${createHmac("sha256", env.platformSessionSecret).update(sessionId).digest("base64url")}`, "x-platform-csrf": String(session.csrf_token) };
    return { get: (url: string) => (app.inject as any)({ method: "GET", url: `/v1/${url}`, headers }), post: (url: string, payload: unknown) => (app.inject as any)({ method: "POST", url: `/v1/${url}`, payload, headers }) };
  };
}

test("cash flow is actual to the end of today and projected after it", { timeout: 60_000 }, async () => {
  const { orgId, get } = await organization("financials");
  const { upsertDocument } = await import("../platform/storage.js");
  const { PAYMENT_OBLIGATION_COLLECTION, PAYMENT_TRANSACTION_COLLECTION } = await import("../payments/storage.js");
  for (let index = 1; index <= 3; index += 1) {
    const projectId = `financial_project_${index}`;
    await upsertDocument(orgId, "projects", { id: projectId, data: { id: projectId, title: `Financial project ${index}`, stage: "in_progress", branch_id: "default", created_at: "2026-06-01T00:00:00.000Z" }, metadata: { kind: "platform_project" } }, { replace: true });
    await upsertDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, { id: `financial_obligation_${index}`, data: { id: `financial_obligation_${index}`, project_id: projectId, amount_cents: index * 10_000, allocated_cents: 0, status: "pending", label: "Final payment", due_at: "2026-07-20T12:00:00.000Z" }, metadata: { kind: "payment_obligation", project_id: projectId } }, { replace: true });
    await upsertDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, { id: `financial_payment_${index}`, data: { id: `financial_payment_${index}`, project_id: projectId, amount_cents: index * 1_000, direction: "inbound", status: "settled", paid_at: "2026-07-10T12:00:00.000Z", created_at: "2026-07-10T12:00:00.000Z" }, metadata: { kind: "payment_transaction", project_id: projectId } }, { replace: true });
  }
  const july = "from=2026-07-01&through=2026-07-31";

  // The three payments cleared on July 10 + 48 h; the $600 still to pay is due July 20 (+48 h).
  const midMonth = await get(`cash-flow?${july}&today=2026-07-15`);
  assert.deepEqual([midMonth.points.length, midMonth.currency, midMonth.today], [31, "USD", "2026-07-15"], "both days are in the period");
  assert.deepEqual(midMonth.totals, { in_cents: 6_000, in_expected_cents: 60_000, out_cents: 0, out_expected_cents: 0, late_in_cents: 0, late_out_cents: 0, undated_in_cents: 0, undated_out_cents: 0 });
  const day = (key: string) => midMonth.points.find((point: any) => point.from === key);
  assert.deepEqual([day("2026-07-12").in_cents, day("2026-07-12").in_expected_cents, day("2026-07-22").in_cents, day("2026-07-22").in_expected_cents], [6_000, 0, 0, 60_000]);
  assert.deepEqual([midMonth.balance_unknown, midMonth.opening_cents, midMonth.balance_today_cents, day("2026-07-31").balance_cents], ["opening_balance", null, null, null], "nobody said what the bank had");
  assert.equal(midMonth.items, undefined);

  // After the due date the unpaid balance is late. Nobody can promise a day for it, so it is said and never projected.
  const late = await get(`cash-flow?${july}&today=2026-07-25`);
  assert.deepEqual([late.totals.late_in_cents, late.totals.in_expected_cents, late.totals.undated_in_cents], [60_000, 0, 0]);
  const waiting = (await get(`cash-flow?${july}&today=2026-07-25&items=undated`)).items;
  assert.equal(waiting.length, 3);
  assert.ok(waiting.every((item: any) => item.record_id.startsWith("scheduled:") && item.late && item.date === "" && item.due_date === "2026-07-20"));

  // The records behind a bar.
  const bar = await get("cash-flow?from=2026-07-20&through=2026-07-26&today=2026-07-15&grain=week&items=1");
  assert.deepEqual([bar.points.length, bar.items_count, bar.next_cursor], [1, 3, null]);
  assert.deepEqual(bar.items[0], { id: "scheduled:financial_obligation_1", kind: "customer", record_id: "scheduled:financial_obligation_1", direction: "in", title: "Final payment", party: null, project: { id: "financial_project_1", title: "Financial project 1" }, date: "2026-07-22", due_date: "2026-07-20", basis: "due_date", amount_cents: 10_000, expected: true, late: false });
  const first = await get("cash-flow?from=2026-07-01&through=2026-07-31&today=2026-07-15&items=1&limit=4"), second = await get(`cash-flow?from=2026-07-01&through=2026-07-31&today=2026-07-15&items=1&limit=4&cursor=${encodeURIComponent(first.next_cursor)}`);
  assert.deepEqual([first.items_count, first.items.length, second.items.length, second.next_cursor], [6, 4, 2, null]);
  assert.equal(new Set([...first.items, ...second.items].map((item: any) => item.id)).size, 6);
  const one = await get(`cash-flow?${july}&today=2026-07-15&project_id=financial_project_3&items=1`);
  assert.deepEqual([one.items.map((item: any) => item.project.id), one.balance_unknown], [["financial_project_3", "financial_project_3"], "part"], "the bank balance is the company's, not a project's");

  assert.deepEqual((await get("company-settings")).settings.cash, { opening_balance_cents: null, opening_balance_on: "", opening_balance_at: "", clearing_hours: 48 });
});

test("the balance and clearing time are the organization's settings, for who manages the company", { timeout: 60_000 }, async () => {
  const { client, orgId, get } = await organization("cash_settings"), url = `/v1/financials/organizations/${orgId}/company-settings`;
  const { readBranchModule, saveBranchModule } = await import("../platform/storage.js");
  await saveBranchModule(orgId, "default", "money_settings", { data: { invoice_terms_days: 14 } });
  const { opening_balance_at: said, ...cash } = (await client.request("PATCH", url, { cash: { opening_balance_cents: 250_000, opening_balance_on: "2026-06-30", clearing_hours: 0 } })).settings.cash;
  assert.deepEqual(cash, { opening_balance_cents: 250_000, opening_balance_on: "2026-06-30", clearing_hours: 0 });
  assert.equal((await client.request("PATCH", url, { cash: { clearing_hours: 0 } })).settings.cash.opening_balance_at, said, "when the balance was typed, not when anything beside it was");
  assert.equal(((await readBranchModule(orgId, "default", "money_settings")).data as any).invoice_terms_days, 14, "the other money settings stay");
  const flow = await get("cash-flow?from=2026-07-01&through=2026-07-31&today=2026-07-15");
  assert.deepEqual([flow.balance_unknown, flow.opening_cents, flow.balance_today_cents], ["", 250_000, 250_000]);
  const summary = await get("summary?today=2026-07-15");
  assert.deepEqual([summary.figures.cash_cents, summary.figures.cash_unknown], [250_000, ""]);
  const branch = await get("summary?today=2026-07-15&branch_id=default");
  assert.deepEqual([branch.figures.cash_cents, branch.figures.cash_unknown], [null, "part"], "the bank balance is the company's, not a branch's");
  await assert.rejects(client.request("PATCH", url, { cash: { opening_balance_on: "2999-01-01" } }), /opening_balance_date_future/);
  await assert.rejects(client.request("PATCH", url, { cash: { clearing_hours: 9_999 } }), /validation_error/);
});

test("the reads need permission to see financials, refuse what they do not know, and give the whole list as a file", { timeout: 60_000 }, async () => {
  const { orgId, get, client } = await organization("financial_reads");
  const { saveFinancialsFixture } = await import("./helpers/financials-fixture.js");
  await saveFinancialsFixture(orgId, "fin_owner");
  const today = "today=2026-07-15";
  const records = await get(`records?${today}&direction=in&types=invoice,scheduled&states=overdue`);
  assert.deepEqual(records.records.map((record: any) => record.id).sort(), ["invoice:inv_1004", "scheduled:ob_cedar_late"]);
  assert.equal((await get(`records/${encodeURIComponent("invoice:inv_1002")}?${today}`)).record.number, "INV-1002");
  assert.equal((await get(`jobs?${today}&state=closed`)).items[0].id, "fin_harbor");
  assert.equal((await get(`summary?${today}&project_id=fin_maple`)).figures.owed_cents, 500_000);
  assert.ok((await get(`attention?${today}`)).total > 0);
  for (const wrong of ["records?states=late", "records?sort=customer", "jobs?result=bogus", "cash-flow?from=yesterday", "records?from=2026-08-01&through=2026-07-01", "views?collection=payroll"]) await assert.rejects(get(wrong), / 400 /, wrong);
  await assert.rejects(get("records?project_id=nope"), / 404 /);

  const { cookie } = client.session();
  const file = await (app.inject as any)({ method: "GET", url: `/v1/financials/organizations/${orgId}/records?${today}&limit=1&format=csv`, headers: { cookie } });
  assert.match(file.headers["content-type"], /text\/csv/);
  assert.match(file.headers["content-disposition"], /financials-2026-07-15\.csv/);
  assert.ok(file.body.trim().split("\r\n").length > 50, "not the page on screen");
  assert.equal((await (app.inject as any)({ method: "GET", url: `/v1/financials/organizations/${orgId}/records` })).statusCode, 401);

  // A role without view_financials sees none of it; the payments routes follow the same permissions.
  const person = await member(orgId), as = await person({ view_projects: true, manage_projects: true });
  for (const path of [`financials/organizations/${orgId}/records`, `financials/organizations/${orgId}/summary`, `payments/organizations/${orgId}/invoices`, `payments/organizations/${orgId}/projects/fin_maple/money-summary`]) assert.equal((await as.get(path)).statusCode, 403, path);
  assert.equal((await as.get(`payments/organizations/${orgId}/projects/fin_maple/expense-summary`)).statusCode, 200, "the work order's own costs, for who runs the job");
  const watcher = await person({ view_projects: true }), estimate = await watcher.get(`payments/organizations/${orgId}/projects/fin_maple/expense-summary`);
  assert.deepEqual([estimate.statusCode, estimate.json().expense_summary], [200, null], "no money figure and no error for who may not see money");
  const accountant = await person({ view_financials: true });
  assert.equal((await accountant.get(`financials/organizations/${orgId}/records`)).statusCode, 200);
  assert.equal((await accountant.get(`payments/organizations/${orgId}/invoices`)).statusCode, 200);
  assert.equal((await accountant.post(`payments/organizations/${orgId}/invoices/inv_1002/production-hold`, { enabled: false })).statusCode, 403, "seeing is not changing");
  const billing = await person({ view_financials: true, manage_project_billing: true });
  const allowed = await billing.post(`payments/organizations/${orgId}/invoices/inv_1002/production-hold`, { enabled: false });
  assert.doesNotMatch(allowed.body, /permission_denied/, `may change it: ${allowed.statusCode} ${allowed.body.slice(0, 200)}`);
  assert.equal((await billing.post(`payments/organizations/${orgId}/payments/pay_received/refunds`, { amount_cents: 100 })).statusCode, 403, "giving money back is a permission of its own");
  const field = await person({ "crew.payments.take": true, "crew.payments.view": true });
  assert.equal((await field.get(`payments/organizations/${orgId}/payment-intake-config`)).statusCode, 200, "a payment taken at the house");
  assert.equal((await field.get(`payments/organizations/${orgId}/invoices`)).statusCode, 403);
});
