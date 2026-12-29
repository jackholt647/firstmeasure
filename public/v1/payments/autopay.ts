import { platformTimersRunOnWorker } from "../platform/runtime.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { isRevisionConflict } from "../platform/project_document_mutation.js";
import { FINANCING_COLLECTION, financingConfirmedAt, financingView } from "../financing/records.js";
import {
  deleteDocument,
  listDocuments,
  listOrganizationIdsWithDocuments,
  readDocument,
  upsertDocument,
  type JsonObject
} from "../platform/storage.js";
import { sendOrganizationTransactionalEmail } from "../email/organization_outbound.js";
import { createHash } from "node:crypto";
import {
  declineMessage,
  findSavedMethod,
  normalizeContactRef,
  prepareCheckout,
  recordProviderChargedPayment
} from "./intake.js";
import { paymentsReadiness, requirePaymentsReady } from "./readiness.js";
import {
  deriveObligationStatus,
  listProjectObligations,
  listProjectPayments,
  recordPaymentEvent
} from "./storage.js";

/**
 * Autopay — charge a stored payment method when a payment obligation comes
 * due. Enrollment is per project ("payment_autopay" collection, one record per
 * project), the charge itself reuses the SAME provider charge path the intake
 * modal drives (recordProviderChargedPayment -> createPayment -> allocation ->
 * ledger), and the runner is registered on the shared heartbeat seam the
 * appointment-confirmation scheduler uses (setInterval + env kill switches).
 *
 * Dunning: a declined charge is retried on a later runner pass, at most once
 * per 24h and at most 3 attempts per obligation; the third failure pauses the
 * enrollment. Success and failure both notify the customer through the
 * organization's existing transactional email engine.
 *
 * A homeowner can also choose it themselves on their portal, to pay from a
 * loan once it is funded (authorizeAfterFinancing). That record names the
 * financing record it waits for (`waits_for`), the days it waits after the
 * lender or the homeowner said the loan is there, and the most it may charge
 * in all (`limit_cents`, against `charged_cents`). It stops by itself while
 * the loan is not funded any more, and only the homeowner changes what it
 * charges; the company can pause it or take it off.
 */

export const PAYMENT_AUTOPAY_COLLECTION = "payment_autopay";

export const AUTOPAY_MAX_ATTEMPTS = 3;
export const AUTOPAY_RETRY_SPACING_MS = 24 * 60 * 60 * 1000;
/** An in-flight marker older than this is considered abandoned (crash). */
const AUTOPAY_INFLIGHT_STALE_MS = 15 * 60 * 1000;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function cents(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function nowIso() {
  return new Date().toISOString();
}

function documentView(doc: unknown): JsonObject {
  const source = asObject(doc);
  const data = asObject(source.data);
  return {
    ...data,
    id: cleanText(data.id || source.id),
    created_at: cleanText(source.created_at || data.created_at),
    updated_at: cleanText(source.updated_at || data.updated_at)
  };
}

function stableId(value: unknown) {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

async function requireMoneyFlag(orgId: string) {
  if (!(await isAppFlagEnabled(orgId, "platform", "money"))) {
    throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
  }
}

/** System actor for runner-driven writes (mirrors PROVIDER_WEBHOOK_CTX). */
export const AUTOPAY_CTX = {
  userId: "system:payment_autopay",
  branchId: "default"
} as unknown as PlatformAuthContext;

function autopayDocId(projectId: string) {
  return `payment_autopay_${stableId(projectId)}`;
}

export function autopayView(record: JsonObject) {
  const status = cleanText(record.status) === "paused" ? "paused" : "active";
  return {
    id: cleanText(record.id),
    project_id: cleanText(record.project_id),
    contact_ref: asObject(record.contact_ref),
    saved_method_id: cleanText(record.saved_method_id),
    method_label: cleanText(record.method_label),
    enrolled_by: cleanText(record.enrolled_by),
    enrolled_at: cleanText(record.enrolled_at),
    status,
    paused_reason: cleanText(record.paused_reason),
    authorization: asObject(record.authorization),
    waits_for: asObject(record.waits_for),
    limit_cents: cents(record.limit_cents) || null,
    charged_cents: cents(record.charged_cents),
    max_amount_cents: Number.isFinite(Number(record.max_amount_cents)) && record.max_amount_cents !== null
      ? Math.max(0, cents(record.max_amount_cents)) || null
      : null,
    last_run_at: cleanText(record.last_run_at),
    failures: asArray(record.failures).map(asObject),
    attempts: asObject(record.attempts),
    created_at: cleanText(record.created_at),
    updated_at: cleanText(record.updated_at)
  };
}

async function readAutopayRecord(orgId: string, projectId: string) {
  const doc = await readDocument(orgId, PAYMENT_AUTOPAY_COLLECTION, autopayDocId(projectId)).catch(() => null);
  return doc ? { ...documentView(doc), revision: cents(asObject(doc).revision) } as JsonObject : null;
}

/** Saves over the copy it was read from: never over a cancellation or another change made meanwhile. */
async function saveAutopayRecord(orgId: string, { revision, ...record }: JsonObject) {
  const doc = await upsertDocument(orgId, PAYMENT_AUTOPAY_COLLECTION, {
    id: cleanText(record.id),
    data: { ...record, updated_at: nowIso() },
    ...(cents(revision) ? { expected_revision: cents(revision) } : {}),
    metadata: {
      kind: "payment_autopay",
      project_id: cleanText(record.project_id),
      status: cleanText(record.status),
      saved_method_id: cleanText(record.saved_method_id)
    }
  }, { replace: true, createOnly: !cents(revision) });
  return { ...documentView(doc), revision: cents(asObject(doc).revision) } as JsonObject;
}

/**
 * Changes a stored enrollment as it is now. `change` gives null to leave it. Null when the enrollment is gone: it was
 * cancelled, and nothing brings it back.
 */
async function changeAutopayRecord(orgId: string, projectId: string, change: (current: JsonObject) => JsonObject | null): Promise<{ record: JsonObject; changed: boolean } | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const current = await readAutopayRecord(orgId, projectId);
    if (!current) return null;
    const next = change(current);
    if (!next) return { record: current, changed: false };
    try { return { record: await saveAutopayRecord(orgId, { ...next, revision: current.revision }), changed: true }; }
    catch (error) { if (!isRevisionConflict(error)) throw error; }
  }
  throw conflict("autopay_changed", "Automatic payments changed while they were being saved. Try again.");
}

export async function getProjectAutopay(orgId: string, projectId: string) {
  await requireMoneyFlag(orgId);
  const record = await readAutopayRecord(orgId, projectId);
  return record ? autopayView(record) : null;
}

export type AutopayEnrollInput = {
  saved_method_id?: string;
  contact_ref?: JsonObject;
  max_amount_cents?: number | null;
  status?: string;
  /**
   * The customer agreed to be charged automatically (card-network rules for
   * merchant-initiated charges need that consent on file before the first one).
   */
  customer_authorized?: boolean;
  authorization_note?: string;
};

/**
 * Enroll or update a project's autopay. Enrollment requires the organization
 * to resolve a payment provider and the saved method to exist. Resuming a
 * paused enrollment clears the per-obligation attempt counters so the runner
 * can charge again on its next pass.
 */
export async function upsertProjectAutopay(orgId: string, projectId: string, input: AutopayEnrollInput, ctx: PlatformAuthContext) {
  await requireMoneyFlag(orgId);
  const existing = await readAutopayRecord(orgId, projectId);
  await requirePaymentsReady(orgId);
  // What a homeowner agreed to themselves is theirs: the company may pause it, resume it or take it off, not redirect it.
  const own = !!existing && homeownerMade(existing);
  if (own && ((cleanText(input.saved_method_id) && cleanText(input.saved_method_id) !== cleanText(existing.saved_method_id))
    || (normalizeContactRef(input.contact_ref) && normalizeContactRef(input.contact_ref) !== normalizeContactRef(existing.contact_ref)))) {
    throw conflict("autopay_homeowner_authorized", "The customer set up these automatic payments themselves. Only they can change how they pay.");
  }
  const savedMethodId = cleanText(input.saved_method_id) || cleanText(existing?.saved_method_id);
  if (!savedMethodId) throw badRequest("autopay_saved_method_required", "Choose a saved payment method to enroll in autopay.");
  const savedMethod = await findSavedMethod(orgId, savedMethodId);
  if (!savedMethod) throw badRequest("saved_method_not_found", "That saved payment method is no longer available.");
  const contactRef = Object.keys(asObject(input.contact_ref)).length
    ? asObject(input.contact_ref)
    : asObject(existing?.contact_ref);
  const contactKey = normalizeContactRef(contactRef);
  if (contactKey && cleanText(savedMethod.contact_ref) !== contactKey) {
    throw badRequest("autopay_method_contact_mismatch", "That saved payment method belongs to a different customer.");
  }
  const priorAuthorization = asObject(existing?.authorization);
  if (!cleanText(priorAuthorization.at) && input.customer_authorized !== true) {
    throw badRequest("autopay_authorization_required", "Confirm the customer agreed to automatic payments before turning autopay on.");
  }
  const authorization = cleanText(priorAuthorization.at) && (own || input.customer_authorized !== true)
    ? priorAuthorization
    : { at: nowIso(), recorded_by_user_id: ctx.userId, note: cleanText(input.authorization_note).slice(0, 500) };
  const requestedStatus = cleanText(input.status);
  const status = requestedStatus === "paused" ? "paused" : requestedStatus === "active" ? "active" : cleanText(existing?.status) || "active";
  const resuming = cleanText(existing?.status) === "paused" && status === "active";
  const now = nowIso();
  const maxAmount = input.max_amount_cents === undefined
    ? (existing ? existing.max_amount_cents ?? null : null)
    : (input.max_amount_cents === null ? null : Math.max(0, cents(input.max_amount_cents)) || null);
  const record = await saveAutopayRecord(orgId, {
    ...(existing ? { revision: existing.revision } : {}),
    ...(own ? { waits_for: asObject(existing.waits_for), limit_cents: cents(existing.limit_cents), charged_cents: cents(existing.charged_cents) } : {}),
    id: autopayDocId(projectId),
    project_id: projectId,
    contact_ref: contactRef,
    saved_method_id: savedMethodId,
    method_label: cleanText(savedMethod.label),
    enrolled_by: cleanText(existing?.enrolled_by) || ctx.userId,
    enrolled_at: cleanText(existing?.enrolled_at) || now,
    status,
    paused_reason: status === "paused" ? cleanText(existing?.paused_reason) || "manual" : "",
    max_amount_cents: maxAmount,
    authorization,
    last_run_at: cleanText(existing?.last_run_at),
    failures: status === "active" && resuming ? [] : asArray(existing?.failures).map(asObject),
    // Resume (or a method change) resets attempt counters so retries restart.
    attempts: own && resuming ? unsettledAttempts(existing) : resuming || (existing && savedMethodId !== cleanText(existing.saved_method_id)) ? {} : asObject(existing?.attempts),
    created_at: cleanText(existing?.created_at) || now
  });
  await recordPaymentEvent(orgId, existing ? "autopay.updated" : "autopay.enrolled", {
    project_id: projectId,
    saved_method_id: savedMethodId,
    status,
    ...(maxAmount ? { max_amount_cents: maxAmount } : {})
  }, ctx);
  return autopayView(record);
}

export async function removeProjectAutopay(orgId: string, projectId: string, ctx: PlatformAuthContext) {
  await requireMoneyFlag(orgId);
  const existing = await readAutopayRecord(orgId, projectId);
  if (!existing) throw notFound("autopay_not_enrolled", "This project is not enrolled in autopay.");
  await deleteDocument(orgId, PAYMENT_AUTOPAY_COLLECTION, autopayDocId(projectId));
  await recordPaymentEvent(orgId, "autopay.unenrolled", { project_id: projectId }, ctx);
  return autopayView(existing);
}

// --- A homeowner's own: pay from a loan once it is funded ----------------------

const homeownerMade = (record: JsonObject) => cleanText(asObject(record.waits_for).kind) === "financing";

/** Charges whose outcome is not known yet, without the count of earlier refusals. */
function unsettledAttempts(record: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(asObject(record.attempts)).map(([id, value]) => [id, asObject(value)] as const)
    .filter(([, entry]) => cleanText(entry.in_flight_at) || cleanText(entry.unknown_checkout_id))) as JsonObject;
}

/** What may still be charged for one amount owed: the limit, less what was charged and what may be being charged. */
function leftToCharge(record: JsonObject, obligationId: string) {
  const reserved = Object.entries(unsettledAttempts(record)).filter(([id]) => id !== obligationId).reduce((sum, [, entry]) => sum + cents(asObject(entry).amount_cents), 0);
  return Math.max(0, cents(record.limit_cents) - cents(record.charged_cents) - reserved);
}

/** When a homeowner's own automatic payments may start; "" while their loan is not funded (or not any more). */
async function financingStart(orgId: string, record: JsonObject) {
  const wait = asObject(record.waits_for), document = await readDocument(orgId, FINANCING_COLLECTION, cleanText(wait.id)).catch(() => null);
  const financing = document ? financingView(document) : null;
  if (!financing || financing.project_id !== cleanText(record.project_id)) return { state: "", starts_at: "" };
  const confirmed = Date.parse(financingConfirmedAt(financing));
  return { state: financing.state as string, starts_at: Number.isFinite(confirmed) ? new Date(confirmed + Math.max(1, cents(wait.days)) * 86_400_000).toISOString() : "" };
}

/** What a homeowner sees of the automatic payments they chose; null when they have none of their own. */
export async function homeownerAutopay(orgId: string, projectId: string, now = new Date()) {
  const record = await readAutopayRecord(orgId, projectId);
  if (!record || !homeownerMade(record)) return null;
  const { state, starts_at } = await financingStart(orgId, record);
  const on = await isCapabilityEnabled(orgId, "financing.portal").catch(() => false);
  return {
    record_id: cleanText(asObject(record.waits_for).id),
    status: cleanText(record.status) === "paused" ? "paused" : !on ? "off" : state === "check" ? "check" : starts_at && Date.parse(starts_at) <= now.getTime() ? "active" : "waiting",
    method_label: cleanText(record.method_label), limit_cents: cents(record.limit_cents), charged_cents: cents(record.charged_cents),
    days: cents(asObject(record.waits_for).days), starts_at, authorized_at: cleanText(asObject(record.authorization).at)
  };
}

/** Whether automatic payments the company enrolled are already on, which a homeowner's own would replace. */
export async function companyAutopayOn(orgId: string, projectId: string) {
  const record = await readAutopayRecord(orgId, projectId);
  return !!record && !homeownerMade(record);
}

/**
 * The homeowner agrees, on their own portal, to be charged once their loan is funded. The caller has checked who they are,
 * that the method is theirs and that the limit is no more than the project owes; `text` is the sentence they agreed to.
 */
export async function authorizeAfterFinancing(orgId: string, projectId: string, input: { financing_id: string; days: number; limit_cents: number; text: string; saved_method_id: string; contact_ref: JsonObject }) {
  const method = await findSavedMethod(orgId, input.saved_method_id);
  if (!method || cleanText(method.contact_ref) !== normalizeContactRef(input.contact_ref)) throw badRequest("saved_method_not_found", "That saved payment method is no longer available.");
  await requirePaymentsReady(orgId, { rail: method.type === "bank" ? "bank" : "card" });
  const limit = cents(input.limit_cents), days = cents(input.days), text = cleanText(input.text);
  if (limit <= 0 || days < 1 || !text) throw badRequest("autopay_authorization_required", "The homeowner has to agree to an amount and a wait.");
  const existing = await readAutopayRecord(orgId, projectId);
  if (existing && !homeownerMade(existing)) throw conflict("autopay_already_on", "Automatic payments are already set up for this project.");
  const now = nowIso();
  await saveAutopayRecord(orgId, {
    ...(existing ? { revision: existing.revision } : {}),
    id: autopayDocId(projectId), project_id: projectId, contact_ref: input.contact_ref, saved_method_id: method.id, method_label: method.label,
    enrolled_by: "homeowner", enrolled_at: now, status: "active", paused_reason: "", max_amount_cents: null,
    waits_for: { kind: "financing", id: input.financing_id, days }, limit_cents: limit, charged_cents: 0,
    authorization: { at: now, by: "homeowner", text, limit_cents: limit, days, financing_id: input.financing_id },
    last_run_at: "", failures: [], attempts: existing ? unsettledAttempts(existing) : {}, created_at: cleanText(existing?.created_at) || now
  });
  await recordPaymentEvent(orgId, "autopay.enrolled", { project_id: projectId, saved_method_id: method.id, by: "homeowner", financing_id: input.financing_id, limit_cents: limit, days }, null);
}

/** The homeowner takes their agreement back: always possible, and nothing is charged from then on. */
export async function cancelHomeownerAutopay(orgId: string, projectId: string) {
  const record = await readAutopayRecord(orgId, projectId);
  if (!record || !homeownerMade(record)) return false;
  await deleteDocument(orgId, PAYMENT_AUTOPAY_COLLECTION, autopayDocId(projectId));
  await recordPaymentEvent(orgId, "autopay.unenrolled", { project_id: projectId, by: "homeowner", financing_id: cleanText(asObject(record.waits_for).id), charged_cents: cents(record.charged_cents) }, null);
  return true;
}

// --- Runner ------------------------------------------------------------------

function attemptState(record: JsonObject, obligationId: string) {
  const attempts = asObject(record.attempts);
  const entry = asObject(attempts[obligationId]);
  return {
    unknown_checkout_id: cleanText(entry.unknown_checkout_id),
    count: Math.max(0, cents(entry.count)),
    last_attempt_at: cleanText(entry.last_attempt_at),
    in_flight_at: cleanText(entry.in_flight_at),
    timestamps: asArray(entry.timestamps).map(cleanText).filter(Boolean)
  };
}

function withAttempt(record: JsonObject, obligationId: string, patch: JsonObject | null): JsonObject {
  const attempts = asObject(record.attempts);
  if (patch === null) delete attempts[obligationId];
  else attempts[obligationId] = { ...asObject(attempts[obligationId]), ...patch };
  return { ...record, attempts };
}

/** What came of a charge, kept with the enrollment; once it was cancelled there is nothing to keep it with. */
async function keepOutcome(orgId: string, projectId: string, record: JsonObject, change: (current: JsonObject) => JsonObject) {
  const kept = await changeAutopayRecord(orgId, projectId, change);
  return kept ? { record: kept.record, gone: false } : { record: change(record), gone: true };
}

async function autopayContactEmail(orgId: string, record: JsonObject, projectId: string) {
  const direct = cleanText(asObject(record.contact_ref).email).toLowerCase();
  if (direct) return direct;
  const project = documentView(await readDocument(orgId, "projects", projectId).catch(() => null));
  const contacts = asArray(project.contacts).map(asObject);
  const primary = contacts.find((contact) => contact.primary === true) || contacts.find((contact) => cleanText(contact.email)) || {};
  return cleanText(primary.email || asObject(project.customer).email || project.customer_email).toLowerCase();
}

async function sendAutopayEmail(orgId: string, record: JsonObject, projectId: string, input: {
  subject: string;
  body: string;
  idempotencyKey: string;
  tag: string;
}) {
  const recipient = await autopayContactEmail(orgId, record, projectId).catch(() => "");
  if (!recipient) return { ok: false, skipped: true };
  return sendOrganizationTransactionalEmail({
    organizationId: orgId,
    branchId: "default",
    to: recipient,
    subject: input.subject,
    textBody: input.body,
    htmlBody: `<p>${input.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`,
    purpose: "billing",
    projectId,
    tags: ["autopay", input.tag],
    source: { type: "system", id: "payment_autopay" },
    idempotencyKey: input.idempotencyKey
  }, AUTOPAY_CTX).catch(() => ({ ok: false }));
}

export type AutopayRunResult = {
  charged: Array<{ project_id: string; obligation_id: string; payment_id: string; amount_cents: number }>;
  failed: Array<{ project_id: string; obligation_id: string; decline_category: string; paused: boolean }>;
  skipped: Array<{ project_id: string; obligation_id?: string; reason: string }>;
};

/**
 * One autopay pass for an organization: charge every due/overdue, unpaid,
 * unheld obligation in actively-enrolled projects through the provider charge
 * path, allocating to the specific obligation. Never double-charges: open
 * balance comes from allocations, and a persisted per-obligation in-flight
 * lock guards the window between charge and record.
 */
export async function runAutopayForOrganization(orgId: string, options: { now?: Date } = {}): Promise<AutopayRunResult> {
  const result: AutopayRunResult = { charged: [], failed: [], skipped: [] };
  if (!(await isAppFlagEnabled(orgId, "platform", "money"))) return result;
  // Autopay charges only while the organization can take payments.
  if (!(await paymentsReadiness(orgId).catch(() => null))?.ready) return result;
  const now = options.now || new Date();
  const enrollments = (await listDocuments(orgId, PAYMENT_AUTOPAY_COLLECTION)).map(documentView)
    .filter((record) => cleanText(record.status) !== "paused");
  for (const enrollment of enrollments) {
    const projectId = cleanText(enrollment.project_id);
    if (!projectId) continue;
    let record = (await readAutopayRecord(orgId, projectId)) || enrollment;
    if (cleanText(record.status) === "paused") continue;
    const savedMethod = await findSavedMethod(orgId, cleanText(record.saved_method_id));
    if (!savedMethod) {
      result.skipped.push({ project_id: projectId, reason: "saved_method_missing" });
      continue;
    }
    const own = homeownerMade(record);
    if (own) {
      const start = Date.parse((await financingStart(orgId, record)).starts_at);
      const reason = !(await isCapabilityEnabled(orgId, "financing.portal").catch(() => false)) ? "financing_off"
        : !Number.isFinite(start) ? "financing_not_funded" : now.getTime() < start ? "financing_wait" : "";
      if (reason) { result.skipped.push({ project_id: projectId, reason }); continue; }
    }
    // A bank payment on its way is not on the amount owed until it clears; charging that again would take it twice.
    const clearing = new Set((await listProjectPayments(orgId, projectId, { skipFlag: true }))
      .filter((payment) => cleanText(payment.status) === "pending" && asObject(payment.metadata).awaiting_clearance === true)
      .map((payment) => cleanText(asObject(payment.metadata).intended_obligation_id)).filter(Boolean));
    const obligations = (await listProjectObligations(orgId, projectId, { skipFlag: true }).catch(() => []))
      .filter((obligation) => cleanText(obligation.direction) === "inbound")
      .filter((obligation) => ["due", "overdue"].includes(deriveObligationStatus(obligation, now)))
      .filter((obligation) => {
        const metadata = asObject(obligation.metadata);
        return metadata.manual_hold !== true && metadata.autopay_hold !== true;
      });
    for (const obligation of obligations) {
      if (cleanText(record.status) === "paused") break;
      const obligationId = cleanText(obligation.id);
      const open = Math.max(0, cents(obligation.amount_cents) - cents(obligation.allocated_cents));
      if (open <= 0) continue;
      if (clearing.has(obligationId)) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "payment_clearing" });
        continue;
      }
      if (own && open > leftToCharge(record, obligationId)) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "over_authorized_limit" });
        continue;
      }
      const maxAmount = record.max_amount_cents === null || record.max_amount_cents === undefined
        ? 0
        : Math.max(0, cents(record.max_amount_cents));
      if (maxAmount > 0 && open > maxAmount) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "over_max_amount" });
        continue;
      }
      const attempt = attemptState(record, obligationId);
      const inFlightAt = Date.parse(attempt.in_flight_at);
      if (Number.isFinite(inFlightAt) && now.getTime() - inFlightAt < AUTOPAY_INFLIGHT_STALE_MS) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "charge_in_flight" });
        continue;
      }
      if (attempt.count >= AUTOPAY_MAX_ATTEMPTS) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "attempts_exhausted" });
        continue;
      }
      const lastAttemptAt = Date.parse(attempt.last_attempt_at);
      if (attempt.count > 0 && Number.isFinite(lastAttemptAt)
        && now.getTime() - lastAttemptAt < AUTOPAY_RETRY_SPACING_MS) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "retry_spacing" });
        continue;
      }
      // Persist the in-flight lock BEFORE charging so a concurrent/crashed
      // pass cannot double-charge the same obligation.
      // One checkout per attempt: retrying the same attempt (a lost answer)
      // is the same request to the processor and never a second charge.
      const checkoutId = cleanText(attempt.unknown_checkout_id)
        || `checkout_autopay_${createHash("sha256").update(`${projectId}:${obligationId}`).digest("hex").slice(0, 20)}_${attempt.count + 1}`;
      // The enrollment is read again for it: cancelled, paused, changed or taken up elsewhere since, nothing is charged.
      const methodId = cleanText(record.saved_method_id), agreedAt = cleanText(asObject(record.authorization).at);
      const claim = await changeAutopayRecord(orgId, projectId, (current) => {
        const inFlight = Date.parse(attemptState(current, obligationId).in_flight_at);
        if (cleanText(current.status) === "paused" || cleanText(current.saved_method_id) !== methodId || cleanText(asObject(current.authorization).at) !== agreedAt
          || (Number.isFinite(inFlight) && now.getTime() - inFlight < AUTOPAY_INFLIGHT_STALE_MS)
          || (own && open > leftToCharge(current, obligationId))) return null;
        return withAttempt(current, obligationId, { in_flight_at: now.toISOString(), checkout_id: checkoutId, amount_cents: open });
      });
      if (!claim?.changed) {
        result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: claim ? "enrollment_changed" : "cancelled" });
        break;
      }
      record = claim.record;
      let gone = false;
      try {
        await prepareCheckout(orgId, {
          checkout_id: checkoutId,
          amount_cents: open,
          method: cleanText(savedMethod.type) === "bank" ? "bank" : "card",
          channel: "autopay",
          initiated_by: "merchant",
          scheduled: true,
          apply_surcharge: false,
          project_id: projectId,
          branch_id: cleanText(obligation.branch_id || "default") || "default",
          contact_ref: asObject(record.contact_ref),
          invoice_id: cleanText(asObject(obligation.metadata).invoice_id) || obligationId,
          description: `Autopay: ${cleanText(obligation.label) || "scheduled payment"}`
        });
        const charged = await recordProviderChargedPayment(orgId, null, {
          checkout_id: checkoutId,
          amount_cents: open,
          saved_method_id: cleanText(record.saved_method_id),
          project_id: projectId,
          branch_id: cleanText(obligation.branch_id || "default") || "default",
          // Autopay charges exactly the obligation's open balance so the
          // allocation satisfies it to the cent; surcharge stays off.
          apply_surcharge: false,
          contact_ref: asObject(record.contact_ref),
          payment: {
            kind: "customer_payment",
            obligation_id: obligationId,
            allocation_mode: "autopay",
            notes: `Autopay charge for ${cleanText(obligation.label) || "scheduled payment"}.`,
            metadata: { autopay: true, autopay_enrollment_id: cleanText(record.id), obligation_id: obligationId }
          }
        }, AUTOPAY_CTX);
        const payment = asObject(charged.payment);
        const unapplied = (charged as JsonObject).needs_review === true;
        ({ record, gone } = await keepOutcome(orgId, projectId, record, (current) => ({
          ...withAttempt(current, obligationId, null), last_run_at: now.toISOString(),
          ...(homeownerMade(current) ? { charged_cents: cents(current.charged_cents) + open } : {}),
          // Charged, and somebody has to put it on the amount owed: until then the same amount would be charged again.
          ...(unapplied ? { status: "paused", paused_reason: "needs_review" } : {})
        })));
        result.charged.push({
          project_id: projectId,
          obligation_id: obligationId,
          payment_id: cleanText(payment.id),
          amount_cents: cents(payment.amount_cents)
        });
        await recordPaymentEvent(orgId, "autopay.charged", {
          project_id: projectId,
          obligation_id: obligationId,
          payment_id: cleanText(payment.id),
          amount_cents: cents(payment.amount_cents),
          saved_method_id: cleanText(record.saved_method_id)
        }, AUTOPAY_CTX);
        await sendAutopayEmail(orgId, record, projectId, {
          subject: `Payment received — ${cleanText(obligation.label) || "scheduled payment"}`,
          body: `Your automatic payment of $${(cents(payment.amount_cents) / 100).toFixed(2)} for "${cleanText(obligation.label) || "your scheduled payment"}" was charged to ${cleanText(record.method_label) || "your saved payment method"}. Thank you.`,
          idempotencyKey: `autopay_receipt:${cleanText(payment.id)}`,
          tag: "autopay-receipt"
        });
      } catch (error) {
        const platformError = error as { code?: string; details?: JsonObject; message?: string };
        if (cleanText(platformError.code) === "payment_outcome_unknown") {
          // The processor may have charged: the next pass looks this same
          // checkout up instead of starting another charge.
          ({ record, gone } = await keepOutcome(orgId, projectId, record, (current) => withAttempt(current, obligationId, { in_flight_at: "", unknown_checkout_id: checkoutId })));
          result.skipped.push({ project_id: projectId, obligation_id: obligationId, reason: "outcome_unknown" });
          if (gone) break;
          continue;
        }
        const declineCategory = cleanText(asObject(platformError.details).decline_category)
          || (cleanText(platformError.code) === "payment_declined" ? "generic_decline" : "charge_error");
        const message = cleanText(platformError.message) || declineMessage(declineCategory);
        const nextCount = attempt.count + 1;
        const paused = nextCount >= AUTOPAY_MAX_ATTEMPTS;
        ({ record, gone } = await keepOutcome(orgId, projectId, record, (current) => ({
          ...withAttempt(current, obligationId, {
            count: nextCount,
            last_attempt_at: now.toISOString(),
            in_flight_at: "",
            unknown_checkout_id: "",
            timestamps: [...attempt.timestamps, now.toISOString()]
          }),
          last_run_at: now.toISOString(),
          failures: [
            ...asArray(current.failures).map(asObject),
            { at: now.toISOString(), obligation_id: obligationId, decline_category: declineCategory, message }
          ].slice(-20),
          ...(paused ? { status: "paused", paused_reason: "max_attempts" } : {})
        })));
        result.failed.push({ project_id: projectId, obligation_id: obligationId, decline_category: declineCategory, paused });
        await recordPaymentEvent(orgId, "autopay.charge_failed", {
          project_id: projectId,
          obligation_id: obligationId,
          decline_category: declineCategory,
          attempt: nextCount,
          paused
        }, AUTOPAY_CTX);
        if (paused) {
          await recordPaymentEvent(orgId, "autopay.paused", {
            project_id: projectId,
            obligation_id: obligationId,
            reason: "max_attempts"
          }, AUTOPAY_CTX);
        }
        await sendAutopayEmail(orgId, record, projectId, {
          subject: `Automatic payment failed — ${cleanText(obligation.label) || "scheduled payment"}`,
          body: `We could not charge ${cleanText(record.method_label) || "your saved payment method"} for "${cleanText(obligation.label) || "your scheduled payment"}". ${message}${paused ? " Automatic payments are paused for this project — please update your payment method." : " We will retry automatically."}`,
          idempotencyKey: `autopay_failure:${obligationId}:${nextCount}`,
          tag: "autopay-failure"
        });
      }
      if (gone) break;
    }
  }
  return result;
}

// --- Scheduler (same seam as the appointment-confirmation scheduler) --------

let running = false;

export async function runAutopayTick(options: { now?: Date } = {}) {
  if (running) return { organizations: 0, skipped: true };
  running = true;
  try {
    let organizations = 0;
    // Only organizations with enrollments do provider work: one query names them, in listOrganizations order.
    for (const orgId of await listOrganizationIdsWithDocuments(PAYMENT_AUTOPAY_COLLECTION)) {
      if (!orgId) continue;
      organizations += 1;
      await runAutopayForOrganization(orgId, options).catch(() => null);
    }
    return { organizations, skipped: false };
  } finally {
    running = false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
const AUTOPAY_TICK_INTERVAL_MS = 60 * 60 * 1000;

export function startAutopayScheduler() {
  // In a cluster the platform worker runs the hourly tick once ("payments-autopay"), not every HTTP process.
  if (timer || platformTimersRunOnWorker() || process.env.PAYMENT_AUTOPAY_DISABLED === "1" || process.env.PLATFORM_HEARTBEAT_DISABLED === "1") return;
  timer = setInterval(() => void runAutopayTick().catch(() => null), AUTOPAY_TICK_INTERVAL_MS);
  timer.unref?.();
}

export function stopAutopayScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
