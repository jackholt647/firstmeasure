import type { FastifyRequest } from "fastify";
import { z } from "zod";

import { isAppFlagEnabled } from "../platform/app_flags.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { forbidden, notFound } from "../platform/errors.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import { branchScope, canManageBranches, canSeeBranches } from "../workforce/branch-scope.js";
import { object, text } from "./project_money.js";

/** What the routes and the published actions for receivables and bills take, and who may reach which record. */
const id = z.string().trim().min(1).max(200);
const amount = z.number().int().min(1).max(1_000_000_000);
const reason = z.string().trim().max(1000).optional();

export const createCreditSchema = z.object({
  kind: z.enum(["credit", "writeoff"]).optional(), project_id: id.optional(), invoice_id: id.optional(),
  amount_cents: amount.optional(), reason, request_id: id.optional()
}).strict();
export const applyCreditSchema = z.object({ invoice_id: id, amount_cents: amount.optional() }).strict();
export const voidCreditSchema = z.object({ reason }).strict();
export const retainageSchema = z.object({ retainage_percent: z.number().min(0).max(99) }).strict();
export const releaseRetainageSchema = z.object({ invoice_ids: z.array(id).max(100).optional(), due_date: z.string().trim().max(40).optional(), notes: z.string().trim().max(4000).optional() }).strict();
const day = z.string().trim().max(40);
export const statementSchema = z.object({ project_id: id.optional(), contact_id: id.optional(), from: day.optional(), through: day.optional() }).strict();
export const emailStatementSchema = statementSchema.extend({ recipient: z.string().trim().email().optional(), subject: z.string().trim().max(300).optional(), message: z.string().trim().max(4000).optional(), request_id: id.optional() }).strict();
export const salesTaxQuery = z.object({ from: day.optional(), through: day.optional(), branch_id: id.optional() }).passthrough();
export const creditsQuery = z.object({ project_id: id.optional(), invoice_id: id.optional(), status: z.string().trim().max(60).optional() }).passthrough();

export const billsQuery = z.object({
  q: z.string().max(200).optional(), state: z.string().max(80).optional(), vendor_id: z.string().max(200).optional(), project_id: z.string().max(200).optional(),
  due_from: z.string().max(10).optional(), due_through: z.string().max(10).optional()
}).passthrough();

export const routeParam = (request: FastifyRequest, key: string) => text((request.params as Record<string, unknown>)?.[key]);

/** A record in a branch the person has no part in answers as if it did not exist. */
export function requireBranch(ctx: PlatformAuthContext, branchId: unknown, mode: "view" | "manage") {
  const branches = [text(branchId) || "default"], scope = branchScope(ctx);
  if (!(mode === "view" ? canSeeBranches(scope, branches) : canManageBranches(scope, branches))) throw notFound("record_not_found", "This record was not found.");
}
export const seesBranch = (ctx: PlatformAuthContext, branchId: unknown) => canSeeBranches(branchScope(ctx), [text(branchId) || "default"]);

export async function requireInvoicing(orgId: string) {
  if (!(await isAppFlagEnabled(orgId, "platform", "money"))) throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
  if (!(await isAppFlagEnabled(orgId, "money", "invoices"))) throw forbidden("app_flag_disabled", "Invoicing is not enabled for this organization.");
}

export async function requireProject(ctx: PlatformAuthContext, projectId: string, mode: "view" | "manage"): Promise<JsonObject> {
  const document = await readDocument(ctx.orgId, "projects", projectId).catch(() => null);
  if (!document) throw notFound("project_not_found", "Project was not found.");
  const project = object(object(document).data);
  requireBranch(ctx, project.branch_id, mode);
  return project;
}
