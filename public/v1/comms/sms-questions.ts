// The questions of the agentic SMS setup (GP-676; docs/architecture/guided-experiences.md, "The agentic SMS setup"), from
// the registration as it stands: what is already known is said in the question and only the rest is asked. After a form is
// saved or an offered reply is tapped, the next question follows at once, with no model call; what the person types in
// their own words goes to the model.

import { cleanText } from "../agents/util.js";
import type { SmsPiece, SmsSetupAnswers, SmsSetupStatus } from "./sms-setup.js";

export type SmsQuestion = { content: string; widget: string; replies?: string[]; placeholder: string };
/** The widget that asks each piece (flow_template/sms_setup). */
export const SMS_WIDGET: Record<SmsPiece, string> = { business: "sms_business", brand: "sms_brand", contact: "sms_contact", address: "sms_address", program: "sms_program", consent: "sms_consent", number: "sms_number", review: "sms_review" };

const RIGHT = "Yes, that's right", DIFFERENT = "It's different", LATER = "Decide later";
/** What a tapped reply answers. Anything not here (a website form needs its page) goes to the model. */
const TAPS: Record<string, SmsSetupAnswers> = {
  "company": { business_type: "company" }, "just me, no tax id": { business_type: "sole_proprietor" }, "nonprofit": { business_type: "nonprofit" },
  "conversations and job updates": { purposes: ["conversations", "updates"] }, "those and offers or reviews": { purposes: ["conversations", "updates", "marketing"] },
  "we ask in person or by phone": { opt_in_methods: ["in_person"] }, "they sign a contract or form": { opt_in_methods: ["paper_form"] }
};
const CONFIRMS: Partial<Record<string, string[]>> = { sms_brand: ["brand_name", "website"], sms_contact: ["first_name", "last_name", "email", "phone"], sms_address: ["street", "city", "state", "postal_code"] };
/** The answers a tapped reply gives, for the widget the question was asked with; `later` puts the plan off. */
export function smsTap(said: string, asked: string, status: SmsSetupStatus): { answers?: SmsSetupAnswers; later?: true } | null {
  const reply = said.toLowerCase();
  if (reply === LATER.toLowerCase()) return { later: true };
  if (reply === RIGHT.toLowerCase() && CONFIRMS[asked]) {
    const values = status.values as Record<string, unknown>;
    return { answers: Object.fromEntries(CONFIRMS[asked]!.map((name) => [name, values[name]]).filter(([, value]) => cleanText(value))) as SmsSetupAnswers };
  }
  return TAPS[reply] ? { answers: TAPS[reply]! } : null;
}

/** What is missing, as it is asked in a sentence. */
const asks = (items: string[]) => listed(items.map((item) => item.replace(/ that can receive mail$/, "").replace(/ for the identity code$/, " (the carriers text it a code)")));
const listed = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const phone = (value: string) => value.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
const site = (value: string) => value.replace(/^https?:\/\//, "");

/**
 * The next question for a draft, or null once the carriers have it. `after` is the piece just answered and `asked` the
 * widget of the message before: the plan is offered once, on the way to the review.
 */
export function smsQuestion(status: SmsSetupStatus, { after = "", asked = "" } = {}): SmsQuestion | null {
  if (status.state === "submitted" || status.state === "approved") return null;
  // Just sent, and the carriers turned it down at once: what went wrong comes first (openingFor).
  if (status.state === "attention" && (after === "review" || after === "code")) return null;
  const piece = status.pieces.find((entry) => entry.state !== "done"), v = status.values;
  if (!piece) return null;
  const known = piece.state === "confirm", widget = SMS_WIDGET[piece.id];
  switch (piece.id) {
    case "business":
      return { widget, placeholder: "Or ask me something...", content: v.legal_name
        ? `I have ${v.legal_name} as the legal name. Make sure it matches your IRS letter exactly, and ${v.tax_id_last4 ? "save it" : "add your tax ID in the form"}.`
        : "What's the legal business name and tax ID? Put both in the form, exactly as on your IRS letter." };
    case "brand":
      if (known) return { widget, content: `Your texts will start with ${v.brand_name}, and your website is ${site(v.website)}. Is that right?`, replies: [RIGHT, DIFFERENT], placeholder: "Or tell me what to change..." };
      if (v.website && v.brand_name) return { widget, content: `For your name and website I still need ${listed(piece.missing)}.`, placeholder: "Or type it here..." };
      return v.brand_name
        ? { widget, content: `Your texts will start with ${v.brand_name}. What's your website?`, replies: ["I don't have one"], placeholder: "Or type your website..." }
        : { widget, content: "What do customers call you, and what's your website?", placeholder: "Or type them here..." };
    case "contact": {
      const name = `${v.first_name} ${v.last_name}`.trim();
      if (known) return { widget, content: `Who should the carriers contact? I have ${name}, ${v.email}, ${phone(v.phone)}. Is that right?`, replies: [RIGHT, DIFFERENT], placeholder: "Or tell me who..." };
      return { widget, content: `Who should the carriers contact? ${name ? `I have ${name}, and I need` : "I need"} ${asks(piece.missing)}.`, placeholder: "Or type it here..." };
    }
    case "address":
      if (known) return { widget, content: `I have ${[v.street, v.address2, v.city].filter(Boolean).join(", ")}, ${v.state} ${v.postal_code}. Is that the address on your tax records?`, replies: [RIGHT, DIFFERENT], placeholder: "Or type the address..." };
      return { widget, content: v.street || v.city ? `For the business address I still need ${listed(piece.missing)}.` : "What's the business address? The one on your tax records is best.", placeholder: "Or type the address..." };
    case "program":
      if (!known && Array.isArray(v.purposes) && v.purposes.length && after === "program") return { widget, content: `Almost: the carriers also need ${listed(piece.missing)}.`, placeholder: "Or tell me what you text about..." };
      return { widget, content: "What will you text customers about? Most companies start with the first two.", replies: ["Conversations and job updates", "Those and offers or reviews"], placeholder: "Or tell me what you text about..." };
    case "consent":
      if (v.opt_in_methods.length && !known) return { widget, content: `To finish how customers agree, I need ${listed(piece.missing)}.`, placeholder: "Or type it here..." };
      return { widget, content: "How do customers agree to get your texts? It has to be what you really do.", replies: ["We ask in person or by phone", "They sign a contract or form", "On our website"], placeholder: "Or tell me how..." };
    case "number":
      return { widget, content: "Now pick your number: it's what customers see when you text or call. Type any area code to see others.", placeholder: "Or tell me a city or area code..." };
    default: {
      const plan = status.plan;
      if (plan?.plans.length && !plan.current && after !== "plan" && asked !== "sms_plan" && asked !== "sms_review") return { widget: "sms_plan", placeholder: "Or ask me about the plans...", replies: [LATER], content: plan.can_manage
        ? `Which texting plan fits? ${listed(plan.plans.map((entry) => `${entry.name} is ${entry.price.replace(/\.00$/, "")} a month`))}.`
        : "Texting needs a plan, which someone who manages billing picks in Billing. You can finish the registration now." };
      return { widget, content: "That's everything. Check it over, then tick the box and submit it.", placeholder: "Or tell me what to change..." };
    }
  }
}
