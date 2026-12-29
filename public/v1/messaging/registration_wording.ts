// The texting program a business registers with the carriers (10DLC), written for it (GP-676): what it texts about, how
// customers agree, the consent wording, example messages and the START, STOP and HELP replies. The agentic SMS setup
// (comms/sms-setup.ts) saves a registration from plain answers with this; the step by step wizard
// (libraries/apps/settings/sms-registration.js, smsStandardWording and smsGeneratedCampaign) writes the same words in
// the browser, and tests/sms-setup.test.ts holds the two together.
//
// Nothing here claims what a business did not say: the default is the one sentence every business attests before it
// submits (customers agree by phone, in person or on a form), and other ways of agreeing are written from its answers.

type Json = Record<string, unknown>;
const clean = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

export const SMS_PURPOSES = ["crm_conversations", "operations", "customer_growth"] as const;
export type SmsPurpose = typeof SMS_PURPOSES[number];
export const DEFAULT_PURPOSES: SmsPurpose[] = ["crm_conversations", "operations"];
export const OPT_IN_METHODS = ["VERBAL", "PAPER_FORM", "WEBSITE_FORM", "KEYWORD"] as const;
export type OptInMethod = typeof OPT_IN_METHODS[number];
export const DEFAULT_OPT_IN: OptInMethod[] = ["VERBAL", "PAPER_FORM"];
export const WORDING_KEYS = ["description", "optInDisclosure", "messageFlow", "sample1", "sample2", "sample3", "sample4", "sample5"] as const;
export type WordingKey = typeof WORDING_KEYS[number];
export const STANDARDIZATION_VERSION = "firstmate-crm-10dlc-v2";

/** What every new registration starts with, as the wizard's. */
export const BRAND_DEFAULTS = { country: "US", entityType: "PRIVATE_PROFIT", vertical: "CONSTRUCTION", isReseller: false };

/** The business's own name as its customers see it; "your company" only while it is not known. */
export const programName = (brand: Json) => clean(brand.displayName) || clean(brand.companyName) || "your company";
export function purposesOf(campaign: Json): SmsPurpose[] {
  const chosen = Array.isArray(campaign.enabledFeatures) ? campaign.enabledFeatures.map(clean) : DEFAULT_PURPOSES;
  return SMS_PURPOSES.filter((id) => chosen.includes(id));
}
export function methodsOf(campaign: Json): OptInMethod[] {
  const chosen = Array.isArray(campaign.optInMethods) ? campaign.optInMethods.map(clean) : clean(campaign.optInMethod) ? [clean(campaign.optInMethod)] : DEFAULT_OPT_IN;
  return OPT_IN_METHODS.filter((id) => chosen.includes(id));
}
const list = (parts: string[], joiner = "and") => parts.length > 1 ? `${parts.slice(0, -1).join(", ")} ${joiner} ${parts.at(-1)}` : parts[0] || "";
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((entry) => b.includes(entry));

/** How customers agree, as a clause ("by phone or in person with a team member, or on ..."). The default is FirstMate's standard sentence. */
function howTheyAgree(methods: OptInMethod[]) {
  if (!methods.length || sameSet(methods, DEFAULT_OPT_IN)) return "by phone or in person with a team member, or on a form (paper or online) that names us and shows the consent wording";
  return list([
    ...(methods.includes("VERBAL") ? ["by phone or in person with a team member"] : []),
    ...(methods.includes("PAPER_FORM") ? ["on a paper form that shows the consent wording"] : []),
    ...(methods.includes("WEBSITE_FORM") ? ["on our website form, with a box they tick beside the consent wording"] : []),
    ...(methods.includes("KEYWORD") ? ["by texting our keyword, advertised with the consent wording"] : [])
  ], "or");
}

/** The program's words for these answers. `brand` and `campaign` are the registration's own fields. */
export function programWording(brand: Json, campaign: Json): Record<WordingKey, string> {
  const name = programName(brand), purposes = purposesOf(campaign), marketing = purposes.includes("customer_growth");
  const privacy = clean(campaign.privacyPolicyLink), terms = clean(campaign.termsAndConditionsLink);
  const about = list([
    ...(purposes.includes("crm_conversations") ? ["replies to their questions"] : []),
    ...(purposes.includes("operations") ? ["appointment reminders, project updates, estimates and billing notices"] : []),
    ...(marketing ? ["marketing and promotional offers"] : [])
  ]) || "updates about their service";
  // The carriers' form takes 600 characters of consent wording: the policy links go in only where they fit. Both links
  // are sent beside it either way (messaging/api.ts campaignMessageFlow).
  const consent = `I agree to receive text messages from ${name} about ${about}. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.${marketing ? " Consent is not a condition of purchase." : ""} SMS opt-in data and consent will not be shared with third parties for marketing.`;
  const links = `${privacy ? ` Privacy Policy: ${privacy}.` : ""}${terms ? ` SMS Terms: ${terms}.` : ""}`;
  return {
    description: `${name} uses FirstMate to text customers who have agreed to receive texts: ${about}.${marketing ? " Marketing and promotional texts go only to customers who gave separate written consent." : ""} Customers can reply STOP to opt out or HELP for help.`,
    optInDisclosure: consent.length + links.length <= 600 ? consent + links : consent,
    messageFlow: `Customers agree to receive texts from ${name} before we text them: ${howTheyAgree(methodsOf(campaign))}. We keep a record of each agreement with the mobile number, the date, how the customer agreed and the wording used.${marketing ? " Marketing and promotional texts are sent only after the customer also agrees in writing (a signed form or an unchecked-by-default checkbox)." : ""} Customers can reply STOP to opt out and HELP for help.`,
    sample1: `${name}: Thanks for reaching out. How can we help with your project? Reply STOP to opt out.`,
    sample2: `${name}: Your appointment is confirmed for tomorrow at 10:00 AM. Reply HELP for help or STOP to opt out.`,
    sample3: marketing ? `${name}: Our seasonal offer is available this week. Reply or call us for details. Reply STOP to opt out.` : "",
    sample4: marketing ? `${name}: Refer a neighbor and you both get a discount on your next project. Reply STOP to opt out.` : "",
    sample5: ""
  };
}

/**
 * The whole campaign for a registration whose answers changed from `before` to `after`. Words that were ours (or blank)
 * are written again for the new answers; a line the business wrote itself stays exactly as it is. `own` are the lines
 * written in this change. The replies to START, STOP and HELP, and what the carriers are told about the messages, are
 * always FirstMate's: it sends them.
 */
export function writtenCampaign(before: { brand: Json; campaign: Json }, after: { brand: Json; campaign: Json }, own: readonly WordingKey[] = []): Json {
  const was = programWording(before.brand, before.campaign), now = programWording(after.brand, after.campaign);
  const words = Object.fromEntries(WORDING_KEYS.map((key) => {
    if (own.includes(key)) return [key, clean(after.campaign[key])];
    const saved = clean(before.campaign[key]);
    return [key, !saved || saved === was[key] ? now[key] : saved];
  })) as Record<WordingKey, string>;
  const name = programName(after.brand), purposes = purposesOf(after.campaign), methods = methodsOf(after.campaign), marketing = purposes.includes("customer_growth");
  const samples = [words.sample1, words.sample2, words.sample3, words.sample4, words.sample5].filter(Boolean).join(" ");
  const standard = sameSet(methods, DEFAULT_OPT_IN) && WORDING_KEYS.every((key) => words[key] === now[key]);
  const about = [purposes.includes("crm_conversations") && "customer care", purposes.includes("operations") && "updates", marketing && "marketing"].filter(Boolean).join(", ");
  return {
    ...after.campaign, ...words,
    enabledFeatures: purposes, optInMethods: methods, optInMethod: methods[0] || "", standardWording: standard,
    usecase: clean(after.brand.entityType) === "SOLE_PROPRIETOR" ? "SOLE_PROPRIETOR" : "LOW_VOLUME",
    subscriberOptin: true, subscriberOptout: true, subscriberHelp: true, optinKeywords: "START", optoutKeywords: "STOP", helpKeywords: "HELP",
    optinMessage: `${name}: Subscribed to ${about || "business"} texts. Msg freq varies. Msg & data rates may apply. HELP for help; STOP to opt out.${marketing ? " Consent is not a condition of purchase." : ""}`,
    optoutMessage: `${name}: You are unsubscribed and will receive no more SMS messages. Reply START to resubscribe.`,
    helpMessage: `${name} SMS: Help at ${clean(after.brand.email) || "support"}. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out.`,
    embeddedLink: /https?:\/\//i.test(samples), embeddedLinkSample: (samples.match(/https?:\/\/[^\s]+/i) || [])[0] || "",
    embeddedPhone: /(?:\+?1[\s.-]?)?\(?[2-9]\d{2}\)?[\s.-]?[2-9]\d{2}[\s.-]?\d{4}/.test(samples),
    numberPool: false, directLending: false, ageGated: false, termsAndConditions: true, autoRenewal: true, standardizationVersion: STANDARDIZATION_VERSION
  };
}

/** Added by the server to the first text each customer gets (messaging/opt_out.ts). */
export const FIRST_TEXT_NOTICE = "Reply STOP to opt out.";

/** The words beside the one checkbox: they cover everything listed above it (messaging/registration_agreement.ts). */
export function consentAttestation(campaignValue: unknown, business: string) {
  const campaign = object(campaignValue), name = business || "our business";
  return [
    `I’ve read everything above, and it is right for ${name}.`,
    campaign.standardWording !== false
      ? "Everyone we text has given us the consent the law requires to receive our texts, and we keep a record of it."
      : "This is how we get permission to text customers, and we keep a record of each agreement.",
    ...(purposesOf(campaign).includes("customer_growth") ? ["Marketing texts go only to customers who also agreed in writing."] : []),
    "We accept the privacy policy and texting terms above, and we follow them."
  ].join(" ");
}
