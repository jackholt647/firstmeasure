import { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, conflict, notFound, PlatformError } from "../../platform/errors.js";
import { id as newId, list, read, save, now } from "../storage.js";
import { appAccessToken, beginAppAuthorization, connectionContext, forgetAppConnection, providerAppConfig, saveConnectionContext, type AppConnectionConsumer } from "../provider-apps.js";
import { requestExternal } from "../transport.js";
import type { Obj } from "../contracts.js";
import type { Post } from "../../social/posts.js";
import type { PublisherAsset, PublishResult, SocialPublisher } from "../../social/publishers.js";

// Social accounts (docs/architecture/social-posts.md, "Connected networks"): one account per network per organization,
// signed in through FirstMate's provider app for that network (provider-apps.ts). The record keeps what the person
// chose (the LinkedIn Page, the X or TikTok account); tokens are in the connection vault and the chosen account is the
// connection's account context, so nothing here is shared with another organization.
//
// Each network is a small module (linkedin.ts, x.ts, tiktok.ts) that lists the accounts a sign-in can post as and
// publishes a post. Its publisher (social/publishers/<channel>.ts) is `socialAccountPublisher(channel)`.

export const SOCIAL_KIND = "social-account";
export const CAPABILITY = "platform.connections";
export const PERMISSION = "manage_company_settings";

export type AccountChoice = { id: string; name: string; url?: string };
export type NetworkConnection = { org: string; connectionId: string; token: string; account: AccountChoice; context: Obj };
export type SocialNetwork = {
  channel: string;
  app: string;
  name: string;
  /** What a person posts as, in a sentence: "a company Page", "an account". */
  accountNoun: string;
  /** Shown beside the connection while it applies (an app TikTok has not audited posts privately). */
  limits?(): Promise<string>;
  /** The accounts the signed-in person can post as. */
  accounts(token: string, context: Obj): Promise<AccountChoice[]>;
  publish(connection: NetworkConnection, post: Post, assets: PublisherAsset[]): Promise<PublishResult>;
};

const NETWORKS: Record<string, () => Promise<SocialNetwork>> = {
  linkedin: async () => (await import("./linkedin.js")).linkedin,
  x: async () => (await import("./x.js")).x,
  tiktok: async () => (await import("./tiktok.js")).tiktok,
};
export const SOCIAL_CHANNELS = Object.keys(NETWORKS);

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};

export async function network(channel: string) {
  const load = NETWORKS[channel];
  if (!load) throw notFound("social_network", "FirstMate does not post to this network for you yet.");
  return load();
}

// ── Outside requests ─────────────────────────────────────────────────────────────────────────────────────────────
// Every network module calls the network through `socialHttp`, so tests replace the network with faked answers.

export type HttpOptions = { method?: string; headers?: Record<string, string>; body?: string | Buffer; timeoutMs?: number };
export type HttpResponse = { status: number; headers: Record<string, unknown>; body: string };
type Http = (url: string, options: HttpOptions) => Promise<HttpResponse>;
const liveHttp: Http = async (url, options) => {
  const response = await requestExternal(url, { ...options, maxBytes: 2_000_000 });
  return { status: response.status, headers: response.headers as Record<string, unknown>, body: response.body };
};
let http: Http = liveHttp;
export function useSocialHttpForTests(fake: Http | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("Test only.");
  http = fake || liveHttp;
}
export const socialHttp: Http = (url, options) => http(url, options);

/** JSON from a network, or an Error carrying the network's own short reason. */
export async function jsonRequest(name: string, url: string, options: HttpOptions, ok = (status: number) => status >= 200 && status < 300) {
  const response = await socialHttp(url, options);
  let body: Obj = {};
  try { body = response.body ? object(JSON.parse(response.body)) : {}; } catch { /* a non-JSON answer */ }
  if (!ok(response.status)) {
    const reason = text(body.message || object(body.error).message || body.error_description || body.detail || object(Array.isArray(body.errors) ? body.errors[0] : {}).message || body.title);
    if (response.status === 401) throw conflict("oauth_reconnect", `${name} needs you to sign in again.`);
    throw new Error(`${name} refused it${reason ? `: ${reason.slice(0, 200)}` : ` (${response.status})`}.`);
  }
  return { status: response.status, headers: response.headers, body };
}

// ── The organization's account per network ──────────────────────────────────────────────────────────────────────

export async function currentAccount(org: string, channel: string) {
  return (await list(org, SOCIAL_KIND)).find(a => a.channel === channel && a.status !== "disconnected") || null;
}
async function saveAccount(org: string, account: Obj, changes: Obj) {
  const { id: key, revision, ...rest } = account;
  return save(org, SOCIAL_KIND, text(key), { ...rest, ...changes }, Number(revision));
}
function publicAccount(account: Obj) {
  return {
    id: text(account.id), channel: text(account.channel), status: text(account.status),
    accountId: text(account.accountId), accountName: text(account.accountName), accountUrl: text(account.accountUrl),
    choices: Array.isArray(account.choices) ? account.choices : [],
    connectedAt: text(account.connectedAt), connectedBy: text(account.connectedBy), lastError: text(account.lastError),
    lastPostAt: text(account.lastPostAt), lastPostUrl: text(account.lastPostUrl), reconnect: account.reconnect === true,
  };
}

export async function socialState(ctx: PlatformAuthContext, channel: string) {
  const n = await network(channel), config = await providerAppConfig(n.app), account = await currentAccount(ctx.orgId, channel);
  return { channel, name: n.name, accountNoun: n.accountNoun, configured: config.configured, limits: n.limits ? await n.limits() : "", account: account ? publicAccount(account) : null };
}

/** Starts (or restarts) signing in; one account per network per organization. */
export async function connectSocial(ctx: PlatformAuthContext, channel: string) {
  const n = await network(channel), config = await providerAppConfig(n.app);
  if (!config.configured) throw conflict("social_unconfigured", `Signing in to ${n.name} is not set up on this server yet.`);
  let account = await currentAccount(ctx.orgId, channel);
  if (!account) account = await save(ctx.orgId, SOCIAL_KIND, newId(`soc_${channel}`), { channel, status: "authorizing", connectedBy: ctx.userId, connectedAt: now() }, 0);
  const { url } = await beginAppAuthorization(ctx, `social_${channel}`, text(account.id));
  return { account: publicAccount(account), authorizeUrl: url };
}

const chooseSchema = z.object({ accountId: z.string().trim().min(1).max(200) }).strict();
/** Picks which of the signed-in person's accounts (a LinkedIn Page) posts go to. */
export async function chooseSocialAccount(ctx: PlatformAuthContext, channel: string, raw: unknown) {
  const input = chooseSchema.parse(raw ?? {}), n = await network(channel);
  const account = await currentAccount(ctx.orgId, channel);
  if (!account) throw notFound("social_missing", `${n.name} is not connected.`);
  const choice = (Array.isArray(account.choices) ? account.choices as Obj[] : []).find(c => text(c.id) === input.accountId);
  if (!choice) throw badRequest("social_account", `Choose one of the ${n.accountNoun}s you signed in with.`);
  return publicAccount(await settle(ctx.orgId, account, n, { id: text(choice.id), name: text(choice.name), url: text(choice.url) }));
}

async function settle(org: string, account: Obj, n: SocialNetwork, choice: AccountChoice) {
  const previous = await connectionContext(org, n.app, text(account.id)) || {};
  await saveConnectionContext(org, n.app, `social_${n.channel}`, text(account.id), { ...previous, accountId: choice.id, accountName: choice.name });
  return saveAccount(org, account, { status: "connected", accountId: choice.id, accountName: choice.name.slice(0, 200), accountUrl: text(choice.url).slice(0, 500), lastError: "", reconnect: false });
}

export async function disconnectSocial(ctx: PlatformAuthContext, channel: string) {
  const n = await network(channel), account = await currentAccount(ctx.orgId, channel);
  if (!account) return { disconnected: true };
  await forgetAppConnection(ctx.orgId, n.app, text(account.id));
  await saveAccount(ctx.orgId, account, { status: "disconnected", disconnectedAt: now(), disconnectedBy: ctx.userId, choices: [] });
  return { disconnected: true };
}

/** The provider-app consumer for `social_<channel>`: after sign-in, list the accounts and keep the one to post as. */
export function socialConsumer(channel: string): AppConnectionConsumer {
  return {
    app: channel,
    capability: CAPABILITY,
    permission: PERMISSION,
    async accepts(ctx, connectionId) {
      const account = await read(ctx.orgId, SOCIAL_KIND, connectionId);
      if (!account || account.status === "disconnected" || account.channel !== channel) throw notFound("social_missing", "This connection was removed. Start again from Settings.");
    },
    async authorized(ctx, connectionId, context) {
      const n = await network(channel);
      const account = await read(ctx.orgId, SOCIAL_KIND, connectionId);
      if (!account || account.status === "disconnected") throw notFound("social_missing", "This connection was removed. Start again from Settings.");
      const choices = (await n.accounts(await appAccessToken(ctx.orgId, n.app, connectionId), context)).slice(0, 50);
      if (!choices.length) {
        await saveAccount(ctx.orgId, account, { status: "authorizing", choices: [], lastError: `You are not an administrator of any ${n.accountNoun} on ${n.name}.` });
        throw conflict("social_no_accounts", `You are not an administrator of any ${n.accountNoun} on ${n.name}.`);
      }
      // Reconnecting keeps the account chosen before when it is still offered; one choice is taken as it is.
      const kept = choices.find(c => c.id === text(account.accountId)) || (choices.length === 1 ? choices[0] : null);
      const updated = await saveAccount(ctx.orgId, account, { choices, status: "choose", authorizedAt: now(), connectedBy: ctx.userId, lastError: "", reconnect: false });
      return publicAccount(kept ? await settle(ctx.orgId, updated, n, kept) : updated);
    },
  };
}

// ── Posting ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The publisher for a network (social/publishers.ts): connected once an account is chosen; posts as it. */
export function socialAccountPublisher(channel: string): SocialPublisher {
  return {
    app: channel,
    async status(ctx) {
      const account = await currentAccount(ctx.orgId, channel);
      if (!account || account.status !== "connected") return { connected: false, ...(account?.status === "choose" ? { issue: "choose" as const } : {}) };
      if (account.reconnect === true) return { connected: false, account: text(account.accountName), reconnect: true };
      return { connected: true, account: text(account.accountName), ...(text(account.lastError) ? { issue: "error" as const } : {}) };
    },
    async publish(ctx, post, assets) {
      const n = await network(channel), account = await currentAccount(ctx.orgId, channel);
      if (!account || account.status !== "connected") throw new Error(`${n.name} is not connected.`);
      const connectionId = text(account.id);
      try {
        const token = await appAccessToken(ctx.orgId, n.app, connectionId);
        const context = await connectionContext(ctx.orgId, n.app, connectionId) || {};
        const result = await n.publish({ org: ctx.orgId, connectionId, token, context, account: { id: text(account.accountId), name: text(account.accountName), url: text(account.accountUrl) } }, post, assets);
        await saveAccount(ctx.orgId, account, { lastPostAt: now(), lastPostUrl: text(result.url), lastError: "" }).catch(() => undefined);
        return result;
      } catch (error) {
        const reconnect = error instanceof PlatformError && error.code === "oauth_reconnect";
        const message = String((error as Error)?.message || `${n.name} did not take the post.`);
        await saveAccount(ctx.orgId, account, { lastError: message.slice(0, 300), ...(reconnect ? { reconnect: true } : {}) }).catch(() => undefined);
        throw new Error(message);
      }
    },
  };
}
