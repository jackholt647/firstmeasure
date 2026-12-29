import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";
import { TEST_LIBRARY_AUTHOR, useLibraryStore } from "./helpers/config-library.js";

// Customer financing (docs/architecture/financing.md): the library's offers and placement copy, the switches per
// placement, the FirstMate financing page, the offer redirect with its tracking parameters and the signed project
// reference, and the document block's resolver.

let app: any = null;
let storageRoot = "";

const OFFER = {
  active: true, order: 10, provider: "Lender Co", product: "Personal loan", headline: "Improve your home with a personal loan.",
  body: "", facts: ["$1,000–$75,000"], cta: "Continue to Lender Co",
  tracking_url: "https://lender.example.test/c/1/2/3", tracking_params: { subId1: "org", subId2: "placement", subId3: "project" },
  disclosure: "Not all applicants approved. Lender Co is not a lender.", placement_disclosure: "Lender Co (NMLS #1) is not a lender."
};
const PLACEMENT = {
  headline: "Financing available", body: "See financing options for your project.", cta: "See financing options",
  scan_hint: "Scan to see financing options", email_line: "Financing options for your project:",
  page: { title: "Financing options", intro: "{{company}} shows you options from lending partners.", footer: ["FirstMate may be compensated."] }
};

async function register(label: string) {
  const suffix = Math.random().toString(36).slice(2, 10);
  const orgId = `org_${label}_${suffix}`;
  const created = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { phone: nextTestPhone(), email: `${label}-${suffix}@example.test`, password: "correct horse battery staple", name: label, company: `${label} Roofing`, organization_id: orgId } });
  assert.equal(created.statusCode, 201, created.body);
  return orgId;
}
const service = () => import("../financing/service.js");
const capabilities = () => import("../platform/capabilities.js");

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-financing-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"),
    CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    PUBLIC_BASE_URL: "https://app.example.test", CORS_ALLOWED_ORIGINS: "https://app.example.test",
    EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  useLibraryStore();
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
  const { saveLibraryEntry } = await import("../platform/capability-library.js");
  await saveLibraryEntry("financing_offer", "lender_personal", OFFER, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_offer", "lender_off", { ...OFFER, active: false, provider: "Hidden Co", placement_disclosure: "Hidden." }, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_placement", "default", PLACEMENT, TEST_LIBRARY_AUTHOR);
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  try { await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error: any) { if (!["EBUSY", "EPERM"].includes(error?.code)) throw error; }
});

test("an offer's link must be https and its tracking parameters new to the link", async () => {
  const { checkEntry } = await import("../config-library/writes.js");
  assert.ok(checkEntry("financing_offer", "bad", { ...OFFER, tracking_url: "http://lender.example.test/c" }).errors.length);
  assert.ok(checkEntry("financing_offer", "bad", { ...OFFER, tracking_url: "https://lender.example.test/c?subId1=x" }).errors.length);
  assert.deepEqual(checkEntry("financing_offer", "good", OFFER).errors, []);
  assert.deepEqual(checkEntry("financing_placement", "default", PLACEMENT).errors, []);
});

test("off by default: no page, no placement, no redirect", async () => {
  const orgId = await register("finoff");
  const { financingPlacement, financingOfferRedirect } = await service();
  assert.equal(await financingPlacement(orgId, "portal"), null);
  assert.equal(await financingOfferRedirect(orgId, "lender_personal", {}), null);
  const page = await app.inject({ method: "GET", url: `/v1/financing/${orgId}` });
  assert.equal(page.statusCode, 404);
  assert.match(page.body, /isn't available/);
});

test("on: the page lists active offers with disclosures; placements follow their own switches", async () => {
  const orgId = await register("finon");
  const { isCapabilityEnabled } = await capabilities();
  await enableExpandedPlatformFixture(orgId, { "platform.documents": true, "financing.offers": true, "financing.documents": true });
  const { financingPlacement, financingProjectRef } = await service();

  assert.equal(await financingPlacement(orgId, "email"), null, "email placement still off");
  assert.equal(await isCapabilityEnabled(orgId, "financing.documents"), true);
  {
    const view = await financingPlacement(orgId, "document_print", { projectId: "project_abc", company: "Acme Roofing" });
    assert.ok(view);
    assert.equal(view.headline, "Financing available");
    assert.deepEqual(view.disclosures, [OFFER.placement_disclosure], "only active offers' disclosures");
    const url = new URL(view.url);
    assert.equal(url.pathname, `/v1/financing/${orgId}`);
    assert.equal(url.searchParams.get("from"), "document_print");
    assert.equal(url.searchParams.get("ref"), financingProjectRef(orgId, "project_abc"));
  }

  const ref = financingProjectRef(orgId, "project_abc");
  const page = await app.inject({ method: "GET", url: `/v1/financing/${orgId}?from=portal&ref=${encodeURIComponent(ref)}` });
  assert.equal(page.statusCode, 200, page.body);
  assert.match(String(page.headers["content-security-policy"]), /default-src 'none'/);
  assert.match(page.body, /Improve your home with a personal loan\./);
  assert.match(page.body, /Not all applicants approved\. Lender Co is not a lender\./);
  assert.match(page.body, /FirstMate may be compensated\./);
  assert.doesNotMatch(page.body, /Hidden Co/);
  // The offer's button posts the page's one form (financing-page.test.ts has the page itself).
  assert.match(page.body, new RegExp(`<button class="go" type="submit" formaction="/v1/financing/${orgId}/go/lender_personal">`));
  assert.ok(page.body.includes(`name="p" value="${ref}"`) && page.body.includes('name="placement" value="portal"'));
});

test("the offer redirect adds org, placement and a verified project only", async () => {
  const orgId = await register("fingo");
  await enableExpandedPlatformFixture(orgId, { "financing.offers": true });
  const { financingProjectRef } = await service();
  const ref = financingProjectRef(orgId, "project_abc");

  const go = await app.inject({ method: "GET", url: `/v1/financing/${orgId}/go/lender_personal?from=email&ref=${encodeURIComponent(ref)}` });
  assert.equal(go.statusCode, 302, go.body);
  const target = new URL(String(go.headers.location));
  assert.equal(target.origin + target.pathname, "https://lender.example.test/c/1/2/3");
  assert.equal(target.searchParams.get("subId1"), orgId);
  assert.equal(target.searchParams.get("subId2"), "email");
  assert.equal(target.searchParams.get("subId3"), "project_abc");

  const forged = await app.inject({ method: "GET", url: `/v1/financing/${orgId}/go/lender_personal?from=nowhere&ref=project_other.${ref.split(".")[1]}` });
  assert.equal(forged.statusCode, 302);
  const forgedTarget = new URL(String(forged.headers.location));
  assert.equal(forgedTarget.searchParams.get("subId2"), "page");
  assert.equal(forgedTarget.searchParams.has("subId3"), false, "a reference signed for another project is dropped");

  assert.equal((await app.inject({ method: "GET", url: `/v1/financing/${orgId}/go/lender_off` })).statusCode, 404, "inactive offers are refused");
  assert.equal((await app.inject({ method: "GET", url: `/v1/financing/${orgId}/go/unknown` })).statusCode, 404);
});

test("the document block resolves the printed and digital placements, or nothing while off", async () => {
  const orgId = await register("findoc");
  await import("../documents/api.js");
  const { documentWidgetResolver } = await import("../documents/widgets/registry.js");
  const resolve = documentWidgetResolver("doc.financing")!;
  assert.ok(resolve);
  const ctx = (target: "static" | "interactive") => ({ organizationId: orgId, document: { project_id: "project_doc" }, params: {}, project: null, target, services: {} as never });
  assert.equal(await resolve(ctx("static"), {}), null);
  const { isCapabilityEnabled } = await capabilities();
  await enableExpandedPlatformFixture(orgId, { "platform.documents": true, "financing.offers": true, "financing.documents": true });
  assert.equal(await isCapabilityEnabled(orgId, "financing.documents"), true);
  const printed = await resolve(ctx("static"), {}) as { url: string };
  const digital = await resolve(ctx("interactive"), {}) as { url: string };
  assert.equal(new URL(printed.url).searchParams.get("from"), "document_print");
  assert.equal(new URL(digital.url).searchParams.get("from"), "document_digital");
  assert.ok(printed.url.length < 200, "short enough for the QR encoder");
});

test("a document block set to one kind of financing links straight to that offer, with only its disclosure", async () => {
  const orgId = await register("findirect");
  const { saveLibraryEntry } = await import("../platform/capability-library.js");
  await saveLibraryEntry("financing_offer", "lender_heloc", { ...OFFER, order: 20, type: "home_equity_line", provider: "Home Lender", product: "Home equity line of credit", headline: "Use your home's equity.", cta: "Continue to Home Lender", placement_disclosure: "Home Lender NMLS #2." }, TEST_LIBRARY_AUTHOR);
  await import("../documents/api.js");
  const { documentWidgetResolver } = await import("../documents/widgets/registry.js");
  const resolve = documentWidgetResolver("doc.financing")!;
  await enableExpandedPlatformFixture(orgId, { "platform.documents": true, "financing.offers": true, "financing.documents": true });
  const ctx = { organizationId: orgId, document: { project_id: "project_doc" }, params: {}, project: null, target: "static", services: {} as never } as any;

  const heloc = await resolve(ctx, { offer: "home_equity_line" }) as any;
  const url = new URL(heloc.url);
  assert.equal(url.pathname, `/v1/financing/${orgId}/go/lender_heloc`);
  assert.equal(url.searchParams.get("from"), "document_print");
  assert.equal(heloc.headline, "Use your home's equity.");
  assert.deepEqual(heloc.disclosures, ["Home Lender NMLS #2."], "only the linked offer's disclosure");
  assert.ok(heloc.url.length < 200, "short enough for the QR encoder");
  const redirect = await app.inject({ method: "GET", url: `${url.pathname}${url.search}` });
  assert.equal(redirect.statusCode, 302);
  assert.equal(new URL(redirect.headers.location).searchParams.get("subId3"), "project_doc", "the click keeps the project");

  // No active offer of that kind (the personal loan offer has no type): the block falls back to the page.
  const fallback = await resolve(ctx, { offer: "personal_loan" }) as any;
  assert.equal(new URL(fallback.url).pathname, `/v1/financing/${orgId}`);
  assert.equal((await resolve(ctx, {}) as any).disclosures.length, 2, "the page link carries every active offer's disclosure");
  assert.equal(new URL((await resolve(ctx, { offer: "anything" }) as any).url).pathname, `/v1/financing/${orgId}`);
});

test("the template editor's Financing block is the company's own: its page on this server, or off (GP-725)", async () => {
  const orgId = await register("fineditor");
  const { financingEditorPreview } = await service();
  const off = await financingEditorPreview(orgId, "Acme Roofing");
  assert.equal(off.on, false);
  assert.ok(!off.on && new URL(off.url).origin === "https://app.example.test", "the QR code opens this server, never another host");
  assert.ok(!off.on && new URL(off.url).pathname === `/v1/financing/${orgId}`, "the company's own page, which says it offers no financing");

  await enableExpandedPlatformFixture(orgId, { "platform.documents": true, "financing.offers": true, "financing.documents": true });
  const on = await financingEditorPreview(orgId, "Acme Roofing");
  assert.equal(on.on, true);
  assert.ok(on.on);
  assert.deepEqual(Object.keys(on.by_offer).sort(), ["", "home_equity_line", "personal_loan"]);
  for (const view of Object.values(on.by_offer)) assert.equal(new URL(view.url).origin, "https://app.example.test");
  assert.equal(new URL(on.by_offer[""]!.url).pathname, `/v1/financing/${orgId}`);

  // The editor's samples never point a QR code at a made-up address on another host.
  const { readFile } = await import("node:fs/promises");
  const widgets = await readFile(new URL("../../libraries/doc-widgets/firstmate-doc-widgets.js", import.meta.url), "utf8");
  assert.doesNotMatch(widgets, /https:\/\/1m8\.ai\/v1\/financing/);
});
