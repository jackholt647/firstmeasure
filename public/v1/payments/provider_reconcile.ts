import { listDocuments, listOrganizationIdsWithDocuments, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { syncBoardingFromProvider } from "./boarding_sync.js";
import { chaseDisputeAnswers } from "./dispute_filing.js";
import { syncDisputesFromProvider } from "./disputes.js";
import { getMerchantConfigForOps, PAYMENT_MERCHANT_CONFIG_COLLECTION, type MerchantConfig } from "./merchant_config.js";
import { syncPayoutBank } from "./payout_bank.js";
import { PAYMENT_PAYOUT_COLLECTION } from "./payouts.js";
import { createForwardAdapter, FORWARD_PROVIDER, forwardConfigured } from "./providers/forward.js";
import type { PaymentProviderAdapter, ProviderPayment } from "./providers/types.js";
import { PAYMENT_TRANSACTION_COLLECTION } from "./storage.js";
import { queueForwardEvent } from "./webhooks_forward.js";

/**
 * What a lost webhook left behind (docs/architecture/payments.md, "Notices that never came").
 *
 * Forward redelivers a webhook for about a day and switches an endpoint off after five days of failures. So every few
 * hours each merchant account's own lists (payments, refunds, reversals, payouts, disputes, the account itself) are
 * compared with what we recorded. A difference is not written here: it becomes the event Forward would have sent, stored
 * and queued like one (`queueForwardEvent`), so the same handlers write it, one at a time with real webhooks, and each
 * checks again what is already recorded. The message id is made from what differs, so the same difference is sent once.
 */

export const PAYMENT_PROVIDER_SYNC_COLLECTION = "payment_provider_sync";
const EVERY_MS = 6 * 3_600_000, MINUTE = 60_000, DAY = 86_400_000;
/** The first run, and the furthest back any run looks. Bank returns and refunds of older payments have lists of their own. */
const FIRST_DAYS = 45;
/** Later runs look back past the last good one, longer than Forward keeps redelivering. */
const OVERLAP_DAYS = 3;
/** A charge this young may still be on its way through the browser or a webhook. */
const YOUNG_MS = 10 * MINUTE;
const PAGE = 50, PAGES = 100;

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const time = (value: unknown) => { const at = Date.parse(text(value)); return Number.isFinite(at) ? at : 0; };
const view = (doc: unknown): JsonObject => { const data = object(object(doc).data); return { ...data, id: text(data.id || object(doc).id) }; };

const isNotFound = (error: unknown) => (error as { status?: number } | null)?.status === 404;

export type ReconcileResult = { account_id: string; compared: number; sent: number; error: string };
type Company = { orgId: string; config: MerchantConfig };

/** Newest first, page by page, until `keep` says the rest is too old. */
async function pages<T extends { id: string }>(read: (cursor: string) => Promise<T[]>, keep: (item: T) => boolean, what: string) {
  const found: T[] = [], seen = new Set<string>();
  let cursor = "";
  for (let page = 0; page < PAGES; page += 1) {
    const rows = await read(cursor), fresh = rows.filter((row) => row.id && !seen.has(row.id));
    for (const row of fresh) { seen.add(row.id); if (keep(row)) found.push(row); }
    if (rows.length < PAGE || !fresh.length || !keep(rows[rows.length - 1]!)) return found;
    cursor = rows[rows.length - 1]!.id;
  }
  throw new Error(`There are more ${what} at the processor than were read.`);
}

/** The records of one organization, read once per run and found by our id or the processor's. */
class Records {
  private loaded: Promise<{ byId: Map<string, JsonObject>; byPayment: Map<string, JsonObject>; refunds: Set<string>; all: JsonObject[] }> | null = null;
  constructor(readonly orgId: string) {}
  read() {
    return this.loaded ??= (async () => {
      const all = (await listDocuments(this.orgId, PAYMENT_TRANSACTION_COLLECTION)).map(view), byId = new Map<string, JsonObject>(), byPayment = new Map<string, JsonObject>(), refunds = new Set<string>();
      for (const record of all) {
        const processor = object(record.processor), payment = text(processor.provider_payment_id);
        byId.set(text(record.id), record);
        // A refund names the payment it returns; the payment itself comes in.
        if (payment && text(record.direction) === "inbound") byPayment.set(payment, record);
        for (const id of [processor.provider_refund_id, processor.provider_reversal_id]) if (text(id)) refunds.add(text(id));
      }
      return { byId, byPayment, refunds, all };
    })();
  }
}

/** What Forward would have told us that our record does not show; "" when they agree. */
export function missedPaymentEvent(record: JsonObject | null, payment: Pick<ProviderPayment, "id" | "raw">): string {
  const status = text(payment.raw.status).toLowerCase(), captured = ["captured", "settled", "succeeded"].includes(status);
  if (!record) return captured ? "v2.payment.captured" : "";
  // Waiting for somebody to match it: it is known.
  if (text(record.kind) === "provider_payment") return "";
  const charge = text(object(record.processor).provider_payment_id), ours = text(record.status);
  // An earlier declined attempt of the payment we recorded.
  if (charge && charge !== payment.id) return "";
  if (ours === "pending" && captured) return "v2.payment.captured";
  if (["pending", "settled"].includes(ours) && ["failed", "rejected"].includes(status)) return "v2.payment.failed";
  if (["pending", "settled"].includes(ours) && ["voided", "cancelled"].includes(status)) return "v2.payment.cancelled";
  return "";
}

async function comparePayments(provider: PaymentProviderAdapter, companies: Company[], from: number, now: number) {
  const owner = companies.find(({ config }) => !config.forward.shared_account) ?? null, records = new Map(companies.map(({ orgId }) => [orgId, new Records(orgId)]));
  let compared = 0, sent = 0;
  const send = async (orgId: string, key: string, type: string, data: JsonObject) => {
    const { stored } = await queueForwardEvent(orgId, `reconcile:${key}:${type}`, type, { type, source: "reconcile", timestamp: new Date(now).toISOString(), data });
    if (stored) sent += 1;
  };
  /** On an account several organizations share, what names one of them is that one's; what names nobody is the owner's; what names somebody else is nobody's here. */
  const companyOf = (userFields: unknown) => {
    const named = text(object(userFields).organization_id);
    return named ? (records.has(named) ? named : "") : owner?.orgId ?? "";
  };

  const intents = await pages((cursor) => provider.listPaymentIntents({ limit: PAGE, ...(cursor ? { starting_after: cursor } : {}) }), (intent) => time(intent.raw.created_at) >= from, "payments");
  const seen = new Map<string, string>();
  for (const intent of intents) {
    const payment = intent.latest_payment, orgId = companyOf(intent.raw.user_fields);
    if (!payment || !orgId) continue;
    seen.set(payment.id, orgId);
    if (now - time(payment.raw.updated_at || payment.raw.created_at) < YOUNG_MS) continue;
    compared += 1;
    const { byId, byPayment } = await records.get(orgId)!.read(), fields = object(intent.raw.user_fields);
    const record = byPayment.get(payment.id) ?? byId.get(text(fields.payment_id)) ?? byId.get(intent.reference_id) ?? null, missed = missedPaymentEvent(record, payment);
    if (missed) await send(orgId, payment.id, missed, { ...payment.raw, user_fields: fields, reference_id: intent.reference_id, payment_intent_id: intent.id });
  }

  // Payments we still wait for (a bank transfer takes days) may be older than the list.
  for (const [orgId, own] of records) {
    // Reading every company's records only makes sense for the one that owns the account; a sharer's were found above.
    if (orgId !== owner?.orgId && ![...seen.values()].includes(orgId)) continue;
    for (const record of (await own.read()).all) {
      const id = text(object(record.processor).provider_payment_id);
      if (text(record.status) !== "pending" || text(record.kind) === "provider_payment" || text(record.direction) !== "inbound" || !id || seen.has(id) || text(record.provider || object(record.processor).provider) === "mock") continue;
      if (now - time(record.created_at) < YOUNG_MS) continue;
      const payment = await provider.getPayment(id).catch((error) => { if (isNotFound(error)) return null; throw error; });
      compared += 1;
      const missed = payment ? missedPaymentEvent(record, payment) : "";
      if (payment && missed) await send(orgId, id, missed, { ...payment.raw, user_fields: { payment_id: text(record.id), organization_id: orgId } });
    }
  }

  // Money given back. Refunds are listed only as ledger lines; a reversal is a bank payment that came back.
  const whose = async (paymentId: string) => {
    for (const orgId of new Set([seen.get(paymentId), owner?.orgId])) if (orgId) {
      const { byPayment, refunds } = await records.get(orgId)!.read(), record = byPayment.get(paymentId);
      if (record) return { orgId, record, refunds };
    }
    return null;
  };
  for (let page = 1; page <= PAGES; page += 1) {
    const lines = await provider.listRefundTransactions({ updated_from: new Date(from).toISOString(), page, limit: PAGE });
    for (const line of lines) {
      if (line.source_type !== "refund" || now - time(line.updated_at) < YOUNG_MS) continue;
      compared += 1;
      if ((await Promise.all([...records].filter(([orgId]) => orgId === owner?.orgId || [...seen.values()].includes(orgId)).map(async ([, own]) => (await own.read()).refunds))).some((refunds) => refunds.has(line.source_id))) continue;
      const refund = await provider.getRefund(line.source_id), found = refund.status === "failed" ? null : await whose(refund.payment_id);
      if (found && ["settled", "partially_refunded"].includes(text(found.record.status))) await send(found.orgId, refund.id, "v2.refund.created", { ...refund.raw });
    }
    if (lines.length < PAGE) break;
  }
  for (const reversal of await pages((cursor) => provider.listReversals({ limit: PAGE, ...(cursor ? { starting_after: cursor } : {}) }), (row) => time(row.created_at) >= from, "reversals")) {
    if (now - time(reversal.created_at) < YOUNG_MS) continue;
    compared += 1;
    const found = await whose(reversal.payment_id);
    if (!found || found.refunds.has(reversal.id) || !["settled", "partially_refunded"].includes(text(found.record.status))) continue;
    await send(found.orgId, reversal.id, "v2.reversal.created", { ...reversal.raw, reason: reversal.reason });
  }

  // A payout is the account owner's: on a shared account it carries everybody's payments.
  if (owner) {
    const stored = new Map((await listDocuments(owner.orgId, PAYMENT_PAYOUT_COLLECTION)).map(view).map((payout) => [text(payout.provider_payout_id), payout]));
    const waiting = new Set([...stored].filter(([, payout]) => !["completed", "returned", "cancelled", "failed"].includes(text(payout.status))).map(([id]) => id));
    const payouts = await pages((cursor) => provider.listPayouts({ limit: PAGE, ...(cursor ? { starting_after: cursor } : {}) }), (payout) => time(payout.raw.created_at) >= from, "payouts");
    // One waiting since before the list begins (no bank linked, say).
    for (const id of waiting) if (!payouts.some((payout) => payout.id === id)) {
      const payout = await provider.getPayout(id).catch((error) => { if (isNotFound(error)) return null; throw error; });
      if (payout) payouts.push(payout);
    }
    for (const payout of payouts) {
      compared += 1;
      const known = stored.get(payout.id), status = text(payout.raw.status).toLowerCase() || "created";
      const changed = !known || text(known.status) !== status || Number(known.amount_cents) !== Math.round(Number(payout.raw.net_amount ?? payout.raw.amount ?? 0));
      const unread = !!known && known.members_read !== true && Number(payout.raw.transaction_count ?? 1) > 0;
      if (changed) await send(owner.orgId, `${payout.id}:${text(payout.raw.updated_at)}`, `v2.payout.${status}`, { ...payout.raw });
      else if (unread) await send(owner.orgId, `${payout.id}:members:${new Date(now).toISOString().slice(0, 10)}`, `v2.payout.${status}`, { ...payout.raw });
    }
  }
  return { compared, sent };
}

/** Compares one merchant account with every organization that charges through it. */
export async function reconcileMerchantAccount(accountId: string, companies: Company[], options: { now?: number } = {}): Promise<ReconcileResult> {
  const now = options.now ?? Date.now(), keeper = (companies.find(({ config }) => !config.forward.shared_account) ?? companies[0]!).orgId;
  const last = view(await readDocument(keeper, PAYMENT_PROVIDER_SYNC_COLLECTION, FORWARD_PROVIDER).catch(() => null));
  const from = Math.max(now - FIRST_DAYS * DAY, time(last.last_ok_at) ? time(last.last_ok_at) - OVERLAP_DAYS * DAY : 0);
  const result: ReconcileResult = { account_id: accountId, compared: 0, sent: 0, error: "" };
  try {
    Object.assign(result, await comparePayments(createForwardAdapter({ accountId }), companies, from, now));
    for (const { orgId, config } of companies) {
      if (config.forward.shared_account) continue;
      await syncBoardingFromProvider(orgId);
      await syncPayoutBank(orgId);
      const disputes = await syncDisputesFromProvider(orgId, { force: true }).catch(() => null);
      if (disputes && disputes.ok === false) throw new Error(text((disputes as JsonObject).error) || "The disputes could not be read.");
      await chaseDisputeAnswers(orgId, { now });
    }
  } catch (error) { result.error = String((error as Error)?.message || error).slice(0, 300); }
  const at = new Date(now).toISOString();
  await upsertDocument(keeper, PAYMENT_PROVIDER_SYNC_COLLECTION, {
    id: FORWARD_PROVIDER,
    data: { id: FORWARD_PROVIDER, account_id: accountId, last_run_at: at, last_ok_at: result.error ? text(last.last_ok_at) : at, compared: result.compared, sent: result.sent, error: result.error,
      last_sent_at: result.sent ? at : text(last.last_sent_at) },
    metadata: { kind: "payment_provider_sync" }
  }, { replace: true });
  return result;
}

let running = false;
/** The platform worker's hourly task: every merchant account whose last comparison is six hours old. Returns the ones that failed. */
export async function runProviderReconcileTick(options: { now?: number } = {}): Promise<ReconcileResult[]> {
  if (running || !forwardConfigured() || process.env.PAYMENT_RECONCILE_DISABLED === "1") return [];
  running = true;
  try {
    const now = options.now ?? Date.now(), accounts = new Map<string, Company[]>(), failed: ReconcileResult[] = [];
    for (const orgId of await listOrganizationIdsWithDocuments(PAYMENT_MERCHANT_CONFIG_COLLECTION)) {
      const config = await getMerchantConfigForOps(orgId).catch(() => null);
      if (config?.provider !== FORWARD_PROVIDER || !config.forward.account_id) continue;
      accounts.set(config.forward.account_id, [...(accounts.get(config.forward.account_id) ?? []), { orgId, config }]);
    }
    for (const [accountId, companies] of accounts) {
      const keeper = companies.find(({ config }) => !config.forward.shared_account) ?? companies[0]!;
      const last = view(await readDocument(keeper.orgId, PAYMENT_PROVIDER_SYNC_COLLECTION, FORWARD_PROVIDER).catch(() => null));
      if (now - time(last.last_run_at) < EVERY_MS) continue;
      const result = await reconcileMerchantAccount(accountId, companies, { now });
      if (result.error) failed.push(result);
    }
    return failed;
  } finally { running = false; }
}
