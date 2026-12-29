/**
 * The company's money settings as Financials shows them (GP-763). They stay in the branch modules their readers already
 * use, `payment_settings` and `money_settings`; this names them in one shape, checks a change and saves only that. Cash is
 * the whole company's (settings.ts), payment reminders are payments/reminders.ts'.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { moneyExpenseCategories } from "../payments/expenses.js";
import { assertNumbersFree, nextNumber, numberPrefix } from "../payments/invoice_numbers.js";
import { nextRetainageDefaults } from "../payments/retainage.js";
import { getInvoicePaymentSettings } from "../payments/invoices.js";
import { normalizeReceiptSettings } from "../payments/receipts.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { organizationToday } from "../platform/timezone.js";
import { cashSettingsSchema, readCashSettings, saveCashSettings } from "./settings.js";

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();
const percent = z.number().min(0).max(99.99);
const word = z.string().trim().regex(/^[A-Za-z0-9_-]{1,60}$/);

export const companySettingsSchema = z.object({
  invoices: z.object({
    sales_tax_enabled: z.boolean(), default_sales_tax_percent: percent, default_due_days: z.number().int().min(0).max(365),
    refund_policy: z.string().trim().max(2000), note: z.string().trim().max(2000), number_prefix: z.string().trim().max(12), next_number: z.number().int().min(1).max(999_999_999).nullable()
  }).strict().partial().optional(),
  retainage: z.object({ percent: z.number().min(0).max(99) }).strict().optional(),
  categories: z.array(z.object({ id: word, label: z.string().trim().min(1).max(60), hidden: z.boolean().optional() }).strict()).max(100).optional(),
  receipts: z.object({ require_date: z.boolean(), require_time: z.boolean(), auto_categorize: z.boolean() }).strict().partial().optional(),
  record_payment: z.object({ required: z.record(word, z.array(word).max(20)) }).strict().optional(),
  cash: cashSettingsSchema.optional()
}).strict();
export type CompanySettingsChange = z.infer<typeof companySettingsSchema>;

/** A branch's own module, or the default branch's while it has none. */
async function module(orgId: string, branchId: string, id: string) {
  const own = await readBranchModule(orgId, branchId, id).catch(() => null);
  const saved = own || (branchId === "default" ? null : await readBranchModule(orgId, "default", id).catch(() => null));
  return { own: !!own, data: object(saved?.data) };
}

export async function readCompanySettings(orgId: string, branchId = "default") {
  const [payment, money, invoice, cash] = await Promise.all([module(orgId, branchId, "payment_settings"), module(orgId, branchId, "money_settings"), getInvoicePaymentSettings(orgId, branchId), readCashSettings(orgId)]);
  return {
    invoices: {
      sales_tax_enabled: invoice.sales_tax_enabled, default_sales_tax_percent: invoice.default_sales_tax_percent, default_due_days: invoice.default_due_days, refund_policy: invoice.refund_policy,
      note: invoice.note, number_prefix: numberPrefix(payment.data), next_number: nextNumber(payment.data)
    },
    retainage: { percent: invoice.retainage_percent },
    categories: moneyExpenseCategories(money.data),
    receipts: normalizeReceiptSettings(money.data.receipts),
    record_payment: { required: object(object(money.data.record_payment).required) },
    cash
  };
}

/** Writes what changed over what is saved. A branch's first change starts from what it was using: the default branch's. */
async function save(orgId: string, branchId: string, id: string, change: (saved: JsonObject) => JsonObject) {
  const { own, data } = await module(orgId, branchId, id);
  await saveBranchModule(orgId, branchId, id, { data: { ...(own ? {} : data), ...change(data) } });
}

export async function saveCompanySettings(orgId: string, branchId: string, change: CompanySettingsChange) {
  const { invoices, retainage, categories, receipts, record_payment: record, cash } = change;
  if (invoices && (invoices.next_number || invoices.number_prefix !== undefined)) {
    const { data } = await module(orgId, branchId, "payment_settings"), next = invoices.next_number === undefined ? nextNumber(data) : invoices.next_number;
    if (next) await assertNumbersFree(orgId, invoices.number_prefix ?? numberPrefix(data), next);
  }
  if (categories && new Set(categories.map((category) => category.id)).size !== categories.length) throw badRequest("expense_categories_invalid", "Each category needs its own name.");
  if (cash) await saveCashSettings(orgId, cash, await organizationToday(orgId));
  if (invoices || retainage) await save(orgId, branchId, "payment_settings", (saved) => {
    const { note, number_prefix, next_number, ...same } = invoices ?? {};
    return {
      ...same, ...(note === undefined ? {} : { invoice_note: note }), ...(number_prefix === undefined ? {} : { invoice_number_prefix: number_prefix }),
      ...(next_number === undefined ? {} : { invoice_next_number: next_number }), ...(retainage ? nextRetainageDefaults(saved, retainage.percent) : {})
    };
  });
  if (categories || receipts || record) await save(orgId, branchId, "money_settings", (saved) => ({
    ...(categories ? { expense_categories: categories.map(({ id, label, hidden }) => ({ id, label, ...(hidden ? { hidden: true } : {}) })) } : {}),
    ...(receipts ? { receipts: normalizeReceiptSettings({ ...object(saved.receipts), ...receipts }) } : {}),
    ...(record ? { record_payment: { ...object(saved.record_payment), required: { ...object(object(saved.record_payment).required), ...record.required } } } : {})
  }));
  return readCompanySettings(orgId, branchId);
}

export function registerCompanySettings(app: FastifyInstance) {
  const path = "/organizations/:orgId/company-settings";
  const who = async (request: FastifyRequest, csrf: boolean) => {
    const orgId = text(object(request.params).orgId), ctx = await requirePlatformAuth(request, { orgId, csrf, permission: "manage_company_settings" });
    return { orgId, branchId: text(object(request.query).branch_id) || text(ctx.branchId) || "default" };
  };
  app.get(path, async (request) => { const { orgId, branchId } = await who(request, false); return { ok: true, settings: await readCompanySettings(orgId, branchId) }; });
  app.patch(path, async (request) => { const { orgId, branchId } = await who(request, true); return { ok: true, settings: await saveCompanySettings(orgId, branchId, companySettingsSchema.parse(request.body ?? {})) }; });
}
