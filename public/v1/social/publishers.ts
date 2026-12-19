import type { PlatformAuthContext } from "../platform/auth.js";
import { readMediaFile } from "../platform/storage.js";
import { read as readObject, save as saveObject } from "../integrations/storage.js";
import type { Asset, Post } from "./posts.js";

// Social publishers (docs/architecture/social-posts.md, "Connected networks").
//
// A network that FirstMate can post to for an organization registers a publisher for its channel. Each publisher lives
// in its own file, `social/publishers/<channel>.ts`, which calls `registerSocialPublisher` when it is imported; this
// module loads that file the first time the channel is asked about, so adding a network touches no shared list.
// A channel without a publisher, or whose publisher says it is not connected, stays manual: the person shares it.

export type PublisherContext = PlatformAuthContext;
export type PublisherStatus = {
  connected: boolean;
  /** The Page, profile or account posts go to, as the person would recognise it. */
  account?: string;
  /** The connection exists but its sign-in must be renewed before it can post. */
  reconnect?: boolean;
  /** Signed in but an account still has to be chosen; or connected and the last post was refused. */
  issue?: "choose" | "error";
};
/** An upload the post carries, already checked by `inspectPost`; `read` gives its original bytes. */
export type PublisherAsset = Asset & { read(): Promise<{ bytes: Buffer; contentType: string; fileName: string }> };
export type PublishResult = { url?: string; externalId: string; note?: string };
export type SocialPublisher = {
  /** The provider app it signs in through (integrations/provider-apps.ts). */
  app: string;
  status(ctx: PublisherContext): Promise<PublisherStatus>;
  publish(ctx: PublisherContext, post: Post, assets: PublisherAsset[]): Promise<PublishResult>;
};

const registry = new Map<string, SocialPublisher>();
const loading = new Map<string, Promise<void>>();

export function registerSocialPublisher(channel: string, publisher: SocialPublisher) {
  registry.set(channel, publisher);
}

/** The channel's publisher, loading `publishers/<channel>.js` once; null when the channel has none. */
export async function socialPublisher(channel: string): Promise<SocialPublisher | null> {
  if (!/^[a-z]{1,20}$/.test(channel)) return null;
  if (!registry.has(channel)) {
    if (!loading.has(channel))
      loading.set(channel, import(`./publishers/${channel}.js`).then(() => undefined, (error: { code?: string }) => {
        if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
      }));
    await loading.get(channel);
  }
  return registry.get(channel) || null;
}

/** Whether each channel posts through a connection; any failure to read a status reads as not connected. */
export async function publisherStatuses(ctx: PublisherContext, channels: readonly string[]) {
  return Promise.all(channels.map(async channel => {
    const publisher = await socialPublisher(channel).catch(() => null);
    const status: PublisherStatus = publisher ? await publisher.status(ctx).catch(() => ({ connected: false })) : { connected: false };
    return { channel, connected: status.connected === true, account: status.account || "", reconnect: status.reconnect === true, ...(status.issue ? { issue: status.issue } : {}) };
  }));
}

export type ChannelOutcome =
  | { channel: string; delivery: "published"; url?: string; externalId: string; note?: string }
  | { channel: string; delivery: "manual" }
  | { channel: string; delivery: "failed"; error: string };

/** Where a run's result per channel is kept, so a run picked up again never posts twice (integration_objects). */
const DELIVERY_KIND = "social-delivery";
const UNFINISHED = "An earlier try at this post stopped part way. Check the account before sharing it, so it is not posted twice.";

/**
 * Posts to every selected channel that is connected, one at a time, and says which are left to share by hand. A
 * channel that fails is reported, never retried here, so the other channels' posts are not repeated. With a `runKey`
 * (a scheduled run), each channel's result is recorded under it before and after posting: the same run again returns
 * what was recorded, and a channel whose try never finished is reported failed rather than posted again.
 */
export async function publishToConnected(ctx: PublisherContext, post: Post, assets: Asset[], readFile = readMediaFile, runKey = ""): Promise<ChannelOutcome[]> {
  const files = assets.map(asset => ({ ...asset, read: async () => {
    const file = await readFile(ctx.orgId, asset.id);
    return { bytes: file.bytes, contentType: file.contentType, fileName: file.fileName };
  } }));
  const outcomes: ChannelOutcome[] = [];
  for (const channel of post.channels) {
    const key = runKey ? `${runKey}:${channel}`.slice(0, 200) : "";
    if (key) {
      const prior = await readObject(ctx.orgId, DELIVERY_KIND, key);
      if (prior) { outcomes.push((prior.outcome as ChannelOutcome | undefined) || { channel, delivery: "failed", error: UNFINISHED }); continue; }
    }
    const publisher = await socialPublisher(channel).catch(() => null);
    const status: PublisherStatus = publisher ? await publisher.status(ctx).catch(() => ({ connected: false })) : { connected: false };
    if (!publisher || !status.connected) { outcomes.push({ channel, delivery: "manual" }); continue; }
    let claim = 0;
    if (key) {
      const claimed = await saveObject(ctx.orgId, DELIVERY_KIND, key, { channel, state: "posting", at: new Date().toISOString() }, 0).catch(() => null);
      if (!claimed) { outcomes.push({ channel, delivery: "failed", error: UNFINISHED }); continue; }
      claim = Number(claimed.revision);
    }
    let outcome: ChannelOutcome;
    try {
      const result = await publisher.publish(ctx, post, files);
      outcome = { channel, delivery: "published", externalId: String(result.externalId), ...(result.url ? { url: result.url } : {}), ...(result.note ? { note: result.note } : {}) };
    } catch (error) {
      outcome = { channel, delivery: "failed", error: String((error as Error)?.message || "The network refused the post.").slice(0, 300) };
    }
    if (key) await saveObject(ctx.orgId, DELIVERY_KIND, key, { channel, state: "done", outcome, at: new Date().toISOString() }, claim).catch(() => undefined);
    outcomes.push(outcome);
  }
  return outcomes;
}
