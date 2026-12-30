import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { registerAction } from "../platform/publication/actions.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { editFeedMessage, feedActionAccess, removeFeedMessage } from "./feed.js";
import { canManageFeed } from "./feed-permissions.js";
import { feedSettingsView, saveFeedPostSettings } from "./feed-groups.js";
import { createTeamPost, pinTeamPost, publishTeamSettingsChange, readTeamPost, readTeamPosts, teamAccess } from "./team-posts.js";
import { readMessageRecord } from "./storage.js";

/**
 * The Team page, published (docs/architecture/feed-views.md, "Team"): the assistant, an app and an outside agent read,
 * write and pin posts as the person, through the page's own functions, so each is refused what the person is refused,
 * and everything but the settings is refused while the company has Team posts off. Comments and reactions are
 * `channels.feed.comment` and `channels.feed.react`, on a post's id.
 */
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
function person(ctx: PublicationContext): PlatformAuthContext {
  if (!ctx.auth?.userId || ctx.auth.orgId !== ctx.organizationId) throw forbidden("action_user_required", "Team posts are read and written as a signed-in person.");
  return ctx.auth;
}
const policy: AccessPolicy = { scopes: ["organization"], permissions: [], capabilities: ["platform.photos_feed"], systemKinds: [], authorize: ctx => { person(ctx); } };
const id = z.string().trim().min(1).max(200).describe("The post's id, from team.posts.read.");
const words = z.string().trim().max(5000).describe("What it says: plain words, with **bold**, lists and links as Markdown.");
const postOut = z.object({ id: z.string(), at: z.string(), by: z.string(), text: z.string(), project_id: z.string(), project: z.string(), automatic: z.boolean(), pinned: z.boolean(), pictures: z.number(), comments: z.number(), reactions: z.array(z.object({ emoji: z.string(), count: z.number() })) }).strict();
const settingsOut = z.object({ enabled: z.boolean(), who_can_post: z.enum(["everyone", "managers"]), automatic: z.array(z.object({ id: z.string(), label: z.string(), on: z.boolean() })) }).strict();

const str = (value: unknown) => String(value ?? "");
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown) => Array.isArray(value) ? value.map(obj) : [];
/** A post in words: an automatic one as the sentence the page shows. */
function view(row: { id: string; at: string; automatic: boolean; project_id: string; pinned: boolean; post: JsonObject }): z.infer<typeof postOut> {
  const post = row.post, auto = obj(post.auto), project = str(obj(post.about).title);
  const said = str(obj(auto.said).text).replace("{person}", str(obj(auto.person).name)).replace("{project}", project), review = str(obj(auto.facts).words);
  return { id: row.id, at: row.at, by: row.automatic ? "" : str(obj(post.author).name), text: row.automatic ? [said, review].filter(Boolean).join(": ") : str(post.text), project_id: row.project_id, project, automatic: row.automatic, pinned: row.pinned,
    pictures: list(post.photos).length + list(post.attachments).filter(file => str(file.content_type).startsWith("image/")).length, comments: Number(post.reply_count) || 0, reactions: list(post.reactions).map(entry => ({ emoji: str(entry.emoji), count: Number(entry.count) || 0 })) };
}
const settingsView = async (orgId: string) => { const { settings, automatic } = await feedSettingsView(orgId); return { enabled: settings.enabled, who_can_post: settings.who_can_post, automatic: automatic.map(entry => ({ id: entry.id, label: entry.label.text, on: entry.on })) }; };
function settingsReader(auth: PlatformAuthContext) { if (!canManageFeed(auth)) throw forbidden("feed_settings_denied", "Only people who manage the Team page can change its settings."); return auth; }

export function registerTeamPublication() {
  const publish = <I extends z.ZodTypeAny, O extends z.ZodTypeAny>(name: string, effect: "read" | "write", description: string, input: I, output: O, run: (auth: PlatformAuthContext, input: z.output<I>, ctx: PublicationContext) => Promise<z.input<O>>) => registerAction({
    id: `team.${name}`, version: "1", domain: "team", implementation: backendImplementationDigest(), effect, description, inputSchema: json(input), outputSchema: json(output), executionKinds: ["api", "agent"], idempotency: effect === "read" ? "none" : "required", policy,
    validateInput: value => { input.parse(value); },
    execute: async (ctx, _target, value) => await run(person(ctx), input.parse(value), ctx) as Record<string, unknown>
  });
  /** Inside one project, only that project's posts. */
  const inReach = (ctx: PublicationContext, projectId: string) => { if (ctx.projectId && projectId !== ctx.projectId) throw forbidden("publication_project_denied", "This post is outside the project context."); };

  publish("posts.read", "read", "Posts on the company's Team page, pinned ones first, then newest first: who wrote each, what it says, the job it is about, and how many comments and reactions it has. `can_post` says whether this person may write one.",
    z.object({ search: z.string().trim().max(200).default(""), project_id: z.string().trim().max(200).optional().describe("Only posts about this job."), limit: z.number().int().min(1).max(50).default(20) }).strict(),
    z.object({ posts: z.array(postOut), can_post: z.boolean() }).strict(),
    async (auth, input, ctx) => {
      const project = ctx.projectId || input.project_id, { rows, pinned } = await readTeamPosts(auth, { limit: input.limit, search: input.search, ...(project ? { projects: [project] } : {}) });
      return { posts: [...pinned, ...rows].map(view), can_post: (await teamAccess(auth)).can_post };
    });
  publish("posts.create", "write", "Write a post on the company's Team page as this person: everyone in the company sees it at once, or, when it is about a job, everyone who sees that job. Write one only when the person asked for it to be posted and has seen its words; to let them look it over first, put it in the page's composer instead. Mentioned people are told. `not_told` names mentioned people who cannot see that job.",
    z.object({ text: words.min(1), project_id: z.string().trim().max(200).optional().describe("The job it is about. Only people who see that job see the post."), media_ids: z.array(z.string().trim().min(1).max(200)).max(40).default([]).describe("Pictures already on that job."), mention_user_ids: z.array(z.string().trim().min(1).max(160)).max(20).default([]).describe("People to mention: write @ and their name in the text too.") }).strict(),
    z.object({ post: postOut, not_told: z.array(z.string()) }).strict(),
    async (auth, input, ctx) => { inReach(ctx, input.project_id || ctx.projectId || ""); const made = await createTeamPost(auth, { ...input, project_id: input.project_id || ctx.projectId || "" }); return { post: view(made.row!), not_told: made.untold.map(user => user.name) }; });
  publish("posts.edit", "write", "Change the words of a post this person wrote.", z.object({ id, text: words.min(1) }).strict(), z.object({ post: postOut }).strict(), async (auth, input, ctx) => {
    await feedActionAccess(auth, "comment_feed"); const row = await readTeamPost(auth, input.id); inReach(ctx, row.project_id);
    if (row.automatic) throw forbidden("feed_post_immutable", "A post made by itself has no words to change.");
    await editFeedMessage(auth, input.id, (await readMessageRecord(auth.orgId, input.id))!, { text: input.text });
    return { post: view(await readTeamPost(auth, input.id)) };
  });
  publish("posts.pin", "write", "Pin a post to the top of the Team page for everyone, or let it go. For people who manage the Team page.", z.object({ id, pinned: z.boolean() }).strict(), z.object({ post: postOut }).strict(),
    async (auth, input, ctx) => { inReach(ctx, (await readTeamPost(auth, input.id)).project_id); return { post: view(await pinTeamPost(auth, input.id, input.pinned)) }; });
  publish("posts.remove", "write", "Remove a post: one's own, or anyone's for people who manage the Team page. Ask first: its comments go with it.", z.object({ id }).strict(), z.object({ removed: z.boolean() }).strict(),
    async (auth, input, ctx) => { inReach(ctx, (await readTeamPost(auth, input.id)).project_id); await removeFeedMessage(auth, input.id); return { removed: true }; });
  publish("settings.read", "read", "The Team page's settings: whether the company has Team posts, who can post, and which things are posted by themselves (a sale won, a job finished).", z.object({}).strict(), settingsOut, async auth => settingsView(settingsReader(auth).orgId));
  publish("settings.save", "write", "Change the Team page's settings; what is not named stays. Turning `enabled` off hides the page, its widget and its posts from everyone and stops new posts; nothing is deleted and turning it on brings all of it back.",
    z.object({ enabled: z.boolean().optional(), who_can_post: z.enum(["everyone", "managers"]).optional().describe("managers: only people who manage the Team page."), automatic: z.record(z.string(), z.boolean()).optional().describe("Ids from team.settings.read, each on or off.") }).strict(), settingsOut,
    async (auth, input) => { const { settings } = await feedSettingsView(settingsReader(auth).orgId); await saveFeedPostSettings(auth, { ...input, revision: settings.revision }); await publishTeamSettingsChange(auth.orgId); return settingsView(auth.orgId); });
}
