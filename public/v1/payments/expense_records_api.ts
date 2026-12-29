import type { FastifyInstance, FastifyRequest } from "fastify";

import { isAppFlagEnabled } from "../platform/app_flags.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { BILL_ATTACHMENT_MAX_BYTES, billAttachmentSchema, billProject } from "./bills.js";
import {
  attachExpenseFile, createExpense, createExpenseSchema, readExpense, readExpenseAttachment, removeExpenseAttachment, updateExpense, updateExpenseSchema, voidExpense
} from "./expense_records.js";
import { readExpenseCategories } from "./expenses.js";
import { text } from "./project_money.js";
import { readReceiptSettings } from "./receipts.js";
import { requireBranch, routeParam } from "./receivables_access.js";

type Permission = "view_financials" | "manage_project_billing";

/** Expenses, and what every cost is entered with (docs/architecture/payments.md, "Routes"). */
export function registerExpensesApi(app: FastifyInstance) {
  const org = "/organizations/:orgId", one = `${org}/expenses/:expenseId`;
  async function person(request: FastifyRequest, permission: Permission) {
    const orgId = routeParam(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission, ...(permission === "manage_project_billing" ? { csrf: true } : {}) });
    if (!(await isAppFlagEnabled(orgId, "platform", "money"))) throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
    return ctx;
  }
  /** The person and the expense, when it is in a branch they may see or change. */
  async function onExpense(request: FastifyRequest, permission: Permission) {
    const ctx = await person(request, permission), expenseId = routeParam(request, "expenseId"), expense = await readExpense(ctx.orgId, expenseId);
    requireBranch(ctx, expense.branch_id, permission === "view_financials" ? "view" : "manage");
    return { ctx, expenseId, expense };
  }

  /** The categories a cost can have and what a receipt must have before it is accepted. */
  app.get(`${org}/cost-settings`, async (request) => {
    const ctx = await person(request, "view_financials"), branchId = text(ctx.branchId) || "default";
    const [categories, { require_date, require_time }] = await Promise.all([readExpenseCategories(ctx.orgId, branchId), readReceiptSettings(ctx.orgId, branchId)]);
    return { ok: true, categories, receipts: { require_date, require_time } };
  });

  app.post(`${org}/expenses`, async (request, reply) => {
    const ctx = await person(request, "manage_project_billing"), body = createExpenseSchema.parse(request.body ?? {});
    if (body.project_id) requireBranch(ctx, (await billProject(ctx.orgId, body.project_id)).branch_id, "manage");
    const result = await createExpense(ctx.orgId, body, ctx);
    reply.code(result.created ? 201 : 200);
    return { ok: true, ...result };
  });
  app.get(one, async (request) => ({ ok: true, expense: (await onExpense(request, "view_financials")).expense }));
  app.patch(one, async (request) => {
    const { ctx, expenseId } = await onExpense(request, "manage_project_billing"), body = updateExpenseSchema.parse(request.body ?? {});
    if (body.project_id) requireBranch(ctx, (await billProject(ctx.orgId, body.project_id)).branch_id, "manage");
    return { ok: true, expense: await updateExpense(ctx.orgId, expenseId, body, ctx) };
  });
  app.post(`${one}/void`, async (request) => {
    const { ctx, expenseId } = await onExpense(request, "manage_project_billing");
    return { ok: true, expense: await voidExpense(ctx.orgId, expenseId, ctx) };
  });
  app.post(`${one}/attachments`, { bodyLimit: Math.ceil(BILL_ATTACHMENT_MAX_BYTES * 4 / 3) + 64 * 1024 }, async (request, reply) => {
    const { ctx, expenseId } = await onExpense(request, "manage_project_billing"), result = await attachExpenseFile(ctx.orgId, expenseId, billAttachmentSchema.parse(request.body ?? {}), ctx);
    reply.code(201);
    return { ok: true, ...result };
  });
  app.get(`${one}/attachments/:mediaId`, async (request, reply) => {
    const { ctx, expenseId } = await onExpense(request, "view_financials"), file = await readExpenseAttachment(ctx.orgId, expenseId, routeParam(request, "mediaId"));
    reply.header("Content-Type", file.contentType || "application/octet-stream");
    reply.header("Content-Disposition", `inline; filename="${text(file.fileName).replace(/[^A-Za-z0-9._ -]+/g, "_") || "attachment"}"`);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "private, no-store");
    return reply.send(file.bytes);
  });
  app.delete(`${one}/attachments/:mediaId`, async (request) => {
    const { ctx, expenseId } = await onExpense(request, "manage_project_billing");
    return { ok: true, expense: await removeExpenseAttachment(ctx.orgId, expenseId, routeParam(request, "mediaId"), ctx) };
  });
}
