import type { FastifyInstance, FastifyRequest } from "fastify";

import { requirePlatformAuth } from "../platform/auth.js";
import { branchScope, canManageBranches } from "../workforce/branch-scope.js";
import { applyCredit, createCredit, listCredits, readCredit, voidCredit } from "./credits.js";
import { readScheduled, updateInvoice, updateInvoiceSchema, updatePayment, updatePaymentSchema, updateScheduled, updateScheduledSchema, voidRecordedPayment } from "./corrections.js";
import { reschedule, rescheduleSchema } from "./reschedule.js";
import { readInvoice } from "./invoices.js";
import { text } from "./project_money.js";
import {
  applyCreditSchema, createCreditSchema, creditsQuery, emailStatementSchema, releaseRetainageSchema, requireBranch, requireInvoicing, requireProject, retainageSchema, routeParam,
  salesTaxQuery, seesBranch, statementSchema, voidCreditSchema
} from "./receivables_access.js";
import { invoiceWording, readReminderSettings, reminderSettingsSchema, remindInvoices, remindInvoicesSchema, saveReminderSettings } from "./reminders.js";
import { salesTaxReport } from "./sales_tax.js";
import { readPayment } from "./storage.js";
import type { JsonObject } from "../platform/storage.js";
import { customerStatement, emailStatement, renderStatementPdf } from "./statements.js";
import { projectRetainage, releaseRetainage, setProjectRetainage } from "./retainage.js";

/**
 * Routes for what customers owe besides invoices and payments (docs/architecture/payments.md, "Routes"): credits and
 * write-offs, corrections, retainage, statements, reminders and sales tax. They share the payments plugin's errors.
 */
export function registerReceivablesApi(app: FastifyInstance, publicBaseUrl: (request: FastifyRequest) => string) {
  const org = "/organizations/:orgId";
  async function person(request: FastifyRequest, permission: string, write = false) {
    const orgId = routeParam(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission, ...(write ? { csrf: true } : {}) });
    await requireInvoicing(orgId);
    return ctx;
  }

  app.get(`${org}/credits`, async (request) => {
    const ctx = await person(request, "view_financials");
    const credits = (await listCredits(ctx.orgId, creditsQuery.parse(request.query ?? {}))).filter((credit) => seesBranch(ctx, credit.branch_id));
    return { ok: true, credits, count: credits.length };
  });
  app.post(`${org}/credits`, async (request, reply) => {
    const ctx = await person(request, "refund_payments", true), body = createCreditSchema.parse(request.body ?? {});
    if (body.invoice_id) requireBranch(ctx, (await readInvoice(ctx.orgId, body.invoice_id)).branch_id, "manage");
    else if (body.project_id) await requireProject(ctx, body.project_id, "manage");
    const result = await createCredit(ctx.orgId, body, ctx);
    reply.code(result.created ? 201 : 200);
    return { ok: true, ...result };
  });
  app.post(`${org}/credits/:creditId/apply`, async (request) => {
    const ctx = await person(request, "refund_payments", true), creditId = routeParam(request, "creditId");
    requireBranch(ctx, (await readCredit(ctx.orgId, creditId)).branch_id, "manage");
    return { ok: true, ...(await applyCredit(ctx.orgId, creditId, applyCreditSchema.parse(request.body ?? {}), ctx)) };
  });
  app.post(`${org}/credits/:creditId/void`, async (request) => {
    const ctx = await person(request, "refund_payments", true), creditId = routeParam(request, "creditId");
    requireBranch(ctx, (await readCredit(ctx.orgId, creditId)).branch_id, "manage");
    return { ok: true, ...(await voidCredit(ctx.orgId, creditId, voidCreditSchema.parse(request.body ?? {}), ctx)) };
  });

  app.patch(`${org}/invoices/:invoiceId`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), invoiceId = routeParam(request, "invoiceId");
    requireBranch(ctx, (await readInvoice(ctx.orgId, invoiceId)).branch_id, "manage");
    return { ok: true, invoice: await updateInvoice(ctx.orgId, invoiceId, updateInvoiceSchema.parse(request.body ?? {}), ctx) };
  });
  app.patch(`${org}/obligations/:obligationId`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), obligationId = routeParam(request, "obligationId");
    requireBranch(ctx, (await readScheduled(ctx.orgId, obligationId)).branch_id, "manage");
    return { ok: true, obligation: await updateScheduled(ctx.orgId, obligationId, updateScheduledSchema.parse(request.body ?? {}), ctx) };
  });
  app.put(`${org}/projects/:projectId/schedule`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), projectId = routeParam(request, "projectId");
    await requireProject(ctx, projectId, "manage");
    return { ok: true, ...(await reschedule(ctx.orgId, projectId, rescheduleSchema.parse(request.body ?? {}), ctx)) };
  });
  app.patch(`${org}/payments/:paymentId`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), paymentId = routeParam(request, "paymentId");
    requireBranch(ctx, (await readPayment(ctx.orgId, paymentId)).branch_id, "manage");
    return { ok: true, ...(await updatePayment(ctx.orgId, paymentId, updatePaymentSchema.parse(request.body ?? {}), ctx)) };
  });
  app.post(`${org}/payments/:paymentId/void`, async (request) => {
    const ctx = await person(request, "refund_payments", true), paymentId = routeParam(request, "paymentId");
    requireBranch(ctx, (await readPayment(ctx.orgId, paymentId)).branch_id, "manage");
    return { ok: true, ...(await voidRecordedPayment(ctx.orgId, paymentId, voidCreditSchema.parse(request.body ?? {}), ctx)) };
  });

  app.get(`${org}/projects/:projectId/retainage`, async (request) => {
    const ctx = await person(request, "view_financials"), projectId = routeParam(request, "projectId");
    await requireProject(ctx, projectId, "view");
    return { ok: true, ...(await projectRetainage(ctx.orgId, projectId)) };
  });
  app.put(`${org}/projects/:projectId/retainage`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), projectId = routeParam(request, "projectId");
    await requireProject(ctx, projectId, "manage");
    return { ok: true, ...(await setProjectRetainage(ctx.orgId, projectId, retainageSchema.parse(request.body ?? {}).retainage_percent, ctx)) };
  });
  app.post(`${org}/projects/:projectId/retainage/release`, async (request, reply) => {
    const ctx = await person(request, "manage_project_billing", true), projectId = routeParam(request, "projectId");
    await requireProject(ctx, projectId, "manage");
    const result = await releaseRetainage(ctx.orgId, projectId, releaseRetainageSchema.parse(request.body ?? {}), ctx);
    reply.code(201);
    return { ok: true, ...result };
  });

  app.get(`${org}/statements`, async (request) => {
    const ctx = await person(request, "view_financials");
    return { ok: true, statement: await customerStatement(ctx.orgId, statementSchema.strip().parse(request.query ?? {}), (branchId) => seesBranch(ctx, branchId)) };
  });
  app.get(`${org}/statements/pdf`, async (request, reply) => {
    const ctx = await person(request, "view_financials");
    const statement = await customerStatement(ctx.orgId, statementSchema.strip().parse(request.query ?? {}), (branchId) => seesBranch(ctx, branchId));
    const pdf = await renderStatementPdf(ctx.orgId, statement, ctx.userId);
    reply.header("Content-Type", pdf.contentType);
    reply.header("Content-Disposition", `inline; filename="${pdf.fileName}"`);
    reply.header("Cache-Control", "private, no-store");
    return reply.send(pdf.bytes);
  });
  app.post(`${org}/statements/email`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), body = emailStatementSchema.parse(request.body ?? {});
    const statement = await customerStatement(ctx.orgId, body, (branchId) => seesBranch(ctx, branchId));
    return { ok: true, ...(await emailStatement(ctx.orgId, statement, body, ctx)) };
  });

  app.get(`${org}/invoices/:invoiceId/wording`, async (request) => {
    const ctx = await person(request, "view_financials"), invoice = await readInvoice(ctx.orgId, routeParam(request, "invoiceId"));
    requireBranch(ctx, invoice.branch_id, "view");
    return { ok: true, ...(await invoiceWording(ctx.orgId, invoice, (request.query as JsonObject)?.kind === "remind" ? "remind" : "send")) };
  });

  app.get(`${org}/reminders`, async (request) => {
    const ctx = await person(request, "view_financials");
    return { ok: true, reminders: await readReminderSettings(ctx.orgId) };
  });
  // The organization's rule for every branch, so it takes who may change the company's settings, as Settings › Automations does.
  app.put(`${org}/reminders`, async (request) => {
    const ctx = await person(request, "manage_company_settings", true);
    return { ok: true, reminders: await saveReminderSettings(ctx.orgId, reminderSettingsSchema.parse(request.body ?? {})) };
  });
  app.post(`${org}/invoices/remind`, async (request) => {
    const ctx = await person(request, "manage_project_billing", true), body = remindInvoicesSchema.parse(request.body ?? {});
    return { ok: true, ...(await remindInvoices(ctx.orgId, body, ctx, (branchId) => canManageBranches(branchScope(ctx), [text(branchId) || "default"]), publicBaseUrl(request))) };
  });

  app.get(`${org}/sales-tax`, async (request) => {
    const ctx = await person(request, "view_financials");
    return { ok: true, report: await salesTaxReport(ctx.orgId, salesTaxQuery.parse(request.query ?? {}), (branchId) => seesBranch(ctx, branchId)) };
  });
}
