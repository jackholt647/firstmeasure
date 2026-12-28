// A business's texts are its own words (GP-747; docs/architecture/sms-compliance.md, "No prewritten texts").
//
// FirstMate ships no text that goes out in a business's name: a default has no words, and nothing is texted until the
// business writes some. Two kinds of business keep the old words: one that saved them (they are in its settings), and
// one that never opened the settings but was already texting them, which is what hasTextedBefore finds.

import { getCommunicationsDatabase } from "./communications_storage.js";

/** The old default of each sender, for a business already texting it. Never offered to anyone else. */
const EARLIER = {
  feedback: { words: "Hi {{customer_first_name}}, thanks for choosing {{company_name}}! We'd love to hear how everything went: {{link}}", key: "feedback_sms:%", said: ["We'd love to hear how everything went:"] },
  appointment_confirmation: { words: "Hi {{customer_first_name}}, this is {{company_name}} confirming your {{appointment_summary}}. Reply YES to confirm or NO if you need to reschedule.", key: "appointment_confirmation_sms:%", said: ["Reply YES to confirm or NO if you need to reschedule."] },
  on_my_way: { words: "Hi {{customer.name}}, {{technician.name}} is on the way to your appointment at {{project.address}}.", key: "visit:%:sms", said: [" is on the way "] },
  // Its words name the document, so documents/service.ts has them; what the person writes when sending always goes.
  document: { words: "", key: "document_sms:%", said: [" is ready to review. "] },
  // Its words are in the scheduling settings (CustomerSchedulingPolicy.messages).
  reschedule: { words: "", key: "", said: ["Let's find another time that works.", "Your appointment change has been confirmed for ", "We couldn't approve the requested appointment change."] }
} as const;
export type TextSender = keyof typeof EARLIER;

/** Whether this business has texted the old default of this sender. */
export async function hasTextedBefore(organizationId: string, sender: TextSender) {
  const { key, said } = EARLIER[sender];
  return Boolean(await getCommunicationsDatabase().prepare(`SELECT 1 AS found FROM communication_messages WHERE organization_id = ? AND channel = 'sms' AND direction = 'outbound'
    ${key ? "AND idempotency_key LIKE ?" : ""} AND (${said.map(() => "text_body LIKE ?").join(" OR ")}) LIMIT 1`).get(organizationId, ...(key ? [key] : []), ...said.map((words) => `%${words}%`)));
}

/** The words to text: what the business saved (saved empty means no text), else the old default if it was texting that, else none. */
export async function wordsFor(organizationId: string, sender: TextSender, saved: unknown) {
  if (typeof saved === "string") return saved.trim();
  return EARLIER[sender].words && await hasTextedBefore(organizationId, sender) ? EARLIER[sender].words : "";
}
