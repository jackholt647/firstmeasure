import type { PlatformAuthContext } from "../platform/auth.js";
import { readMediaFile } from "../platform/storage.js";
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
    return { channel, connected: status.connected === true, account: status.account || "", reconnect: status.reconnect === true };
  }));
}

export type ChannelOutcome =
  | { channel: string; delivery: "published"; url?: string; externalId: string; note?: string }
  | { channel: string; delivery: "manual" }
  | { channel: string; delivery: "failed"; error: string };

/**
 * Posts to every selected channel that is connected, one at a time, and says which are left to share by hand. A
 * channel that fails is reported, never retried here, so the other channels' posts are not repeated.
 */
export async function publishToConnected(ctx: PublisherContext, post: Post, assets: Asset[], readFile = readMediaFile): Promise<ChannelOutcome[]> {
  const files = assets.map(asset => ({ ...asset, read: async () => {
    const file = await readFile(ctx.orgId, asset.id);
    return { bytes: file.bytes, contentType: file.contentType, fileName: file.fileName };
  } }));
  const outcomes: ChannelOutcome[] = [];
  for (const channel of post.channels) {
    const publisher = await socialPublisher(channel).catch(() => null);
    const status = publisher ? await publisher.status(ctx).catch(() => ({ connected: false })) : { connected: false };
    if (!publisher || !status.connected) { outcomes.push({ channel, delivery: "manual" }); continue; }
    try {
      const result = await publisher.publish(ctx, post, files);
      outcomes.push({ channel, delivery: "published", externalId: String(result.externalId), ...(result.url ? { url: result.url } : {}), ...(result.note ? { note: result.note } : {}) });
    } catch (error) {
      outcomes.push({ channel, delivery: "failed", error: String((error as Error)?.message || "The network refused the post.").slice(0, 300) });
    }
  }
  return outcomes;
}
