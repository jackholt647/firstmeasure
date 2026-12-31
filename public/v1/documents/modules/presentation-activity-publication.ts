/**
 * What presentations do, as published data and one action: the same functions the Activity page calls, as the same person
 * (docs/architecture/presentation-visuals.md, "What is recorded"). What the assistant, outside agents and widgets ask.
 */
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import { registerAction } from "../../platform/publication/actions.js";
import type { AccessPolicy, PublicationContext, SourceRef } from "../../platform/publication/contracts.js";
import { backendImplementationDigest } from "../../platform/publication/implementation.js";
import { registerDataProvider, type DataExport } from "../../platform/publication/providers.js";
import { contentHash } from "../../platform/publication/validation.js";
import * as reports from "./presentation-activity-reports.js";
import { saveActivitySettings } from "./presentation-activity-service.js";
import { projectForActivity } from "./presentation-service.js";

const json = (schema: z.ZodTypeAny) => { const { $schema: _schema, ...rest } = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>; return rest; };
const text = z.string(), whole = z.number(), known = z.number().nullable(), open = (fields: Record<string, z.ZodTypeAny>) => z.object(fields).passthrough();
const figures = { sittings: whole, customers: whole, signed: whole, declined: whole, signed_share: known, typical_ms: known, ms: whole, signed_cents: whole };
const used = z.array(open({ name: text, slide_name: text, sittings: whole, times: whole, share: known, signed_share: known, not_signed_share: known }));
const range = open({ from: text, to: text }), needs = open({ share_from: whole, typical_from: whole });
const HONEST = "A sitting is one time it was gone through; a customer is one estimate, however often it was shown. Percentages, `signed_share` and typical times are null when fewer than `needs.share_from` or `needs.typical_from` stand behind them: say how many there were, never work a percentage out yourself. Typical is the middle one, in milliseconds. Money is in cents.";

type Read = { description: string; schema: z.ZodTypeAny; args: z.AnyZodObject; scopes: AccessPolicy["scopes"]; read: (ctx: PublicationContext, auth: PlatformAuthContext, args: never, ref: SourceRef) => Promise<unknown> };
const READS: Record<string, Read> = {
  summary: {
    description: `How the company's presentations do over some days: figures now and for as long before, each presentation, in person against by link, and each person who presents (for whoever may compare people; \`stopped\` presented before and not in these days). ${HONEST}`,
    schema: open({ range, needs, on: z.boolean(), figures: open(figures), previous: open(figures), presentations: z.array(open({ id: text, name: text, ...figures })), people: z.array(open({ id: text, name: text, stopped: z.boolean(), ...figures })), how: z.array(open({ id: text, ...figures })) }),
    args: reports.reportArgs, scopes: ["organization"], read: (_ctx, auth, args) => reports.readActivitySummary(auth, args)
  },
  presentation: {
    description: `One presentation (target.id is its id from presentation-activity.summary) slide by slide: how many saw each slide, the typical time on it, where they stopped, which pop-ups, videos and layers were opened, what was tried and chosen, and each of those among the ones who signed against the ones who did not (only when \`compares_outcomes\`). ${HONEST}`,
    schema: open({ range, needs, name: text, compares_outcomes: z.boolean(), figures: open(figures), slides: z.array(open({ id: text, name: text, index: whole, seen: whole, typical_ms: known, left: whole, left_share: known })), opened: used, videos: used, looked_at: used, choices: z.array(open({ name: text, customers: whole, options: z.array(open({ name: text, tried: whole, chosen: whole, chosen_share: known, signed: whole, signed_cents: whole })) })) }),
    args: reports.reportArgs, scopes: ["organization"],
    read: (_ctx, auth, args, ref) => { if (!ref.target.id) throw badRequest("presentation_required", "Choose the presentation."); return reports.readActivityPresentation(auth, ref.target.id, args); }
  },
  visits: {
    description: "Each time this project's presentation was gone through, latest first: with us or alone with the link, how long, which slides and for how long, what was looked at again, opened, played and tried; `live` while a customer is looking at it now. Use it before following up with a customer. Times are in milliseconds.",
    schema: open({ live: z.boolean(), total_ms: whole, visits: z.array(open({ id: text, name: text, how: text, began_at: text, ms: whole, live: z.boolean(), slides: z.array(open({ name: text, ms: whole, times: whole, again: z.boolean() })) })) }),
    args: z.object({}), scopes: ["project"],
    read: async (ctx, auth, _args, ref) => { await projectForActivity({ ...ctx, projectId: ref.target.projectId }, ref.target.projectId!); return reports.readActivityVisits(auth, ref.target.projectId!); }
  }
};

let registered = false;
export function registerPresentationActivityPublication() {
  if (registered) return;
  registered = true;
  const exports: Record<string, DataExport> = {};
  for (const [name, entry] of Object.entries(READS)) {
    // A filter with a wrong name is refused, not ignored: an answer to another question would be taken for this one.
    const args = entry.args.strict();
    exports[name] = {
      description: entry.description, schema: json(entry.schema), schemaVersion: "1", argsSchema: json(args), units: { ms: "milliseconds", typical_ms: "milliseconds", signed_cents: "currency minor units" },
      access: { scopes: entry.scopes, permissions: ["view_projects"], capabilities: ["platform.documents"] },
      read: async (ctx, ref) => {
        if (!ctx.auth) throw forbidden("presentation_activity_principal", "A signed-in user must ask for this.");
        const parsed = args.safeParse(ref.args || {});
        if (!parsed.success) throw badRequest("presentation_activity_args", parsed.error.issues.map((issue) => `${issue.path.join(".") || "args"}: ${issue.message}`).join("; "));
        const value = JSON.parse(JSON.stringify(await entry.read(ctx, ctx.auth, parsed.data as never, ref)));
        return { value, revision: contentHash(value), provenance: { domain: "documents", viewerUserId: ctx.auth.userId } };
      },
      authorizeSnapshot: (ctx, _ref, result) => { if ((result.provenance as Record<string, unknown>).viewerUserId !== ctx.auth?.userId) throw forbidden("presentation_activity_subject", "These figures were read by someone else, who may see others."); }
    };
  }
  registerDataProvider({ id: "presentation-activity", version: "1", apps: ["documents"], exports });
  registerAction({
    id: "presentation-activity.settings.save", version: "1", implementation: backendImplementationDigest(), domain: "documents",
    description: "Turn the recording of what happens while presentations are shown on or off for the company. What was recorded before is kept.",
    inputSchema: { type: "object", properties: { on: { type: "boolean" } }, required: ["on"], additionalProperties: false }, outputSchema: { type: "object" },
    effect: "write", executionKinds: ["api", "module", "work", "agent"], idempotency: "required",
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["platform.documents"] },
    execute: (ctx, _target, input) => { if (!ctx.auth) throw forbidden("presentation_activity_principal", "A signed-in user must change this."); return saveActivitySettings(ctx.organizationId, ctx.auth.userId, { on: input.on === true }); }
  });
}
