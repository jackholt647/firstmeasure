import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { env } from "../src/config/env.js";
import { badRequest, conflict, forbidden, notFound, PlatformError } from "../platform/errors.js";
import { db, id as newId, read, save, now } from "./storage.js";
import { googleAccountEmail, GOOGLE_EMAIL_SCOPE, GOOGLE_USERINFO,
  appAccessToken, beginAppAuthorization, connectionContext, forgetAppConnection, providerAppConfig, saveConnectionContext,
  type AppConnectionConsumer,
} from "./provider-apps.js";
import type { Obj } from "./contracts.js";

// Google Business Profile and YouTube as social connections (docs/architecture/social-posts.md, "Google Business
// Profile and YouTube"). One of each per organization, signed in through the `google` provider app with only that
// network's scopes. After sign-in the person picks the location or channel; it is the connection's account context.
// Publishing goes through social/publishers/google.ts and youtube.ts.

export type GoogleChannel = "google" | "youtube";
export const CAPABILITY = "crm.views";
export const PERMISSION = "manage_company_settings";
const KIND = "google-social";
export const CONNECTION_KIND: Record<GoogleChannel, string> = { google: "google_business", youtube: "youtube" };
export const SCOPES: Record<GoogleChannel, string[]> = {
  google: ["https://www.googleapis.com/auth/business.manage"],
  youtube: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
};
const NAME: Record<GoogleChannel, string> = { google: "Google Business Profile", youtube: "YouTube" };

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});

/** A sample account stands in for Google on development and test hosts, never production. */
export function samplesAllowed() {
  return !env.isProduction || process.env.GOOGLE_SOCIAL_SAMPLES === "1";
}

// ── Google's APIs ─────────────────────────────────────────────────────────────

export type Choice = { id: string; title: string; detail: string };
type Fetch = typeof globalThis.fetch;
let fetchOverride: Fetch | null = null;
/** Tests answer Google's endpoints themselves. */
export function setGoogleSocialFetchForTests(fetcher: Fetch | null) {
  fetchOverride = fetcher;
}
const http: Fetch = (input, init) => (fetchOverride || globalThis.fetch)(input, init);

function googleReason(body: string) {
  try {
    const error = object(object(JSON.parse(body)).error);
    return text(error.message).slice(0, 240);
  } catch {
    return "";
  }
}
async function call(token: string, url: string, init: RequestInit = {}) {
  const response = await http(url, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(init.headers as Record<string, string> | undefined) } });
  const body = await response.text();
  if (response.status === 401) throw conflict("oauth_reconnect", "Google sign-in expired. Sign in again in Settings › Connections.");
  if (!response.ok) {
    const reason = googleReason(body);
    throw new PlatformError("google_refused", response.status === 403 ? 403 : 409, reason ? `Google said: ${reason}` : `Google refused the request (${response.status}).`);
  }
  return body ? object(JSON.parse(body)) : {};
}

/** Every location the signed-in person manages, across their Business Profile accounts. */
export async function businessLocations(token: string): Promise<Choice[]> {
  const accounts = await call(token, "https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20");
  const out: Choice[] = [];
  for (const account of (Array.isArray(accounts.accounts) ? accounts.accounts : []).map(object)) {
    const accountName = text(account.name);
    if (!/^accounts\/[0-9]+$/.test(accountName)) continue;
    const page = await call(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${accountName}/locations?readMask=name,title,storefrontAddress&pageSize=100`);
    for (const location of (Array.isArray(page.locations) ? page.locations : []).map(object)) {
      const locationId = text(location.name).replace(/^locations\//, "");
      if (!/^[0-9]+$/.test(locationId)) continue;
      const address = object(location.storefrontAddress);
      out.push({ id: `${accountName}/locations/${locationId}`, title: text(location.title) || "Location", detail: [Array.isArray(address.addressLines) ? text(address.addressLines[0]) : "", text(address.locality)].filter(Boolean).join(", ") || text(account.accountName) });
    }
  }
  return out;
}
/** The YouTube channel the sign-in was made for (Google asks which channel during consent). */
export async function youtubeChannels(token: string): Promise<Choice[]> {
  const page = await call(token, "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true");
  return (Array.isArray(page.items) ? page.items : []).map(object).filter((c) => /^[A-Za-z0-9_-]{6,40}$/.test(text(c.id)))
    .map((c) => ({ id: text(c.id), title: text(object(c.snippet).title) || "YouTube channel", detail: text(object(c.snippet).customUrl) }));
}

export const BUTTONS = ["LEARN_MORE", "BOOK", "ORDER", "SHOP", "SIGN_UP", "CALL", "NONE"] as const;
/** A Business Profile post ("What's new"): text, at most one photo, an optional button. */
export async function postToBusinessProfile(token: string, location: string, input: { summary: string; photo?: { url?: string; bytes?: Buffer; contentType?: string }; action?: string; url?: string }) {
  if (!/^accounts\/[0-9]+\/locations\/[0-9]+$/.test(location)) throw conflict("google_location", "Choose the business location again in Settings › Connections.");
  const body: Obj = { languageCode: "en-US", summary: input.summary, topicType: "STANDARD" };
  if (input.action && input.action !== "NONE") {
    if (input.action === "CALL") body.callToAction = { actionType: "CALL" };
    else if (input.url) body.callToAction = { actionType: input.action, url: input.url };
  }
  if (input.photo?.url) body.media = [{ mediaFormat: "PHOTO", sourceUrl: input.photo.url }];
  else if (input.photo?.bytes) {
    // No public address for the photo: upload it to the location first and post the uploaded item.
    const started = await call(token, `https://mybusiness.googleapis.com/v4/${location}/media:startUpload`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const resourceName = text(started.resourceName);
    if (!resourceName) throw conflict("google_refused", "Google did not accept the photo.");
    await call(token, `https://mybusiness.googleapis.com/upload/v1/media/${encodeURIComponent(resourceName)}?upload_type=media`, { method: "POST", headers: { "Content-Type": input.photo.contentType || "image/jpeg" }, body: new Uint8Array(input.photo.bytes) });
    body.media = [{ mediaFormat: "PHOTO", dataRef: { resourceName } }];
  }
  const created = await call(token, `https://mybusiness.googleapis.com/v4/${location}/localPosts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { externalId: text(created.name), url: /^https:\/\//.test(text(created.searchUrl)) ? text(created.searchUrl) : "" };
}

export const PRIVACY = ["public", "unlisted", "private"] as const;
/** Uploads one video with YouTube's resumable upload: a session first, then the bytes. */
export async function uploadToYouTube(token: string, input: { title: string; description: string; privacy: string; bytes: Buffer; contentType: string }) {
  const metadata = { snippet: { title: input.title, description: input.description, categoryId: "22" }, status: { privacyStatus: input.privacy, selfDeclaredMadeForKids: false } };
  const session = await http("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(input.bytes.length), "X-Upload-Content-Type": input.contentType },
    body: JSON.stringify(metadata),
  });
  if (session.status === 401) throw conflict("oauth_reconnect", "Google sign-in expired. Sign in again in Settings › Connections.");
  const location = session.headers.get("location") || "";
  if (!session.ok || !location) {
    const reason = googleReason(await session.text());
    throw conflict("google_refused", reason ? `YouTube said: ${reason}` : `YouTube refused the upload (${session.status}).`);
  }
  // The upload address comes from Google; never send the bytes anywhere else.
  if (new URL(location).origin !== "https://www.googleapis.com") throw conflict("google_refused", "YouTube gave an unexpected upload address.");
  const uploaded = await http(location, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": input.contentType, "Content-Length": String(input.bytes.length) }, body: new Uint8Array(input.bytes) });
  const body = await uploaded.text();
  if (!uploaded.ok) {
    const reason = googleReason(body);
    throw conflict("google_refused", reason ? `YouTube said: ${reason}` : `YouTube refused the upload (${uploaded.status}).`);
  }
  const video = object(JSON.parse(body || "{}"));
  const videoId = text(video.id);
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) throw conflict("google_refused", "YouTube did not return the video.");
  return { externalId: videoId, url: `https://youtu.be/${videoId}`, privacy: text(object(video.status).privacyStatus) };
}

// ── The organization's connection ─────────────────────────────────────────────

export function publicAccount(account: Obj) {
  const channel = text(account.channel) as GoogleChannel;
  return {
    channel, name: NAME[channel], revision: account.revision, mode: account.mode, status: account.status,
    connectedAt: account.connectedAt || "", connectedBy: account.connectedBy || "",
    choices: Array.isArray(account.choices) ? account.choices : [], chosen: account.chosen || null,
    signedInAs: text(account.signedInAs), settings: object(account.settings), lastError: account.lastError || "", reconnect: account.reconnect === true,
    lastPostAt: account.lastPostAt || "", lastPostUrl: account.lastPostUrl || "",
  };
}
const channelSchema = z.enum(["google", "youtube"]);
export function channelOf(value: unknown): GoogleChannel {
  return channelSchema.parse(value);
}
export async function currentAccount(org: string, channel: GoogleChannel) {
  return read(org, KIND, channel);
}
async function saveAccount(org: string, account: Obj, changes: Obj) {
  const { id: key, revision, ...rest } = account;
  return save(org, KIND, text(key), { ...rest, ...changes }, Number(revision));
}

export async function googleSocialState(ctx: PlatformAuthContext, channel: GoogleChannel) {
  const config = await providerAppConfig("google");
  let account = await currentAccount(ctx.orgId, channel);
  // A sign-in from before the account's address was kept: look it up once.
  if (account && account.mode === "google" && account.status !== "authorizing" && account.signedInAs === undefined && account.reconnect !== true)
    account = await saveAccount(ctx.orgId, account, { signedInAs: await signedInAs(ctx.orgId, account) }).catch(() => account);
  return { configured: { oauth: config.configured, redirectUri: config.redirectUri }, samplesAllowed: samplesAllowed(), account: account ? publicAccount(account) : null };
}

const connectSchema = z.object({ mode: z.enum(["google", "sample"]).default("google") }).strict();
export async function connectGoogleSocial(ctx: PlatformAuthContext, channel: GoogleChannel, raw: unknown) {
  const input = connectSchema.parse(raw ?? {});
  if (input.mode === "sample" && !samplesAllowed()) throw forbidden("google_social_samples", "The sample account is for development hosts.");
  if (input.mode === "google" && !(await providerAppConfig("google")).configured) throw conflict("google_social_unconfigured", `Signing in to ${NAME[channel]} is not configured on this server yet.`);
  const existing = await currentAccount(ctx.orgId, channel);
  if (existing && existing.mode === input.mode && input.mode === "google")
    return { account: publicAccount(existing), authorizeUrl: (await beginAppAuthorization(ctx, CONNECTION_KIND[channel], text(existing.connection))).url };
  if (existing) throw conflict("google_social_connected", `Disconnect the current ${NAME[channel]} account first.`);
  const connection = newId(channel === "google" ? "gbp" : "ytc");
  const base: Obj = { channel, mode: input.mode, connection, connectedBy: ctx.userId, connectedAt: now(), settings: {}, choices: [], status: "authorizing" };
  if (input.mode === "sample") {
    const sample = channel === "google" ? { id: "accounts/1/locations/1", title: "Sample location (FirstMate)", detail: "Development only" } : { id: "UCsampleFirstMate", title: "Sample channel (FirstMate)", detail: "Development only" };
    const saved = await save(ctx.orgId, KIND, channel, { ...base, status: "active", choices: [sample], chosen: sample }, 0);
    return { account: publicAccount(saved) };
  }
  const saved = await save(ctx.orgId, KIND, channel, base, 0);
  return { account: publicAccount(saved), authorizeUrl: (await beginAppAuthorization(ctx, CONNECTION_KIND[channel], connection)).url };
}

export async function authorizeGoogleSocial(ctx: PlatformAuthContext, channel: GoogleChannel) {
  const account = await currentAccount(ctx.orgId, channel);
  if (!account) throw notFound("google_social_missing", `${NAME[channel]} is not connected.`);
  if (account.mode !== "google") throw conflict("google_social_sample", "The sample account does not sign in to Google.");
  return beginAppAuthorization(ctx, CONNECTION_KIND[channel], text(account.connection));
}

async function token(org: string, account: Obj) {
  try {
    return await appAccessToken(org, "google", text(account.connection));
  } catch (error) {
    if (error instanceof PlatformError && error.code === "oauth_reconnect") await saveAccount(org, account, { reconnect: true }).catch(() => undefined);
    throw error;
  }
}
/** The Google account this connection is signed in to, or "" when Google does not say. */
async function signedInAs(org: string, account: Obj) {
  return appAccessToken(org, "google", text(account.connection)).then((access) => call(access, GOOGLE_USERINFO)).then(googleAccountEmail, () => "");
}
async function loadChoices(org: string, channel: GoogleChannel, account: Obj) {
  const access = await token(org, account);
  return channel === "google" ? businessLocations(access) : youtubeChannels(access);
}

/** Reads the locations or channels again (after sign-in, or when the person asks). One choice is taken at once. */
export async function refreshChoices(ctx: PlatformAuthContext, channel: GoogleChannel) {
  const account = await currentAccount(ctx.orgId, channel);
  if (!account) throw notFound("google_social_missing", `${NAME[channel]} is not connected.`);
  if (account.mode === "sample") return publicAccount(account);
  let choices: Choice[];
  try {
    choices = await loadChoices(ctx.orgId, channel, account);
  } catch (error) {
    const message = error instanceof PlatformError ? error.message : "Google could not be reached.";
    return publicAccount(await saveAccount(ctx.orgId, (await currentAccount(ctx.orgId, channel))!, { lastError: message, status: account.chosen ? account.status : "choose" }));
  }
  const fresh = (await currentAccount(ctx.orgId, channel))!;
  const keep = fresh.chosen && choices.find((c) => c.id === text(object(fresh.chosen).id));
  const only = !keep && choices.length === 1 ? choices[0]! : null;
  if (only) await saveConnectionContext(ctx.orgId, "google", CONNECTION_KIND[channel], text(fresh.connection), { account: only.id, title: only.title });
  return publicAccount(await saveAccount(ctx.orgId, fresh, { choices, lastError: "", reconnect: false, ...(only ? { chosen: only, status: "active" } : keep ? { status: "active" } : { chosen: null, status: "choose" }) }));
}

const updateSchema = z.object({
  choice: z.string().max(120).optional(),
  settings: z.object({ action: z.enum(BUTTONS).optional(), url: z.union([z.string().trim().url().max(500).regex(/^https:\/\//), z.literal("")]).optional(), privacy: z.enum(PRIVACY).optional() }).strict().optional(),
  expectedRevision: z.number().int().optional(),
}).strict();
export async function updateGoogleSocial(ctx: PlatformAuthContext, channel: GoogleChannel, raw: unknown) {
  const input = updateSchema.parse(raw ?? {});
  const account = await currentAccount(ctx.orgId, channel);
  if (!account) throw notFound("google_social_missing", `${NAME[channel]} is not connected.`);
  if (input.expectedRevision !== undefined && input.expectedRevision !== Number(account.revision)) throw conflict("integration_revision", "These settings changed. Reload before saving.");
  const changes: Obj = {};
  if (input.choice !== undefined) {
    const chosen = (Array.isArray(account.choices) ? account.choices : []).map(object).find((c) => c.id === input.choice);
    if (!chosen) throw badRequest("google_social_choice", channel === "google" ? "Choose one of your locations." : "Choose your channel.");
    if (account.mode === "google") await saveConnectionContext(ctx.orgId, "google", CONNECTION_KIND[channel], text(account.connection), { account: text(chosen.id), title: text(chosen.title) });
    Object.assign(changes, { chosen, status: "active" });
  }
  if (input.settings) {
    const settings = { ...object(account.settings), ...input.settings };
    if (channel === "google" && settings.action && !["NONE", "CALL"].includes(text(settings.action)) && !text(settings.url))
      throw badRequest("google_social_button", "Add the web address the button opens.");
    changes.settings = settings;
  }
  return publicAccount(await saveAccount(ctx.orgId, account, changes));
}

export async function disconnectGoogleSocial(ctx: PlatformAuthContext, channel: GoogleChannel) {
  const account = await currentAccount(ctx.orgId, channel);
  if (!account) return { disconnected: true };
  if (account.mode === "google") await forgetAppConnection(ctx.orgId, "google", text(account.connection)).catch(() => undefined);
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(ctx.orgId, KIND, channel);
  return { disconnected: true };
}

/** The provider-app owner of each kind: asks only this network's scopes; lists the account's choices after sign-in. */
export function googleSocialConsumer(channel: GoogleChannel): AppConnectionConsumer {
  return {
    app: "google",
    capability: CAPABILITY,
    permission: PERMISSION,
    scopes: [...SCOPES[channel], GOOGLE_EMAIL_SCOPE],
    async accepts(ctx, connectionId) {
      const account = await currentAccount(ctx.orgId, channel);
      if (!account || text(account.connection) !== connectionId) throw forbidden("google_social_missing", "Start again from Settings › Connections.");
    },
    async authorized(ctx) {
      const account = await currentAccount(ctx.orgId, channel);
      if (account) await saveAccount(ctx.orgId, account, { status: account.chosen ? "active" : "choose", reconnect: false, lastError: "", signedInAs: await signedInAs(ctx.orgId, account) });
      return { account: await refreshChoices(ctx, channel) };
    },
  };
}

// ── Publishing (social/publishers/google.ts, youtube.ts) ─────────────────────

/** Whether this network posts for the organization, and as what. */
export async function socialStatus(org: string, channel: GoogleChannel) {
  const account = await currentAccount(org, channel);
  if (!account || account.status !== "active" || !account.chosen) return { connected: false, ...(account && account.status !== "authorizing" ? { issue: "choose" as const, ...(text(account.signedInAs) ? { account: text(account.signedInAs) } : {}) } : {}) };
  const title = text(object(account.chosen).title) + (account.mode === "sample" ? " · Sample" : "");
  if (account.mode === "google") {
    const context = await connectionContext(org, "google", text(account.connection));
    if (!text(context?.account)) return { connected: false };
    if (account.reconnect === true) return { connected: false, reconnect: true, account: title };
  }
  return { connected: true, account: title, ...(text(account.lastError) ? { issue: "error" as const } : {}) };
}

/** The account and a current token, or a plain reason this network cannot post now. */
export async function postingAccount(org: string, channel: GoogleChannel) {
  const account = await currentAccount(org, channel);
  if (!account || account.status !== "active" || !account.chosen) throw conflict("google_social_missing", `${NAME[channel]} is not connected.`);
  if (account.mode === "sample") return { account, token: "", target: text(object(account.chosen).id), sample: true };
  const context = await connectionContext(org, "google", text(account.connection));
  const target = text(context?.account);
  if (!target) throw conflict("google_social_missing", `Choose the ${channel === "google" ? "location" : "channel"} in Settings › Connections.`);
  return { account, token: await token(org, account), target, sample: false };
}
export async function recordPost(org: string, channel: GoogleChannel, url: string) {
  const account = await currentAccount(org, channel);
  if (account) await saveAccount(org, account, { lastPostAt: now(), lastPostUrl: url, lastError: "" }).catch(() => undefined);
}
