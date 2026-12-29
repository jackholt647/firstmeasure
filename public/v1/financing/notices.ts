import { readDocuments } from "../platform/storage.js";
import { libraryData } from "../config-library/library.js";
import { FINANCING_OFFER, type FinancingOffer } from "../config-library/kinds/financing_offer.js";
import { platformTimersRunOnWorker } from "../platform/runtime.js";
import {
  drainWebhookInbox, kickWebhookInbox, startWebhookInboxRetryTimer, storeWebhookInboxEvent, type WebhookInboxConfig, type WebhookInboxRow
} from "../platform/webhook_inbox.js";
import { readWebhookInboxEvent, requeueWebhookInboxEvent } from "../messaging/communications_storage.js";
import { object, text } from "../payments/project_money.js";
import { env } from "../src/config/env.js";
import { impactAction, impactActionsSince, impactApiConfigured } from "./impact.js";
import { advanceFinancing } from "./progress.js";
import { FINANCING_COLLECTION, financingView, readFinancingClickId } from "./records.js";
import { financingNoticeStep, financingOffers } from "./service.js";

/**
 * What Impact, the network behind the lenders' links, reports about a loan (docs/architecture/financing.md, "Funding").
 * Its notices are not signed, so one is believed for three reasons together: the secret in its header, a click id that
 * only our own redirect gave out, and, when Impact's API is configured, what the API itself says about that action.
 *
 * A notice is stored first and handled by the worker (platform/webhook_inbox.ts), once per action and status. Only the
 * action's id, its status, the event's name and the click id are kept, and those only until it is handled: Impact also
 * sends payouts and amounts, which are nobody's business here. An event the offers do not name is not stored at all.
 */
export const IMPACT_INBOX = "impact";
const STATUSES = ["PENDING", "APPROVED", "REVERSED"] as const;
type ImpactStatus = typeof STATUSES[number];
export type ImpactNotice = { action_id: string; status: ImpactStatus; event: string; click_id: string };

const ACTION_ID = /^[A-Za-z0-9._-]{1,80}$/;
/** Impact leaves a macro it has nothing for as it is written in the template: `{SubId1}`. */
const filled = (value: unknown) => { const found = typeof value === "string" || typeof value === "number" ? text(value) : ""; return /^[{[(].*[}\])]$/.test(found) ? "" : found; };

/** What we read of a notice, or of an action from the API, whatever the case or underscores of its names. */
export function readImpactNotice(input: Record<string, unknown>): ImpactNotice | null {
  const fields = new Map(Object.entries(input).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ""), filled(value)]));
  const pick = (...names: string[]) => names.map((name) => fields.get(name) || "").find(Boolean) || "";
  const action_id = pick("actionid", "id"), status = pick("status", "state").toUpperCase();
  if (!ACTION_ID.test(action_id) || !(STATUSES as readonly string[]).includes(status)) return null;
  return { action_id, status: status as ImpactStatus, event: pick("eventname", "event", "actiontrackername", "eventtypename").slice(0, 200), click_id: pick("subid1").slice(0, 400) };
}

const followed = (event: string) => financingOffers().some((offer) => financingNoticeStep(offer, event));

/**
 * Stores a notice for the worker. `ignored`: it is about something we do not follow (another event, a click without the
 * homeowner's agreement), and nothing of it was kept.
 */
export async function queueImpactNotice(input: Record<string, unknown>, options: { confirmed?: boolean } = {}): Promise<{ ignored?: true }> {
  const notice = readImpactNotice(input);
  if (!notice) return { ignored: true };
  // With the API, a notice that lacks a name or click id can still be looked up; without it there is nothing to go on.
  const lookup = !options.confirmed && impactApiConfigured();
  if (notice.event ? !followed(notice.event) : !lookup) return { ignored: true };
  if (notice.click_id ? !readFinancingClickId(notice.click_id) : !lookup) return { ignored: true };
  const event_id = `${notice.action_id}:${notice.status}`;
  const stored = await storeWebhookInboxEvent({
    provider: IMPACT_INBOX, event_id, event_type: notice.status, provider_object_id: notice.action_id,
    payload: { ...notice, ...(options.confirmed ? { confirmed: true } : {}) }
  });
  // Sent again before it was handled: due now. Handled already: nothing happens.
  if (!stored.created && !options.confirmed) await requeueWebhookInboxEvent(IMPACT_INBOX, event_id);
  kickWebhookInbox(INBOX, event_id);
  startFinancingNoticePoll();
  return {};
}

async function processImpactNotice(row: WebhookInboxRow) {
  const payload = object(row.payload);
  const stored: ImpactNotice = { action_id: text(payload.action_id), status: text(payload.status) as ImpactStatus, event: text(payload.event), click_id: text(payload.click_id) };
  if (!stored.action_id || !STATUSES.includes(stored.status)) return { ignored: "unreadable" };
  let notice = stored;
  if (payload.confirmed !== true && impactApiConfigured()) {
    // The API knows better than an unsigned notice. It throws while it cannot answer, and the notice waits its turn.
    const action = readImpactNotice(await impactAction(stored.action_id));
    if (!action || action.action_id !== stored.action_id) throw new Error("Impact's answer about this action could not be read.");
    if (stored.click_id && action.click_id !== stored.click_id) return { ignored: "another_click" };
    notice = action;
  }
  const click = readFinancingClickId(notice.click_id);
  if (!click) return { ignored: "no_agreement" };
  // An organization that never existed is a made-up click id, not a failure to try again.
  const [document] = await readDocuments(click.orgId, FINANCING_COLLECTION, [click.id]).catch((error) => {
    if ([400, 404].includes(Number((error as { statusCode?: number }).statusCode))) return [null];
    throw error;
  });
  const record = document ? financingView(document) : null;
  if (!record || record.click_id !== notice.click_id) return { ignored: "unknown_click" };
  // The offer may have been switched off since; the homeowner's loan goes on.
  const step = financingNoticeStep(libraryData<FinancingOffer>(FINANCING_OFFER, record.offer_id), notice.event);
  if (!step) return { ignored: "event" };
  if (notice.status === "REVERSED") {
    // Taking back an application changes nothing anyone was told; it says nothing about why either.
    if (step !== "funded") return { ignored: "reversed_application" };
    const { changed } = await advanceFinancing(click.orgId, click.id, { step: "reversed", by: "lender", notice_id: notice.action_id }, { again: true, strict: true });
    return { step: "reversed", changed };
  }
  // Out of order: the same action was already taken back. (Impact never brings an action back; a new funding is a new one.)
  if (step === "funded" && notice === stored && await readWebhookInboxEvent(IMPACT_INBOX, `${notice.action_id}:REVERSED`)) return { ignored: "taken_back" };
  const { changed } = await advanceFinancing(click.orgId, click.id, { step, by: "lender", notice_id: notice.action_id }, { again: true, strict: true });
  return { step, changed };
}

/** One at a time: two notices about one loan change the same record. About a day of tries, like Forward's. */
const INBOX: WebhookInboxConfig = { provider: IMPACT_INBOX, concurrency: 1, leaseMs: 2 * 60_000, maxAttempts: 40, clearPayload: true, process: processImpactNotice };

export const drainImpactInbox = (options: { limit?: number; maxMs?: number } = {}) => drainWebhookInbox(INBOX, options);

/** Impact does not promise to send a notice again, so what changed lately is also read from its API (three days, hourly). */
export const NOTICE_POLL_DAYS = 3;
export async function pollImpactActions(now = new Date()) {
  if (!impactApiConfigured()) return { actions: 0, queued: 0 };
  let actions = 0, queued = 0;
  for await (const action of impactActionsSince(new Date(now.getTime() - NOTICE_POLL_DAYS * 86_400_000), now)) {
    actions += 1;
    if (!(await queueImpactNotice(action, { confirmed: true })).ignored) queued += 1;
  }
  return { actions, queued };
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Outside a cluster; in one the platform worker polls once an hour ("financing-notices-poll"). */
export function startFinancingNoticePoll() {
  if (timer || env.isTest || !impactApiConfigured() || platformTimersRunOnWorker() || process.env.PLATFORM_PROCESS_ROLE === "worker" || process.env.PLATFORM_HEARTBEAT_DISABLED === "1") return;
  timer = setInterval(() => void pollImpactActions().catch((error) => console.error("[financing] Impact could not be read", String((error as Error)?.message || error))), 60 * 60_000);
  timer.unref?.();
}
export function stopFinancingNoticePoll() { if (timer) clearInterval(timer); timer = null; }
export const startImpactInbox = () => { if (text(env.impactNoticeSecret)) startWebhookInboxRetryTimer(INBOX); startFinancingNoticePoll(); };
