// The agentic SMS setup's data (GP-676; flow_template/sms_setup, docs/architecture/guided-experiences.md, "Texting
// setup"): carrier registration (10DLC) read and saved as plain answers in small pieces. It is the same registration
// Phone Settings' step by step wizard works on (messaging/api.ts), saved through the same function and checked by the
// same rules; what the carriers are told (messaging/registration_wording.ts) is written from the answers. Two published
// actions, for the setup's widgets (libraries/flows/agentic-sms-widgets.js) and the assistant (comms/sms-assistant.ts):
//
//   comms.sms_setup.status   where everything stands: each piece, what is missing, the number, the plan, the review
//   comms.sms_setup.save     saves any of the answers; turns texts on the first time
//
// Three things are never an input here, so no agent, module or outside key can do them: the tax ID, the business's
// attestation and submitting. The person does those in the widgets, through the registration's own routes, as they do
// reserving a number and paying for a plan.

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { badRequest, conflict, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { readOrganization } from "../platform/storage.js";
import { deliverableEmailAddress } from "../email/engine.js";
import { createSmsRegistrationDraft, normalizePhone, normalizeWebsite, profileValidation, smsOrganizationContact, updateSmsRegistrationDraft, validateCampaignContent } from "../messaging/api.js";
import { hostedSmsPolicyUrls } from "../messaging/policy_pages.js";
import { smsAgreementStatus } from "../messaging/registration_agreement.js";
import { smsRegistrationIsLive } from "../messaging/registration_mode.js";
import { BRAND_DEFAULTS, methodsOf, OPT_IN_METHODS, purposesOf, SMS_PURPOSES, writtenCampaign, type WordingKey } from "../messaging/registration_wording.js";
import { findSmsComplianceProfiles, type SmsComplianceProfile } from "../messaging/storage.js";
import { smsRegistrationState, startCommsSetup } from "./setup.js";

type Json = Record<string, unknown>;
const clean = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const lower = (value: unknown) => clean(value).toLowerCase();

export const BUSINESS_TYPES = { company: "PRIVATE_PROFIT", public_company: "PUBLIC_PROFIT", nonprofit: "NON_PROFIT", government: "GOVERNMENT", sole_proprietor: "SOLE_PROPRIETOR" } as const;
export type BusinessType = keyof typeof BUSINESS_TYPES;
const typeOf = (brand: Json) => (Object.entries(BUSINESS_TYPES).find(([, entity]) => entity === clean(brand.entityType))?.[0] || "company") as BusinessType;
/** Our plain purposes, and what the registration stores. */
export const PURPOSES = { conversations: "crm_conversations", updates: "operations", marketing: "customer_growth" } as const;
type Purpose = keyof typeof PURPOSES;
const METHODS = { in_person: "VERBAL", paper_form: "PAPER_FORM", website_form: "WEBSITE_FORM", keyword: "KEYWORD" } as const;
type Method = keyof typeof METHODS;
const named = <T extends string>(map: Record<T, string>, stored: readonly string[]) => (Object.entries(map) as Array<[T, string]>).filter(([, value]) => stored.includes(value)).map(([name]) => name);
const INDUSTRIES = ["AGRICULTURE", "COMMUNICATION", "CONSTRUCTION", "EDUCATION", "ENERGY", "ENTERTAINMENT", "FINANCIAL", "GAMBLING", "GOVERNMENT", "HEALTHCARE", "HOSPITALITY", "HUMAN_RESOURCES", "INSURANCE", "LEGAL", "MANUFACTURING", "NGO", "POLITICAL", "POSTAL", "PROFESSIONAL", "REAL_ESTATE", "RETAIL", "TECHNOLOGY", "TRANSPORTATION"] as const;
const STATES: Record<string, string> = Object.fromEntries("Alabama=AL,Alaska=AK,Arizona=AZ,Arkansas=AR,California=CA,Colorado=CO,Connecticut=CT,Delaware=DE,District of Columbia=DC,Florida=FL,Georgia=GA,Hawaii=HI,Idaho=ID,Illinois=IL,Indiana=IN,Iowa=IA,Kansas=KS,Kentucky=KY,Louisiana=LA,Maine=ME,Maryland=MD,Massachusetts=MA,Michigan=MI,Minnesota=MN,Mississippi=MS,Missouri=MO,Montana=MT,Nebraska=NE,Nevada=NV,New Hampshire=NH,New Jersey=NJ,New Mexico=NM,New York=NY,North Carolina=NC,North Dakota=ND,Ohio=OH,Oklahoma=OK,Oregon=OR,Pennsylvania=PA,Puerto Rico=PR,Rhode Island=RI,South Carolina=SC,South Dakota=SD,Tennessee=TN,Texas=TX,Utah=UT,Vermont=VT,Virginia=VA,Washington=WA,West Virginia=WV,Wisconsin=WI,Wyoming=WY".split(",").map((pair) => { const [name, code] = pair.split("=") as [string, string]; return [name.toLowerCase(), code]; }));
const stateCode = (value: unknown) => STATES[lower(value)] || clean(value).toUpperCase();

const short = z.string().trim().max(100);
const words = z.string().trim().max(600);
/** Every answer the setup saves, all optional: what is given is saved, the rest stays. */
export const smsSetupFields = {
  business_type: z.enum(Object.keys(BUSINESS_TYPES) as [BusinessType, ...BusinessType[]]).optional().describe("company: an LLC, corporation or partnership with an EIN (most are this). sole_proprietor: one person with no EIN. public_company: traded on a stock exchange. nonprofit, government."),
  legal_name: short.optional().describe("The legal business name exactly as on the IRS letter for its EIN (with LLC, Inc.)."),
  stock_symbol: z.string().trim().max(20).optional(), stock_exchange: z.string().trim().max(20).optional().describe("public_company only, e.g. NASDAQ, NYSE."),
  investor_email: short.optional().describe("public_company only: a contact email on the company's own domain."),
  brand_name: short.optional().describe("The name customers know (every text starts with it)."),
  industry: z.enum(INDUSTRIES).optional().describe("CONSTRUCTION for contractors (the default)."),
  website: short.optional(),
  policy_pages: z.enum(["firstmate", "own"]).optional().describe("firstmate (the default): FirstMate publishes the privacy policy and texting terms the carriers require. own: the business's own two public pages."),
  privacy_url: z.string().trim().max(500).optional(), terms_url: z.string().trim().max(500).optional(),
  first_name: short.optional(), last_name: short.optional(),
  email: short.optional().describe("Support email customers can reach, and where carrier questions go."),
  phone: z.string().trim().max(40).optional().describe("The business phone."),
  mobile_phone: z.string().trim().max(40).optional().describe("sole_proprietor only: the person's US mobile, which gets a code to prove who they are."),
  street: short.optional(), address2: short.optional(), city: short.optional(), state: z.string().trim().max(40).optional(), postal_code: z.string().trim().max(10).optional(),
  purposes: z.array(z.enum(Object.keys(PURPOSES) as [Purpose, ...Purpose[]])).min(1).max(3).optional().describe("What they text about. conversations: two-way texts with leads and customers. updates: appointment reminders, project updates, estimates, billing. marketing: offers, review and referral requests (needs separate written consent)."),
  opt_in_methods: z.array(z.enum(Object.keys(METHODS) as [Method, ...Method[]])).min(1).max(4).optional().describe("How customers agree to be texted: in_person (by phone or face to face), paper_form, website_form (needs opt_in_url), keyword (they text a word; needs keyword_url, where it is advertised)."),
  opt_in_url: z.string().trim().max(500).optional(), keyword_url: z.string().trim().max(500).optional(),
  description: words.optional().describe("In the business's own words: what the texts are for (40 to 600 characters)."),
  message_flow: words.optional().describe("In its own words: how customers agree (40 to 600 characters)."),
  disclosure: words.optional().describe("The exact consent wording customers see or hear."),
  samples: z.array(z.string().trim().max(255)).max(5).optional().describe("Example texts, in order. Each names the business and says Reply STOP to opt out."),
  standard_wording: z.literal(true).optional().describe("Put FirstMate's wording back, replacing the business's own lines.")
};
const saveInput = z.object(smsSetupFields).strict();
export type SmsSetupAnswers = z.infer<typeof saveInput>;

/** The registration being worked on, as Phone Settings picks it: the newest, never a simulated one where it is live. */
export async function currentRegistration(orgId: string) {
  const live = smsRegistrationIsLive(orgId);
  return (await findSmsComplianceProfiles(orgId)).find((profile) => !live || !array(profile.events).some((event) => object(event).mock === true && ["brand_submitted", "brand_updated", "campaign_submitted"].includes(clean(object(event).type)))) || null;
}

/** What the company already told FirstMate, to start from instead of asking again. Never saved until the person says so. */
async function companyFacts(ctx: PlatformAuthContext): Promise<Json> {
  const [contact, organization] = await Promise.all([smsOrganizationContact(ctx.orgId, ctx.branchId || "default").then(object).catch(() => ({} as Json)), readOrganization(ctx.orgId).then(object).catch(() => ({} as Json))]);
  const name = clean(object(organization.data).name || organization.name);
  const address = object(contact.business_address);
  const person = clean(ctx.user.name || object(ctx.user.data).name) || [clean(ctx.user.first_name), clean(ctx.user.last_name)].filter(Boolean).join(" ");
  const [first = "", ...rest] = person.split(/\s+/);
  const facts: Json = {
    companyName: name, displayName: name, website: normalizeWebsite(contact.website), email: clean(contact.email), phone: normalizePhone(contact.phone),
    street: clean(address.address1 || address.street || address.line1), address2: clean(address.address2), city: clean(address.city), state: stateCode(address.state), postalCode: clean(address.postal_code || address.postalCode || address.zip),
    firstName: first, lastName: rest.join(" ")
  };
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => clean(value) && clean(value).length <= 100));
}

// ---- What is missing, in plain words, by the piece that asks it.
export type SmsPiece = "business" | "brand" | "contact" | "address" | "program" | "consent" | "number" | "review";
const MISSING: Record<string, [SmsPiece, string]> = {
  entityType: ["business", "the kind of business"], companyName: ["business", "the legal business name"], ein: ["business", "the tax ID (EIN)"], einFormat: ["business", "a 9 digit tax ID (EIN)"],
  stockSymbol: ["business", "the stock symbol"], stockExchange: ["business", "the stock exchange"], businessContactEmail: ["business", "a contact email on the company's domain"], businessContactEmailFormat: ["business", "a working contact email on the company's domain"],
  displayName: ["brand", "the name customers know"], website: ["brand", "the website"], vertical: ["brand", "the industry"], privacyPolicyLink: ["brand", "the privacy policy page"], termsAndConditionsLink: ["brand", "the texting terms page"],
  firstName: ["contact", "a first name"], lastName: ["contact", "a last name"], email: ["contact", "a support email"], emailFormat: ["contact", "a support email that can receive mail"], phone: ["contact", "the business phone"], mobilePhone: ["contact", "a mobile phone for the identity code"],
  street: ["address", "the street address"], streetMaxLength: ["address", "a shorter street address"], city: ["address", "the city"], state: ["address", "the state"], stateFormat: ["address", "a US state"], postalCode: ["address", "the ZIP code"], postalCodeFormat: ["address", "a 5 digit ZIP code"],
  lowVolumeSubUsecases: ["program", "at least two kinds of texts"], enabledFeatures: ["program", "what the texts are about"], optInMethod: ["consent", "how customers agree"], optInLocationUrl: ["consent", "the public page where customers agree"], optInDisclosure: ["consent", "consent wording with how often, message and data rates, STOP, HELP and no sharing with third parties"],
  optInDisclosureLength: ["consent", "shorter consent wording (600 characters)"], descriptionLength: ["program", "a description of 40 to 600 characters"], messageFlowLength: ["consent", "how customers agree, in 40 to 600 characters"],
  marketingDescriptionAndSamples: ["program", "marketing named in the description, the consent wording and two example texts"]
};
function problemsOf(profile: SmsComplianceProfile) {
  const brand = object(profile.brand);
  const checked = object(profileValidation(profile));
  const found = new Map<string, SmsPiece>();
  for (const code of [...array(object(checked.brand).missing), ...array(object(checked.campaign).missing)].map(clean)) {
    const [piece, label] = MISSING[code] || (/^(sample|optin|optout|help|usecase|terms|subscriber|description|messageFlow|embedded)/.test(code) ? ["program", "example texts and replies the carriers accept"] : /MaxLength$/.test(code) ? ["brand", "shorter names (100 characters)"] : ["program", "the texting program"]) as [SmsPiece, string];
    found.set(label, piece);
  }
  if (found.has("a 9 digit tax ID (EIN)")) found.delete("the tax ID (EIN)");
  if (found.has("a working contact email on the company's domain")) found.delete("a contact email on the company's domain");
  if (found.has("a support email that can receive mail")) found.delete("a support email");
  if (clean(brand.displayName)) for (const issue of array(object(validateCampaignContent(profile)).issues).map(clean)) found.set(issue, "program");
  return [...found].map(([label, piece]) => ({ piece, label }));
}

const PIECES: Array<[SmsPiece, string]> = [["business", "Your business"], ["brand", "Name and website"], ["contact", "Contact"], ["address", "Address"], ["program", "What you text about"], ["consent", "How customers agree"], ["number", "Your number"], ["review", "Review and submit"]];
const PIECE_FIELDS: Partial<Record<SmsPiece, string[]>> = { business: ["companyName"], brand: ["displayName", "website"], contact: ["firstName", "lastName", "email", "phone"], address: ["street", "city", "state", "postalCode"] };

const ended = (status: unknown) => ["failed", "failure", "cancelled", "deleted", "released"].includes(lower(status));
const settled = (status: unknown) => ["success", "active", "mock_selected"].includes(lower(status));
function numberStatus(profile: SmsComplianceProfile | null) {
  const campaign = object(profile?.campaign), refs = object(profile?.provider_refs);
  const primary = normalizePhone(campaign.selectedNumber);
  const reserved = !!primary && !!(refs.telnyx_number_order_id || refs.mock_phone_number);
  const extras = array(refs.additional_numbers).map(object);
  const blocked = /deactivat|suspend|released/.test([profile?.status, profile?.campaign_status, profile?.phone_number_status].map(lower).join(" "));
  const active = extras.filter((entry) => !ended(entry.status));
  return {
    primary: primary ? { number: primary, display: clean(campaign.selectedNumberDisplay) || primary, place: [clean(campaign.selectedNumberLocality), clean(campaign.selectedNumberRegion)].filter(Boolean).join(", "), reserved } : null,
    additional: extras.map((entry) => ({ number: clean(entry.phone_number), display: clean(entry.display_number) || clean(entry.phone_number), place: [clean(entry.locality), clean(entry.region)].filter(Boolean).join(", "), state: entry.assignment_status === "assigned" ? "active" : ended(entry.status) ? "failed" : settled(entry.status) ? "waiting" : "ordering" })),
    can_add: reserved && !blocked && clean(object(profile?.brand).entityType) !== "SOLE_PROPRIETOR" && active.length < 48 && active.every((entry) => settled(entry.status))
  };
}

const brandReady = (profile: SmsComplianceProfile) => ["verified", "vetted_verified", "ok", "approved"].includes(lower(profile.brand_status));
/** Where the carriers' review stands, and what can be done when they turned it down. */
function reviewStatus(profile: SmsComplianceProfile | null) {
  const refs = object(profile?.provider_refs), state = smsRegistrationState(profile);
  const campaign = !!(refs.telnyx_campaign_id || refs.tcr_campaign_id), brand = !!(refs.telnyx_brand_id || refs.tcr_brand_id), ready = !!profile && brandReady(profile);
  const status = lower(profile?.campaign_status), brandFailed = /fail|reject|unverified/.test(lower(profile?.brand_status));
  const trouble = state !== "attention" ? null
    : /suspend/.test(status) ? { kind: "suspended" as const }
      : brandFailed ? { kind: "business" as const }
        : campaign && ["telnyx_failed", "mno_rejected"].includes(status) ? { kind: "appeal" as const }
          : campaign && /failed|rejected|expired/.test(status) ? { kind: "replace" as const } : { kind: "retry" as const };
  const approved = state === "approved";
  const steps = [
    { id: "business", label: "Business check", state: approved || ready ? "done" : brandFailed ? "attention" : brand ? "pending" : "todo" },
    { id: "carriers", label: "Carrier review", state: approved ? "done" : trouble && !brandFailed ? "attention" : campaign ? "pending" : "todo" },
    { id: "number", label: "Number ready to text", state: approved ? "done" : "todo" }
  ];
  const sent = array(profile?.events).map(object).filter((event) => ["brand_submitted", "campaign_submitted"].includes(clean(event.type))).at(-1);
  const sole = clean(object(profile?.brand).entityType) === "SOLE_PROPRIETOR";
  return { steps, trouble, submitted_at: clean(sent?.at), code: sole && brand && !ready && !approved ? { needed: true, requested: !!refs.telnyx_brand_otp_reference_id, phone: clean(object(profile?.brand).mobilePhone) } : { needed: false } };
}

/** The texting plan platform billing sells, and the one the company has. Null where none is sold (nothing to choose). */
async function planStatus(ctx: PlatformAuthContext) {
  try {
    if (!(await isCapabilityEnabled(ctx.orgId, "platform.platform_billing"))) return null;
    const { overview } = await import("../platform-billing/service.js");
    const billing = await overview(ctx.orgId), now = new Date().toISOString(), latest = new Map<string, (typeof billing.prices)[number]>();
    for (const price of billing.prices) {
      if (!price.published || price.capability_key !== "comms.sms" || object(price).placeholder) continue;
      const key = `${price.product_id}:${price.plan_key || "default"}`, held = latest.get(key);
      if (!held || held.version < price.version) latest.set(key, price);
    }
    if (!latest.size) return null;
    const plan = (price: Json) => ({ id: clean(price.id), name: clean(price.name), description: clean(price.description), highlights: array(price.highlights).map(clean).filter(Boolean),
      price: new Intl.NumberFormat("en-US", { style: "currency", currency: clean(price.currency) || "USD" }).format(Number(price.monthly_cents || 0) / 10 ** Number(price.minor_digits ?? 2)), cents: Number(price.monthly_cents || 0) });
    const current = billing.subscriptions.find((entry) => entry.product_id === "sms" && (!entry.ends_at || entry.ends_at > now));
    const details = object(billing.payment_details);
    return { current: current ? { id: clean(current.price?.id), name: clean(current.price?.name) } : null, plans: [...latest.values()].map((price) => plan(price as unknown as Json)).sort((a, b) => a.cents - b.cents),
      can_manage: hasPermission(ctx, "manage_platform_billing"), card_on_file: details.has_payment_method === true };
  } catch { return null; }
}

/** A registration as it would stand with what the company already gave filling the blanks (never saved by a read). */
function withFacts(profile: SmsComplianceProfile | null, facts: Json) {
  const saved = object(profile?.brand), brand: Json = { ...BRAND_DEFAULTS, ...saved }, fromCompany: string[] = [];
  for (const [key, value] of Object.entries(facts)) if (!clean(brand[key]) && !(key === "email" && !deliverableEmailAddress(value))) { brand[key] = value; fromCompany.push(key); }
  return { brand, fromCompany };
}

export async function smsSetupStatus(ctx: PlatformAuthContext) {
  const [profile, facts, on, plan] = await Promise.all([currentRegistration(ctx.orgId), companyFacts(ctx), isCapabilityEnabled(ctx.orgId, "comms.sms"), planStatus(ctx)]);
  const { brand, fromCompany } = withFacts(profile, facts);
  const storedCampaign = object(profile?.campaign), hosted = profile ? hostedSmsPolicyUrls(profile) : null;
  const pages = clean(storedCampaign.policyPages) || (clean(storedCampaign.privacyPolicyLink) ? "own" : "firstmate");
  const links = pages === "firstmate" ? { policyPages: pages, ...(hosted ? { privacyPolicyLink: hosted.privacy, termsAndConditionsLink: hosted.terms } : {}) } : {};
  const campaign = writtenCampaign({ brand: object(profile?.brand), campaign: storedCampaign }, { brand, campaign: { ...storedCampaign, ...links } });
  const state = smsRegistrationState(profile), number = numberStatus(profile), review = reviewStatus(profile);
  const draft = { ...(profile || {}), external_organization_id: ctx.orgId, events: profile?.events || [], provider_refs: profile?.provider_refs || {}, brand,
    // Before anything is saved the hosted pages have no address yet; they get one with the first answer, so they are not missing.
    campaign: { ...campaign, ...(pages === "firstmate" && !hosted ? { privacyPolicyLink: "https://pending.invalid/privacy", termsAndConditionsLink: "https://pending.invalid/terms" } : {}), selectedNumber: storedCampaign.selectedNumber } } as SmsComplianceProfile;
  const problems = problemsOf(draft), sent = state === "submitted" || state === "approved";
  const missingOf = (piece: SmsPiece) => problems.filter((entry) => entry.piece === piece).map((entry) => entry.label);
  const said: Partial<Record<SmsPiece, boolean>> = { program: Array.isArray(storedCampaign.enabledFeatures), consent: Array.isArray(storedCampaign.optInMethods) };
  // How customers agree is a statement to the carriers about what the business does: never filled in for them.
  const unsaid = !sent && !said.consent && !clean(storedCampaign.optInMethod);
  const pieces = PIECES.map(([id, label]) => {
    const missing = id === "consent" && unsaid ? ["how customers agree"] : id === "number" ? number.primary?.reserved ? [] : ["a number"] : id === "review" ? sent ? [] : ["your OK, then it goes to the carriers"] : missingOf(id);
    // Filled in from the company, or our standard wording: the person has not said it is right yet.
    const toConfirm = !sent && !missing.length && (id in said ? !said[id] : (id === "business" && typeOf(brand) === "sole_proprietor" ? [] : PIECE_FIELDS[id] || []).some((key) => fromCompany.includes(key)));
    return { id, label, state: sent ? "done" : missing.length ? "missing" : toConfirm ? "confirm" : "done", missing };
  });
  const samples = ["sample1", "sample2", "sample3", "sample4", "sample5"].map((key) => clean(campaign[key])).filter(Boolean);
  const ein = clean(brand.ein).replace(/\D/g, "");
  // What the company filled in is saved when the person submits, so what they read on Review already has it.
  const filling = !sent && pieces.some((piece) => piece.state === "confirm");
  return {
    on, simulated: !smsRegistrationIsLive(ctx.orgId), state, registration_id: clean(profile?.id),
    pieces, next: pieces.find((piece) => piece.state !== "done")?.id || "",
    values: {
      business_type: typeOf(brand), legal_name: clean(brand.companyName), tax_id_last4: ein.slice(-4), stock_symbol: clean(brand.stockSymbol), stock_exchange: clean(brand.stockExchange), investor_email: clean(brand.businessContactEmail),
      brand_name: clean(brand.displayName), industry: clean(brand.vertical), website: clean(brand.website), policy_pages: pages, privacy_url: pages === "own" ? clean(storedCampaign.privacyPolicyLink) : hosted && profile ? hosted.privacy : "", terms_url: pages === "own" ? clean(storedCampaign.termsAndConditionsLink) : hosted && profile ? hosted.terms : "",
      first_name: clean(brand.firstName), last_name: clean(brand.lastName), email: clean(brand.email), phone: clean(brand.phone), mobile_phone: clean(brand.mobilePhone),
      street: clean(brand.street), address2: clean(brand.address2), city: clean(brand.city), state: clean(brand.state), postal_code: clean(brand.postalCode),
      purposes: named(PURPOSES, purposesOf(campaign)), opt_in_methods: unsaid ? [] : named(METHODS, methodsOf(campaign)), opt_in_url: clean(campaign.optInLocationUrl), keyword_url: clean(campaign.keywordLocationUrl),
      description: clean(campaign.description), message_flow: clean(campaign.messageFlow), disclosure: clean(campaign.optInDisclosure), samples, standard_wording: campaign.standardWording === true
    },
    from_company: fromCompany.map((key) => FIELD_OF[key] || key).filter(Boolean),
    number, plan, review,
    // Everything the registration sends, shown on Review above the one checkbox; agreeing is the person's, in the widget.
    agreement: profile ? smsAgreementStatus((filling ? { ...draft, sms_agreement: (profile as Record<string, unknown>).sms_agreement } : profile) as SmsComplianceProfile) : null
  };
}
export type SmsSetupStatus = Awaited<ReturnType<typeof smsSetupStatus>>;

/** The answers saved on the business itself: our name for each, and the registration's. */
const BRAND_FIELDS: Record<string, string> = { legal_name: "companyName", stock_symbol: "stockSymbol", stock_exchange: "stockExchange", investor_email: "businessContactEmail", brand_name: "displayName", industry: "vertical", website: "website", first_name: "firstName", last_name: "lastName", email: "email", phone: "phone", mobile_phone: "mobilePhone", street: "street", address2: "address2", city: "city", state: "state", postal_code: "postalCode" };
const FIELD_OF: Record<string, string> = Object.fromEntries(Object.entries(BRAND_FIELDS).map(([name, key]) => [key, name]));
const WORDS: Record<string, WordingKey> = { description: "description", message_flow: "messageFlow", disclosure: "optInDisclosure" };

/** The brand fields of an answer, as the carriers take them. Throws what is not usable, in words the person can act on. */
function brandAnswers(input: SmsSetupAnswers) {
  const given = input as Json, out: Json = {};
  for (const [name, key] of Object.entries(BRAND_FIELDS)) if (typeof given[name] === "string") out[key] = clean(given[name]);
  if (input.business_type) out.entityType = BUSINESS_TYPES[input.business_type];
  const refuse = (message: string) => { throw badRequest("sms_setup_answer", message); };
  if (clean(out.website)) { const site = normalizeWebsite(out.website); if (!site) refuse(`${clean(out.website)} is not a website address.`); out.website = site; }
  for (const key of ["phone", "mobilePhone"]) if (clean(out[key])) { const phone = normalizePhone(out[key]); if (!phone) refuse(`${clean(out[key])} is not a US phone number.`); out[key] = phone; }
  for (const key of ["email", "businessContactEmail"]) if (clean(out[key]) && !deliverableEmailAddress(out[key])) refuse(`${clean(out[key])} can’t receive email. Use an address customers can write to.`);
  if (clean(out.state)) { out.state = stateCode(out.state); if (!Object.values(STATES).includes(clean(out.state))) refuse(`${clean(given.state)} is not a US state.`); }
  if (clean(out.postalCode) && !/^\d{5}(-\d{4})?$/.test(clean(out.postalCode))) refuse("A ZIP code is 5 digits.");
  if (out.stockExchange) out.stockExchange = clean(out.stockExchange).toUpperCase();
  return out;
}
const publicUrl = (value: string, what: string) => {
  const url = normalizeWebsite(value);
  if (!/^https:\/\/[^/]+\.[^/]+/i.test(url)) throw badRequest("sms_setup_answer", `The ${what} must be a public https:// page.`);
  return url;
};

/**
 * Saves answers on the registration (made the first time, with texts turned on) and writes the program's words again for
 * them. Changing anything the business agreed to takes the agreement back: it is given again on Review.
 */
export async function saveSmsSetup(ctx: PublicationContext, value: unknown) {
  const auth = ctx.auth;
  if (!auth || auth.orgId !== ctx.organizationId || !hasPermission(auth, "manage_company_settings")) throw forbidden("comms_setup_denied", "Company settings access is required to set up texting.");
  const input = saveInput.parse(value), orgId = auth.orgId;
  if (!Object.keys(input).length) throw badRequest("sms_setup_empty", "Nothing to save was given.");
  const brandPatch = brandAnswers(input), own: WordingKey[] = [];
  let profile = await currentRegistration(orgId);
  if (["submitted", "approved"].includes(smsRegistrationState(profile))) throw conflict("sms_setup_submitted", "The registration is with the carriers, so it can’t be changed now.");
  if (!(await isCapabilityEnabled(orgId, "platform.sms_settings")) || !(await isCapabilityEnabled(orgId, "comms.sms"))) await startCommsSetup(ctx, { channel: "phone" });
  profile ||= (await createSmsRegistrationDraft(orgId, { brand: { ...BRAND_DEFAULTS }, campaign: { policyPages: "firstmate" } })).profile;
  const beforeBrand = object(profile.brand), beforeCampaign = object(profile.campaign), hosted = hostedSmsPolicyUrls(profile);
  const campaignPatch: Json = {};
  const pages = input.policy_pages || clean(beforeCampaign.policyPages) || (clean(beforeCampaign.privacyPolicyLink) ? "own" : "firstmate");
  campaignPatch.policyPages = pages;
  if (pages === "firstmate") { campaignPatch.privacyPolicyLink = hosted.privacy; campaignPatch.termsAndConditionsLink = hosted.terms; }
  else {
    const kept = (key: string, page: string) => clean(beforeCampaign[key]) === page ? "" : clean(beforeCampaign[key]);
    campaignPatch.privacyPolicyLink = input.privacy_url ? publicUrl(input.privacy_url, "privacy policy") : kept("privacyPolicyLink", hosted.privacy);
    campaignPatch.termsAndConditionsLink = input.terms_url ? publicUrl(input.terms_url, "texting terms") : kept("termsAndConditionsLink", hosted.terms);
  }
  if (input.purposes) campaignPatch.enabledFeatures = SMS_PURPOSES.filter((id) => input.purposes!.some((name) => PURPOSES[name] === id));
  if (input.opt_in_methods) campaignPatch.optInMethods = OPT_IN_METHODS.filter((id) => input.opt_in_methods!.some((name) => METHODS[name] === id));
  if (input.opt_in_url !== undefined) campaignPatch.optInLocationUrl = input.opt_in_url ? publicUrl(input.opt_in_url, "page where customers agree") : "";
  if (input.keyword_url !== undefined) campaignPatch.keywordLocationUrl = input.keyword_url ? publicUrl(input.keyword_url, "page that shows your keyword") : "";
  for (const [name, key] of Object.entries(WORDS)) if (typeof (input as Json)[name] === "string") { campaignPatch[key] = clean((input as Json)[name]); if (campaignPatch[key]) own.push(key); }
  if (input.samples) input.samples.forEach((sample, index) => { const key = `sample${index + 1}` as WordingKey; campaignPatch[key] = sample; if (sample) own.push(key); });
  // Answering part of a piece settles the rest of it: what the company already gave is on that same form beside the
  // question ("Texts start with Ortiz Roofing. What's your website?"). The legal name is always said on its own.
  const facts = withFacts(profile, await companyFacts(auth));
  for (const piece of ["brand", "contact", "address"] as const) {
    const keys = PIECE_FIELDS[piece]!;
    if (keys.some((key) => clean(brandPatch[key]))) for (const key of keys) if (!(key in brandPatch) && facts.fromCompany.includes(key)) brandPatch[key] = facts.brand[key];
  }
  const brand = { ...BRAND_DEFAULTS, ...beforeBrand, ...brandPatch };
  // A line cleared goes back to ours, and so does every line when they ask for the standard wording.
  const wrote = input.standard_wording ? Object.fromEntries(Object.entries(beforeCampaign).filter(([key]) => !/^(description|messageFlow|optInDisclosure|sample\d)$/.test(key))) : { ...beforeCampaign, ...Object.fromEntries(Object.entries(campaignPatch).filter(([, entry]) => entry === "")) };
  const campaign = writtenCampaign({ brand: beforeBrand, campaign: wrote }, { brand, campaign: { ...beforeCampaign, ...campaignPatch } }, own);
  // The answers the registration keeps as its own sections, and nothing the person has not said yet.
  if (!Array.isArray(beforeCampaign.enabledFeatures) && !input.purposes) delete campaign.enabledFeatures;
  if (!Array.isArray(beforeCampaign.optInMethods) && !input.opt_in_methods) { delete campaign.optInMethods; delete campaign.optInMethod; }
  await updateSmsRegistrationDraft(orgId, profile, { brand: brandPatch, campaign: { ...campaign, messageFlowConfirmed: false } });
  return smsSetupStatus(auth);
}

export function registerSmsSetupPublication() {
  const base = { version: "1", domain: "comms", implementation: backendImplementationDigest(), outputSchema: { type: "object" }, executionKinds: ["api", "agent", "module"] as const };
  const policy = { scopes: ["organization" as const], permissions: ["manage_company_settings"], capabilities: ["apps.comms"] };
  registerAction({ ...base, id: "comms.sms_setup.status", description: "Read the business texting setup: each piece of carrier registration (10DLC) and what it still needs, the texting number, the plan, and where the carriers' review stands. The tax ID is never given, only its last four digits.",
    inputSchema: { type: "object" }, policy, effect: "read", idempotency: "none",
    execute: (ctx) => { if (!ctx.auth) throw forbidden("comms_setup_denied", "A signed-in person is required."); return smsSetupStatus(ctx.auth); } });
  registerAction({ ...base, id: "comms.sms_setup.save", description: "Save answers for the business texting setup (carrier registration, 10DLC) and write the texting program for them. Turns texts on the first time. It never takes the tax ID, agrees for the business, reserves a number or submits: the person does those in the setup.",
    inputSchema: zodToJsonSchema(saveInput, { $refStrategy: "none" }) as Record<string, unknown>,
    policy, effect: "write", idempotency: "required",
    validateInput: (input) => { saveInput.parse(input); },
    execute: (ctx, _target, input) => saveSmsSetup(ctx, input) });
}
