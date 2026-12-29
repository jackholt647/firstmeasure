import { badRequest } from "../platform/errors.js";
import { readBranchModule, type JsonObject } from "../platform/storage.js";
import { list, object, text } from "./project_money.js";

/** What a company asks for when a payment is recorded (Financials' settings, "Payment details needed"), by kind of payment. */
export async function recordedPaymentRequired(orgId: string, branchId: string): Promise<Record<string, string[]>> {
  for (const branch of new Set([branchId || "default", "default"])) {
    const module = await readBranchModule(orgId, branch, "money_settings").catch(() => null);
    if (module) return Object.fromEntries(Object.entries(object(object(object(object(module).data).record_payment).required)).map(([kind, fields]) => [kind, list(fields).map(text).filter(Boolean)]));
  }
  return {};
}

const WORDS: Record<string, string> = { received_at: "the date it was received", check_number: "the check number", payer: "who paid", description: "a note" };
const refuse = (missing: string[]) => { if (missing.length) throw badRequest("payment_details_needed", `Enter ${missing.map((field) => WORDS[field]).join(" and ")}.`, { fields: missing }); };
const needed = async (orgId: string, branchId: string, type: string) => (await recordedPaymentRequired(orgId, branchId))[type === "manual" ? "other" : type] || [];

/** Refuses a payment recorded without them. The file is added after the payment is made, so its form asks for it. */
export async function assertRecordedDetails(orgId: string, input: JsonObject, branchId: string) {
  const method = object(input.method);
  const given: Record<string, string> = { received_at: text(input.received_at), check_number: text(method.check_number || method.reference), payer: text(object(input.metadata).payer), description: text(input.notes) };
  refuse((await needed(orgId, branchId, text(method.type || input.method_type))).filter((field) => field in given && !given[field]));
}

/** Refuses to empty one of them on a payment that is on record. One it never had is not asked for now. */
export async function assertDetailsKept(orgId: string, input: { check_number?: string | undefined; payer?: string | undefined; notes?: string | undefined }, payment: JsonObject) {
  const method = object(payment.method), emptied = (given: string | undefined, had: unknown) => given !== undefined && !text(given) && !!text(had);
  const gone: Record<string, boolean> = { check_number: emptied(input.check_number, method.check_number || method.reference), payer: emptied(input.payer, object(payment.metadata).payer), description: emptied(input.notes, payment.notes) };
  if (Object.values(gone).some(Boolean)) refuse((await needed(orgId, text(payment.branch_id) || "default", text(method.type))).filter((field) => gone[field]));
}
