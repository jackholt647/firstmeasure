import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { hasPermission } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { DRAFT_ID, MAX_ATTACHMENTS, MAX_BODY, requestTypes, sentDraft, sentRequests, submitRequest, type RequestSource } from "./service.js";

/**
 * Sending FirstMate a request, published (docs/architecture/product-requests.md): the form in Settings and Help, the
 * assistant, a custom app and an outside agent all call `product-requests.submit` as the person. What an organization
 * reads back is only its own, and never where a request stands with FirstMate.
 */
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
function person(ctx: PublicationContext) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !ctx.auth.userId) throw forbidden("action_user_required", "A request is sent as a signed-in person.");
  return ctx.auth;
}
const policy: AccessPolicy = { scopes: ["organization"], permissions: [], capabilities: [], systemKinds: [], authorize: (ctx) => { person(ctx); } };

const short = z.string().trim().max(200);
const submitInput = z.object({
  type: z.string().trim().min(1).max(40).describe("What kind of request it is: an id from product-requests.types (idea, problem or question unless FirstMate changed them)."),
  text: z.string().trim().min(1, "Say what the request is.").max(MAX_BODY, `Keep it under ${MAX_BODY} characters.`).describe("The request in plain English, in the person's own words where possible. For a problem: what they did, what happened and what they expected, only as they said it."),
  title: z.string().trim().max(160).optional().describe("A few plain words naming what is asked for (\"QR code on invoices\"), without the company's or a customer's name. FirstMate groups requests by it."),
  media_ids: z.array(z.string().trim().min(1).max(200)).max(MAX_ATTACHMENTS).optional().describe("Files the person attached in this conversation or uploaded for this request."),
  context: z.object({
    place: z.enum(["settings", "help", "assistant"]).optional().describe("Where the form was opened."),
    app: short.optional(), tab: short.optional(), screen: short.optional().describe("What the person was looking at, by its name on screen."),
    path: short.optional(), project_id: short.optional(), device: short.optional(), app_version: short.optional(),
    draft_id: z.string().regex(DRAFT_ID).optional().describe("The filled-in form this sends (firstmate_request). One draft is only ever one request, however often it is sent.")
  }).strict().optional()
}).strict();
/** What is wrong, in one sentence: an outside agent or an app reads it back to the person, and a schema dump says nothing. */
function checked(input: unknown) {
  const parsed = submitInput.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0], field = issue?.path.join("."), message = issue?.message || "That is not valid.";
  throw badRequest("request_input_invalid", field && !message.endsWith(".") ? `${field}: ${message}` : message);
}
const submitOutput = z.object({ id: z.string(), type: z.string(), text: z.string(), source: z.string(), sent_at: z.string(), attachments: z.number() }).strict();

/** Who is calling decides the source. Only the portal's own form says which place it was opened from. */
function sourceOf(ctx: PublicationContext, place?: string): RequestSource {
  if (ctx.client || ctx.executionKind === "client") return "api";
  if (ctx.app || ctx.executionKind === "app") return "app";
  if (ctx.executionKind === "agent") return "assistant";
  return place === "assistant" || place === "help" ? place : "settings";
}

const typeSchema = z.object({ id: z.string(), label: z.string(), placeholder: z.string(), description: z.string(), icon: z.string() }).strict();
const sentSchema = z.object({ id: z.string(), type: z.string(), text: z.string(), source: z.string(), sent_at: z.string(), sent_by: z.string(), attachments: z.number() }).strict();
const seesCompany = (ctx: PublicationContext) => hasPermission(person(ctx), "manage_company_settings");

export function registerProductRequestPublication() {
  registerAction({
    id: "product-requests.submit", version: "1", domain: "product-requests", implementation: backendImplementationDigest(), effect: "write",
    description: "Send FirstMate (the company that makes this software) an idea or feature request, a problem or bug report, or a question for support, from the person who is signed in. This is for FirstMate itself, never for the company's own customers, to-dos or homeowner feedback. Send only what the person asked to send or agreed to.",
    inputSchema: json(submitInput), outputSchema: json(submitOutput), executionKinds: ["api", "agent"], idempotency: "required", repeatable: true, policy,
    validateInput: (input) => { checked(input); },
    execute: async (ctx, _target, input, execution) => {
      const value = checked(input);
      return await submitRequest(person(ctx), value, { source: sourceOf(ctx, value.context?.place), receiptId: execution.receiptId });
    }
  });
  registerDataProvider({ id: "product-requests", version: "1", apps: ["help", "settings", "assistant"], exports: {
    types: {
      description: "The kinds of request a person can send FirstMate, with when to use each.", schema: json(z.array(typeSchema)), schemaVersion: "1", access: policy,
      read: async () => ({ value: requestTypes().map(({ id, label, placeholder, description, icon }) => ({ id, label, placeholder, description, icon })) })
    },
    sent: {
      description: "Requests already sent to FirstMate: the person's own, or the whole company's for someone who manages company settings. Newest first.",
      schema: json(z.array(sentSchema)), schemaVersion: "1", access: policy, argsSchema: json(z.object({ draft_id: z.string().regex(DRAFT_ID).optional().describe("Only the request this filled-in form became, if it was sent.") }).strict()),
      read: async (ctx, ref) => ({ value: typeof ref.args?.draft_id === "string" ? await sentDraft(ctx.organizationId, person(ctx).userId, ref.args.draft_id) : (await sentRequests(ctx.organizationId, person(ctx).userId, { everyone: seesCompany(ctx), limit: 100 })).items }),
      list: async (ctx, _ref, page) => await sentRequests(ctx.organizationId, person(ctx).userId, { everyone: seesCompany(ctx), limit: page.limit, cursor: page.cursor })
    }
  } });
}
