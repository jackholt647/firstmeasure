import { conflict, PlatformError } from "../../platform/errors.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { registerSocialPublisher, type PublishResult } from "../../social/publishers.js";
import type { Asset, Post } from "../../social/posts.js";
import { appAccessToken } from "../provider-apps.js";
import type { Obj } from "../contracts.js";
import { graph, MetaReconnect } from "./graph.js";
import { markMetaReconnect, markThreadsReconnect, metaTarget, pageToken, threadsTarget } from "./connection.js";
import { socialMediaUrl } from "./media-links.js";

// Facebook, Instagram and Threads publishers (social/publishers.ts). Each posts the text, photos or video that
// social/posts.ts already checked. Media go by URL (media-links.ts): Meta's servers fetch them.

const text = (value: unknown) => String(value ?? "").trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** How long to wait for Instagram or Threads to finish a container (a video can take a minute). Tests shorten it. */
export const META_WAIT = { attempts: 40, intervalMs: 3000 };

const caption = (post: Post) => [post.title, post.text].filter(Boolean).join("\n\n");

async function guarded<T>(onReconnect: () => Promise<void>, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MetaReconnect) {
      await onReconnect();
      throw conflict("meta_reconnect", "Meta no longer accepts FirstMate's sign-in. Reconnect in Settings › Connections.");
    }
    if (error instanceof PlatformError) throw error;
    throw conflict("meta_unavailable", "Meta could not be reached. Try again in a few minutes.");
  }
}

async function waitFinished(host: "facebook" | "threads", container: string, token: string) {
  const field = host === "threads" ? "status" : "status_code";
  for (let i = 0; i < META_WAIT.attempts; i++) {
    const state = text((await graph(host, "GET", container, { fields: field }, token))[field]);
    if (state === "FINISHED" || state === "PUBLISHED") return;
    if (state === "ERROR" || state === "EXPIRED") throw conflict("meta_media", "Meta could not use this photo or video. Check its format and try again.");
    await sleep(META_WAIT.intervalMs);
  }
  throw conflict("meta_media_slow", "Meta is still processing the video. Try again in a few minutes.");
}

// ── Facebook Page ─────────────────────────────────────────────────────────────

export async function publishFacebook(ctx: PlatformAuthContext, post: Post, assets: Asset[]): Promise<PublishResult> {
  const target = await metaTarget(ctx.orgId);
  if (!target.ready) throw conflict("meta_not_connected", "Connect a Facebook Page in Settings › Connections first.");
  return guarded(() => markMetaReconnect(ctx.orgId, target.key), async () => {
    const token = await pageToken(ctx.orgId, target.key, target.pageId);
    const message = caption(post);
    const video = assets.find((a) => a.type === "video/mp4");
    if (video) {
      const body = await graph("video", "POST", `${target.pageId}/videos`, { file_url: socialMediaUrl(ctx.orgId, video.id), description: post.text, ...(post.title ? { title: post.title } : {}) }, token);
      const id = text(body.id);
      return { externalId: id, url: `https://www.facebook.com/${target.pageId}/videos/${id}` };
    }
    const attached: string[] = [];
    for (const photo of assets) {
      const body = await graph("facebook", "POST", `${target.pageId}/photos`, { url: socialMediaUrl(ctx.orgId, photo.id), published: "false" }, token);
      attached.push(text(body.id));
    }
    const params: Record<string, string> = message ? { message } : {};
    attached.forEach((id, i) => { params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
    const body = await graph("facebook", "POST", `${target.pageId}/feed`, params, token);
    const id = text(body.id);
    return { externalId: id, url: `https://www.facebook.com/${id}` };
  });
}

// ── Instagram (the professional account linked to the Page) ─────────────────

export async function publishInstagram(ctx: PlatformAuthContext, post: Post, assets: Asset[]): Promise<PublishResult> {
  const target = await metaTarget(ctx.orgId);
  if (!target.ready || !target.instagramId) throw conflict("instagram_not_connected", "Link an Instagram professional account to the connected Facebook Page first.");
  return guarded(() => markMetaReconnect(ctx.orgId, target.key), async () => {
    const token = await pageToken(ctx.orgId, target.key, target.pageId);
    const ig = target.instagramId, words = caption(post);
    const item = (a: Asset, child: boolean): Record<string, string> =>
      a.type === "video/mp4"
        ? { media_type: child ? "VIDEO" : "REELS", video_url: socialMediaUrl(ctx.orgId, a.id) }
        : { image_url: socialMediaUrl(ctx.orgId, a.id) };
    let container: string;
    if (assets.length === 1) {
      container = text((await graph("facebook", "POST", `${ig}/media`, { ...item(assets[0]!, false), caption: words }, token)).id);
    } else {
      const children: string[] = [];
      for (const a of assets) {
        const child = text((await graph("facebook", "POST", `${ig}/media`, { ...item(a, true), is_carousel_item: "true" }, token)).id);
        if (a.type === "video/mp4") await waitFinished("facebook", child, token);
        children.push(child);
      }
      container = text((await graph("facebook", "POST", `${ig}/media`, { media_type: "CAROUSEL", children: children.join(","), caption: words }, token)).id);
    }
    await waitFinished("facebook", container, token);
    const id = text((await graph("facebook", "POST", `${ig}/media_publish`, { creation_id: container }, token)).id);
    const link = text((await graph("facebook", "GET", id, { fields: "permalink" }, token).catch(() => ({} as Obj))).permalink);
    return { externalId: id, ...(link ? { url: link } : {}) };
  });
}

// ── Threads ───────────────────────────────────────────────────────────────────

export async function publishThreads(ctx: PlatformAuthContext, post: Post, assets: Asset[]): Promise<PublishResult> {
  const target = await threadsTarget(ctx.orgId);
  if (!target.ready) throw conflict("threads_not_connected", "Connect Threads in Settings › Connections first.");
  return guarded(() => markThreadsReconnect(ctx.orgId, target.key), async () => {
    let token: string;
    try { token = await appAccessToken(ctx.orgId, "threads", target.key); }
    catch { throw new MetaReconnect("threads token"); }
    const user = target.userId, words = caption(post);
    const item = (a: Asset): Record<string, string> =>
      a.type === "video/mp4" ? { media_type: "VIDEO", video_url: socialMediaUrl(ctx.orgId, a.id) } : { media_type: "IMAGE", image_url: socialMediaUrl(ctx.orgId, a.id) };
    let container: string;
    if (assets.length > 1) {
      const children: string[] = [];
      for (const a of assets) {
        const child = text((await graph("threads", "POST", `${user}/threads`, { ...item(a), is_carousel_item: "true" }, token)).id);
        await waitFinished("threads", child, token);
        children.push(child);
      }
      container = text((await graph("threads", "POST", `${user}/threads`, { media_type: "CAROUSEL", children: children.join(","), text: words }, token)).id);
    } else {
      container = text((await graph("threads", "POST", `${user}/threads`, { ...(assets[0] ? item(assets[0]) : { media_type: "TEXT" }), text: words }, token)).id);
    }
    await waitFinished("threads", container, token);
    const id = text((await graph("threads", "POST", `${user}/threads_publish`, { creation_id: container }, token)).id);
    const link = text((await graph("threads", "GET", id, { fields: "permalink" }, token).catch(() => ({} as Obj))).permalink);
    return { externalId: id, ...(link ? { url: link } : {}) };
  });
}

registerSocialPublisher("facebook", {
  app: "meta",
  async status(ctx) {
    const t = await metaTarget(ctx.orgId);
    if (t.ready) return { connected: true, account: t.pageName };
    return { connected: false, reconnect: t.account?.status === "reconnect" };
  },
  publish: publishFacebook,
});
registerSocialPublisher("instagram", {
  app: "meta",
  async status(ctx) {
    const t = await metaTarget(ctx.orgId);
    if (t.ready && t.instagramId) return { connected: true, account: t.instagramUsername ? `@${t.instagramUsername}` : t.pageName };
    return { connected: false, reconnect: t.account?.status === "reconnect" };
  },
  publish: publishInstagram,
});
registerSocialPublisher("threads", {
  app: "threads",
  async status(ctx) {
    const t = await threadsTarget(ctx.orgId);
    if (t.ready) return { connected: true, account: t.username ? `@${t.username}` : "Threads" };
    return { connected: false, reconnect: t.account?.status === "reconnect" };
  },
  publish: publishThreads,
});
