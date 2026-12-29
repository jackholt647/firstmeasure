import assert from "node:assert/strict";
import { TEST_LIBRARY_AUTHOR, useLibraryStore } from "./config-library.js";
import { boardMockMerchant, moneyApp, moneyFixture, registerOwner, sessionClient, signedProject } from "./money-fixture.js";
import { enableExpandedPlatformFixture } from "./platform-fixture.js";

/** A company that offers financing, a homeowner's portal, and a lender whose links and notices are made up. */
export const NOTICE_SECRET = "test-impact-secret";
export const OFFER = {
  active: true, order: 10, type: "personal_loan", provider: "Lender Co", product: "Personal loan", headline: "Improve your home.", body: "", facts: [], cta: "Continue to Lender Co",
  tracking_url: "https://lender.example.test/c/1/2/3", tracking_params: { subId1: "click", subId2: "placement" }, notices: { "Funding Form Submit": "applied", "Funded Loan": "funded" },
  disclosure: "Not all applicants approved.", placement_disclosure: "Lender Co (NMLS #1) is not a lender."
};
export const PLACEMENT = {
  headline: "Financing available", body: "", cta: "See options", scan_hint: "Scan", email_line: "Financing:",
  page: { title: "Financing options", intro: "", footer: [], consent: "Tell {{company}} when my loan is funded" },
  charge: { days: 3, consent: "{{company}} may charge this payment method, up to {{limit}} in total for this project, from {{days}} days after my loan is funded. I can cancel at any time." }
};

export function financingFixture(name: string) {
  useLibraryStore();
  moneyFixture(name, {
    FIRSTMATE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_SESSION_SECRET: "financing-test-secret-of-forty-characters",
    PUBLIC_BASE_URL: "https://app.example.test", CORS_ALLOWED_ORIGINS: "https://app.example.test", IMPACT_NOTICE_SECRET: NOTICE_SECRET, IMPACT_ACCOUNT_SID: "", IMPACT_AUTH_TOKEN: ""
  });
}

export async function saveOffers() {
  const { saveLibraryEntry } = await import("../../platform/capability-library.js");
  await saveLibraryEntry("financing_offer", "lender_personal", OFFER, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_offer", "lender_heloc", { ...OFFER, order: 20, type: "home_equity_line", provider: "Home Lender", product: "Home equity line" }, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_placement", "default", PLACEMENT, TEST_LIBRARY_AUTHOR);
}

export const FINANCING_ON = { "financing.offers": true, "financing.portal": true, "platform.customer_portal": true, "customer_portal.payments": true };

export async function financingOrg(values: Record<string, boolean> = {}, options: { merchant?: boolean } = {}) {
  const client = sessionClient(), { orgId, userId } = await registerOwner(client);
  if (options.merchant) await boardMockMerchant(client, orgId);
  await enableExpandedPlatformFixture(orgId, { ...FINANCING_ON, ...values });
  return { client, orgId, userId };
}

/** A signed project ($1,000 due now, $4,000 later) and the address of its homeowner's portal. */
export async function homeownerProject(client: ReturnType<typeof sessionClient>, orgId: string, projectId: string) {
  await signedProject(client, orgId, projectId, { deposit: 1000, final: 4000 });
  const { portal } = await client.request("GET", `/v1/platform/organizations/${orgId}/projects/${projectId}/customer-portal`);
  assert.ok(portal?.public_uuid && portal.preview_uuid);
  return { projectId, portal: `/v1/platform/customer-portals/${portal.public_uuid}`, preview: `/v1/platform/customer-portals/preview/${portal.preview_uuid}` };
}

/** The homeowner presses an offer on the page; with `tell`, they agreed. Returns the click id the lender got. */
export async function chooseOffer(orgId: string, projectId: string, offerId = "lender_personal", tell = true) {
  const { financingProjectRef } = await import("../../financing/service.js");
  const response = await moneyApp().inject({
    method: "POST", url: `/v1/financing/${orgId}/go/${offerId}`, headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ p: financingProjectRef(orgId, projectId), placement: "portal", ...(tell ? { tell: "1" } : {}) }).toString()
  });
  assert.equal(response.statusCode, 200, response.body);
  return new URL(String(/content="1;url=([^"]+)"/.exec(response.body)?.[1]).replace(/&amp;/g, "&")).searchParams.get("subId1")!;
}

export function sendNotice(fields: Record<string, string>, options: { secret?: string | null; method?: "GET" | "POST" } = {}) {
  const secret = options.secret === undefined ? NOTICE_SECRET : options.secret, headers = secret === null ? {} : { "x-impact-notice-secret": secret };
  return options.method === "GET"
    ? moneyApp().inject({ method: "GET", url: `/v1/financing/notices/impact?${new URLSearchParams(fields)}`, headers })
    : moneyApp().inject({ method: "POST", url: "/v1/financing/notices/impact", headers, payload: fields });
}
/** Sends a notice and lets the worker handle it. */
export async function noticed(fields: Record<string, string>, options: Parameters<typeof sendNotice>[1] = {}) {
  const response = await sendNotice(fields, options);
  assert.equal(response.statusCode, 200, response.body);
  const { drainImpactInbox } = await import("../../financing/notices.js");
  return { ...JSON.parse(response.body), drained: await drainImpactInbox() };
}
export async function loans(orgId: string, projectId = "") {
  return (await import("../../financing/records.js")).listFinancing(orgId, projectId);
}
export async function told(orgId: string) {
  const { listDocuments } = await import("../../platform/storage.js");
  return (await listDocuments(orgId, "notifications")).map((row) => row.data as Record<string, any>).filter((note) => String(note.kind).startsWith("financing_"));
}
