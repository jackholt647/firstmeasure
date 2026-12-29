import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { isAppFlagEnabled } from "../platform/app_flags.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import {
  attachBillFile, BILL_ATTACHMENT_MAX_BYTES, billAttachmentSchema, billProject, createBill, createBillSchema, createVendor, createVendorSchema, listBills, listVendors, payBill,
  payBillSchema, readBill, readBillAttachment, removeBillAttachment, takeBackBillPayment, updateBill, updateBillSchema, voidBill
} from "./bills.js";
import { text } from "./project_money.js";
import { billsQuery, requireBranch, routeParam, seesBranch } from "./receivables_access.js";

/** Vendor bills and the vendors they come from (docs/architecture/payments.md, "Routes"). */
export function registerBillsApi(app: FastifyInstance) {
  const org = "/organizations/:orgId";
  async function person(request: FastifyRequest, permission: "view_financials" | "manage_project_billing") {
    const orgId = routeParam(request, "orgId"), write = permission === "manage_project_billing";
    const ctx = await requirePlatformAuth(request, { orgId, permission, ...(write ? { csrf: true } : {}) });
    if (!(await isAppFlagEnabled(orgId, "platform", "money"))) throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
    return ctx;
  }
  /** The person and the bill, when the bill is in a branch they may see or change. */
  async function onBill(request: FastifyRequest, permission: "view_financials" | "manage_project_billing") {
    const ctx = await person(request, permission), billId = routeParam(request, "billId"), bill = await readBill(ctx.orgId, billId);
    requireBranch(ctx, bill.branch_id, permission === "view_financials" ? "view" : "manage");
    return { ctx, billId, bill };
  }

  app.get(`${org}/vendors`, async (request) => {
    const ctx = await person(request, "view_financials"), vendors = await listVendors(ctx.orgId, text((request.query as Record<string, unknown>)?.q));
    return { ok: true, vendors, count: vendors.length };
  });
  app.post(`${org}/vendors`, async (request, reply) => {
    const ctx = await person(request, "manage_project_billing"), result = await createVendor(ctx.orgId, createVendorSchema.parse(request.body ?? {}));
    reply.code(result.created ? 201 : 200);
    return { ok: true, ...result };
  });

  app.get(`${org}/bills`, async (request) => {
    const ctx = await person(request, "view_financials");
    const bills = (await listBills(ctx.orgId, billsQuery.parse(request.query ?? {}))).filter((bill) => seesBranch(ctx, bill.branch_id));
    return { ok: true, bills, count: bills.length, open_cents: bills.reduce((sum, bill) => sum + Number(bill.open_cents || 0), 0) };
  });
  app.post(`${org}/bills`, async (request, reply) => {
    const ctx = await person(request, "manage_project_billing"), body = createBillSchema.parse(request.body ?? {});
    if (body.project_id) requireBranch(ctx, (await billProject(ctx.orgId, body.project_id)).branch_id, "manage");
    const result = await createBill(ctx.orgId, body, ctx);
    reply.code(result.created ? 201 : 200);
    return { ok: true, ...result };
  });
  app.get(`${org}/bills/:billId`, async (request) => ({ ok: true, bill: (await onBill(request, "view_financials")).bill }));
  app.patch(`${org}/bills/:billId`, async (request) => {
    const { ctx, billId } = await onBill(request, "manage_project_billing"), body = updateBillSchema.parse(request.body ?? {});
    if (body.project_id) requireBranch(ctx, (await billProject(ctx.orgId, body.project_id)).branch_id, "manage");
    return { ok: true, bill: await updateBill(ctx.orgId, billId, body, ctx) };
  });
  app.post(`${org}/bills/:billId/void`, async (request) => {
    const { ctx, billId } = await onBill(request, "manage_project_billing");
    return { ok: true, bill: await voidBill(ctx.orgId, billId, ctx) };
  });
  app.post(`${org}/bills/:billId/payments`, async (request, reply) => {
    const { ctx, billId } = await onBill(request, "manage_project_billing"), result = await payBill(ctx.orgId, billId, payBillSchema.parse(request.body ?? {}), ctx);
    reply.code(result.created ? 201 : 200);
    return { ok: true, ...result };
  });
  app.post(`${org}/bills/:billId/payments/:paymentId/void`, async (request) => {
    const { ctx, billId } = await onBill(request, "manage_project_billing"), { reason } = z.object({ reason: z.string().trim().max(1000).optional() }).strict().parse(request.body ?? {});
    return { ok: true, bill: await takeBackBillPayment(ctx.orgId, billId, routeParam(request, "paymentId"), text(reason), ctx) };
  });
  app.post(`${org}/bills/:billId/attachments`, { bodyLimit: Math.ceil(BILL_ATTACHMENT_MAX_BYTES * 4 / 3) + 64 * 1024 }, async (request, reply) => {
    const { ctx, billId } = await onBill(request, "manage_project_billing"), result = await attachBillFile(ctx.orgId, billId, billAttachmentSchema.parse(request.body ?? {}), ctx);
    reply.code(201);
    return { ok: true, ...result };
  });
  app.get(`${org}/bills/:billId/attachments/:mediaId`, async (request, reply) => {
    const { ctx, billId } = await onBill(request, "view_financials"), file = await readBillAttachment(ctx.orgId, billId, routeParam(request, "mediaId"));
    reply.header("Content-Type", file.contentType || "application/octet-stream");
    reply.header("Content-Disposition", `inline; filename="${text(file.fileName).replace(/[^A-Za-z0-9._ -]+/g, "_") || "attachment"}"`);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "private, no-store");
    return reply.send(file.bytes);
  });
  app.delete(`${org}/bills/:billId/attachments/:mediaId`, async (request) => {
    const { ctx, billId } = await onBill(request, "manage_project_billing");
    return { ok: true, bill: await removeBillAttachment(ctx.orgId, billId, routeParam(request, "mediaId"), ctx) };
  });
}
