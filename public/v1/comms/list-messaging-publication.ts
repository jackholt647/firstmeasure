// Published contracts of the messaging list actions (docs/architecture/list-actions.md). Joining a coming-soon
// waitlist is an action run as the person: it saves the organization, the person and when, once.

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { forbidden } from "../platform/errors.js";
import { joinWaitlist, waitlistKey } from "./list-messaging.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
function person(ctx: PublicationContext) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !ctx.auth.userId) throw forbidden("list_waitlist_user_required", "Sign in to join the waitlist.");
  return ctx.auth;
}
const policy: AccessPolicy = { scopes: ["organization"], permissions: [], scopedPermissions: true, capabilities: [], systemKinds: [], authorize: ctx => { person(ctx); } };
const input = z.object({ waitlist: waitlistKey }).strict();

let registered = false;
export function registerListMessagingPublication() {
  if (registered) return; registered = true;
  registerAction({
    id: "list-actions.waitlist.join", version: "1", implementation: backendImplementationDigest(), domain: "list-actions",
    description: "Puts the person on the waitlist of a coming-soon list action (for example direct_mail). Saved once per person and organization; joining again returns the first time.",
    inputSchema: json(input), outputSchema: json(z.object({ waitlist: z.string(), joined: z.boolean(), joined_at: z.string(), already: z.boolean() })),
    effect: "write", executionKinds: ["api"], idempotency: "required", policy,
    validateInput: value => { input.parse(value); },
    execute: async (ctx, _target, value) => joinWaitlist(person(ctx), String(value.waitlist))
  });
}
