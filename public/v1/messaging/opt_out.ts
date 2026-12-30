// Opting out of texts, and the opt-out line on a first text (GP-747; docs/architecture/sms-compliance.md).
//
// Who does what: Telnyx answers STOP, START and HELP itself and blocks a number that texted STOP on the whole messaging
// profile. FirstMate keeps its own list as well (communication_sms_consents), refuses every text to a number on it before
// anything reaches Telnyx, in every delivery mode, and shows it. Telnyx adds nothing to a business's texts, so the line
// that says how to stop is added here, once per number and business, on the first text that goes out.
//
// Every text passes sendCommunication (communications_service.ts) and then the delivery worker; both ask this module.
// Calls have their own do-not-call list: a STOP is about texts only. contactChannelStatus answers for both.

import { badRequest } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { smsConsentPurposesAllow } from "./compliance_rules.js";
import { FIRST_TEXT_NOTICE } from "./registration_wording.js";
import {
  RESUBSCRIBE_SOURCE, createCommunicationEvent, listDeliveryRecords, readFirstNotices, readMessageRecord, readSmsConsent, readSmsConsentsFor, suppressPendingSmsDeliveries,
  updateMessageText, upsertSmsConsent, withCommunicationsTransaction, writeFirstNotice, type CommunicationsJson as Json
} from "./communications_storage.js";

const clean = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

export { FIRST_TEXT_NOTICE };
export const SMS_TEXT_MAX = 1600;
/** The one code every refused text to an opted-out number carries, at send, in the queue and in an automation's record. */
export const SMS_OPTED_OUT = "sms_opted_out";
export const SMS_OPTED_OUT_MESSAGE = "This person opted out of texts. They can get texts again after they text START to your number.";

// ---- What a customer texted.

export type SmsKeyword = "STOP" | "START" | "HELP" | "";
/** Telnyx's own lists (developers.telnyx.com, Advanced Opt-In/Out): it answers and blocks on these by itself. */
const STOP_KEYWORDS = new Set(["STOP", "STOPALL", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPT OUT", "OPTOUT", "OPT-OUT"]);
const START_KEYWORDS = new Set(["START", "UNSTOP"]);
const HELP_KEYWORDS = new Set(["HELP", "INFO"]);
/** Telnyx takes a keyword only as the whole message. People also write "Please stop texting me", which is just as clear. */
const PLAIN_STOP = /^(?:PLEASE )?(?:STOP|UNSUBSCRIBE)(?: (?:TEXTING|MESSAGING|SENDING|CONTACTING))?(?: ME)?(?: (?:TEXTS|MESSAGES))?(?: PLEASE)?$/;

export function inboundSmsKeyword(textValue: unknown, autoresponseType: unknown = ""): SmsKeyword {
  const answered = clean(autoresponseType).toUpperCase().replace(/_/g, " ");
  if (answered.includes("STOP")) return "STOP";
  if (answered.includes("START")) return "START";
  if (answered.includes("HELP") || answered.includes("INFO")) return "HELP";
  const said = clean(textValue).toUpperCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/\s+/g, " ");
  if (STOP_KEYWORDS.has(said) || PLAIN_STOP.test(said)) return "STOP";
  return START_KEYWORDS.has(said) ? "START" : HELP_KEYWORDS.has(said) ? "HELP" : "";
}

/** Records what an inbound text means for texting that number: STOP, START, or a first text, which may be answered. */
export async function applyInboundKeyword(input: { organization_id: string; phone_number: string; keyword: SmsKeyword; text: unknown; event_id: string; occurred_at: string; provider: string; /** The provider answered the keyword itself, and so blocks the number itself. */ provider_handled?: boolean }) {
  const { organization_id, phone_number, keyword, event_id, occurred_at, provider } = input;
  // Someone who texts the business first agreed to be answered. What is already recorded about a number is left alone.
  if (!keyword) {
    if (phone_number && !(await readSmsConsent(organization_id, phone_number))) await upsertSmsConsent({
      organization_id, phone_number, status: "opted_in", source: "inbound_message", consent_id: `${provider}_${event_id}`, occurred_at,
      evidence: { provider_event_id: event_id, text: clean(input.text).slice(0, 200), purposes: ["customer_care"] }
    });
    return;
  }
  if (keyword !== "STOP" && keyword !== "START") return;
  const evidence = { provider_event_id: event_id, keyword, text: clean(input.text).slice(0, 200), ...(input.provider_handled ? { provider_handled: true } : {}) };
  if (keyword === "START") {
    await upsertSmsConsent({ organization_id, phone_number, status: "opted_in", source: "inbound_start", consent_id: `${provider}_${event_id}`, occurred_at, evidence: { ...evidence, purposes: ["customer_care"] } });
    return;
  }
  await upsertSmsConsent({ organization_id, phone_number, status: "opted_out", source: "inbound_stop", occurred_at, evidence });
  await stopWaitingTexts(organization_id, phone_number, provider, occurred_at, event_id);
}

/** Texts still waiting to go to a number that opted out do not go. */
export async function stopWaitingTexts(organization_id: string, phone_number: string, provider: string, occurred_at = new Date().toISOString(), event_id = "") {
  const { refreshParentMessageStatus } = await import("./delivery_worker.js");
  for (const delivery of await suppressPendingSmsDeliveries(organization_id, phone_number, occurred_at)) {
    await createCommunicationEvent({ organization_id, message_id: delivery.message_id, delivery_id: delivery.id, type: "delivery.suppressed", provider, occurred_at, payload: { reason: SMS_OPTED_OUT, provider_event_id: event_id } });
    await refreshParentMessageStatus(organization_id, clean(delivery.message_id));
  }
}

// ---- Refusing texts to someone who opted out.

/** The numbers in this list that opted out. Read in every delivery mode, whatever consent the environment requires. */
export async function optedOutNumbers(organizationId: string, phoneNumbers: string[]) {
  const consents = await readSmsConsentsFor(organizationId, phoneNumbers);
  return phoneNumbers.filter((phoneNumber) => clean(consents.get(phoneNumber)?.status) === "opted_out");
}

export async function assertNotOptedOut(organizationId: string, phoneNumbers: string[]) {
  const recipients = await optedOutNumbers(organizationId, phoneNumbers);
  if (recipients.length) throw badRequest(SMS_OPTED_OUT, SMS_OPTED_OUT_MESSAGE, { recipients });
}

// ---- The way back that is not START (resubscribe.ts).

/** On by default. Off makes every opt-out final until the customer texts START. */
export const RESUBSCRIBE_CAPABILITY = "comms.sms_resubscribe";

/** Whether the carrier side refuses texts to this number as well, which only START from the customer lifts. */
export function carrierBlocks(consent: Json) {
  if (clean(consent.status) !== "opted_out") return false;
  const evidence = object(consent.evidence), source = clean(consent.source);
  return source === "telnyx_provider_block" || (source === "inbound_stop" && (evidence.provider_handled === true || STOP_KEYWORDS.has(clean(evidence.text).toUpperCase())));
}

// ---- The line on a first text.

/** Whether a text already tells the reader how to stop. "We'll stop by at 9" does not. */
export function saysHowToStop(value: unknown) {
  const text = clean(value);
  return /\b(?:reply|text|txt|send|respond|type|answer)(?:\s+with)?\s+["'“‘]?stop\b(?!\s+(?:by|at|in|on|over)\b)/i.test(text)
    || /\bstop\b["'”’]?\s*(?:=|2|to)\s*(?:opt|unsub|end|cancel|quit|stop)/i.test(text)
    || (/\bSTOP\b/.test(text) && /\bopt(?:ing)?[ -]?out\b|\bunsubscribe\b/i.test(text));
}
export const withFirstTextNotice = (text: string) => text.trim() ? `${text.trimEnd()}\n${FIRST_TEXT_NOTICE}` : FIRST_TEXT_NOTICE;
const withoutNotice = (text: string, notice: string) => text.endsWith(notice) ? text.slice(0, -notice.length).trimEnd() : text;

function assertFits(text: string) {
  if (text.length > SMS_TEXT_MAX) throw badRequest("sms_text_too_long", `The first text to a number also says “${FIRST_TEXT_NOTICE}”. Shorten this one by ${text.length - SMS_TEXT_MAX} characters.`, { over: text.length - SMS_TEXT_MAX });
}

/**
 * The words of a new text, before it is saved: with the line when it is the first to any of its numbers. Called in the
 * organization's transaction, so of two texts sent at once one gets it. `claim` keeps that once the message is saved.
 * A text for later only has to have room for it: it gets the line when it goes out, if no other text took it by then.
 */
export async function firstTextNoticeFor(organizationId: string, phoneNumbers: string[], textValue: unknown, scheduled: boolean) {
  const text = String(textValue ?? ""), notices = await readFirstNotices(organizationId, phoneNumbers);
  const first = phoneNumbers.filter((phoneNumber) => !notices.has(phoneNumber));
  const append = first.length > 0 && !saysHowToStop(text), words = append ? withFirstTextNotice(text) : text;
  if (append) assertFits(words);
  if (scheduled) return { text, notice: "", claim: async () => {} };
  return {
    text: words, notice: append ? FIRST_TEXT_NOTICE : "",
    claim: async (messageId: string, sent: boolean) => { for (const phoneNumber of first) await writeFirstNotice(organizationId, phoneNumber, messageId, sent ? "sent" : "claimed"); }
  };
}

/**
 * The last word on a text right before it goes to the provider: another text may have gone out first (then this one
 * loses the line), or this one overtook the text that had it (then it takes the line over). A text that already
 * reached one of its numbers keeps its words, so everyone gets the same.
 */
export async function settleFirstTextNotice(organizationId: string, messageId: string) {
  return await withCommunicationsTransaction(async () => {
    const message = await readMessageRecord(organizationId, messageId), metadata = { ...object(message.metadata) };
    if ((await listDeliveryRecords(organizationId, messageId)).some((delivery) => clean(delivery.provider_message_id))) return message;
    const phoneNumbers = (Array.isArray(message.recipients) ? message.recipients : []).map((recipient) => clean(object(recipient).address)).filter(Boolean);
    const notices = await readFirstNotices(organizationId, phoneNumbers);
    const first = phoneNumbers.filter((phoneNumber) => { const notice = notices.get(phoneNumber); return !notice || notice.message_id === messageId || notice.state === "claimed"; });
    const before = String(message.text_body ?? ""), had = clean(metadata.appended_notice), own = had ? withoutNotice(before, had) : before;
    const append = first.length > 0 && !saysHowToStop(own), words = append ? withFirstTextNotice(own) : own;
    for (const phoneNumber of first) await writeFirstNotice(organizationId, phoneNumber, messageId, "sending");
    if (append) metadata.appended_notice = FIRST_TEXT_NOTICE; else delete metadata.appended_notice;
    return words === before && append === Boolean(had) ? message : await updateMessageText(organizationId, messageId, words, metadata);
  }, organizationId);
}

// ---- What the screens show.

export type SmsStatus = {
  state: "ok" | "opted_out" | "no_consent";
  changed_at: string;
  source: "inbound_stop" | "provider_block" | "staff" | "";
  /** The line that will be added to the next text, or "". */
  first_text_notice: string;
  /** Whether a text would be taken now. `no_consent` still sends where the environment does not require consent (test mode). */
  can_text: boolean;
  /** On a text with several people: who opted out. A group text goes to everyone or no one. */
  opted_out_numbers: string[];
  /** Whether a person here may put them back by confirming their permission (resubscribe.ts). */
  can_resubscribe: boolean;
  /** The carrier refuses texts to one of them too, until that person texts START. */
  carrier_block: boolean;
  /** Who put them back, while that is what texting them rests on. */
  resubscribed_by: string;
};

const SOURCES: Record<string, SmsStatus["source"]> = { inbound_stop: "inbound_stop", telnyx_provider_block: "provider_block" };
export const optOutSource = (consent: Json | undefined): SmsStatus["source"] => SOURCES[clean(consent?.source)] || "staff";
function statusOf(phoneNumbers: string[], consents: Map<string, Json>, notices: Map<string, unknown>, resubscribes = false): SmsStatus {
  const optedOut = phoneNumbers.filter((phoneNumber) => clean(consents.get(phoneNumber)?.status) === "opted_out");
  const agreed = phoneNumbers.length > 0 && phoneNumbers.every((phoneNumber) => { const consent = consents.get(phoneNumber); return consent?.status === "opted_in" && smsConsentPurposesAllow(object(consent.evidence).purposes, "customer_care"); });
  const state = optedOut.length ? "opted_out" as const : agreed ? "ok" as const : "no_consent" as const;
  const told = consents.get(optedOut[0] || phoneNumbers[0] || "");
  return {
    state,
    changed_at: clean(state === "opted_out" ? told?.opted_out_at : state === "ok" ? told?.opted_in_at : ""),
    source: state === "opted_out" ? optOutSource(told) : "",
    first_text_notice: state !== "opted_out" && phoneNumbers.some((phoneNumber) => !notices.has(phoneNumber)) ? FIRST_TEXT_NOTICE : "",
    can_text: state === "ok" || (state === "no_consent" && !(env.communicationsDeliveryMode === "live" && env.smsRequireConsent)),
    opted_out_numbers: optedOut,
    can_resubscribe: optedOut.length > 0 && resubscribes,
    carrier_block: optedOut.some((phoneNumber) => carrierBlocks(object(consents.get(phoneNumber)))),
    resubscribed_by: state === "ok" && clean(told?.source) === RESUBSCRIBE_SOURCE ? clean(object(object(told?.evidence).confirmed_by).name) : ""
  };
}

/** One status per list of numbers (a conversation's people), read together: an inbox page is two or three queries. */
export async function smsStatuses(organizationId: string, groups: string[][]): Promise<SmsStatus[]> {
  const all = [...new Set(groups.flat())];
  if (!all.length) return groups.map(() => statusOf([], new Map(), new Map()));
  const [consents, notices] = await Promise.all([readSmsConsentsFor(organizationId, all), readFirstNotices(organizationId, all)]);
  const resubscribes = [...consents.values()].some((consent) => consent.status === "opted_out") && await isCapabilityEnabled(organizationId, RESUBSCRIBE_CAPABILITY);
  return groups.map((phoneNumbers) => statusOf(phoneNumbers, consents, notices, resubscribes));
}
export async function smsStatus(organizationId: string, phoneNumbers: string[]) {
  return (await smsStatuses(organizationId, [phoneNumbers]))[0]!;
}

/** The people on a texting conversation: never the business's own line. */
export function conversationNumbers(conversation: Json) {
  const group = object(object(conversation.metadata).sms_group);
  const numbers = group.mode === "group_mms" && Array.isArray(group.remote_numbers) ? group.remote_numbers
    : (Array.isArray(conversation.participants) ? conversation.participants : []).map(object).filter((participant) => clean(participant.type) !== "internal").map((participant) => participant.address || participant.phone);
  return [...new Set(numbers.map(clean).filter((number) => number.startsWith("+")))];
}

/** Texts and calls for one number. Two lists on purpose: a STOP is not a do-not-call request, nor the other way round. */
export async function contactChannelStatus(organizationId: string, phoneNumber: string) {
  const { resource } = await import("../comms/calls/storage.js");
  const [texts, suppression, consent] = await Promise.all([smsStatus(organizationId, [phoneNumber]), resource(organizationId, "suppression", phoneNumber), readSmsConsent(organizationId, phoneNumber)]);
  return {
    phone_number: phoneNumber, sms_status: texts, sms_purposes: clean(consent?.status) === "opted_in" ? object(consent?.evidence).purposes || [] : [],
    call_status: { state: suppression ? "do_not_call" as const : "ok" as const, changed_at: clean(suppression?.updated_at || suppression?.created_at) }
  };
}
