import type { PlatformAuthContext } from "../platform/auth.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { forbidden, notFound } from "../platform/errors.js";
import {
  listDocuments,
  readDocument,
  upsertDocument,
  type JsonObject
} from "../platform/storage.js";
import { addDays, dayIn } from "../financials/values.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import type { PaymentProviderAdapter } from "./providers/types.js";
import {
  PAYMENT_TRANSACTION_COLLECTION,
  patchPaymentProviderFields,
  setPaymentCleared,
  setPaymentUncleared
} from "./storage.js";

/**
 * Payout + dispute projections and the finance-summary read model.
 *
 * `payment_payouts` and `payment_disputes` are org-scoped collections fed by
 * provider webhook events (webhooks_forward.ts) — the batches-to-bank data
 * behind the finance dashboards. Read functions here back the
 * /payouts, /disputes and /finance-summary API routes.
 */

export const PAYMENT_PAYOUT_COLLECTION = "payment_payouts";
export const PAYMENT_DISPUTE_COLLECTION = "payment_disputes";

// Forward: created, held, staged (waiting to be sent, as while no bank is linked), pending, completed, returned, cancelled, failed.
const PAYOUT_OPEN_STATUSES = ["created", "staged", "pending", "pended", "held", "retried", "updated", "in_transit"];
const PAYOUT_UNDONE_STATUSES = ["returned", "cancelled", "failed"];
const DISPUTE_CLOSED_STATUSES = ["accepted", "won", "lost", "closed", "cancelled"];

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

function documentData(doc: unknown) {
  return asObject(asObject(doc).data);
}

function documentView(doc: unknown): JsonObject {
  const source = asObject(doc);
  return {
    ...documentData(doc),
    id: cleanText(documentData(doc).id || source.id),
    // The record's own date first: a payout carries when the processor made it.
    created_at: cleanText(documentData(doc).created_at || source.created_at),
    updated_at: cleanText(source.updated_at || documentData(doc).updated_at)
  };
}

async function requireMoneyFlag(orgId: string) {
  if (!(await isAppFlagEnabled(orgId, "platform", "money"))) {
    throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
  }
}

function stableDocId(value: unknown) {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

/**
 * Webhook-context actor for provider-driven reconciliation writes (payout
 * arrival auto-clearing member transactions, mirrored provider refunds).
 * createPayment / setPaymentCleared only read userId + branchId off the
 * context, so a minimal system identity is sufficient and auditable.
 */
export const PROVIDER_WEBHOOK_CTX = {
  userId: "system:payment_provider_webhook",
  branchId: "default"
} as unknown as PlatformAuthContext;

async function listTransactionViews(orgId: string) {
  return (await listDocuments(orgId, PAYMENT_TRANSACTION_COLLECTION)).map(documentView);
}

/** Maps provider-side payment ids to our payment_transactions records. */
export async function resolveTransactionsByProviderPaymentIds(orgId: string, providerPaymentIds: string[]) {
  const wanted = new Set(providerPaymentIds.map(cleanText).filter(Boolean));
  if (!wanted.size) return [] as JsonObject[];
  return (await listTransactionViews(orgId))
    .filter((payment) => wanted.has(cleanText(asObject(payment.processor).provider_payment_id)));
}

/**
 * What a payout is made of, read from the processor: Forward's payout and its events name no payments, only its ledger
 * lines do. `fees` is each payment's processing fee.
 */
export async function readPayoutMembers(provider: PaymentProviderAdapter, providerPayoutId: string) {
  const payments: string[] = [], fees: Record<string, number> = {}, seen = new Set<string>();
  let cursor = "";
  for (let page = 0; page < PAYOUT_MEMBER_PAGES; page += 1) {
    const lines = await provider.listPayoutTransactions(providerPayoutId, { limit: 50, ...(cursor ? { starting_after: cursor } : {}) });
    const fresh = lines.filter((line) => !seen.has(line.id));
    for (const line of fresh) {
      seen.add(line.id);
      if (line.source_type === "payment") payments.push(line.source_id);
      if (line.source_type === "fee" && line.root_source_id) fees[line.root_source_id] = (fees[line.root_source_id] || 0) - line.amount_cents;
    }
    if (lines.length < 50 || !fresh.length) return { payment_ids: payments, payment_fees: fees };
    cursor = lines[lines.length - 1]!.id;
  }
  throw new Error(`Payout ${providerPayoutId} has more ledger lines than were read.`);
}
const PAYOUT_MEMBER_PAGES = 200;

/** What a payout cost: Forward sends it as ledger lines in the summary, plus its own fee on the payout; the simulator as one number. */
function payoutFeeCents(data: JsonObject, existing: JsonObject) {
  if (data.fee !== undefined || data.fee_cents !== undefined) return cents(data.fee ?? data.fee_cents);
  const summary = asArray(data.transaction_summary).map(asObject);
  if (!summary.length && data.fee_amount === undefined) return cents(existing.fee_cents);
  const lines = summary.filter((line) => ["fee", "fee_refund"].includes(cleanText(line.type))).reduce((sum, line) => sum - cents(line.amount), 0);
  return Math.max(0, lines + Math.max(0, cents(data.fee_amount)));
}

/**
 * Projects a v2.payout.* event into the payment_payouts collection. On
 * creation the member transactions are stamped with the payout id; on
 * completion arrival is recorded and each member transaction is auto-cleared
 * (the manual cleared_at flag the plan replaces with settlement data).
 */
export async function upsertPayoutFromEvent(orgId: string, eventType: string, event: JsonObject) {
  const data = asObject(event.data);
  const providerPayoutId = cleanText(data.id);
  if (!providerPayoutId) return null;
  const payoutId = `payment_payout_${stableDocId(providerPayoutId)}`;
  const existing = documentView(await readDocument(orgId, PAYMENT_PAYOUT_COLLECTION, payoutId).catch(() => null));
  const now = nowIso();
  // Told late (a redelivery after a newer one): what is recorded is newer.
  const changedAt = cleanText(data.updated_at), recordedAt = cleanText(existing.provider_updated_at);
  if (changedAt && recordedAt && Date.parse(changedAt) < Date.parse(recordedAt)) return existing;
  const suffixStatus = cleanText(eventType.split(".").pop());
  const status = cleanText(data.status) || (suffixStatus === "created" || suffixStatus === "updated" ? cleanText(existing.status) || "created" : suffixStatus) || "created";

  const providerPaymentIds = asArray(data.payment_ids ?? data.payments ?? data.transaction_ids).map(cleanText).filter(Boolean);
  const paymentFees = asObject(data.payment_fees);
  let transactionIds = asArray(existing.transaction_ids).map(cleanText).filter(Boolean);
  if (providerPaymentIds.length) {
    const matched = await resolveTransactionsByProviderPaymentIds(orgId, providerPaymentIds);
    transactionIds = Array.from(new Set([...transactionIds, ...matched.map((payment) => cleanText(payment.id))]));
    for (const payment of matched) {
      const fee = paymentFees[cleanText(asObject(payment.processor).provider_payment_id)], costs = fee !== undefined && !cents(payment.fee_cents);
      if (cleanText(payment.payout_id) === payoutId && !costs) continue;
      await patchPaymentProviderFields(orgId, cleanText(payment.id), {
        payout_id: payoutId,
        ...(costs ? { fee_cents: cents(fee), merchant_amount_cents: cents(payment.amount_cents) - cents(fee) } : {})
      });
    }
  }

  const completed = status === "completed";
  const arrivedAt = completed ? (cleanText(data.arrived_at || data.completed_at) || cleanText(existing.arrived_at) || now) : cleanText(existing.arrived_at);
  const payoutData: JsonObject = {
    id: payoutId,
    organization_id: orgId,
    provider: cleanText(data.provider || existing.provider || "forward"),
    provider_payout_id: providerPayoutId,
    status,
    // `net_amount` is what is sent to the bank; without payout fees it is `amount`.
    amount_cents: cents(data.net_amount ?? data.amount ?? data.amount_cents ?? existing.amount_cents),
    fee_cents: payoutFeeCents(data, existing),
    currency: cleanText(data.currency || existing.currency || "USD").toUpperCase(),
    expected_arrival_at: cleanText(data.expected_arrival_date || data.expected_arrival_at || existing.expected_arrival_at),
    arrived_at: arrivedAt,
    transaction_ids: transactionIds,
    provider_payment_ids: Array.from(new Set([...asArray(existing.provider_payment_ids).map(cleanText).filter(Boolean), ...providerPaymentIds])),
    // Its payments were read from the processor (or came with the event); until then the comparison task tries again.
    members_read: providerPaymentIds.length > 0 || data.payment_ids !== undefined || existing.members_read === true,
    provider_updated_at: changedAt || recordedAt,
    last_event_type: eventType,
    // When the payout was made at the processor, when it says so.
    created_at: cleanText(existing.created_at) || cleanText(data.created_at) || now,
    updated_at: now
  };
  const doc = await upsertDocument(orgId, PAYMENT_PAYOUT_COLLECTION, {
    id: payoutId,
    data: payoutData,
    metadata: { kind: "payment_payout", provider: cleanText(payoutData.provider), status, provider_payout_id: providerPayoutId }
  }, { replace: true });

  if (completed) {
    for (const transactionId of transactionIds) {
      // Already-cleared or non-reconcilable rows are fine — arrival is a
      // confirmation, not a state machine we own.
      await setPaymentCleared(orgId, transactionId, {
        cleared_at: arrivedAt,
        note: `Auto-cleared by payout ${providerPayoutId}.`
      }, PROVIDER_WEBHOOK_CTX).catch(() => null);
    }
  } else if (cleanText(existing.status) === "completed" && PAYOUT_UNDONE_STATUSES.includes(status)) {
    // The bank sent it back: what this payout cleared did not arrive after all. A clearing somebody made by hand stays.
    for (const transactionId of transactionIds) {
      const payment = documentView(await readDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, transactionId).catch(() => null));
      if (cleanText(asObject(payment.reconciliation).note) !== `Auto-cleared by payout ${providerPayoutId}.`) continue;
      await setPaymentUncleared(orgId, transactionId, PROVIDER_WEBHOOK_CTX).catch(() => null);
    }
  }
  return documentView(doc);
}

// --- Read models -------------------------------------------------------------

export function payoutIsOpen(payout: JsonObject) {
  return PAYOUT_OPEN_STATUSES.includes(cleanText(payout.status).toLowerCase());
}

export function disputeIsOpen(dispute: JsonObject) {
  return !DISPUTE_CLOSED_STATUSES.includes(cleanText(dispute.status).toLowerCase());
}

export async function listPayouts(orgId: string, input: JsonObject = {}) {
  await requireMoneyFlag(orgId);
  const status = cleanText(input.status).toLowerCase();
  const from = Date.parse(cleanText(input.from));
  const to = Date.parse(cleanText(input.to));
  return (await listDocuments(orgId, PAYMENT_PAYOUT_COLLECTION)).map(documentView)
    .filter((payout) => !status || cleanText(payout.status).toLowerCase() === status)
    .filter((payout) => {
      const created = Date.parse(cleanText(payout.created_at));
      if (Number.isFinite(from) && (!Number.isFinite(created) || created < from)) return false;
      if (Number.isFinite(to) && (!Number.isFinite(created) || created > to)) return false;
      return true;
    })
    .sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)));
}

export async function getPayoutDetail(orgId: string, payoutId: string) {
  await requireMoneyFlag(orgId);
  const doc = await readDocument(orgId, PAYMENT_PAYOUT_COLLECTION, payoutId).catch(() => null);
  if (!doc) throw notFound("payout_not_found", "Payout was not found.");
  const payout = documentView(doc);
  const projectDocs = await listDocuments(orgId, "projects").catch(() => []);
  const projectTitles = new Map<string, string>(projectDocs.map(documentView)
    .map((project): [string, string] => [cleanText(project.id), cleanText(project.title || project.customer_name || project.address)]));
  const transactions: JsonObject[] = [];
  for (const transactionId of asArray(payout.transaction_ids).map(cleanText).filter(Boolean)) {
    const transaction = documentView(await readDocument(orgId, PAYMENT_TRANSACTION_COLLECTION, transactionId).catch(() => null));
    if (!cleanText(transaction.id)) continue;
    transactions.push({
      ...transaction,
      project_title: projectTitles.get(cleanText(transaction.project_id)) || "",
      invoice_id: cleanText(asObject(transaction.metadata).invoice_id)
    });
  }
  return { payout, transactions };
}

/**
 * Org finance snapshot for the payouts dashboard: what's been captured but
 * not swept, what's on its way to the bank, what it cost, and what's next.
 * Provider-backed transactions are recognized by processor.provider_payment_id
 * (fee capture stamps it via the webhook projection).
 */
export async function financeSummary(orgId: string) {
  await requireMoneyFlag(orgId);
  const [transactions, payoutDocs, disputeDocs] = await Promise.all([
    listTransactionViews(orgId),
    listDocuments(orgId, PAYMENT_PAYOUT_COLLECTION),
    listDocuments(orgId, PAYMENT_DISPUTE_COLLECTION)
  ]);
  const payouts = payoutDocs.map(documentView);
  const disputes = disputeDocs.map(documentView);
  const timeZone = await resolveOrganizationTimezone(orgId, "default"), through = dayIn(nowIso(), timeZone), from = addDays(through, -29);
  // The payouts that reached the bank in these 30 days, what they cost and what customers paid in them: one set of payouts, by the day each arrived.
  const arrived = payouts.filter((payout) => {
    const day = cleanText(payout.status).toLowerCase() === "completed" ? dayIn(payout.arrived_at || payout.updated_at, timeZone) : "";
    return day >= from && day <= through;
  }), arrivedIds = new Set(arrived.map((payout) => cleanText(payout.id)));

  const providerBacked = transactions
    .filter((payment) => cleanText(payment.direction) === "inbound")
    .filter((payment) => cleanText(asObject(payment.processor).provider_payment_id))
    .filter((payment) => ["settled", "partially_refunded", "refunded"].includes(cleanText(payment.status)));
  const netCents = (payment: JsonObject) => {
    const merchant = Number(payment.merchant_amount_cents);
    return Number.isFinite(merchant) ? Math.round(merchant) : Math.max(0, cents(payment.amount_cents));
  };
  const balancePending = providerBacked
    .filter((payment) => !cleanText(payment.payout_id))
    .reduce((sum, payment) => sum + netCents(payment), 0);
  const inTransit = payouts
    .filter(payoutIsOpen)
    .reduce((sum, payout) => sum + Math.max(0, cents(payout.amount_cents)), 0);
  const paidOut30d = arrived.reduce((sum, payout) => sum + Math.max(0, cents(payout.amount_cents)), 0);
  const fees30d = arrived.reduce((sum, payout) => sum + Math.max(0, cents(payout.fee_cents)), 0);
  const gross30d = providerBacked.filter((payment) => arrivedIds.has(cleanText(payment.payout_id))).reduce((sum, payment) => sum + Math.max(0, cents(payment.amount_cents)), 0);
  const nextExpected = payouts
    .filter(payoutIsOpen)
    .sort((a, b) => cleanText(a.expected_arrival_at || "9999").localeCompare(cleanText(b.expected_arrival_at || "9999")))[0];

  return {
    period: { from, through },
    balance_pending_cents: balancePending,
    in_transit_cents: inTransit,
    paid_out_30d_cents: paidOut30d,
    fees_30d_cents: fees30d,
    gross_30d_cents: gross30d,
    effective_rate_bps: gross30d > 0 ? Math.round((fees30d / gross30d) * 10_000) : 0,
    next_expected_payout: nextExpected
      ? {
        payout_id: cleanText(nextExpected.id),
        amount_cents: Math.max(0, cents(nextExpected.amount_cents)),
        expected_arrival_at: cleanText(nextExpected.expected_arrival_at)
      }
      : null,
    disputes_open_count: disputes.filter(disputeIsOpen).length
  };
}
