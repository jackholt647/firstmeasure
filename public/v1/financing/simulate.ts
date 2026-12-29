import { randomUUID } from "node:crypto";
import { z } from "zod";
import { devConsoleAccess } from "../development/console.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { readDocument } from "../platform/storage.js";
import { object, text } from "../payments/project_money.js";
import { env } from "../src/config/env.js";
import { advanceFinancing } from "./progress.js";
import { listFinancing, openFinancing, type FinancingRecord } from "./records.js";
import { financingConsentText, financingOffers } from "./service.js";

/**
 * Development only (docs/architecture/financing.md, "Funding"): plays a loan's steps without a lender, for the development
 * tools audience in their own organization. Real clicks on an offer's link are never the way to try this. Everything after
 * the notice is the real thing: the record, who is told and what an automatic payment does.
 */
const input = z.object({ project_id: z.string().trim().min(1).max(200), offer_id: z.string().trim().min(1).max(120), step: z.enum(["opened", "applied", "funded", "reversed"]) }).strict();

export async function simulateFinancing(ctx: PlatformAuthContext, body: Record<string, unknown>): Promise<{ financing: FinancingRecord; changed: boolean }> {
  if (env.isProduction || env.dataEnvironment === "production") throw notFound("not_found", "Not found.");
  const { organization } = await devConsoleAccess(ctx);
  const parsed = input.safeParse(body);
  if (!parsed.success) throw badRequest("financing_simulation_invalid", parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; "));
  const { project_id, offer_id, step } = parsed.data, orgId = ctx.orgId;
  const document = await readDocument(orgId, "projects", project_id).catch(() => null);
  if (!document) throw notFound("project_not_found", "Project was not found.");
  if (step === "opened") {
    const offer = financingOffers().find((candidate) => candidate.id === offer_id);
    if (!offer) throw notFound("financing_offer_not_found", "This offer was not found.");
    const before = (await listFinancing(orgId, project_id)).length;
    const financing = await openFinancing(orgId, { project_id, branch_id: text(object(document.data).branch_id), offer, placement: "portal", consent: financingConsentText(organization.name) || "Simulated" });
    return { financing, changed: (await listFinancing(orgId, project_id)).length > before };
  }
  const record = (await listFinancing(orgId, project_id)).find((row) => row.offer_id === offer_id);
  if (!record) throw conflict("financing_not_opened", "Simulate the opened step first.");
  // A lender's notice names its action; a reversal names the one it takes back.
  const funded = [...record.history].reverse().find((row) => row.step === "funded" && row.notice_id);
  const notice_id = step === "reversed" && funded?.notice_id ? funded.notice_id : `sim_${randomUUID()}`;
  const { record: financing, changed } = await advanceFinancing(orgId, record.id, { step, by: "lender", notice_id });
  return { financing, changed };
}
