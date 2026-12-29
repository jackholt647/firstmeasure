import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import type { JsonObject } from "../platform/storage.js";
import { authorizeAfterFinancing, cancelHomeownerAutopay, companyAutopayOn, homeownerAutopay } from "../payments/autopay.js";
import { createSavedMethod, normalizeContactRef, paymentIntakeConfig, tokenizePaymentMethod } from "../payments/intake.js";
import { cents, object, text } from "../payments/project_money.js";
import { requirePaymentsReady } from "../payments/readiness.js";
import { paymentMethodIntentSchema } from "../payments/schemas.js";
import { recordPaymentEvent } from "../payments/storage.js";
import { projectMoney } from "../financials/facts.js";
import { owedOnProject } from "../financials/financing.js";
import { advanceFinancing } from "./progress.js";
import { listFinancing, type FinancingRecord } from "./records.js";
import { fillCompany, financingPlacement, financingPlacementCopy, type FinancingPlacementView } from "./service.js";

/**
 * Financing on the homeowner's portal (docs/architecture/financing.md, "Funding"): the card that leads to the financing
 * page, the loans they agreed to share, their word that one came through, and being charged by themselves once it has. The
 * routes are the portal's own (platform/api.ts) and pass who it is: the portal's owner, never a guest or a preview.
 */
export type PortalHomeowner = { orgId: string; projectId: string; branchId?: string; company: string; contact: JsonObject };

const PORTAL_FIELDS = ["id", "offer_id", "provider", "product", "type", "state", "opened_at", "applied_at", "funded_at"] as const;
const portalRecord = (record: FinancingRecord) => Object.fromEntries(PORTAL_FIELDS.map((field) => [field, record[field]]));
const GOING = new Set(["opened", "applied", "funded"]);

const chargeCopy = (company: string) => {
  const copy = financingPlacementCopy()?.charge;
  return copy ? { days: copy.days, text: fillCompany(copy.consent, company).replace(/\{\{\s*days\s*\}\}/g, String(copy.days)) } : null;
};
/** As the portal writes an amount, so what is kept is what was on the screen. */
const dollars = (amount: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount / 100);

async function owedCents(orgId: string, projectId: string) {
  const money = await projectMoney(orgId, projectId);
  return money ? Math.max(0, owedOnProject(money, new Intl.DateTimeFormat("en-CA", { timeZone: money.timeZone }).format(new Date()))) : 0;
}

async function autopayFor(home: PortalHomeowner, records: FinancingRecord[], preview: boolean) {
  const none = { offered: false, days: 0, consent: "", owed_cents: 0, methods: [] as JsonObject[], tokenization: null as JsonObject | null, rails: { card: false, bank: false }, authorization: null as Awaited<ReturnType<typeof homeownerAutopay>> };
  if (preview) return none;
  const authorization = await homeownerAutopay(home.orgId, home.projectId), copy = chargeCopy(home.company);
  if (!copy || !(await isCapabilityEnabled(home.orgId, "financing.portal")) || !records.some((record) => GOING.has(record.state)) || !normalizeContactRef(home.contact)
    || !(await isCapabilityEnabled(home.orgId, "customer_portal.payments")) || await companyAutopayOn(home.orgId, home.projectId)) return { ...none, authorization };
  const [intake, owed] = await Promise.all([paymentIntakeConfig(home.orgId, home.contact, home.branchId), owedCents(home.orgId, home.projectId)]);
  if (!intake.ready) return { ...none, authorization };
  return {
    offered: owed > 0, days: copy.days, consent: copy.text, owed_cents: owed,
    methods: intake.saved_methods.map((method) => ({ id: text(method.id), label: text(method.label), type: text(method.type) === "ach" ? "bank" : "card" })),
    tokenization: intake.tokenization as JsonObject | null, rails: intake.rails, authorization
  };
}

const NO_OFFERS: FinancingPlacementView = { url: "", headline: "", body: "", cta: "", scan_hint: "", email_line: "", disclosures: [], providers: [] };

/** What the portal's payload carries. A staff preview gets the card alone, on a link that names no project. */
export async function portalFinancing(home: PortalHomeowner, preview: boolean) {
  const [view, records] = await Promise.all([
    financingPlacement(home.orgId, "portal", { projectId: preview ? "" : home.projectId, company: home.company }), preview ? [] : listFinancing(home.orgId, home.projectId)
  ]);
  // Switched off since: no offers, but a loan they shared stays on their portal, with the way to stop being charged.
  if (!view && !records.length) return null;
  return { ...(view ?? { ...NO_OFFERS }), records: records.map(portalRecord), autopay: await autopayFor(home, records, preview) };
}

async function requirePortalFinancing(orgId: string) {
  if (!(await isCapabilityEnabled(orgId, "financing.portal"))) throw forbidden("financing_unavailable", "Financing is not available on this portal.");
}
async function ownRecord(home: PortalHomeowner, recordId: unknown) {
  const record = (await listFinancing(home.orgId, home.projectId)).find((row) => row.id === text(recordId));
  if (!record) throw notFound("financing_not_found", "This financing was not found.");
  return record;
}

/** "It came through": the homeowner's own word, which the lender's may confirm later. */
export async function homeownerFinancingStep(home: PortalHomeowner, body: JsonObject) {
  if (text(body.step) !== "funded") throw badRequest("financing_step_invalid", "Choose what happened with your loan.");
  const record = await ownRecord(home, body.record_id);
  await advanceFinancing(home.orgId, record.id, { step: "funded", by: "homeowner" });
  const records = await listFinancing(home.orgId, home.projectId);
  return { records: records.map(portalRecord), autopay: await autopayFor(home, records, false) };
}

async function offeredAutopay(home: PortalHomeowner) {
  await requirePortalFinancing(home.orgId);
  const autopay = await autopayFor(home, await listFinancing(home.orgId, home.projectId), false);
  if (!autopay.offered) throw conflict("financing_autopay_unavailable", "Automatic payment is not available for this project.");
  return autopay;
}

/** A new card or bank account, typed into the processor's own secure fields. */
export async function homeownerMethodIntent(home: PortalHomeowner, body: JsonObject) {
  await offeredAutopay(home);
  const input = paymentMethodIntentSchema.parse(body);
  const { provider } = await requirePaymentsReady(home.orgId, { rail: ["bank", "ach"].includes(text(input.type)) ? "bank" : "card" });
  return tokenizePaymentMethod(home.orgId, provider, input);
}

/** The homeowner agrees to be charged once their loan is funded, up to an amount no greater than what they owe now. */
export async function authorizeHomeownerAutopay(home: PortalHomeowner, body: JsonObject) {
  const offered = await offeredAutopay(home);
  if (body.agreed !== true) throw badRequest("autopay_authorization_required", "Tick the box to agree first.");
  const record = await ownRecord(home, body.record_id);
  if (!GOING.has(record.state)) throw conflict("financing_autopay_unavailable", "Automatic payment is not available for this loan.");
  const limit = cents(body.limit_cents);
  if (limit <= 0) throw badRequest("financing_amount_required", "Enter the most that can be charged.");
  if (limit > offered.owed_cents) throw conflict("financing_amount_changed", "What you owe has changed. Check the amount and agree again.", { owed_cents: offered.owed_cents });
  let methodId = text(body.saved_method_id);
  if (methodId) {
    if (!offered.methods.some((method) => method.id === methodId)) throw badRequest("saved_method_not_found", "That saved payment method is no longer available.");
  } else {
    const token = text(body.payment_method_id);
    if (!token) throw badRequest("payment_method_required", "Enter the payment details to continue.");
    const { provider } = await requirePaymentsReady(home.orgId);
    // The processor says what it is; one it does not know under this account is not kept.
    const details = await provider.getPaymentMethod(token).catch(() => null);
    if (!details) throw badRequest("payment_method_invalid", "Those payment details could not be checked. Enter them again.");
    const saved = await createSavedMethod(home.orgId, home.contact, {
      provider: provider.provider, provider_payment_method_id: token, type: details.type === "card" ? "card" : "bank", brand: details.brand, last4: details.last4, exp_month: details.exp_month, exp_year: details.exp_year
    });
    methodId = saved.id;
    await recordPaymentEvent(home.orgId, "payment_method.saved", { contact_ref: normalizeContactRef(home.contact), method_id: saved.id, by: "homeowner" }, null);
  }
  const copy = chargeCopy(home.company)!;
  await authorizeAfterFinancing(home.orgId, home.projectId, {
    financing_id: record.id, days: copy.days, limit_cents: limit, text: copy.text.replace(/\{\{\s*limit\s*\}\}/g, dollars(limit)), saved_method_id: methodId, contact_ref: object(home.contact)
  });
  return { autopay: await autopayFor(home, await listFinancing(home.orgId, home.projectId), false) };
}

/** Always possible, whatever was switched off since. */
export async function stopHomeownerAutopay(home: PortalHomeowner) {
  await cancelHomeownerAutopay(home.orgId, home.projectId);
  return { autopay: await autopayFor(home, await listFinancing(home.orgId, home.projectId), false) };
}
