// Financials' company settings (financials/company_settings.ts) and the organization's own invoice numbers.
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
    return { status: response.statusCode as number, ...(response.body ? JSON.parse(response.body) : {}) };
  };
  return { request, forgetToken: () => { csrf = ""; } };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-financials-settings-"));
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
}, { timeout: 100_000 });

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

test("company money settings: read, saved a part at a time, and used by the next invoice", { timeout: 60_000 }, async () => {
  const client = createSessionClient(), suffix = Math.random().toString(36).slice(2, 10);
  const registered = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `settings-owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Settings Owner", company: "Settings Test Org", organization_id: `org_settings_${suffix}`
  });
  const orgId = String(registered.organization.id);
  await enableExpandedPlatformFixture(orgId);
  const url = `/v1/financials/organizations/${orgId}/company-settings`;
  const patch = (body: unknown) => client.request("PATCH", url, body);

  const start = await client.request("GET", url);
  assert.equal(start.status, 200);
  assert.equal(start.settings.invoices.next_number, null);
  assert.equal(start.settings.retainage.percent, 0);
  assert.deepEqual(start.settings.categories.map((one: any) => one.id), ["material_order", "labor", "subcontractors", "equipment", "permits", "dump_fees", "fuel", "reimbursement", "other"]);
  assert.deepEqual(start.settings.receipts, { require_date: false, require_time: false, auto_categorize: true });

  // One part at a time: what is not sent stays as it was.
  await patch({ invoices: { default_due_days: 14, note: "Thank you" } });
  await patch({ receipts: { require_date: true } });
  await patch({ record_payment: { required: { check: ["check_number"] } } });
  await patch({ record_payment: { required: { cash: ["payer"] } } });
  const saved = await patch({ retainage: { percent: 10 }, categories: [{ id: "labor", label: "Crew" }, { id: "custom_dump", label: "Dump fees" }, { id: "other", label: "Other", hidden: true }] });
  assert.equal(saved.settings.invoices.default_due_days, 14);
  assert.equal(saved.settings.invoices.note, "Thank you");
  assert.equal(saved.settings.retainage.percent, 10);
  // Where an invoice reads it.
  const { companyRetainagePercent } = await import("../payments/retainage.js");
  assert.equal(await companyRetainagePercent(orgId, "default"), 10);
  assert.deepEqual(saved.settings.receipts, { require_date: true, require_time: false, auto_categorize: true });
  assert.deepEqual(saved.settings.record_payment.required, { check: ["check_number"], cash: ["payer"] });
  assert.equal(saved.settings.categories.find((one: any) => one.id === "labor").label, "Crew");
  assert.equal(saved.settings.categories.find((one: any) => one.id === "other").hidden, true);

  assert.equal((await patch({ invoices: { default_due_days: -1 } })).status, 400);
  assert.equal((await patch({ surprise: true })).status, 400);
  assert.equal((await patch({ categories: [{ id: "a", label: "A" }, { id: "a", label: "B" }] })).status, 400);

  // The organization's own numbers, note and terms on new invoices.
  const { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(orgId, "projects", { id: "settings_project", data: { id: "settings_project", title: "9 Elm", branch_id: "default" }, metadata: { kind: "platform_project" } }, { replace: true });
  const { createInvoice } = await import("../payments/invoices.js");
  const ctx = { orgId, userId: "user_settings", branchId: "default" } as any;
  const make = (more = {}) => createInvoice(orgId, "settings_project", { line_items: [{ description: "Repair", amount_cents: 10_000 }], issue_date: "2026-12-01", ...more } as any, ctx) as Promise<any>;
  assert.match((await make()).invoice_number, /^INV-261201-/);
  await patch({ invoices: { number_prefix: "R-", next_number: 1042 } });
  const [one, two, three] = await Promise.all([make(), make({ notes: "Gate code 12" }), make({ notes: "" })]);
  assert.deepEqual([one, two, three].map((invoice) => invoice.invoice_number).sort(), ["R-1042", "R-1043", "R-1044"]);
  assert.equal(one.notes, "Thank you");
  assert.equal(two.notes, "Gate code 12");
  assert.equal(three.notes, "");
  assert.equal(one.due_date, "2026-12-15");
  assert.equal((await client.request("GET", url)).settings.invoices.next_number, 1045);
  const used = await patch({ invoices: { next_number: 1043 } });
  assert.equal(used.status, 400);
  assert.match(used.message, /R-1044 exists. Start at 1045/);
  assert.equal((await patch({ invoices: { next_number: null } })).settings.invoices.next_number, null);
  assert.match((await make()).invoice_number, /^INV-/);

  // Another branch reads the default branch's until its first change, which keeps the rest of what it was using.
  const north = `${url}?branch_id=north`;
  assert.equal((await client.request("GET", north)).settings.invoices.note, "Thank you");
  const own = await client.request("PATCH", north, { invoices: { note: "North office" } });
  assert.equal(own.settings.invoices.note, "North office");
  assert.equal(own.settings.invoices.default_due_days, 14);
  assert.equal((await client.request("GET", url)).settings.invoices.note, "Thank you");

  client.forgetToken();
  assert.equal((await patch({ retainage: { percent: 5 } })).status, 403);
  assert.ok([401, 403].includes((await createSessionClient().request("GET", url)).status));
});
