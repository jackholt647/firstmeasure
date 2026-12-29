import { listInternalUsers } from "../internal/storage.js";
import { listDocuments, readDocument, readOrganization, upsertDocument, type JsonObject } from "../platform/storage.js";
import { sendPlatformTransactionalEmail } from "../email/outbound.js";
import { env } from "../src/config/env.js";
import { disputeIsOpen, PAYMENT_DISPUTE_COLLECTION } from "./payouts.js";
import { MOCK_PROVIDER } from "./providers/mock.js";

/**
 * Who is told about a dispute's answer (docs/architecture/payments.md, "Disputes").
 *
 * Forward's dispute API is read-only, so an answer a company submits reaches the bank only when FirstMate's staff file
 * it in Forward's portal. They are emailed when one is submitted, and once more when its last days have come. The
 * company is told when it was filed and when it was sent back. The simulator's disputes have nobody to file with.
 */

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const DAY = 86_400_000;
/** This close to the bank's date an answer nobody filed is chased. */
const CHASE_DAYS = 3;

/** The people who can file: active administrators, or exactly who the server names. */
export async function disputeStaffEmails() {
  const named = text(process.env.PAYMENTS_STAFF_EMAILS).split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (named.length) return [...new Set(named)];
  const users = (await listInternalUsers()).map(object).filter((user) => {
    const permissions = object(user.permissions);
    return user.disabled !== true && text(user.status) === "active" && (["admin", "system_admin"].includes(text(user.role).toLowerCase())
      || user.is_admin === true || permissions.is_admin_legacy === true || permissions.platform_admin === true);
  });
  return [...new Set(users.map((user) => text(user.email).toLowerCase()).filter(Boolean))];
}

const amountOf = (dispute: JsonObject) => {
  const amount = Number(dispute.amount_cents || 0) / 100, currency = text(dispute.currency) || "USD";
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount); } catch { return `${amount.toFixed(2)} ${currency}`; }
};
const dateOf = (value: unknown) => {
  const at = Date.parse(text(value));
  return Number.isFinite(at) ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(at) : "";
};

/** Writes on the answer as it is now, only if it is still the one that was submitted then. */
async function stamp(orgId: string, disputeId: string, submittedAt: string, patch: JsonObject) {
  const doc = object(await readDocument(orgId, PAYMENT_DISPUTE_COLLECTION, disputeId)), data = object(doc.data), response = object(data.response);
  if (text(response.status) !== "submitted" || text(response.submitted_at) !== submittedAt) return;
  await upsertDocument(orgId, PAYMENT_DISPUTE_COLLECTION, { id: disputeId, data: { ...data, response: { ...response, ...patch } }, metadata: object(doc.metadata) }, { replace: true });
}

/** Emails FirstMate's staff that an answer waits to be filed. True when at least one was accepted for delivery. */
export async function tellStaffAboutDisputeAnswer(orgId: string, dispute: JsonObject, options: { chase?: boolean; now?: number } = {}) {
  const response = object(dispute.response), submittedAt = text(response.submitted_at), now = options.now ?? Date.now();
  if (text(dispute.provider) === MOCK_PROVIDER || text(response.status) !== "submitted") return false;
  const company = text(object(await readOrganization(orgId).catch(() => null)).name) || orgId, by = dateOf(dispute.respond_by), accept = text(response.decision) === "accept";
  const late = !!by && Date.parse(text(dispute.respond_by)) < now;
  const link = `${env.publicBaseUrl}/portal/?tab=company_settings&sub=money&settingsView=payments`;
  const subject = options.chase
    ? `${late ? "Overdue" : "Due soon"}: ${company}'s dispute answer is not filed yet${by ? ` (${by})` : ""}`
    : `File a dispute answer for ${company}${by ? ` by ${by}` : ""}`;
  const textBody = [
    `${company} ${accept ? "accepts" : "contests"} a ${amountOf(dispute)} card dispute. Forward takes no answers through its API, so it reaches the bank only when one of us files it.`,
    ...(by ? [`Answer due: ${by}`] : []),
    `Forward's dispute number: ${text(dispute.provider_dispute_id)}`,
    "",
    "1. Open Settings > Money, Dispute answers to file:",
    `   ${link}`,
    `2. ${accept ? "Accept the dispute" : "Enter the answer and its files"} in Forward's portal.`,
    "3. Choose Mark filed, or Send back with what is missing. The company is told either way."
  ].join("\n");
  const results = await Promise.all((await disputeStaffEmails()).map((to) => sendPlatformTransactionalEmail({ to, subject, textBody, tag: "dispute-answer-to-file", metadata: { organization_id: orgId, dispute_id: text(dispute.id) } })
    .catch((error) => ({ ok: false, error: String((error as Error)?.message || error) }))));
  const sent = results.some((result) => result.ok), at = new Date(now).toISOString();
  if (!sent) console.warn(`[payments] nobody at FirstMate was told about dispute answer ${text(dispute.id)}:`, text((results[0] as { error?: string; reason?: string } | undefined)?.error || (results[0] as { reason?: string } | undefined)?.reason) || "no administrators");
  if (sent) await stamp(orgId, text(dispute.id), submittedAt, options.chase ? { staff_chased_at: at } : { staff_told_at: at });
  return sent;
}

/** Answers whose email never went out, and ones still waiting in their last days (the comparison task runs this per company). */
export async function chaseDisputeAnswers(orgId: string, options: { now?: number } = {}) {
  const now = options.now ?? Date.now();
  let told = 0;
  for (const doc of await listDocuments(orgId, PAYMENT_DISPUTE_COLLECTION)) {
    const data = object(object(doc).data), dispute = { ...data, id: text(data.id || object(doc).id) } as JsonObject, response = object(dispute.response), due = Date.parse(text(dispute.respond_by));
    if (text(response.status) !== "submitted" || !disputeIsOpen(dispute)) continue;
    const chase = !!text(response.staff_told_at);
    if (chase && (text(response.staff_chased_at) || !Number.isFinite(due) || due - now > CHASE_DAYS * DAY)) continue;
    if (await tellStaffAboutDisputeAnswer(orgId, dispute, { chase, now })) told += 1;
  }
  return told;
}

/** Tells the person who submitted the answer what became of it. */
export async function tellCompanyAboutDisputeAnswer(orgId: string, dispute: JsonObject) {
  const response = object(dispute.response), person = text(response.submitted_by_user_id), filed = text(response.status) === "filed", at = text(filed ? response.filed_at : response.returned_at);
  if (!person || !["filed", "returned"].includes(text(response.status))) return;
  const { backgroundAuthContext } = await import("../platform/auth.js"), auth = await backgroundAuthContext(orgId, person).catch(() => null);
  if (!auth) return;
  const { createPlatformNotification } = await import("../platform/api.js"), by = dateOf(dispute.respond_by), note = text(response.staff_note);
  await createPlatformNotification(orgId, {
    id: `dispute_answer_${text(dispute.id)}_${at.replace(/\D/g, "")}`,
    title: filed ? `Your answer to the ${amountOf(dispute)} dispute was filed with the bank` : `Your answer to the ${amountOf(dispute)} dispute needs a change`,
    body: filed ? "The bank decides from here. You'll see the result on the dispute." : [note, by ? `Send it again before ${by}.` : ""].filter(Boolean).join(" "),
    kind: filed ? "dispute_answer_filed" : "dispute_answer_returned",
    source: "payments",
    target_user_ids: [person],
    branch_id: auth.branchId || "default",
    push: true,
    frontend_action: { kind: "open_money_record", record: `dispute:${text(dispute.id)}` }
  });
}
