/** What the assistant can do in Financials besides reading it: the company's money settings, the reports as files, and putting a payment where it belongs. */
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { movePaymentSchema } from "../payments/corrections.js";
import { requireBranch } from "../payments/receivables_access.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { JsonSchema } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { movePaymentAs, unclearPaymentAs } from "./moves.js";
import { companySettingsSchema, readCompanySettings, saveCompanySettings } from "./company_settings.js";
import { readReport, REPORT_KINDS, reportArgs } from "./reports.js";

const settingsInput = companySettingsSchema.extend({ branch_id: z.string().trim().max(200).optional() });
const exportInput = reportArgs.extend({ kind: z.enum(REPORT_KINDS) }).strict();

let registered = false;
export function registerFinancialsActions() {
  if (registered) return; registered = true;
  const publish = <T extends z.ZodTypeAny>(id: string, options: { description: string; input: T; permission: string; effect: "read" | "write"; run: (auth: PlatformAuthContext, input: z.infer<T>) => Promise<unknown> }) => registerAction({
    id, version: "1", implementation: backendImplementationDigest(), domain: id.split(".")[0]!, description: options.description,
    inputSchema: zodToJsonSchema(options.input, { $refStrategy: "none" }) as JsonSchema, outputSchema: { type: "object" }, effect: options.effect, executionKinds: ["api", "agent"], idempotency: options.effect === "read" ? "none" : "required",
    policy: { scopes: ["organization"], permissions: [options.permission], capabilities: ["platform.money"], systemKinds: [] },
    validateInput: (value) => { options.input.parse(value); },
    execute: async (ctx, _target, value) => {
      const auth = ctx.auth;
      if (!auth || auth.orgId !== ctx.organizationId || !auth.userId) throw forbidden("action_user_required", "This runs as a signed-in person.");
      if (!(await isAppFlagEnabled(auth.orgId, "platform", "money"))) throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
      return JSON.parse(JSON.stringify(await options.run(auth, options.input.parse(value) as z.infer<T>)));
    }
  });
  publish("financials.settings", {
    description: "The company's money settings: invoices (sales tax, terms, note, refund policy, numbers), retainage percent, expense categories, what a receipt and a recorded payment need, and the bank balance the cash chart starts from. Send only what changes; send nothing to read them. categories replaces the whole list.",
    input: settingsInput, permission: "manage_company_settings", effect: "write",
    run: async (auth, { branch_id, ...change }) => {
      const branchId = branch_id || auth.branchId || "default";
      requireBranch(auth, branchId, Object.keys(change).length ? "manage" : "view");
      return { settings: Object.keys(change).length ? await saveCompanySettings(auth.orgId, branchId, change) : await readCompanySettings(auth.orgId, branchId) };
    }
  });
  publish("financials.export", {
    description: "A financial report over from..through, with links to it as a CSV or a PDF to give the person: profit (per job, or one project's costs), invoices (with aging; open \"1\" for only the unpaid ones), payments, costs, tax (sales tax), or statement (one customer's, with contact_id or project_id). A value of null is not known, never zero. When asked for a file or a spreadsheet the answer always has the link from files: a report nobody can open was not exported.",
    input: exportInput, permission: "view_financials", effect: "read",
    run: async (auth, { kind, ...args }) => {
      const query = new URLSearchParams(Object.entries(args).filter((entry): entry is [string, string] => !!entry[1]));
      const link = (format: string) => { query.set("format", format); return `/v1/financials/organizations/${encodeURIComponent(auth.orgId)}/reports/${kind}?${query}`; };
      return { report: await readReport(auth, kind, args), files: { csv: link("csv"), pdf: link("pdf") } };
    }
  });
  const payment_id = z.string().trim().min(1).max(200);
  publish("payments.payment.move", {
    description: "Move a received payment to the project it was for. What it paid on the old project is owed again; on the new one it pays what is due next and the rest stays unapplied. No money moves. A refunded or disputed payment, or one from QuickBooks, stays where it is.",
    input: movePaymentSchema.extend({ payment_id }), permission: "manage_project_billing", effect: "write", run: async (auth, { payment_id: id, ...to }) => movePaymentAs(auth, id, to)
  });
  publish("payments.payment.unclear", {
    description: "Take back that a payment recorded by hand was marked cleared, when it was marked by mistake. For a check or transfer the bank sent back use payments.payment.void with reason \"returned\": what it paid is owed again.",
    input: z.object({ payment_id }).strict(), permission: "manage_project_billing", effect: "write", run: async (auth, { payment_id: id }) => unclearPaymentAs(auth, id)
  });
}
