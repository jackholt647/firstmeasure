import { z } from "zod";

import { emailMarketingOptOut } from "../comms/list-messaging.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, PlatformError } from "../platform/errors.js";
import { listDocuments, readOrganization, type JsonObject } from "../platform/storage.js";
import { zonedParts } from "../platform/timezone.js";
import { automationRulesAuthor, LIBRARY_DEFAULT_MARKER, readAutomationRules, saveAutomationRules } from "../work/rules.js";
import { emailInvoice, invoiceEmailWords, listOrganizationInvoices, readInvoice } from "./invoices.js";
import { disputeIsOpen, PAYMENT_DISPUTE_COLLECTION } from "./payouts.js";
import { cents, day, list, object, text, view } from "./project_money.js";
import { organizationCalendar } from "./receivable_lines.js";
import { PAYMENT_ALLOCATION_COLLECTION } from "./storage.js";

/**
 * Payment reminders (docs/architecture/payments.md, "Reminders"): emails about an invoice around its due date. The
 * automatic ones are the organization rule `platform_payment_reminders`, a config library default that is off until an
 * organization switches it on; its steps and wording are the rule's input. A step is sent once per invoice and due date.
 */
export const REMINDER_RULE = "platform_payment_reminders";
const REMINDER_AUTOMATION = "payments.sendInvoiceReminders.v1";
/** A step missed on its day still goes out this many days later; switching reminders on never sends older ones. */
const LATE_DAYS = 2;
const MAX_ATTEMPTS = 3;
export const REMIND_MAX_INVOICES = 50;

const step = z.object({
  id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,60}$/), offset_days: z.number().int().min(-60).max(365),
  subject: z.string().trim().min(1).max(300), message: z.string().trim().min(1).max(4000)
}).strict();
const reminderInput = z.object({ send_hour: z.number().int().min(0).max(23).default(9), steps: z.array(step).max(12) })
  .refine((value) => new Set(value.steps.map((item) => item.id)).size === value.steps.length, "Each reminder needs its own id.");
export const reminderSettingsSchema = z.object({ enabled: z.boolean().optional(), send_hour: z.number().int().min(0).max(23).optional(), steps: z.array(step).max(12).optional() }).strict();
export const remindInvoicesSchema = z.object({
  invoice_ids: z.array(z.string().trim().min(1).max(200)).min(1).max(REMIND_MAX_INVOICES), subject: z.string().trim().max(300).optional(),
  message: z.string().trim().max(4000).optional(), request_id: z.string().trim().min(1).max(200).optional(),
  skip_reminded_today: z.boolean().optional()
}).strict();
type Step = z.infer<typeof step>;

const reasons = {
  paid: "This invoice is paid.", void: "This invoice is void.", not_issued: "This invoice has not been issued.", disputed: "A payment on this invoice is disputed.",
  on_hold: "This invoice is on hold.", no_email: "This customer has no email address.", opted_out: "This customer asked not to get email.",
  already_sent: "This reminder was already sent.", reminded_today: "This customer was already reminded today.", not_found: "This invoice was not found.", failed: "The email could not be sent."
} as const;
export type ReminderReason = keyof typeof reasons;
export type ReminderResult = { invoice_id: string; invoice_number: string; sent: boolean; recipient: string; reason: ReminderReason | ""; message: string };

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value / 100);
const longDate = (value: string) => value ? new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }) : "";

/** The invoices a disputed payment paid: nobody is asked for money while the bank decides. */
async function disputedInvoices(orgId: string) {
  const open = (await listDocuments(orgId, PAYMENT_DISPUTE_COLLECTION)).map(view).filter(disputeIsOpen);
  const payments = new Set(open.map((dispute) => text(dispute.transaction_id)).filter(Boolean));
  const obligations = new Set(!payments.size ? [] : (await listDocuments(orgId, PAYMENT_ALLOCATION_COLLECTION)).map(view).filter((row) => payments.has(text(row.payment_id))).map((row) => text(row.obligation_id)));
  return (invoice: JsonObject) => list(invoice.obligation_ids).some((id) => obligations.has(text(id)));
}

const recipientOf = (invoice: JsonObject) => text(object(invoice.customer).email || invoice.emailed_to).toLowerCase();

async function blocked(orgId: string, invoice: JsonObject, disputed: (invoice: JsonObject) => boolean): Promise<ReminderReason | ""> {
  if (text(invoice.status) === "void") return "void";
  if (!text(invoice.portal_published_at)) return "not_issued";
  if (text(invoice.status) === "paid" || cents(invoice.balance_due_cents) <= 0) return "paid";
  if (object(invoice.production_hold).enabled === true) return "on_hold";
  if (disputed(invoice)) return "disputed";
  const recipient = recipientOf(invoice);
  if (!recipient) return "no_email";
  return await emailMarketingOptOut(orgId, recipient) ? "opted_out" : "";
}

function fill(template: string, invoice: JsonObject, company: string, today: string) {
  const due = day(invoice.due_date);
  const values: Record<string, string> = {
    company, customer: text(object(invoice.customer).name) || "Customer", invoice: text(invoice.invoice_number), amount: money(cents(invoice.balance_due_cents)),
    due_date: longDate(due), days_past_due: String(Math.max(0, due ? daysBetween(due, today) : 0))
  };
  return template.replace(/\{([a-z_]+)\}/g, (whole, key: string) => values[key] ?? whole);
}

const outcome = (invoice: JsonObject, reason: ReminderReason | "", extra: Partial<ReminderResult> = {}): ReminderResult => ({
  invoice_id: text(invoice.id), invoice_number: text(invoice.invoice_number), sent: !reason, recipient: "", reason, message: reason ? reasons[reason] : "", ...extra
});

/** Emails one reminder through the invoice's own email: its PDF, and the customer's portal when there is one. */
async function send(orgId: string, invoice: JsonObject, wording: { subject: string; message: string }, delivery: { idempotencyKey?: string; reminder: JsonObject; automation?: string }, ctx: PlatformAuthContext, baseUrl: string) {
  const { ensureCustomerPortalRecord } = await import("../platform/api.js");
  const portal = await ensureCustomerPortalRecord(orgId, text(invoice.project_id), { actor_user_id: ctx.userId }, baseUrl).catch(() => null);
  const portalUrl = text(object(object(portal).portal).live_url), recipient = recipientOf(invoice);
  try {
    await emailInvoice(orgId, text(invoice.id), { recipient, subject: wording.subject, message: wording.message, include_portal_link: !!portalUrl }, portalUrl, ctx, delivery);
    return outcome(invoice, "", { recipient });
  } catch (error) {
    return outcome(invoice, "failed", { recipient, ...(error instanceof PlatformError ? { message: error.message } : {}) });
  }
}

/** The organization's automatic reminders: whether they are on, from which hour, and each step's timing and words. */
export async function readReminderSettings(orgId: string) {
  const { rules } = await readAutomationRules(orgId), rule = rules.find((entry) => text(entry.id) === REMINDER_RULE);
  const input = reminderInput.safeParse(object(rule?.input));
  return { enabled: !!rule && rule.enabled !== false, send_hour: input.success ? input.data.send_hour : 9, steps: input.success ? input.data.steps : [], customized: !!rule && !rule[LIBRARY_DEFAULT_MARKER] };
}

export async function saveReminderSettings(orgId: string, input: z.infer<typeof reminderSettingsSchema>) {
  const current = await readAutomationRules(orgId), rule = current.rules.find((entry) => text(entry.id) === REMINDER_RULE), before = await readReminderSettings(orgId);
  if (!rule) throw badRequest("payment_reminders_unavailable", "Payment reminders are not available.");
  const parsed = reminderInput.safeParse({ send_hour: input.send_hour ?? before.send_hour, steps: input.steps ?? before.steps });
  if (!parsed.success) throw badRequest("payment_reminders_invalid", parsed.error.issues[0]?.message || "These reminders are not valid.");
  const enabled = input.enabled ?? before.enabled;
  if (enabled && !parsed.data.steps.length) throw badRequest("payment_reminders_empty", "Add at least one reminder.");
  // Code in the organization's rules keeps running as whoever saved them last before this.
  const author = await automationRulesAuthor(orgId);
  await saveAutomationRules(orgId, "default", {
    expected_revision: current.revision, rules: current.rules.map((entry) => entry === rule ? { ...rule, enabled, input: { ...object(rule.input), ...parsed.data } } : entry)
  }, author ? { authorUserId: author } : {});
  return readReminderSettings(orgId);
}

/** The step an invoice is at: the latest one whose day has come since it was issued, and only while it is fresh. */
function dueStep(steps: Step[], dueDate: string, issued: string, today: string) {
  const late = daysBetween(dueDate, today), before = daysBetween(dueDate, issued);
  const latest = steps.filter((item) => item.offset_days <= late && item.offset_days > before).sort((a, b) => b.offset_days - a.offset_days)[0];
  return latest && late - latest.offset_days <= LATE_DAYS ? latest : null;
}

/** The automation: sends every reminder due today. Runs hourly; before `send_hour` where the organization is it does nothing. */
export async function runInvoiceReminders(orgId: string, value: unknown, now = new Date()) {
  const input = reminderInput.parse(value);
  if (!(await isAppFlagEnabled(orgId, "platform", "money")) || !(await isAppFlagEnabled(orgId, "money", "invoices"))) return { skipped: true, reason: "app_flag_disabled" };
  const { timezone, dayOf } = await organizationCalendar(orgId), local = zonedParts(now, timezone);
  if (local.hour < input.send_hour) return { sent: 0, results: [] };
  const today = dayOf(now.toISOString()), { env } = await import("../src/config/env.js");
  const company = text(object(await readOrganization(orgId).catch(() => ({}))).name) || "Company", disputed = await disputedInvoices(orgId);
  const results: ReminderResult[] = [];
  for (const candidate of (await listOrganizationInvoices(orgId)).invoices) {
    const due = day(candidate.due_date), issued = dayOf(candidate.portal_published_at), current = due && issued ? dueStep(input.steps, due, issued, today) : null;
    if (!current || text(candidate.status) === "void" || cents(candidate.balance_due_cents) <= 0) continue;
    // Read again: it may have been paid while the ones before it were sent.
    const invoice = await readInvoice(orgId, text(candidate.id));
    const deliveries = list(invoice.email_deliveries).map(object);
    // Emailed today already, by a person or an earlier step: once a day is enough.
    if (deliveries.some((row) => row.sent === true && dayOf(row.attempted_at) === today)) continue;
    const attempts = deliveries.filter((row) => text(object(row.reminder).step_id) === current.id && text(object(row.reminder).due_date) === due);
    if (attempts.some((row) => row.sent === true) || attempts.length >= MAX_ATTEMPTS) continue;
    const reason = await blocked(orgId, invoice, disputed);
    if (reason) { results.push(outcome(invoice, reason)); continue; }
    results.push(await send(orgId, invoice, { subject: fill(current.subject, invoice, company, today), message: fill(current.message, invoice, company, today) }, {
      idempotencyKey: `invoice_reminder:${text(invoice.id)}:${current.id}:${due}:${attempts.length + 1}`, reminder: { step_id: current.id, due_date: due }, automation: REMINDER_AUTOMATION
    }, { orgId, userId: "", branchId: text(invoice.branch_id) || "default" } as PlatformAuthContext, env.publicBaseUrl));
  }
  return { sent: results.filter((row) => row.sent).length, results };
}

/** The words of the reminder nearest to where an invoice is. */
function usualWords(steps: Step[], invoice: JsonObject, today: string) {
  const late = daysBetween(day(invoice.due_date) || today, today), nearest = [...steps].sort((a, b) => Math.abs(a.offset_days - late) - Math.abs(b.offset_days - late))[0];
  return { subject: nearest?.subject || "Invoice {invoice} from {company}", message: nearest?.message || "Invoice {invoice} for {amount} is due." };
}

/** What the customer would be told, to read and change before it goes: the invoice's own email, or a reminder about it. */
export async function invoiceWording(orgId: string, invoice: JsonObject, kind: "send" | "remind") {
  const [{ steps }, { today }, organization] = await Promise.all([readReminderSettings(orgId), organizationCalendar(orgId), readOrganization(orgId).catch(() => ({}))]), company = text(object(organization).name) || "Company";
  if (kind === "send") return invoiceEmailWords(invoice, company);
  const words = usualWords(steps, invoice, today);
  return { subject: fill(words.subject, invoice, company, today), message: fill(words.message, invoice, company, today) };
}

/** Reminds about the chosen invoices now, with the wording of the step nearest to where each one is. One result per invoice. */
export async function remindInvoices(orgId: string, input: z.infer<typeof remindInvoicesSchema>, ctx: PlatformAuthContext, manages: (branchId: unknown) => boolean, baseUrl: string) {
  const [{ steps }, { today, dayOf }, organization, disputed] = await Promise.all([readReminderSettings(orgId), organizationCalendar(orgId), readOrganization(orgId).catch(() => ({})), disputedInvoices(orgId)]);
  const company = text(object(organization).name) || "Company", results: ReminderResult[] = [];
  const remind = async (invoiceId: string): Promise<ReminderResult> => {
    const invoice = await readInvoice(orgId, invoiceId).catch(() => null);
    if (!invoice || !manages(invoice.branch_id)) return outcome({ id: invoiceId }, "not_found");
    const requestId = text(input.request_id);
    if (requestId && list(invoice.email_deliveries).map(object).some((row) => row.sent === true && text(object(row.reminder).request_id) === requestId)) return outcome(invoice, "already_sent", { recipient: recipientOf(invoice) });
    const reason = await blocked(orgId, invoice, disputed);
    if (reason) return outcome(invoice, reason);
    if (input.skip_reminded_today && list(invoice.email_deliveries).map(object).some((row) => row.sent === true && !!row.reminder && dayOf(row.attempted_at) === today)) return outcome(invoice, "reminded_today", { recipient: recipientOf(invoice) });
    const usual = usualWords(steps, invoice, today), subject = text(input.subject) || usual.subject, message = text(input.message) || usual.message;
    return send(orgId, invoice, { subject: fill(subject, invoice, company, today), message: fill(message, invoice, company, today) }, { reminder: { step_id: "now", request_id: requestId } }, ctx, baseUrl);
  };
  // Three at a time: each has a PDF made for it. Answered in the order they were asked for.
  const ids = [...new Set(input.invoice_ids)];
  let next = 0;
  await Promise.all([1, 2, 3].map(async () => { while (next < ids.length) { const at = next++; results[at] = await remind(ids[at]!); } }));
  return { sent: results.filter((row) => row.sent).length, results };
}
