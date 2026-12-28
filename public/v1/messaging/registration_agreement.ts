// What a business agrees to before its texting registration goes to the carriers (GP-747;
// docs/architecture/sms-compliance.md, "The agreement").
//
// FirstMate fills in most of a registration: how customers agree, the consent wording, the example texts, the START,
// STOP and HELP replies, and the carriers' yes and no questions. The document here is all of it, in the words that are
// sent. Both setup screens show it (libraries/flows/sms-agreement.js) above one checkbox; agreeing stores the whole
// document with its hash, version, person and time, and nothing is submitted unless the stored one is still what would
// be sent (requireSmsAgreement).

import { createHash } from "node:crypto";
import { conflict } from "../platform/errors.js";
import { consentAttestation, FIRST_TEXT_NOTICE, programName, purposesOf, type SmsPurpose } from "./registration_wording.js";
import type { SmsComplianceProfile } from "./storage.js";

type Json = Record<string, unknown>;
const clean = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

/** Raised when what the document says about itself changes, so an agreement to an older form of it is asked again. */
export const SMS_AGREEMENT_VERSION = "2026-12-28";

export type SmsAgreementItem = {
  id: string;
  /** text: read as is. message: a text a customer receives, or an example of one. link: a page. answer: a carrier question and its answer. */
  kind: "text" | "message" | "link" | "answer";
  /** Items of one group are drawn together: what we text, how they agree, examples, replies, the first text, pages, carrier questions. */
  group: "program" | "consent" | "examples" | "replies" | "first_text" | "pages" | "answers";
  label: string;
  text: string;
};
export type SmsAgreementDocument = { version: string; hash: string; business: string; items: SmsAgreementItem[]; attestation: string };
export type StoredSmsAgreement = SmsAgreementDocument & { user_id: string; ip: string; agreed_at: string };

export function campaignOptInMethods(campaign: Json) {
  const values = Array.isArray(campaign.optInMethods) ? campaign.optInMethods : [campaign.optInMethod];
  return [...new Set(values.map(clean).filter(Boolean))];
}
export function campaignEvidenceUrls(campaign: Json) {
  return Array.isArray(campaign.optInEvidence) ? campaign.optInEvidence.map((item) => clean(object(item).url)) : clean(campaign.optInEvidenceUrl) ? [clean(campaign.optInEvidenceUrl)] : [];
}
const lowVolume = (campaign: Json) => ["LOW_VOLUME", "SOLE_PROPRIETOR"].includes(clean(campaign.usecase).toUpperCase());

/** How customers agree, as sent: the business's process, then the ways and places the registration adds to it. */
function consentProcess(campaign: Json) {
  if (!lowVolume(campaign)) return clean(campaign.messageFlow);
  const evidence = campaignEvidenceUrls(campaign);
  return [
    clean(campaign.messageFlow),
    `Opt-in methods: ${campaignOptInMethods(campaign).map((method) => method.replace(/_/g, " ")).join(", ")}.`,
    clean(campaign.keywordLocationUrl) ? `Keyword advertisement: ${clean(campaign.keywordLocationUrl)}.` : "",
    clean(campaign.optInLocationUrl) ? `Opt-in location: ${clean(campaign.optInLocationUrl)}.` : "",
    evidence.length ? `Public opt-in evidence: ${evidence.join(", ")}.` : ""
  ].filter(Boolean).join(" ");
}

/** The message flow the carriers receive: the process above, then the consent wording and the two pages. */
export function campaignMessageFlow(campaign: Json) {
  if (!lowVolume(campaign)) return consentProcess(campaign);
  return [
    consentProcess(campaign),
    `Exact recipient-facing SMS consent language: ${clean(campaign.optInDisclosure)}`,
    `Privacy Policy: ${clean(campaign.privacyPolicyLink)}. SMS Terms: ${clean(campaign.termsAndConditionsLink)}.`
  ].join(" ");
}

const titled = (value: unknown) => { const words = clean(value).replace(/_/g, " ").toLowerCase(); return words && words[0]!.toUpperCase() + words.slice(1); };
const yesNo = (value: unknown, fallback: boolean) => (value === undefined || value === null || value === "" ? fallback : value === true || clean(value).toLowerCase() === "true") ? "Yes" : "No";

const KINDS: Record<SmsPurpose, string> = { crm_conversations: "customer care", operations: "account notifications", customer_growth: "marketing" };
const registeredFor = (campaign: Json) => clean(campaign.usecase).toUpperCase() === "LOW_VOLUME" ? purposesOf(campaign).map((id) => KINDS[id]).join(", ") : "";

/** Everything this registration would send that FirstMate filled in or wrote, in the order a person reads it. */
export function smsAgreementDocument(profile: Pick<SmsComplianceProfile, "brand" | "campaign">): SmsAgreementDocument {
  const brand = object(profile.brand), campaign = object(profile.campaign);
  const item = (group: SmsAgreementItem["group"], kind: SmsAgreementItem["kind"], id: string, label: string, text: unknown) => ({ id, kind, group, label, text: clean(text) });
  const items = [
    item("program", "text", "description", "What you text about", campaign.description),
    item("consent", "text", "consent_process", "How customers agree", consentProcess(campaign)),
    item("consent", "text", "consent_wording", "The words they agree to", campaign.optInDisclosure),
    ...[1, 2, 3, 4, 5].map((n) => item("examples", "message", `sample${n}`, `Example text ${n}`, campaign[`sample${n}`])),
    item("replies", "message", "start_reply", "START", campaign.optinMessage),
    item("replies", "message", "stop_reply", "STOP", campaign.optoutMessage),
    item("replies", "message", "help_reply", "HELP", campaign.helpMessage),
    item("first_text", "message", "first_text", "Added to your first text to each customer", FIRST_TEXT_NOTICE),
    item("pages", "link", "privacy", "Privacy policy", campaign.privacyPolicyLink),
    item("pages", "link", "terms", "Texting terms", campaign.termsAndConditionsLink),
    item("answers", "answer", "usecase", "Registered as", [titled(campaign.usecase), registeredFor(campaign)].filter(Boolean).join(": ")),
    item("answers", "answer", "industry", "Industry", titled(brand.vertical)),
    item("answers", "answer", "reseller", "Resells texting", yesNo(brand.isReseller, false)),
    item("answers", "answer", "links", "Links in texts", yesNo(campaign.embeddedLink, false)),
    item("answers", "answer", "phone_numbers", "Phone numbers in texts", yesNo(campaign.embeddedPhone, false)),
    item("answers", "answer", "number_pool", "50 or more numbers", yesNo(campaign.numberPool, false)),
    item("answers", "answer", "lending", "Loans or lending", yesNo(campaign.directLending, false)),
    item("answers", "answer", "age_gated", "Age-restricted", yesNo(campaign.ageGated, false)),
    item("answers", "answer", "auto_renewal", "Renews each year", yesNo(campaign.autoRenewal, true))
  ].filter((entry) => entry.text);
  const said = { version: SMS_AGREEMENT_VERSION, business: programName(brand), items, attestation: consentAttestation(campaign, programName(brand)) };
  return { ...said, hash: createHash("sha256").update(JSON.stringify(said)).digest("hex") };
}

/** The agreement kept on a registration, or null. */
export function storedSmsAgreement(profile: Json): StoredSmsAgreement | null {
  const stored = object(profile.sms_agreement);
  return clean(stored.hash) ? stored as unknown as StoredSmsAgreement : null;
}

/** What the setup screens read: the document as it stands, and who agreed to exactly that, if anyone has. */
export function smsAgreementStatus(profile: Pick<SmsComplianceProfile, "brand" | "campaign"> & Json) {
  const document = smsAgreementDocument(profile), stored = storedSmsAgreement(profile);
  return { ...document, agreed: stored?.hash === document.hash ? { user_id: stored.user_id, agreed_at: stored.agreed_at } : null };
}

/** Refuses a submission nobody agreed to, or whose words changed since. */
export function requireSmsAgreement(profile: Pick<SmsComplianceProfile, "brand" | "campaign"> & Json) {
  const stored = storedSmsAgreement(profile), document = smsAgreementDocument(profile);
  if (stored?.hash === document.hash) return stored;
  throw conflict("sms_agreement_required", stored
    ? "The registration changed after you agreed to it. Read it again and agree before submitting."
    : "Read what goes to the carriers and agree to it before submitting.", { agreement_hash: document.hash });
}
