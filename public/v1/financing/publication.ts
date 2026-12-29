/**
 * What staff and the assistant do about a customer's loan (docs/architecture/financing.md, "Funding"): read where it
 * stands, say it is funded, put it away or bring it back, and choose where financing is offered. The published form of
 * the same functions the lender's notices and the homeowner's portal use, as the person.
 */
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { effectiveCapabilities, isCapabilityEnabled, saveCapabilityValues } from "../platform/capabilities.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { readDocument, readDocuments, type JsonObject } from "../platform/storage.js";
import { registerAction } from "../platform/publication/actions.js";
import type { JsonSchema, PublicationContext, SourceRef } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { contentHash } from "../platform/publication/validation.js";
import { object, text } from "../payments/project_money.js";
import { branchScope, canManageBranches, canSeeBranches } from "../workforce/branch-scope.js";
import { hasResourcePermission } from "../workforce/department-access.js";
import { advanceFinancing, projectAccess } from "./progress.js";
import { FINANCING_STATES, listFinancing, readFinancing, type FinancingChange, type FinancingRecord } from "./records.js";

const json = (schema: z.ZodTypeAny) => { const { $schema: _schema, ...rest } = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>; return rest as JsonSchema; };
const id = z.string().trim().min(1).max(200);
const recordInput = z.object({ financing_id: id }).strict();
const PLACES = ["portal", "documents", "email"] as const;
const settingsInput = z.object({ portal: z.boolean().optional(), documents: z.boolean().optional(), email: z.boolean().optional() }).strict();

/** What is shown of a record: never the click id or who agreed to what, word for word; those are ours to keep. */
const shown = ({ click_id: _click, consent, history, ...record }: FinancingRecord) => ({
  ...record, agreed_at: consent.at, history: history.map(({ at, step, by, user_id }) => ({ at, step, by, ...(user_id ? { user_id } : {}) }))
});

const allowed = (auth: PlatformAuthContext, project: JsonObject, mode: "view" | "manage") => {
  const access = projectAccess(auth.orgId, project), branches = [text(access.branch_id)], scope = branchScope(auth);
  return hasResourcePermission(auth, mode === "view" ? "view_financials" : "manage_project_billing", access) && (mode === "view" ? canSeeBranches(scope, branches) : canManageBranches(scope, branches));
};

async function change(auth: PlatformAuthContext, financingId: string, step: FinancingChange["step"]) {
  const record = await readFinancing(auth.orgId, financingId);
  const project = await readDocument(auth.orgId, "projects", record.project_id).catch(() => null);
  if (!project || !allowed(auth, object(project.data), "manage")) throw notFound("financing_not_found", "This financing was not found.");
  return { financing: shown((await advanceFinancing(auth.orgId, financingId, { step, by: "company", user_id: auth.userId })).record) };
}

async function placements(orgId: string) {
  const { effectiveByKey } = await effectiveCapabilities(orgId);
  return Object.fromEntries(PLACES.map((place) => [place, effectiveByKey[`financing.${place}`] === true]));
}

let registered = false;
export function registerFinancingPublication() {
  if (registered) return; registered = true;
  // Made here, not when the module loads: records.ts and this file reach each other through payments/storage.ts.
  const recordsArgs = z.object({ project_id: id.optional(), state: z.enum(FINANCING_STATES).optional() }).strict();
  const publish = <T extends z.ZodTypeAny>(name: string, options: { description: string; input: T; permission: string; capabilities: string[]; run: (auth: PlatformAuthContext, input: z.infer<T>) => Promise<unknown> }) => registerAction({
    id: `financing.${name}`, version: "1", implementation: backendImplementationDigest(), domain: "financing", description: options.description,
    inputSchema: json(options.input), outputSchema: { type: "object" }, effect: "write", executionKinds: ["api", "agent"], idempotency: "required",
    policy: { scopes: ["organization"], permissions: [options.permission], capabilities: options.capabilities, systemKinds: [] },
    validateInput: (value) => { options.input.parse(value); },
    execute: async (ctx, _target, value) => {
      const auth = ctx.auth;
      if (!auth || auth.orgId !== ctx.organizationId || !auth.userId) throw forbidden("action_user_required", "This runs as a signed-in person.");
      return JSON.parse(JSON.stringify(await options.run(auth, options.input.parse(value) as z.infer<T>)));
    }
  });
  const money = ["platform.money"];
  publish("record.funded", {
    description: "Record that a customer's loan came through, when they told someone at the company. It says they have the money; it is never a payment and changes no invoice. financing_id is a financing.records id. Do this only when the person says the customer confirmed it.",
    input: recordInput, permission: "manage_project_billing", capabilities: money, run: (auth, { financing_id }) => change(auth, financing_id, "funded")
  });
  publish("record.close", {
    description: "Put a customer's financing away because nobody is following it any more. Nothing is said to the customer or the lender. It can be brought back with financing.record.reopen.",
    input: recordInput, permission: "manage_project_billing", capabilities: money, run: (auth, { financing_id }) => change(auth, financing_id, "closed")
  });
  publish("record.reopen", {
    description: "Bring back a customer's financing that was put away, where it stood.",
    input: recordInput, permission: "manage_project_billing", capabilities: money, run: (auth, { financing_id }) => change(auth, financing_id, "reopened")
  });
  publish("settings.save", {
    description: "Where the company offers its customers financing: `portal` (the customer portal), `documents` (proposals and other documents) and `email` (a line in emails). Send only what changes; send nothing to read them. The answer is what is on now: a place stays off while the app it needs (the customer portal, documents) is off.",
    input: settingsInput, permission: "manage_company_settings", capabilities: ["financing.offers"],
    run: async (auth, input) => {
      const values = Object.fromEntries(PLACES.filter((place) => input[place] !== undefined).map((place) => [`financing.${place}`, input[place]]));
      if (Object.keys(values).length) {
        if (!hasPermission(auth, "manage_company_settings")) throw forbidden("permission_denied", "Changing this needs company settings.");
        if (!(await isCapabilityEnabled(auth.orgId, "financing.offers"))) throw forbidden("financing_unavailable", "Financing is not available for this company.");
        await saveCapabilityValues(auth.orgId, values);
      }
      return { settings: await placements(auth.orgId) };
    }
  });

  const recordSchema = z.object({
    id: z.string(), project_id: z.string(), offer_id: z.string(), provider: z.string(), product: z.string(), type: z.string(), state: z.enum(FINANCING_STATES),
    opened_at: z.string(), applied_at: z.string(), funded_at: z.string(), closed_at: z.string(), funded_by: z.string(), agreed_at: z.string(), history: z.array(z.object({}).passthrough())
  }).passthrough();
  registerDataProvider({
    id: "financing", version: "1", apps: ["financials"], exports: { records: {
      description: "Customers' loans they agreed to share, newest first: `state` opened (they went to the lender), applied, funded (they have the money), check (the lender took that back: ask the customer) or closed (put away). Say it in those words, never the state's name. There is no rate, amount or refusal, and no record at all for a customer who did not agree; say that it is not known. A funded loan is not a payment. For the company, or one project with a project target.",
      schema: json(z.object({ records: z.array(recordSchema) })), schemaVersion: "1", argsSchema: json(recordsArgs),
      access: {
        scopes: ["organization", "project"], permissions: ["view_financials"], scopedPermissions: true, capabilities: ["platform.money"],
        authorize: async (ctx, target) => { if (!ctx.auth) throw forbidden("financing_principal", "A current authorized user is required."); if (target.scope === "project") await readDocument(ctx.organizationId, "projects", target.projectId!); }
      },
      read: async (ctx: PublicationContext, ref: SourceRef) => {
        const auth = ctx.auth;
        if (!auth) throw forbidden("financing_principal", "A current authorized user is required.");
        if (!(await isAppFlagEnabled(auth.orgId, "platform", "money"))) throw forbidden("app_flag_disabled", "Money is not enabled for this organization.");
        const parsed = recordsArgs.safeParse(ref.args || {});
        if (!parsed.success) throw badRequest("financing_args_invalid", parsed.error.issues.map((issue) => `${issue.path.join(".") || "args"}: ${issue.message}`).join("; "));
        const target = ref.target.scope === "project" ? ref.target.projectId! : "";
        if (target && parsed.data.project_id && parsed.data.project_id !== target) throw forbidden("financing_project_denied", "The filters cannot name another project than the target.");
        const found = (await listFinancing(auth.orgId, target || parsed.data.project_id || "")).filter((record) => !parsed.data.state || record.state === parsed.data.state);
        const ids = [...new Set(found.map((record) => record.project_id))], projects = new Map((ids.length ? await readDocuments(auth.orgId, "projects", ids) : []).filter((document) => !!document).map((document) => [document!.id, object(document!.data)]));
        const records = found.filter((record) => projects.has(record.project_id) && allowed(auth, projects.get(record.project_id)!, "view")).map(shown);
        const value = JSON.parse(JSON.stringify({ records }));
        return { value, revision: contentHash(value), provenance: { domain: "financing", viewerUserId: auth.userId } };
      },
      authorizeSnapshot: (ctx, _ref, result) => { if ((result.provenance as Record<string, unknown>).viewerUserId !== ctx.auth?.userId) throw forbidden("financing_snapshot_subject", "This was read by someone else, who may see other projects."); }
    } }
  });
}
