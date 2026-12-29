// Published actions for what customers owe and what the company owes (docs/architecture/payments.md): credits and
// write-offs, corrections, retainage, statements, reminders, sales tax, vendor bills and expenses. Each runs as the person, through the same
// functions as its route (receivables_api.ts, bills_api.ts), with the same permission and branch rules.

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { isAppFlagEnabled } from "../platform/app_flags.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { JsonSchema } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { JsonObject } from "../platform/storage.js";
import { env } from "../src/config/env.js";
import { branchScope, canManageBranches } from "../workforce/branch-scope.js";
import { billProject, createBill, createBillSchema, createVendor, createVendorSchema, findVendors, listBills, payBill, payBillSchema, readBill, takeBackBillPayment, updateBill, updateBillSchema, voidBill } from "./bills.js";
import { applyPayment, applyPaymentSchema, readScheduled, recordPayment, recordPaymentSchema, updateInvoice, updateInvoiceSchema, updatePayment, updatePaymentSchema, updateScheduled, updateScheduledSchema, voidRecordedPayment } from "./corrections.js";
import { reschedule, rescheduleSchema } from "./reschedule.js";
import { applyCredit, createCredit, listCredits, readCredit, voidCredit } from "./credits.js";
import { createExpense, createExpenseSchema, readExpense, updateExpense, updateExpenseSchema, voidExpense } from "./expense_records.js";
import { disputeResponseSchema, saveDisputeResponse } from "./disputes.js";
import { readInvoice, sendInvoice, setInvoiceProductionHold } from "./invoices.js";
import { applyCreditSchema, billsQuery, createCreditSchema, creditsQuery, emailStatementSchema, releaseRetainageSchema, requireBranch, requireInvoicing, requireProject, retainageSchema, salesTaxQuery, seesBranch, statementSchema, voidCreditSchema } from "./receivables_access.js";
import { readReminderSettings, reminderSettingsSchema, remindInvoices, remindInvoicesSchema, saveReminderSettings } from "./reminders.js";
import { projectRetainage, releaseRetainage, setProjectRetainage } from "./retainage.js";
import { salesTaxReport } from "./sales_tax.js";
import { customerStatement, emailStatement } from "./statements.js";
import { emailInvoiceSchema, invoiceProductionHoldSchema } from "./schemas.js";
import { readPayment } from "./storage.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
const id = z.string().trim().min(1).max(200);
const none = z.object({}).strict();
const bill = z.object({ bill_id: id }).strict();

let registered = false;
export function registerReceivablesPublication() {
  if (registered) return; registered = true;
  const publish = <T extends z.ZodTypeAny>(options: {
    id: string; description: string; input: T; permission: string; effect: "read" | "write" | "external"; bills?: boolean;
    run: (auth: PlatformAuthContext, input: z.infer<T>, key: string) => Promise<unknown>;
  }) => registerAction({
    id: `payments.${options.id}`, version: "1", implementation: backendImplementationDigest(), domain: "payments", description: options.description,
    inputSchema: json(options.input), outputSchema: { type: "object" }, effect: options.effect, executionKinds: ["api", "agent"], idempotency: options.effect === "read" ? "none" : "required",
    policy: { scopes: ["organization"], permissions: [options.permission], capabilities: options.bills ? ["platform.money"] : ["money.invoices"], systemKinds: [] },
    validateInput: (value) => { options.input.parse(value); },
    execute: async (ctx, _target, value, execution) => {
      const auth = ctx.auth;
      if (!auth || auth.orgId !== ctx.organizationId || !auth.userId) throw forbidden("action_user_required", "This runs as a signed-in person.");
      if (!options.bills) await requireInvoicing(auth.orgId);
      else if (!(await isAppFlagEnabled(auth.orgId, "platform", "money"))) throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
      return JSON.parse(JSON.stringify(await options.run(auth, options.input.parse(value) as z.infer<T>, execution.idempotencyKey || execution.receiptId || ""))) as JsonObject;
    }
  });
  const sees = (auth: PlatformAuthContext) => (branchId: unknown) => seesBranch(auth, branchId);
  const onCredit = async (auth: PlatformAuthContext, creditId: string) => requireBranch(auth, (await readCredit(auth.orgId, creditId)).branch_id, "manage");
  const onBill = async (auth: PlatformAuthContext, billId: string, mode: "view" | "manage") => {
    const found = await readBill(auth.orgId, billId);
    requireBranch(auth, found.branch_id, mode);
    return found;
  };

  const onPayment = async (auth: PlatformAuthContext, paymentId: string) => requireBranch(auth, (await readPayment(auth.orgId, paymentId)).branch_id, "manage");
  const onExpense = async (auth: PlatformAuthContext, expenseId: string, mode: "view" | "manage") => {
    const found = await readExpense(auth.orgId, expenseId);
    requireBranch(auth, found.branch_id, mode);
    return found;
  };

  publish({ id: "invoice.update", effect: "write", permission: "manage_project_billing", input: updateInvoiceSchema.extend({ invoice_id: id }),
    description: "Changes an invoice. A draft takes anything payments.invoice.create takes (line_items replaces all of its lines; what is left out stays). One already issued only takes due_date and notes: to change its amounts, void it and make a new one.",
    run: async (auth, { invoice_id, ...input }) => { requireBranch(auth, (await readInvoice(auth.orgId, invoice_id)).branch_id, "manage"); return { invoice: await updateInvoice(auth.orgId, invoice_id, input, auth) }; } });
  publish({ id: "invoice.send", effect: "external", permission: "manage_project_billing", input: emailInvoiceSchema.pick({ message: true, subject: true }).extend({ invoice_id: id, recipient: z.string().trim().email().optional() }).strict(),
    description: "Emails one invoice to the customer, or to recipient, with its PDF and the link to pay it. A draft is issued first: it is owed from then on. To invoice several projects at once use payments.invoices.batch.send; to ask again for one already sent, payments.invoices.remind.",
    run: async (auth, { invoice_id, ...input }) => {
      const invoice = await readInvoice(auth.orgId, invoice_id), recipient = input.recipient || String((invoice.customer as JsonObject | undefined)?.email || "").trim();
      requireBranch(auth, invoice.branch_id, "manage");
      if (!recipient) throw badRequest("invoice_email_required", "A customer email address is required.");
      return sendInvoice(auth.orgId, invoice_id, { ...input, recipient, include_portal_link: true }, auth, env.publicBaseUrl);
    } });
  publish({ id: "invoice.hold", effect: "write", permission: "manage_project_billing", input: z.object({ invoice_id: id, enabled: invoiceProductionHoldSchema.shape.enabled, note: invoiceProductionHoldSchema.shape.note }).strict(),
    description: "Holds a job's production until an invoice is paid (enabled true, with a note for the crew), or lets it go on (enabled false).",
    run: async (auth, { invoice_id, ...input }) => { requireBranch(auth, (await readInvoice(auth.orgId, invoice_id)).branch_id, "manage"); return { invoice: await setInvoiceProductionHold(auth.orgId, invoice_id, input, auth) }; } });
  publish({ id: "dispute.respond", effect: "write", permission: "manage_company_settings", bills: true, input: disputeResponseSchema.extend({ dispute_id: id }).strict(),
    description: "Writes the company's answer to a card dispute. action save keeps a draft, submit hands it to FirstMate to file with the bank, reopen takes it back to change it. decision accept gives the money up: submit only what the person has read and agreed to.",
    run: async (auth, { dispute_id, ...input }) => saveDisputeResponse(auth.orgId, dispute_id, input, auth) });
  publish({ id: "scheduled.update", effect: "write", permission: "manage_project_billing", input: updateScheduledSchema.extend({ obligation_id: id }),
    description: "Renames a scheduled payment or gives it a due date, while no invoice bills it. Its amount comes from the signed agreement and is changed with payments.schedule.set.",
    run: async (auth, { obligation_id, ...input }) => { requireBranch(auth, (await readScheduled(auth.orgId, obligation_id)).branch_id, "manage"); return { obligation: await updateScheduled(auth.orgId, obligation_id, input, auth) }; } });
  publish({ id: "schedule.set", effect: "write", permission: "manage_project_billing", input: rescheduleSchema.omit({ request_id: true }).extend({ project_id: id }).strict(),
    description: "Changes when a project's agreed amount is paid: payments lists every payment that is not invoiced or paid yet, each with its obligation_id (leave it out for a new one), label, amount_cents and due_date. One left out is removed. They must add up to what they added up to before: only a change order changes the agreement. Only after the person confirmed the new payments.",
    run: async (auth, { project_id, ...input }, key) => { await requireProject(auth, project_id, "manage"); return reschedule(auth.orgId, project_id, { ...input, request_id: key }, auth); } });
  publish({ id: "payment.record", effect: "write", permission: "manage_project_billing", input: recordPaymentSchema.omit({ request_id: true }),
    description: "Records money a customer already paid by cash, check, transfer or another way. invoice_ids or obligation_ids say what it pays; without them it pays what is due next, and what is left over stays unapplied. Never for a card or bank account charge: the person enters those in the payment form. Only after the person confirmed the project, amount and method.",
    run: async (auth, input, key) => { await requireProject(auth, input.project_id, "manage"); return recordPayment(auth.orgId, { ...input, request_id: key }, auth); } });
  publish({ id: "payment.update", effect: "write", permission: "manage_project_billing", input: updatePaymentSchema.extend({ payment_id: id }),
    description: "Corrects a payment that was recorded by hand: the day it was received, the check number, who paid or the note. Never its amount: void it and record it again. What it pays is changed with payments.payment.reallocate.",
    run: async (auth, { payment_id, ...input }) => { await onPayment(auth, payment_id); return updatePayment(auth.orgId, payment_id, input, auth); } });
  publish({ id: "payment.reallocate", effect: "write", permission: "manage_project_billing", input: applyPaymentSchema.extend({ payment_id: id }),
    description: "Changes what a received payment pays. allocations is the whole list, each an invoice_id or obligation_id with amount_cents; anything not listed is owed again.",
    run: async (auth, { payment_id, ...input }) => { await onPayment(auth, payment_id); return applyPayment(auth.orgId, payment_id, input, auth); } });
  publish({ id: "payment.void", effect: "write", permission: "refund_payments", input: voidCreditSchema.extend({ payment_id: id }),
    description: "Takes a payment that was recorded by mistake off the books: what it paid is owed again. One charged to a card or bank account is refunded with payments.payment.refund instead.",
    run: async (auth, { payment_id, ...input }) => { await onPayment(auth, payment_id); return voidRecordedPayment(auth.orgId, payment_id, input, auth); } });

  publish({ id: "credits.list", effect: "read", permission: "view_financials", input: creditsQuery.strict(),
    description: "Credits and write-offs given to customers, newest first, by project, invoice or status (open: not used up; applied; void). They lower what a customer owes and are never money received.",
    run: async (auth, input) => { const credits = (await listCredits(auth.orgId, input)).filter((credit) => seesBranch(auth, credit.branch_id)); return { credits, count: credits.length }; } });
  publish({ id: "credit.create", effect: "write", permission: "refund_payments", input: createCreditSchema.omit({ request_id: true }),
    description: "Gives a customer a credit, or writes off what will not be collected. With invoice_id it lowers what that invoice owes; a write-off always names an invoice and, without an amount, closes the rest of it. A credit with only project_id waits until payments.credit.apply uses it. No money moves: to return money already paid use payments.payment.refund. Only after the person confirmed the invoice, amount and reason.",
    run: async (auth, input, key) => {
      if (input.invoice_id) requireBranch(auth, (await readInvoice(auth.orgId, input.invoice_id)).branch_id, "manage");
      else if (input.project_id) await requireProject(auth, input.project_id, "manage");
      return createCredit(auth.orgId, { ...input, request_id: key }, auth);
    } });
  publish({ id: "credit.apply", effect: "write", permission: "refund_payments", input: applyCreditSchema.extend({ credit_id: id }),
    description: "Uses a project's open credit on one of that project's issued invoices, in full or for amount_cents.",
    run: async (auth, { credit_id, ...input }) => { await onCredit(auth, credit_id); return applyCredit(auth.orgId, credit_id, input, auth); } });
  publish({ id: "credit.void", effect: "write", permission: "refund_payments", input: voidCreditSchema.extend({ credit_id: id }),
    description: "Takes a credit or write-off back: its invoice owes that amount again.",
    run: async (auth, { credit_id, ...input }) => { await onCredit(auth, credit_id); return voidCredit(auth.orgId, credit_id, input, auth); } });

  publish({ id: "retainage.read", effect: "read", permission: "view_financials", input: z.object({ project_id: id }).strict(),
    description: "A project's retainage: the percent held back on its invoices, what is held now and what was released, by invoice.",
    run: async (auth, input) => { await requireProject(auth, input.project_id, "view"); return projectRetainage(auth.orgId, input.project_id); } });
  publish({ id: "retainage.set", effect: "write", permission: "manage_project_billing", input: retainageSchema.extend({ project_id: id }),
    description: "Sets the percent held back on a project's invoices made from now on; 0 is none. Invoices already made keep theirs.",
    run: async (auth, input) => { await requireProject(auth, input.project_id, "manage"); return setProjectRetainage(auth.orgId, input.project_id, input.retainage_percent, auth); } });
  publish({ id: "retainage.release", effect: "write", permission: "manage_project_billing", input: releaseRetainageSchema.extend({ project_id: id }),
    description: "Makes the invoice for a project's held retainage, all of it or that of the invoices named, and issues it. It does not email it.",
    run: async (auth, { project_id, ...input }) => { await requireProject(auth, project_id, "manage"); return releaseRetainage(auth.orgId, project_id, input, auth); } });

  publish({ id: "statement.read", effect: "read", permission: "view_financials", input: statementSchema,
    description: "A customer's statement for one project or one contact over a period: opening balance, invoices, payments, refunds, credits, closing balance, and how old what is owed is.",
    run: async (auth, input) => ({ statement: await customerStatement(auth.orgId, input, sees(auth)) }) });
  publish({ id: "statement.email", effect: "external", permission: "manage_project_billing", input: emailStatementSchema.omit({ request_id: true }),
    description: "Emails a customer their statement as a PDF, to their own address or to recipient. Only after the person confirmed who gets it and the balance on it.",
    run: async (auth, input, key) => emailStatement(auth.orgId, await customerStatement(auth.orgId, input, sees(auth)), { ...input, request_id: key }, auth) });

  publish({ id: "reminders.read", effect: "read", permission: "view_financials", input: none,
    description: "The automatic payment reminders: whether they are on, from which hour they go out, and each reminder's day (offset_days from the due date) and wording.",
    run: async (auth) => ({ reminders: await readReminderSettings(auth.orgId) }) });
  publish({ id: "reminders.save", effect: "write", permission: "manage_company_settings", input: reminderSettingsSchema,
    description: "Switches the automatic payment reminders on or off, or changes their hour, days and wording (steps replaces all of them; keep a step's id when only its words change). The placeholders are {company}, {customer}, {invoice}, {amount}, {due_date} and {days_past_due}.",
    run: async (auth, input) => ({ reminders: await saveReminderSettings(auth.orgId, input) }) });
  publish({ id: "invoices.remind", effect: "external", permission: "manage_project_billing", input: remindInvoicesSchema.omit({ request_id: true, skip_reminded_today: true }).extend({ remind_again: z.boolean().optional() }).strict(),
    description: "Emails a payment reminder now for the invoices named, with a result for each. Paid, void, disputed and held invoices, and customers without an email or who opted out, are skipped with the reason; so is one reminded today already, unless remind_again is true because the person said to ask them twice. Emails customers, so first say who would get one and what each owes, and ask; call this only after the person said yes to that list, also when they asked to remind everyone.",
    run: async (auth, { remind_again, ...input }, key) => remindInvoices(auth.orgId, { ...input, request_id: key, skip_reminded_today: remind_again !== true }, auth, (branchId) => canManageBranches(branchScope(auth), [String(branchId || "") || "default"]), env.publicBaseUrl) });

  publish({ id: "salesTax.report", effect: "read", permission: "view_financials", input: salesTaxQuery.strict(),
    description: "Sales tax by rate over a period (this month when left out): on the invoices issued, what credits took off, and the tax inside the payments received.",
    run: async (auth, input) => ({ report: await salesTaxReport(auth.orgId, input, sees(auth)) }) });

  publish({ id: "vendors.list", effect: "read", permission: "view_financials", bills: true, input: z.object({ q: z.string().trim().max(200).optional() }).strict(),
    description: "The companies bills and expenses come from, by name or email, the ones used last first: the suppliers Materials uses, and names typed on a cost before (id is empty: give {name}).",
    run: async (auth, input) => { const vendors = await findVendors(auth.orgId, input.q, (branchId) => seesBranch(auth, branchId)); return { vendors, count: vendors.length }; } });
  publish({ id: "vendor.create", effect: "write", permission: "manage_project_billing", bills: true, input: createVendorSchema,
    description: "Adds a vendor to the company's suppliers. One with that name already there is answered instead.", run: (auth, input) => createVendor(auth.orgId, input) });
  publish({ id: "bills.list", effect: "read", permission: "view_financials", bills: true, input: billsQuery.strict(),
    description: "Vendor bills by vendor, project, due date or state (open, partial, overdue, paid, void; several separated by commas), soonest due first, with what is still open. Void ones only when asked for.",
    run: async (auth, input) => { const bills = (await listBills(auth.orgId, input)).filter((row) => seesBranch(auth, row.branch_id)); return { bills, count: bills.length, open_cents: bills.reduce((sum, row) => sum + Number(row.open_cents || 0), 0) }; } });
  publish({ id: "bill.read", effect: "read", permission: "view_financials", bills: true, input: bill,
    description: "One vendor bill with its payments and files.", run: async (auth, input) => ({ bill: await onBill(auth, input.bill_id, "view") }) });
  publish({ id: "bill.create", effect: "write", permission: "manage_project_billing", bills: true, input: createBillSchema.omit({ request_id: true }),
    description: "Enters a bill from a vendor: vendor {id} from payments.vendors.list, or {name}. Dates are YYYY-MM-DD; project_id is optional. Check payments.bills.list for the same bill_number first.",
    run: async (auth, input, key) => { if (input.project_id) requireBranch(auth, (await billProject(auth.orgId, input.project_id)).branch_id, "manage"); return createBill(auth.orgId, { ...input, request_id: key }, auth); } });
  publish({ id: "bill.update", effect: "write", permission: "manage_project_billing", bills: true, input: updateBillSchema.extend({ bill_id: id }),
    description: "Changes a vendor bill. Its amount and vendor cannot change once a payment was recorded on it.",
    run: async (auth, { bill_id, ...input }) => { await onBill(auth, bill_id, "manage"); if (input.project_id) requireBranch(auth, (await billProject(auth.orgId, input.project_id)).branch_id, "manage"); return { bill: await updateBill(auth.orgId, bill_id, input, auth) }; } });
  publish({ id: "bill.pay", effect: "write", permission: "manage_project_billing", bills: true, input: payBillSchema.omit({ request_id: true }).extend({ bill_id: id }),
    description: "Records a payment the company made on a vendor bill, for amount_cents or all that is open. It records it only: FirstMate does not send the money.",
    run: async (auth, { bill_id, ...input }, key) => { await onBill(auth, bill_id, "manage"); return payBill(auth.orgId, bill_id, { ...input, request_id: key }, auth); } });
  publish({ id: "bill.payment.undo", effect: "write", permission: "manage_project_billing", bills: true, input: bill.extend({ payment_id: id, reason: z.string().trim().max(1000).optional() }),
    description: "Takes back a payment recorded on a vendor bill: the bill owes that amount again.",
    run: async (auth, input) => { await onBill(auth, input.bill_id, "manage"); return { bill: await takeBackBillPayment(auth.orgId, input.bill_id, input.payment_id, input.reason || "", auth) }; } });
  publish({ id: "bill.void", effect: "write", permission: "manage_project_billing", bills: true, input: bill,
    description: "Voids a vendor bill that has no payment on it.", run: async (auth, input) => { await onBill(auth, input.bill_id, "manage"); return { bill: await voidBill(auth.orgId, input.bill_id, auth) }; } });

  publish({ id: "expense.read", effect: "read", permission: "view_financials", bills: true, input: z.object({ expense_id: id }).strict(),
    description: "One expense: what was paid, to whom, when and how, with its files.", run: async (auth, input) => ({ expense: await onExpense(auth, input.expense_id, "view") }) });
  publish({ id: "expense.create", effect: "write", permission: "manage_project_billing", bills: true, input: createExpenseSchema.omit({ request_id: true }),
    description: "Records a cost that is already paid. Something still owed to a vendor is a bill (payments.bill.create). project_id is optional; expense_target_keys names the project's material order or work order it paid for, so the cost counts once.",
    run: async (auth, input, key) => { if (input.project_id) requireBranch(auth, (await billProject(auth.orgId, input.project_id)).branch_id, "manage"); return createExpense(auth.orgId, { ...input, request_id: key }, auth); } });
  publish({ id: "expense.update", effect: "write", permission: "manage_project_billing", bills: true, input: updateExpenseSchema.extend({ expense_id: id }),
    description: "Changes an expense; project_id moves it to another project, or to none when empty.",
    run: async (auth, { expense_id, ...input }) => { await onExpense(auth, expense_id, "manage"); if (input.project_id) requireBranch(auth, (await billProject(auth.orgId, input.project_id)).branch_id, "manage"); return { expense: await updateExpense(auth.orgId, expense_id, input, auth) }; } });
  publish({ id: "expense.void", effect: "write", permission: "manage_project_billing", bills: true, input: z.object({ expense_id: id }).strict(),
    description: "Voids an expense: it no longer counts as a cost.", run: async (auth, input) => { await onExpense(auth, input.expense_id, "manage"); return { expense: await voidExpense(auth.orgId, input.expense_id, auth) }; } });
}
