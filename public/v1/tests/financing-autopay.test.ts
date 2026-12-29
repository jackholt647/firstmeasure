import assert from "node:assert/strict";
import test, { before } from "node:test";
import { chooseOffer, financingFixture, financingOrg, homeownerProject, loans, noticed, saveOffers, told } from "./helpers/financing-fixture.js";
import { sessionClient, type SessionClient } from "./helpers/money-fixture.js";

// The homeowner's side of a loan on their portal (docs/architecture/financing.md, "Funding"): what the portal shows and to
// whom, their word that it came through, and being charged by themselves once it has, only because they chose it.

financingFixture("financing-autopay");
before(saveOffers);

const DAY = 86_400_000;
const homeowner = sessionClient();

async function loanProject(projectId: string) {
  const { client, orgId } = await financingOrg({}, { merchant: true }), home = await homeownerProject(client, orgId, projectId);
  const click = await chooseOffer(orgId, projectId), [loan] = await loans(orgId);
  return { client, orgId, click, loan: loan!, ...home };
}
const card = (number: string) => ({ type: "card", card: { number, exp_month: 12, exp_year: 2034, cvc: "123", name: "Pat Customer", zip: "90210" } });
/** The homeowner types a card and agrees to at most `limit` cents. */
async function agree(portal: string, recordId: string, limit: number, number = "4242424242424242") {
  const { intent } = await homeowner.request("POST", `${portal}/financing/payment-method-intent`, card(number));
  return (await homeowner.request("PUT", `${portal}/financing/autopay`, { record_id: recordId, payment_method_id: intent.payment_method_id, limit_cents: limit, agreed: true })).autopay;
}
async function run(orgId: string, days = 0) {
  return (await import("../payments/autopay.js")).runAutopayForOrganization(orgId, { now: new Date(Date.now() + days * DAY) });
}
const reasons = (result: Awaited<ReturnType<typeof run>>) => result.skipped.map((row) => row.reason);
const payments = async (client: SessionClient, orgId: string, projectId: string) => (await client.request("GET", `/v1/payments/organizations/${orgId}/projects/${projectId}/payments`)).payments;
const fund = (click: string, action_id: string, status = "APPROVED") => noticed({ action_id, event_name: "Funded Loan", status, subId1: click });

test("the portal shows a homeowner their own loans, and neither a guest nor a preview", async () => {
  const { client, orgId, portal, preview, loan } = await loanProject("pay_portal");
  const { financing } = await homeowner.request("GET", portal);
  assert.deepEqual(financing.records, [{ id: loan.id, offer_id: "lender_personal", provider: "Lender Co", product: "Personal loan", type: "personal_loan", state: "opened", opened_at: loan.opened_at, applied_at: "", funded_at: "" }]);
  assert.match(financing.url, /ref=pay_portal\./);
  assert.equal(financing.autopay.offered, true); assert.equal(financing.autopay.owed_cents, 500_000); assert.equal(financing.autopay.days, 3); assert.equal(financing.autopay.authorization, null);
  assert.match(financing.autopay.consent, /up to \{\{limit\}\} in total for this project, from 3 days after/);

  const staff = (await client.request("GET", preview)).financing;
  assert.deepEqual(staff.records, []); assert.equal(staff.autopay.offered, false);
  assert.doesNotMatch(staff.url, /ref=/, "staff pressing it in a preview is not the homeowner's word");

  const { enableExpandedPlatformFixture } = await import("./helpers/platform-fixture.js");
  await enableExpandedPlatformFixture(orgId, { "customer_portal.guest_links": true });
  await client.request("PATCH", `/v1/platform/organizations/${orgId}/projects/pay_portal/customer-portal`, { settings: { sharing: { enabled: true, max_guests: 5, default_expires_days: 30 } } });
  const shared = await homeowner.request("POST", `${portal}/shares`, { label: "Neighbour", preset: "full_view" });
  const guest = `/v1/platform/customer-portals/${new URL(shared.url).searchParams.get("id")}`;
  assert.equal((await homeowner.request("GET", guest)).financing, null);
  assert.ok((await homeowner.raw("POST", `${guest}/financing`, { record_id: loan.id, step: "funded" })).statusCode >= 400);
  assert.ok((await homeowner.raw("PUT", `${guest}/financing/autopay`, { record_id: loan.id, agreed: true, limit_cents: 1 })).statusCode >= 400);
  assert.ok((await homeowner.raw("POST", `${preview}/financing`, { record_id: loan.id, step: "funded" })).statusCode >= 400);
});

test("the homeowner says it came through: billing is told once, and only their own loan can be named", async () => {
  const { client, orgId, portal, loan } = await loanProject("pay_word");
  await homeownerProject(client, orgId, "pay_word_other"); await chooseOffer(orgId, "pay_word_other");
  const [other] = await loans(orgId, "pay_word_other");
  assert.equal(await homeowner.refused("POST", `${portal}/financing`, { record_id: other!.id, step: "funded" }), "financing_not_found");
  assert.equal(await homeowner.refused("POST", `${portal}/financing`, { record_id: loan.id, step: "reversed" }), "financing_step_invalid");
  for (let turn = 0; turn < 2; turn += 1) assert.equal((await homeowner.request("POST", `${portal}/financing`, { record_id: loan.id, step: "funded" })).records[0].state, "funded");
  assert.equal((await loans(orgId, "pay_word"))[0]!.funded_by, "homeowner");
  assert.equal((await told(orgId)).length, 1);
  assert.deepEqual(await payments(client, orgId, "pay_word"), []);
});

test("agreed: it waits for the loan, starts the agreed days after it, and charges only what is due", async () => {
  const { client, orgId, portal, loan, click } = await loanProject("pay_start");
  const autopay = await agree(portal, loan.id, 500_000);
  assert.deepEqual({ ...autopay.authorization, authorized_at: "" }, { record_id: loan.id, status: "waiting", method_label: "Visa ending in 4242", limit_cents: 500_000, charged_cents: 0, days: 3, starts_at: "", authorized_at: "" });
  const { getProjectAutopay } = await import("../payments/autopay.js");
  assert.equal((await getProjectAutopay(orgId, "pay_start"))!.authorization.text, "Money Test Roofing may charge this payment method, up to $5,000.00 in total for this project, from 3 days after my loan is funded. I can cancel at any time.");

  assert.deepEqual(reasons(await run(orgId, 30)), ["financing_not_funded"]);
  await noticed({ action_id: "c1", event_name: "Funding Form Submit", status: "PENDING", subId1: click });
  assert.deepEqual(reasons(await run(orgId, 30)), ["financing_not_funded"], "applied is not funded");
  await fund(click, "c2");
  assert.deepEqual(reasons(await run(orgId, 2.9)), ["financing_wait"]);
  assert.deepEqual(await payments(client, orgId, "pay_start"), []);

  const { charged } = await run(orgId, 3.1);
  assert.deepEqual(charged.map((row) => row.amount_cents), [100_000], "the deposit is due; the final payment is not");
  assert.deepEqual((await run(orgId, 3.2)).charged, []);
  const after = (await homeowner.request("GET", portal)).financing.autopay;
  assert.equal(after.authorization.charged_cents, 100_000); assert.equal(after.authorization.status, "waiting", "as of today"); assert.equal(after.methods.length, 1, "the card they typed can be chosen again");
  assert.equal((await payments(client, orgId, "pay_start"))[0].method.type, "saved_card");
});

test("the company's word alone starts nothing; the homeowner's does", async () => {
  const { orgId, portal, loan } = await loanProject("pay_company");
  await agree(portal, loan.id, 500_000);
  const { advanceFinancing } = await import("../financing/progress.js");
  await advanceFinancing(orgId, loan.id, { step: "funded", by: "company", user_id: "u1" });
  assert.deepEqual(reasons(await run(orgId, 30)), ["financing_not_funded"]);
  await homeowner.request("POST", `${portal}/financing`, { record_id: loan.id, step: "funded" });
  assert.equal((await run(orgId, 4)).charged.length, 1);
});

test("never without agreeing, never more than is owed, and never above what was agreed", async () => {
  const { client, orgId, portal, loan, click } = await loanProject("pay_limit");
  const { intent } = await homeowner.request("POST", `${portal}/financing/payment-method-intent`, card("4242424242424242"));
  const put = (body: Record<string, unknown>) => homeowner.refused("PUT", `${portal}/financing/autopay`, { record_id: loan.id, payment_method_id: intent.payment_method_id, limit_cents: 60_000, agreed: true, ...body });
  assert.equal(await put({ agreed: undefined }), "autopay_authorization_required");
  assert.equal(await put({ agreed: "yes" }), "autopay_authorization_required");
  assert.equal(await put({ limit_cents: 500_001 }), "financing_amount_changed");
  assert.equal(await put({ limit_cents: 0 }), "financing_amount_required");
  assert.equal(await put({ payment_method_id: undefined }), "payment_method_required");
  assert.equal(await put({ payment_method_id: undefined, saved_method_id: "saved_method_of_someone" }), "saved_method_not_found");
  await fund(click, "l1");
  assert.deepEqual(await run(orgId, 30), { charged: [], failed: [], skipped: [] }, "nobody agreed, nothing is charged");

  await agree(portal, loan.id, 60_000);
  assert.deepEqual(reasons(await run(orgId, 4)), ["over_authorized_limit"], "$1,000 is due and $600 was agreed to");
  await agree(portal, loan.id, 120_000);
  assert.equal((await run(orgId, 4)).charged.length, 1);
  // The final payment falls due: $4,000, and $200 of the agreement is left.
  const { listProjectObligations, markPaymentObligationDue } = await import("../payments/storage.js"), { AUTOPAY_CTX } = await import("../payments/autopay.js");
  const final = (await listProjectObligations(orgId, "pay_limit", { skipFlag: true })).find((row) => Number(row.amount_cents) === 400_000)!;
  await markPaymentObligationDue(orgId, String(final.id), new Date().toISOString(), "", AUTOPAY_CTX);
  assert.deepEqual(reasons(await run(orgId, 5)), ["over_authorized_limit"]);
  assert.equal((await payments(client, orgId, "pay_limit")).length, 1);
});

test("it stops while the lender has taken the funding back, and starts again only after a new one", async () => {
  const { orgId, portal, loan, click } = await loanProject("pay_reversed");
  await agree(portal, loan.id, 500_000);
  await fund(click, "v1"); await fund(click, "v1", "REVERSED");
  assert.equal((await homeowner.request("GET", portal)).financing.autopay.authorization.status, "check");
  assert.deepEqual(reasons(await run(orgId, 30)), ["financing_not_funded"]);
  await fund(click, "v2");
  assert.equal((await run(orgId, 4)).charged.length, 1);
});

test("the homeowner cancels at any time, even with everything switched off, and a cancellation is final", async () => {
  const { orgId, portal, loan, click } = await loanProject("pay_cancel");
  await agree(portal, loan.id, 500_000); await fund(click, "k1");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "financing.offers": false, "financing.portal": false });
  assert.deepEqual(reasons(await run(orgId, 30)), ["financing_off"]);
  // Their loan and the way to stop it stay on their portal; the offers do not.
  const { financing } = await homeowner.request("GET", portal);
  assert.equal(financing.url, ""); assert.deepEqual(financing.disclosures, []); assert.equal(financing.records.length, 1);
  assert.equal(financing.autopay.authorization.status, "off"); assert.equal(financing.autopay.offered, false);
  assert.equal((await homeowner.request("DELETE", `${portal}/financing/autopay`)).autopay.authorization, null);
  assert.equal((await homeowner.request("DELETE", `${portal}/financing/autopay`)).autopay.authorization, null, "twice is fine");
  await saveCapabilityValues(orgId, { "financing.offers": true, "financing.portal": true });
  assert.deepEqual(await run(orgId, 30), { charged: [], failed: [], skipped: [] });
});

test("cancelled while a pass is under way: nothing more is charged and nothing brings it back", async () => {
  const { client, orgId, portal, loan, click } = await loanProject("pay_race");
  await agree(portal, loan.id, 500_000); await fund(click, "z1");
  const { cancelHomeownerAutopay, getProjectAutopay } = await import("../payments/autopay.js");
  const [result] = await Promise.all([run(orgId, 4), cancelHomeownerAutopay(orgId, "pay_race")]);
  assert.equal(await getProjectAutopay(orgId, "pay_race"), null);
  assert.equal((await payments(client, orgId, "pay_race")).length, result.charged.length);
  assert.deepEqual((await run(orgId, 5)).charged, []);
});

test("two passes at once charge once", async () => {
  const { client, orgId, portal, loan, click } = await loanProject("pay_twice");
  await agree(portal, loan.id, 500_000); await fund(click, "w1");
  const results = await Promise.all([run(orgId, 4), run(orgId, 4)]);
  assert.equal(results.flatMap((row) => row.charged).length, 1);
  assert.equal((await payments(client, orgId, "pay_twice")).length, 1);
});

test("a card that is refused is tried three times and paused; the company may resume it but not redirect it", async () => {
  const { client, orgId, portal, loan, click } = await loanProject("pay_declined");
  await agree(portal, loan.id, 500_000, "4000000000000002"); await fund(click, "d1");
  for (const day of [4, 5.1, 6.2]) assert.equal((await run(orgId, day)).failed.length, 1);
  assert.equal((await homeowner.request("GET", portal)).financing.autopay.authorization.status, "paused");
  const staff = `/v1/payments/organizations/${orgId}/projects/pay_declined/autopay`, contact = "contact_pay_declined";
  const { intent } = await client.request("POST", `/v1/payments/organizations/${orgId}/payment-method-intents`, card("5555555555554444"));
  const theirs = (await client.request("POST", `/v1/payments/organizations/${orgId}/customers/${contact}/payment-methods`, { provider_payment_method_id: intent.payment_method_id })).payment_method;
  assert.equal(await client.refused("PUT", staff, { saved_method_id: theirs.id, customer_authorized: true }), "autopay_homeowner_authorized");
  const resumed = (await client.request("PUT", staff, { status: "active", customer_authorized: true, authorization_note: "They said so" })).autopay;
  assert.equal(resumed.limit_cents, 500_000); assert.equal(resumed.waits_for.id, loan.id); assert.equal(resumed.authorization.by, "homeowner", "the homeowner's own words stay");
  // With a good card of their own choosing it goes through.
  await agree(portal, loan.id, 500_000);
  assert.equal((await run(orgId, 8)).charged.length, 1);
  await client.request("DELETE", staff);
  assert.equal((await homeowner.request("GET", portal)).financing.autopay.authorization, null);
});

test("not offered beside automatic payments the company set up, or while online payments are off", async () => {
  const { client, orgId, portal, loan } = await loanProject("pay_existing");
  const { intent } = await client.request("POST", `/v1/payments/organizations/${orgId}/payment-method-intents`, card("4242424242424242"));
  const saved = (await client.request("POST", `/v1/payments/organizations/${orgId}/customers/contact_pay_existing/payment-methods`, { provider_payment_method_id: intent.payment_method_id })).payment_method;
  await client.request("PUT", `/v1/payments/organizations/${orgId}/projects/pay_existing/autopay`, { saved_method_id: saved.id, customer_authorized: true });
  const refused = () => homeowner.refused("PUT", `${portal}/financing/autopay`, { record_id: loan.id, saved_method_id: saved.id, limit_cents: 1000, agreed: true });
  assert.equal(await refused(), "financing_autopay_unavailable");
  await homeowner.request("DELETE", `${portal}/financing/autopay`);
  assert.ok(await (await import("../payments/autopay.js")).getProjectAutopay(orgId, "pay_existing"), "a homeowner's cancel leaves the company's own");
  await client.request("DELETE", `/v1/payments/organizations/${orgId}/projects/pay_existing/autopay`);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "customer_portal.payments": false });
  assert.equal(await refused(), "financing_autopay_unavailable");
});

test("a bank payment still clearing is not taken again", async () => {
  const { client, orgId, portal, loan, click } = await loanProject("pay_bank");
  const { intent } = await homeowner.request("POST", `${portal}/financing/payment-method-intent`, { type: "bank", bank: { routing: "110000000", account: "000123456789", account_type: "checking", name: "Pat Customer" } });
  await homeowner.request("PUT", `${portal}/financing/autopay`, { record_id: loan.id, payment_method_id: intent.payment_method_id, limit_cents: 500_000, agreed: true });
  await fund(click, "h1");
  assert.equal((await run(orgId, 4)).charged.length, 1);
  const [payment] = await payments(client, orgId, "pay_bank");
  const again = await run(orgId, 5);
  assert.deepEqual(again.charged, []);
  if (payment.status === "pending") assert.deepEqual(reasons(again), ["payment_clearing"]);
  else { // The simulator cleared it at once: hold one back by hand.
    const { upsertDocument, readDocument } = await import("../platform/storage.js");
    const { listProjectObligations } = await import("../payments/storage.js");
    const deposit = (await listProjectObligations(orgId, "pay_bank", { skipFlag: true })).find((row) => Number(row.amount_cents) === 100_000)!;
    const stored = await readDocument(orgId, "payment_transactions", payment.id);
    await upsertDocument(orgId, "payment_transactions", { ...stored, data: { ...(stored.data as object), status: "pending", metadata: { awaiting_clearance: true, intended_obligation_id: deposit.id } } }, { replace: true });
    await upsertDocument(orgId, "payment_obligations", { id: String(deposit.id), data: { ...deposit, allocated_cents: 0, status: "due" } }, { replace: true });
    assert.deepEqual(reasons(await run(orgId, 6)), ["payment_clearing"]);
  }
});
