import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { TEST_LIBRARY_AUTHOR, useLibraryStore } from "./helpers/config-library.js";
import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";

// The financing lines a document's email ends with (docs/architecture/financing.md): only while the company has them
// on, left out of one send with `include_financing: false`, never on a private document, always with every disclosure.

let app: any, storageRoot = "", orgId = "", cookie = "", csrf = "";
const PROJECT = "project_fin_email";
const LINES = /\n\nFinancing options for your project:\s+https:\/\/app\.example\.test\/v1\/financing\/[\s\S]*Lender Co \(NMLS #1\) is not a lender\.$/;

async function request(method: string, url: string, payload?: unknown) {
  const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}) } });
  const set = [response.headers["set-cookie"] || []].flat().map((value: string) => value.split(";")[0]!).filter((value: string) => value.startsWith("fm_platform_session"));
  if (set.length) { cookie = set.join("; "); csrf = decodeURIComponent(set.find((value: string) => value.startsWith("fm_platform_session_csrf="))?.split("=")[1] || csrf); }
  assert.ok(response.statusCode < 400, `${method} ${url}: ${response.statusCode} ${response.body}`);
  return response.json();
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-financing-email-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"),
    CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    PUBLIC_BASE_URL: "https://app.example.test", CORS_ALLOWED_ORIGINS: "https://app.example.test", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  useLibraryStore();
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  const { saveLibraryEntry } = await import("../platform/capability-library.js");
  await saveLibraryEntry("financing_offer", "lender_personal", {
    active: true, order: 10, provider: "Lender Co", product: "Personal loan", headline: "Improve your home with a personal loan.", facts: [], cta: "Check your rate",
    tracking_url: "https://lender.example.test/c/1/2/3", tracking_params: {}, disclosure: "Lender Co is not a lender.", placement_disclosure: "Lender Co (NMLS #1) is not a lender."
  }, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_placement", "default", {
    headline: "Financing available", body: "", cta: "See financing options", scan_hint: "Scan to see financing options", email_line: "Financing options for your project:",
    page: { title: "Financing options", intro: "", footer: [] }
  }, TEST_LIBRARY_AUTHOR);
  const suffix = Math.random().toString(36).slice(2, 10);
  orgId = `org_finmail_${suffix}`;
  await request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `finmail-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner", company: "Acme Roofing", organization_id: orgId });
  await enableExpandedPlatformFixture(orgId, { "platform.documents": true, "comms.email": true });
  await request("PUT", `/v1/platform/organizations/${orgId}/projects/${PROJECT}`, { data: { id: PROJECT, address: "100 Document Lane", title: "Jane Homeowner", project_type: "residential", photos: [] }, metadata: { kind: "platform_project" } });
});
after(async () => {
  await app?.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function draft(document_type = "generic") {
  const created = await request("POST", `/v1/documents/organizations/${orgId}/projects/${PROJECT}/documents`, { document_type, title: "Roof plan" });
  return `/v1/documents/organizations/${orgId}/documents/${created.document.id}`;
}
/** The text of the email a send wrote. */
async function mailed(url: string, body: Record<string, unknown> = {}) {
  const { listMessageRecords } = await import("../messaging/communications_storage.js");
  const known = new Set((await listMessageRecords(orgId, { channel: "email" })).map((message: any) => message.id));
  await request("POST", `${url}/send`, { recipients: [{ name: "Jane", email: "jane@example.test", role: "customer" }], consent_contact: "support@example.test", include_pdf: false, ...body });
  const fresh = (await listMessageRecords(orgId, { channel: "email" })).filter((message: any) => !known.has(message.id));
  assert.equal(fresh.length, 1);
  return String((fresh[0] as any).text_body).trim();
}

test("off: the dialog has nothing to offer and the email says nothing", async () => {
  const url = await draft();
  assert.equal((await request("GET", `${url}/send/preview`)).financing, "");
  assert.doesNotMatch(await mailed(url), /Financing|NMLS/);
});

test("on: the email ends as the dialog shows it, unless this send leaves it out", async () => {
  await enableExpandedPlatformFixture(orgId, { "platform.documents": true, "comms.email": true, "financing.offers": true, "financing.email": true });
  const url = await draft(), preview = (await request("GET", `${url}/send/preview`)).financing;
  assert.match(preview, /Lender Co \(NMLS #1\) is not a lender\.$/);
  const text = await mailed(url);
  assert.match(text, LINES); assert.ok(text.endsWith(preview.trim()));
  assert.match(await mailed(url, { include_financing: true }), LINES);
  assert.doesNotMatch(await mailed(url, { include_financing: false }), /Financing|NMLS/);
});

test("never on a document the customer does not see", async () => {
  assert.equal((await request("GET", `${await draft("purchase_order")}/send/preview`)).financing, "");
});
