import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { conflict, forbidden } from "../platform/errors.js";
import { crmViewStore } from "../crm/views.js";
import { createScheduleAction } from "../scheduling/actions.js";
import { assertPlanner, inspectPost, postSchema, assetSchema, checkSchema, requireReadyPost, sharePost } from "./posts.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
function principal(ctx: PublicationContext) {
  if (!ctx.auth?.userId || ctx.auth.orgId !== ctx.organizationId) throw forbidden("social_user_required");
  assertPlanner(ctx.auth);
  return ctx.auth;
}
const policy: AccessPolicy = {
  scopes: ["organization"],
  app: ["portal.crm"],
  permissions: ["manage_projects"],
  capabilities: ["crm.views"],
  systemKinds: [],
  authorize(ctx) {
    principal(ctx);
  },
};
const slot = z.string().regex(/^[a-zA-Z0-9_.-]{1,160}$/);
const revision = z.number().int().nonnegative();
const draft = z.object({ slot, revision, post: postSchema }).strict();
const plan = z
  .object({ post: postSchema, start_at: z.string().datetime({ offset: true }), time_zone: z.string().max(80) })
  .strict();
const checked = z.object({
  post: postSchema,
  assets: z.array(assetSchema),
  checks: z.array(checkSchema),
  ready: z.boolean(),
  delivery: z.literal("manual"),
  connections: z
    .array(z.object({ channel: z.string(), connected: z.boolean(), account: z.string(), reconnect: z.boolean(), issue: z.enum(["choose", "error"]).optional() }))
    .optional(),
});
const outcome = z.object({
  channel: z.string(),
  delivery: z.enum(["published", "manual", "failed"]),
  url: z.string().optional(),
  externalId: z.string().optional(),
  note: z.string().optional(),
  error: z.string().optional(),
});

export function registerSocialPosts() {
  const base = { version: "1", implementation: backendImplementationDigest(), domain: "social-post", policy };
  registerAction({
    ...base,
    id: "social-post.inspect",
    effect: "read",
    executionKinds: ["api", "agent", "module", "work"],
    idempotency: "none",
    description:
      "Check a proposed social post and return all destination rules, incompatibilities and delivery method. Pass {} for requirements. Only marketing uploads owned by this person are allowed.",
    inputSchema: json(postSchema),
    outputSchema: json(checked),
    execute: async (ctx, _, input) => inspectPost(principal(ctx), input),
  });
  registerAction({
    ...base,
    id: "social-post.draft.read",
    effect: "read",
    executionKinds: ["api", "agent", "module", "work"],
    idempotency: "none",
    description: "Read the current person's private social draft for a flow slot. Revision zero means empty.",
    inputSchema: json(z.object({ slot }).strict()),
    outputSchema: json(draft),
    execute: async (ctx, _, input) => {
      const auth = principal(ctx),
        key = slot.parse(input.slot);
      const row = (await crmViewStore()
        .prepare("SELECT revision,post_json FROM social_post_drafts WHERE organization_id=? AND user_id=? AND slot=?")
        .get(auth.orgId, auth.userId, key)) as { revision: number; post_json: string } | undefined;
      return {
        slot: key,
        revision: Number(row?.revision || 0),
        post: postSchema.parse(row ? JSON.parse(row.post_json) : {}),
      };
    },
  });
  registerAction({
    ...base,
    id: "social-post.draft.save",
    effect: "write",
    executionKinds: ["api", "module", "work"],
    idempotency: "required",
    description: "Save the person's own draft with revision checking. Does not publish or schedule.",
    inputSchema: json(draft),
    outputSchema: json(draft),
    validateInput: (i) => {
      draft.parse(i);
    },
    execute: async (ctx, _, input) => {
      const auth = principal(ctx),
        value = draft.parse(input),
        { post } = await inspectPost(auth, value.post);
      const args = [auth.orgId, auth.userId, value.slot];
      const db = crmViewStore();
      const result =
        value.revision === 0
          ? await db
              .prepare(
                "INSERT INTO social_post_drafts (organization_id,user_id,slot,post_json,revision) VALUES (?,?,?,?,1) ON CONFLICT DO NOTHING",
              )
              .run(...args, JSON.stringify(post))
          : await db
              .prepare(
                "UPDATE social_post_drafts SET post_json=?,revision=revision+1 WHERE organization_id=? AND user_id=? AND slot=? AND revision=?",
              )
              .run(JSON.stringify(post), ...args, value.revision);
      if (!result.changes) throw conflict("social_post_changed", "Your draft changed elsewhere. Reopen it before saving.");
      return { ...value, revision: value.revision + 1 };
    },
  });
  registerAction({
    ...base,
    id: "social-post.publish",
    effect: "external",
    executionKinds: ["api", "module", "work"],
    idempotency: "required",
    description:
      "Publish a ready post now to each selected network the organization has connected. Networks without a connection come back as manual, for the person to share.",
    inputSchema: json(z.object({ post: postSchema }).strict()),
    outputSchema: json(z.object({ outcomes: z.array(outcome) })),
    validateInput: (i) => {
      z.object({ post: postSchema }).strict().parse(i);
    },
    execute: async (ctx, _, input) => ({ outcomes: (await sharePost(principal(ctx), input.post)).outcomes }),
  });
  registerAction({
    ...base,
    id: "social-post.schedule",
    effect: "write",
    executionKinds: ["api", "module", "work"],
    idempotency: "required",
    description: "Schedule a manual publishing reminder on the Marketing calendar. No network receives a post.",
    inputSchema: json(plan),
    outputSchema: json(z.object({ id: z.string(), event_id: z.string(), delivery: z.literal("manual") })),
    validateInput: (i) => {
      plan.parse(i);
    },
    execute: async (ctx, _, input) => {
      const auth = principal(ctx),
        value = plan.parse(input);
      const post = await requireReadyPost(auth, value.post);
      const item = await createScheduleAction(auth, {
        type_id: "marketing_post",
        audience: { kind: "none" },
        input: { post },
        label: (post.title || post.text || "Social post").replace(/\s+/g, " ").slice(0, 120),
        start_at: value.start_at,
        time_zone: value.time_zone,
      });
      return { id: item.id, event_id: item.event_id, delivery: "manual" };
    },
  });
}
