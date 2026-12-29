import { badRequest } from "../platform/errors.js";
import { readBranchModule, type JsonObject } from "../platform/storage.js";
import { list, object, text } from "./project_money.js";

/** What a company asks for when a payment is recorded (Financials' settings, "Payment details needed"), by kind of payment. */
export async function recordedPaymentNeeds(orgId: string, branchId: string, kind: string): Promise<string[]> {
  for (const branch of new Set([branchId || "default", "default"])) {
    const module = await readBranchModule(orgId, branch, "money_settings").catch(() => null);
    if (module) return list(object(object(object(object(module).data).record_payment).required)[kind]).map(text).filter(Boolean);
  }
  return [];
}

const WORDS: Record<string, string> = { received_at: "the date it was received", check_number: "the check number", payer: "who paid", description: "a note" };
/** Refuses a payment recorded without them. The file is added after the payment is made, so its form asks for it. */
export async function assertRecordedDetails(orgId: string, input: JsonObject, branchId: string) {
  const method = object(input.method), type = text(method.type || input.method_type), kind = type === "manual" ? "other" : type;
  const given: Record<string, string> = { received_at: text(input.received_at), check_number: text(method.check_number || method.reference), payer: text(object(input.metadata).payer), description: text(input.notes) };
  const missing = (await recordedPaymentNeeds(orgId, branchId, kind)).filter((field) => field in given && !given[field]);
  if (missing.length) throw badRequest("payment_details_needed", `Enter ${missing.map((field) => WORDS[field]).join(" and ")}.`, { fields: missing });
}
