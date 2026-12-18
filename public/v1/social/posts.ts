import { z } from "zod";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { readMediaMetadata } from "../platform/storage.js";

// Conservative composer limits, not a promise that a network will accept a file.
// Account, codec and rights checks remain with the destination at handoff.
export const networks = ["facebook", "instagram", "tiktok", "google", "youtube", "linkedin", "threads", "x"] as const;
const channel = z.enum(networks);
export const postSchema = z
  .object({
    text: z.string().trim().max(5000).default(""),
    title: z.string().trim().max(100).default(""),
    accounts: z
      .record(
        channel,
        z
          .string()
          .trim()
          .max(100)
          .regex(/^[^\r\n]*$/),
      )
      .optional(),
    channels: z.array(channel).max(networks.length).default([]),
    media_ids: z
      .array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/))
      .max(10)
      .default([]),
    // Per-network choices a connected network uses when it posts (social/publishers/<channel>.ts). Missing means the
    // connection's default. Each network adds its own key.
    options: z
      .object({
        google: z
          .object({
            action: z.enum(["LEARN_MORE", "BOOK", "ORDER", "SHOP", "SIGN_UP", "CALL", "NONE"]).optional(),
            url: z.string().trim().url().max(500).regex(/^https:\/\//).optional(),
          })
          .strict()
          .optional(),
        youtube: z.object({ privacy: z.enum(["public", "unlisted", "private"]).optional() }).strict().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((post, ctx) => {
    for (const k of Object.keys(post.accounts || {}))
      if (!post.channels.includes(k as Network))
        ctx.addIssue({ code: "custom", path: ["accounts", k], message: "Select this destination first." });
    for (const key of ["channels", "media_ids"] as const)
      if (new Set(post[key]).size !== post[key].length)
        ctx.addIssue({ code: "custom", path: [key], message: "Remove duplicates." });
  });
export type Post = z.infer<typeof postSchema>;
type Network = (typeof networks)[number];
type Rule = { name: string; limit: number; photos: number; video: boolean; needsMedia?: boolean; note: string };
export const rules: Record<Network, Rule> = {
  facebook: {
    name: "Facebook",
    limit: 5000,
    photos: 10,
    video: true,
    note: "Choose a company Page. Links can go in the caption.",
  },
  instagram: {
    name: "Instagram",
    limit: 2200,
    photos: 10,
    video: true,
    needsMedia: true,
    note: "Professional account. Use JPEG photos or an MP4 Reel. Caption links are plain text.",
  },
  tiktok: {
    name: "TikTok",
    limit: 2200,
    photos: 10,
    video: true,
    needsMedia: true,
    note: "Choose privacy, interactions and commercial disclosures in TikTok before posting.",
  },
  google: {
    name: "Google Business Profile",
    limit: 1500,
    photos: 1,
    video: false,
    note: "Choose the business location. Use a single photo and omit phone numbers.",
  },
  youtube: {
    name: "YouTube",
    limit: 5000,
    photos: 0,
    video: true,
    needsMedia: true,
    note: "One MP4 and a title. Choose the channel, audience and visibility on YouTube.",
  },
  linkedin: { name: "LinkedIn", limit: 3000, photos: 10, video: true, note: "Publish as a company Page you administer." },
  threads: { name: "Threads", limit: 500, photos: 10, video: true, note: "Choose the company Threads profile." },
  x: {
    name: "X",
    limit: 280,
    photos: 4,
    video: true,
    note: "Standard post. X weighs links and some characters differently. Check the final count there.",
  },
};
export const assetSchema = z.object({
  id: z.string(),
  type: z.enum(["image/jpeg", "image/png", "video/mp4"]),
  name: z.string(),
});
export type Asset = z.infer<typeof assetSchema>;
export const checkSchema = z.object({
  channel,
  name: z.string(),
  limit: z.number(),
  photos: z.number(),
  video: z.boolean(),
  needsMedia: z.boolean(),
  note: z.string(),
  issues: z.array(z.string()),
});
export function assess(post: Post, assets: Asset[]) {
  const videos = assets.filter((a) => a.type === "video/mp4").length,
    photos = assets.length - videos;
  return networks.map((channel) => {
    const rule = rules[channel],
      issues: string[] = [];
    if (!post.text && !assets.length) issues.push("Write a caption or add media.");
    if (rule.needsMedia && !assets.length) issues.push(channel === "youtube" ? "Add a video." : "Add a photo or video.");
    if (photos > rule.photos)
      issues.push(rule.photos ? "Use at most " + rule.photos + " photo(s)." : "Replace photos with a video.");
    if (videos && !rule.video) issues.push("Remove the video.");
    if (videos > 1 || (videos && photos)) issues.push("Use one video or a set of photos.");
    if (channel === "instagram" && assets.some((a) => a.type === "image/png")) issues.push("Use JPEG instead of PNG.");
    if (channel === "youtube") {
      if (!post.title) issues.push("Add a video title.");
      if (/[<>]/.test(post.title + post.text)) issues.push("Remove angle brackets.");
      if (Buffer.byteLength(post.text) > 5000) issues.push("Keep the description within 5,000 UTF-8 bytes.");
    }
    if ([...post.text].length > rule.limit) issues.push("Shorten the caption to " + rule.limit + " characters.");
    return { channel, ...rule, needsMedia: !!rule.needsMedia, issues };
  });
}
export function assertPlanner(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, "manage_projects"))
    throw forbidden("schedule_post_denied", "You need permission to manage projects to plan a post.");
}
export async function inspectPost(ctx: PlatformAuthContext, value: unknown, read = readMediaMetadata) {
  assertPlanner(ctx);
  const post = postSchema.parse(value);
  const assets = await Promise.all(
    post.media_ids.map(async (id) => {
      const m = await read(ctx.orgId, id);
      const owner = m.owner as Record<string, unknown> | undefined;
      const meta = m.metadata as Record<string, unknown> | undefined;
      if (
        meta?.uploaded_by_user_id !== ctx.userId ||
        m.deleted_at ||
        m.trashed_at ||
        m.in_trash ||
        meta.deleted_at ||
        meta.trashed_at ||
        meta.in_trash ||
        m.organization_id !== ctx.orgId ||
        m.id !== id ||
        owner?.type !== "user" ||
        owner.id !== ctx.userId ||
        owner.slot !== "social_post"
      )
        throw forbidden("social_media_denied", "Choose your own marketing uploads.");
      return assetSchema.parse({ id, type: m.content_type, name: m.file_name });
    }),
  );
  const checks = assess(post, assets);
  const ready = !!post.channels.length && checks.every((c) => !post.channels.includes(c.channel) || !c.issues.length);
  // Which networks post through a connection (social/publishers.ts); the rest are shared by hand.
  const { publisherStatuses } = await import("./publishers.js");
  const connections = await publisherStatuses(ctx, networks);
  return { post, assets, checks, ready, delivery: "manual" as const, connections };
}

/**
 * Shares a ready post: connected channels publish through their publisher, the rest come back as manual. Used by the
 * scheduled post runner and `social-post.publish`.
 */
/** Posts to the connected channels; `runKey` (a scheduled run) makes the same run never post a channel twice. */
export async function sharePost(ctx: PlatformAuthContext, value: unknown, runKey = "") {
  const result = await inspectPost(ctx, value);
  if (!result.ready)
    throw badRequest("social_post_incompatible", "Choose a destination and fix the highlighted requirements.");
  const { publishToConnected } = await import("./publishers.js");
  return { post: result.post, outcomes: await publishToConnected(ctx, result.post, result.assets, undefined, runKey) };
}
export async function requireReadyPost(ctx: PlatformAuthContext, value: unknown) {
  const result = await inspectPost(ctx, value);
  if (!result.ready)
    throw badRequest("social_post_incompatible", "Choose a destination and fix the highlighted requirements.");
  return result.post;
}
export function handoff(post: Post, orgId: string, failures: { channel: string; error: string }[] = []) {
  return [
    ...failures.map((f) => rules[f.channel as Network]?.name + " did not take the post: " + f.error),
    post.title,
    post.text,
    "Where: " +
      post.channels.map((k) => rules[k].name + (post.accounts?.[k] ? " (" + post.accounts[k] + ")" : "")).join(", "),
    ...post.media_ids.map(
      (id) =>
        "/v1/platform/organizations/" +
        encodeURIComponent(orgId) +
        "/media/" +
        encodeURIComponent(id) +
        "/file?variant=original",
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}
