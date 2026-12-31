import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { forbidden } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { contactRuleInput } from "./contact-rules.js";
import { leadRouteInput, leadRoutesInput, sourceInput, spendInput, windowsInput } from "./settings-schemas.js";

// The Views settings as published data and actions (docs/architecture/crm.md, "Views settings"): what a page there saves
// is one of these, so the assistant can do it in the same words ("send Google leads in Austin to Maria").

const PERMISSION = "manage_company_settings";
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

async function allowed(ctx: PublicationContext, capability: string) {
  const { isCapabilityEnabled } = await import("../platform/capabilities.js");
  if (!(await isCapabilityEnabled(ctx.organizationId, capability))) throw forbidden("crm_setting_off", "This is turned off for the organization.");
}
/** Whose name a program in the generated rules runs under: the person, or whoever saved the rules last. */
async function author(ctx: PublicationContext) {
  return ctx.auth?.userId || await (await import("../work/rules.js")).automationRulesAuthor(ctx.organizationId, "default");
}

/** Exports added to the crm provider. */
export function crmSettingsExports(): JsonObject {
  const access = { scopes: ["organization"], permissions: [PERMISSION], systemKinds: ["module", "agent"] };
  const read = (capability: string, description: string, value: (ctx: PublicationContext) => Promise<unknown>) => ({
    schema: { type: "object", additionalProperties: true }, schemaVersion: "1", argsSchema: { type: "object", additionalProperties: false }, access, description,
    read: async (ctx: PublicationContext) => { await allowed(ctx, capability); return { value: plain(await value(ctx)) }; }
  });
  return {
    lead_routes: read("crm.views", "Who gets leads, in order (the first row that matches wins) with everyone else last: which leads (when), whose they are (user_ids, method), the pipeline and stage they start in, who is told and whether a first call is queued; the limits, the lead score, and what rows can choose from (options: pipelines, cities, states, kinds).", async (ctx) => {
      const { readLeadRoutes, leadRouteOptions } = await import("./lead-routes.js"), branch = ctx.branchId || "default";
      return { ...(await readLeadRoutes(ctx.organizationId, branch)), options: await leadRouteOptions(ctx.organizationId, branch) };
    }),
    lead_source_catalog: read("crm.sources", "The lead source catalog as a tree (parent_id, path_label): channel, what an arriving lead must match (rules), whether it is on and how many leads it brought; and how leads arrived that no source names (arrived).", async (ctx) => (await import("./sources.js")).sourcesWithLeads(ctx.organizationId)),
    cancellation_windows: read("crm.rescission", "How long a customer may cancel a sale: the windows in order, each with its days, how they are counted and when it applies. The first that applies is used.", async (ctx) => (await import("./rescission.js")).readRescissionRecord(ctx.organizationId)),
    contact_automations: read("crm.views", "Contact automations: what happens when a contact is created, changed, tagged or merged, or on a date of theirs such as a birthday.", async (ctx) => (await import("./contact-rules.js")).readContactRules(ctx.organizationId))
  };
}

type Make = { id: string; capability: string; description: string; input: z.ZodTypeAny; run: (ctx: PublicationContext, input: JsonObject) => Promise<unknown> };
const MAKES: Make[] = [
  { id: "crm.lead-routes.route.save", capability: "crm.views", input: leadRouteInput,
    description: "Add, change, move or remove one row of who gets leads: which leads (source_ids, cities, states, or any conditions in `when`), who gets them (user_ids and how they share), the pipeline and stage they start in, who is told and whether a first call is queued. The first row that matches a new lead wins, so put a narrower row above a wider one (position). Read crm.lead_routes first for the rows and their ids.",
    run: async (ctx, input) => (await import("./lead-routes.js")).saveLeadRoute(ctx.organizationId, ctx.branchId || "default", input, await author(ctx)) },
  { id: "crm.lead-routes.save", capability: "crm.views", input: leadRoutesInput,
    description: "Change everyone else (the last row: leads no other row matches), the limits (most open leads per person, passing on a lead nobody worked, who takes it when nobody can, missed calls, open opportunities per project), the lead score, or the whole list of rows at once. Parts left out stay as they are.",
    run: async (ctx, input) => (await import("./lead-routes.js")).saveLeadRoutes(ctx.organizationId, ctx.branchId || "default", input, await author(ctx)) },
  { id: "crm.lead-sources.save", capability: "crm.sources", input: sourceInput,
    description: "Add, rename, move or turn off one lead source, or change what an arriving lead must match to be from it.",
    run: async (ctx, input) => (await import("./sources.js")).saveSource(ctx.organizationId, input) },
  { id: "crm.lead-sources.merge", capability: "crm.sources", input: z.object({ from_id: z.string().trim().min(1).max(64), into_id: z.string().trim().min(1).max(64) }).strict(),
    description: "Merge one lead source into another: its leads, spend, campaigns and matching become the other's. This cannot be undone, so ask first.",
    run: async (ctx, input) => (await import("./sources.js")).mergeSources(ctx.organizationId, String(input.from_id), String(input.into_id), await author(ctx)) },
  { id: "crm.lead-sources.remove", capability: "crm.sources", input: z.object({ id: z.string().trim().min(1).max(64) }).strict(),
    description: "Remove a lead source nothing uses. One with leads, spend or a row that names it is merged or turned off instead.",
    run: async (ctx, input) => (await import("./sources.js")).removeSource(ctx.organizationId, String(input.id)) },
  { id: "crm.source-spend.save", capability: "crm.source_spend", input: spendInput,
    description: "Record or change what was spent on a lead source over a period, in cents.",
    run: async (ctx, { id, ...input }) => (await import("./sources.js")).saveSpend(ctx.organizationId, await author(ctx), String(id || ""), input) },
  { id: "crm.source-spend.remove", capability: "crm.source_spend", input: z.object({ id: z.string().trim().min(1).max(80) }).strict(),
    description: "Remove a spend entry.",
    run: async (ctx, input) => (await import("./sources.js")).deleteSpend(ctx.organizationId, String(input.id)) },
  { id: "crm.cancellation-windows.save", capability: "crm.rescission", input: windowsInput,
    description: "Set how long a customer may cancel a sale: every window in order, by state, customer age or how the lead arrived. The first that applies is used. Read crm.cancellation_windows first and send back what should stay.",
    run: async (ctx, input) => (await import("./rescission.js")).saveRescission(ctx.organizationId, input) },
  { id: "crm.contact-automations.save", capability: "crm.views", input: contactRuleInput,
    description: "Add or change one contact automation: when a contact is created, changed, tagged or merged, or on a date of theirs, and only if the conditions hold, text or email them, make a to-do, start a lead or set a field. Give the whole automation, with a title and a plain description; read crm.contact_automations first to change one. Texts and emails go out by themselves from then on, so agree the words with the person first.",
    run: async (ctx, input) => (await import("./contact-rules.js")).saveContactRule(ctx.organizationId, input, await author(ctx)) },
  { id: "crm.contact-automations.remove", capability: "crm.views", input: z.object({ id: z.string().trim().min(1).max(64) }).strict(),
    description: "Remove a contact automation.",
    run: async (ctx, input) => (await import("./contact-rules.js")).removeContactRule(ctx.organizationId, String(input.id), await author(ctx)) }
];

export function registerCrmSettingsActions() {
  for (const { id, capability, description, input, run } of MAKES) registerAction({
    id, version: "1", domain: "crm", implementation: backendImplementationDigest(), description, inputSchema: json(input) as never, outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: [PERMISSION], systemKinds: ["module", "agent"] }, effect: "write", executionKinds: ["api", "agent", "module"], idempotency: "required",
    validateInput: (value: unknown) => { input.parse(value); },
    execute: async (ctx: PublicationContext, _target: unknown, value: JsonObject) => { await allowed(ctx, capability); return plain(await run(ctx, input.parse(value) as JsonObject)); }
  } as never);
}
