import { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { conflict, notFound } from "../../platform/errors.js";
import { id as newId, list, read, save, now, db } from "../storage.js";
import {
  appAccessToken, appSecrets, beginAppAuthorization, connectionContext, forgetAppConnection, providerAppConfig,
  saveConnectionContext, storeAppSecrets, type AppConnectionConsumer,
} from "../provider-apps.js";
import type { Obj } from "../contracts.js";
import { graph, MetaReconnect } from "./graph.js";

// Meta connections (docs/architecture/meta-connections.md). One per organization for Facebook (a Page, and the
// Instagram professional account linked to it) and one for Threads (a Threads profile). Tokens are in the connection
// vault (provider-apps.ts), Page tokens beside the person's; the chosen Page, Instagram account and Threads profile
// are each connection's account context. Everything is keyed by organization and connection.

export const META_KIND = "meta";
export const THREADS_KIND = "threads";
const META_RECORD = "meta-account";
const THREADS_RECORD = "threads-account";
export const CAPABILITY = "crm.views";
export const PERMISSION = "manage_company_settings";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});

type Page = { id: string; name: string; instagram?: { id: string; username: string } };

async function current(org: string, record: string) {
  return (await list(org, record)).find((a) => a.status !== "disconnected") || null;
}
async function patch(org: string, record: string, key: string, changes: Obj) {
  return db().transaction(async () => {
    const row = await read(org, record, key);
    if (!row) throw notFound("meta_missing", "This connection is not set up.");
    const { id: _id, revision, ...rest } = row;
    return save(org, record, key, { ...rest, ...changes }, Number(revision));
  }, `${org}:${record}:${key}`);
}

export function publicMeta(a: Obj) {
  return {
    id: text(a.id), revision: Number(a.revision || 0), status: text(a.status),
    pages: (Array.isArray(a.pages) ? a.pages : []).map(object).map((p) => ({ id: text(p.id), name: text(p.name), instagram: p.instagram ? { username: text(object(p.instagram).username) } : null })),
    pageId: text(a.pageId), pageName: text(a.pageName), instagramUsername: text(a.instagramUsername), leads: a.leads === true,
    signedInAs: text(a.signedInAs), connectedAt: text(a.connectedAt), lastError: text(a.lastError),
  };
}
export function publicThreads(a: Obj) {
  return { id: text(a.id), revision: Number(a.revision || 0), status: text(a.status), username: text(a.username), connectedAt: text(a.connectedAt), lastError: text(a.lastError) };
}

export async function metaState(ctx: PlatformAuthContext) {
  const [meta, threads, found, t] = await Promise.all([providerAppConfig("meta"), providerAppConfig("threads"), current(ctx.orgId, META_RECORD), current(ctx.orgId, THREADS_RECORD)]);
  let a = found;
  // A sign-in from before the person's name was kept: look it up once.
  if (a && a.authorizedAt && a.signedInAs === undefined && a.status !== "reconnect") {
    const name = await appAccessToken(ctx.orgId, "meta", text(a.id)).then((token) => graph("facebook", "GET", "me", { fields: "name" }, token)).then((me) => text(me.name).slice(0, 200), () => "");
    a = await patch(ctx.orgId, META_RECORD, text(a.id), { signedInAs: name }).catch(() => found);
  }
  return { configured: { meta: meta.configured, threads: threads.configured }, account: a ? publicMeta(a) : null, threads: t ? publicThreads(t) : null };
}

// ── Facebook and Instagram ──────────────────────────────────────────────────────

export async function connectMeta(ctx: PlatformAuthContext) {
  if (!(await providerAppConfig("meta")).configured) throw conflict("meta_unconfigured", "Signing in to Meta is not configured on this server yet.");
  let a = await current(ctx.orgId, META_RECORD);
  if (!a) a = await save(ctx.orgId, META_RECORD, newId("meta"), { status: "authorizing", connectedBy: ctx.userId, connectedAt: now(), pages: [] }, 0);
  return { account: publicMeta(a), authorizeUrl: (await beginAppAuthorization(ctx, META_KIND, text(a.id))).url };
}

/** Reads the Pages the person manages, each with its token and linked Instagram account, and keeps the tokens. */
async function readPages(org: string, key: string, userToken: string) {
  const out: Page[] = [], tokens: Record<string, string> = {};
  let after = "";
  for (let i = 0; i < 5; i++) {
    const body = await graph("facebook", "GET", "me/accounts", { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100", ...(after ? { after } : {}) }, userToken);
    for (const p of (Array.isArray(body.data) ? body.data : []).map(object)) {
      const id = text(p.id), ig = object(p.instagram_business_account);
      if (!/^\d{1,30}$/.test(id) || !text(p.access_token)) continue;
      tokens[id] = text(p.access_token);
      out.push({ id, name: text(p.name).slice(0, 200), ...(text(ig.id) ? { instagram: { id: text(ig.id), username: text(ig.username).slice(0, 100) } } : {}) });
    }
    after = text(object(object(body.paging).cursors).after);
    if (!after || !object(body.paging).next) break;
  }
  await storeAppSecrets(org, "meta", key, { pages: tokens });
  return out;
}

const chooseSchema = z.object({ pageId: z.string().regex(/^\d{1,30}$/).optional(), leads: z.boolean().optional(), expectedRevision: z.number().int().optional() }).strict();

/** Chooses the Page FirstMate posts as (and its Instagram account), and whether its lead forms come in as leads. */
export async function updateMeta(ctx: PlatformAuthContext, raw: unknown) {
  const input = chooseSchema.parse(raw ?? {});
  const a = await current(ctx.orgId, META_RECORD);
  if (!a) throw notFound("meta_missing", "Meta is not connected.");
  if (input.expectedRevision !== undefined && input.expectedRevision !== Number(a.revision)) throw conflict("integration_revision", "Meta settings changed. Reload before saving.");
  const key = text(a.id);
  const changes: Obj = {};
  let pageId = text(a.pageId);
  if (input.pageId && input.pageId !== pageId) {
    const page = (Array.isArray(a.pages) ? a.pages : []).map(object).find((p) => text(p.id) === input.pageId);
    if (!page) throw conflict("meta_page", "Choose one of the Pages you allowed FirstMate to use.");
    const ig = object(page.instagram);
    Object.assign(changes, { pageId: input.pageId, pageName: text(page.name), instagramId: text(ig.id), instagramUsername: text(ig.username), status: "connected", lastError: "" });
    if (a.leads === true && pageId) await subscribeLeads(ctx.orgId, key, pageId, false).catch(() => undefined);
    pageId = input.pageId;
    const before = await connectionContext(ctx.orgId, "meta", key);
    await saveConnectionContext(ctx.orgId, "meta", META_KIND, key, { ...(text(before?.metaUserId) ? { metaUserId: text(before!.metaUserId) } : {}), pageId, ...(text(ig.id) ? { instagramId: text(ig.id) } : {}) });
  }
  const leads = input.leads ?? a.leads === true;
  if (input.leads !== undefined || changes.pageId) {
    if (leads && !pageId) throw conflict("meta_page", "Choose a Page first.");
    // Leads are imported as the person who turns this on (leads.ts), so they must be able to import leads now.
    if (leads && input.leads === true) {
      const { authorizeLeadImport } = await import("../lead-intake.js");
      await authorizeLeadImport(ctx, text(a.leadsBranchId) || "default");
    }
    // Subscribe the Page when lead ads are on; unsubscribe only a Page that was subscribed.
    if (pageId && (leads || (a.leads === true && !changes.pageId))) await subscribeLeads(ctx.orgId, key, pageId, leads);
    changes.leads = leads;
    if (leads) Object.assign(changes, { leadsBranchId: text(a.leadsBranchId) || "default", ...(input.leads === true ? { leadsBy: ctx.userId } : {}) });
  }
  return publicMeta(await patch(ctx.orgId, META_RECORD, key, changes));
}

/** Subscribes (or unsubscribes) FirstMate's app to the Page's lead form submissions. */
async function subscribeLeads(org: string, key: string, pageId: string, on: boolean) {
  const token = await pageToken(org, key, pageId);
  if (on) await graph("facebook", "POST", `${pageId}/subscribed_apps`, { subscribed_fields: "leadgen" }, token);
  else await graph("facebook", "DELETE", `${pageId}/subscribed_apps`, {}, token);
}

export async function authorizeMeta(ctx: PlatformAuthContext) {
  const a = await current(ctx.orgId, META_RECORD);
  if (!a) throw notFound("meta_missing", "Meta is not connected.");
  return beginAppAuthorization(ctx, META_KIND, text(a.id));
}

export async function disconnectMeta(ctx: PlatformAuthContext) {
  const a = await current(ctx.orgId, META_RECORD);
  if (!a) throw notFound("meta_missing", "Meta is not connected.");
  const key = text(a.id);
  if (a.leads === true && text(a.pageId)) await subscribeLeads(ctx.orgId, key, text(a.pageId), false).catch(() => undefined);
  await forgetAppConnection(ctx.orgId, "meta", key);
  await patch(ctx.orgId, META_RECORD, key, { status: "disconnected", disconnectedAt: now(), disconnectedBy: ctx.userId, leads: false });
  return { disconnected: true };
}

/** The chosen Page's token. Kept apart from the person's own token, it does not expire with it. */
export async function pageToken(org: string, key: string, pageId: string) {
  const stored = await appSecrets(org, "meta", key).catch(() => ({} as Obj));
  const token = text(object(stored.pages)[pageId]);
  if (!token) throw new MetaReconnect("no page token");
  return token;
}

/** The organization's Meta connection, ready to post: its Page and Instagram account, or null. */
export async function metaTarget(org: string) {
  const a = await current(org, META_RECORD);
  if (!a || a.status !== "connected" || !text(a.pageId)) return { account: a, ready: false as const };
  const context = await connectionContext(org, "meta", text(a.id));
  if (text(context?.pageId) !== text(a.pageId)) return { account: a, ready: false as const };
  return { account: a, ready: true as const, key: text(a.id), pageId: text(a.pageId), pageName: text(a.pageName), instagramId: text(a.instagramId), instagramUsername: text(a.instagramUsername) };
}

/** A token stopped working: the row says Reconnect until someone signs in again. */
export async function markMetaReconnect(org: string, key: string) {
  await patch(org, META_RECORD, key, { status: "reconnect", lastError: "Meta no longer accepts FirstMate's sign-in. Reconnect." }).catch(() => undefined);
}

export const metaConsumer: AppConnectionConsumer = {
  app: "meta",
  capability: CAPABILITY,
  permission: PERMISSION,
  async authorized(ctx, connectionId) {
    const a = await read(ctx.orgId, META_RECORD, connectionId);
    if (!a || a.status === "disconnected") throw notFound("meta_missing", "Meta is not connected.");
    const userToken = await appAccessToken(ctx.orgId, "meta", connectionId);
    const pages = await readPages(ctx.orgId, connectionId, userToken);
    // Who signed in (an app-scoped id), so Meta's deauthorize and data-deletion callbacks find this connection.
    const me = await graph("facebook", "GET", "me", { fields: "id,name" }, userToken).catch(() => ({} as Obj));
    const metaUserId = text(me.id);
    const who = /^\d{1,40}$/.test(metaUserId) ? { metaUserId } : {};
    const kept = pages.find((p) => p.id === text(a.pageId));
    // Signing in again keeps the Page chosen before, when it is still allowed; one Page is chosen for you.
    const page = kept || (pages.length === 1 ? pages[0] : undefined);
    const changes: Obj = { pages, signedInAs: text(me.name).slice(0, 200), authorizedAt: now(), lastError: "", status: page ? "connected" : "choose_page" };
    if (page) {
      Object.assign(changes, { pageId: page.id, pageName: page.name, instagramId: page.instagram?.id || "", instagramUsername: page.instagram?.username || "" });
      await saveConnectionContext(ctx.orgId, "meta", META_KIND, connectionId, { ...who, pageId: page.id, ...(page.instagram ? { instagramId: page.instagram.id } : {}) });
    } else {
      Object.assign(changes, { pageId: "", pageName: "", instagramId: "", instagramUsername: "" });
      await saveConnectionContext(ctx.orgId, "meta", META_KIND, connectionId, { ...who });
    }
    return publicMeta(await patch(ctx.orgId, META_RECORD, connectionId, changes));
  },
  async notified(org, connectionId, events) {
    const { importMetaLeads } = await import("./leads.js");
    await importMetaLeads(org, connectionId, events);
  },
  async revoked(org, connectionId) {
    await patch(org, META_RECORD, connectionId, { status: "disconnected", disconnectedAt: now(), disconnectedBy: "meta", leads: false });
  },
};

// ── Threads ─────────────────────────────────────────────────────────────────────

export async function connectThreads(ctx: PlatformAuthContext) {
  if (!(await providerAppConfig("threads")).configured) throw conflict("threads_unconfigured", "Signing in to Threads is not configured on this server yet.");
  let t = await current(ctx.orgId, THREADS_RECORD);
  if (!t) t = await save(ctx.orgId, THREADS_RECORD, newId("thr"), { status: "authorizing", connectedBy: ctx.userId, connectedAt: now() }, 0);
  return { threads: publicThreads(t), authorizeUrl: (await beginAppAuthorization(ctx, THREADS_KIND, text(t.id))).url };
}
export async function disconnectThreads(ctx: PlatformAuthContext) {
  const t = await current(ctx.orgId, THREADS_RECORD);
  if (!t) throw notFound("threads_missing", "Threads is not connected.");
  await forgetAppConnection(ctx.orgId, "threads", text(t.id));
  await patch(ctx.orgId, THREADS_RECORD, text(t.id), { status: "disconnected", disconnectedAt: now(), disconnectedBy: ctx.userId });
  return { disconnected: true };
}
export async function threadsTarget(org: string) {
  const t = await current(org, THREADS_RECORD);
  if (!t || t.status !== "connected") return { account: t, ready: false as const };
  const context = await connectionContext(org, "threads", text(t.id));
  if (!text(context?.threadsUserId)) return { account: t, ready: false as const };
  return { account: t, ready: true as const, key: text(t.id), userId: text(context!.threadsUserId), username: text(t.username) };
}
export async function markThreadsReconnect(org: string, key: string) {
  await patch(org, THREADS_RECORD, key, { status: "reconnect", lastError: "Threads no longer accepts FirstMate's sign-in. Reconnect." }).catch(() => undefined);
}

export const threadsConsumer: AppConnectionConsumer = {
  app: "threads",
  capability: CAPABILITY,
  permission: PERMISSION,
  async accepts(ctx, connectionId, context) {
    const t = await read(ctx.orgId, THREADS_RECORD, connectionId);
    if (!t || t.status === "disconnected") throw notFound("threads_missing", "Threads is not connected.");
    if (text(t.userId) && text(t.userId) !== text(context.threadsUserId))
      throw conflict("threads_other_profile", "That is a different Threads profile from the one this organization connected. Disconnect first to switch profiles.");
  },
  async authorized(ctx, connectionId, context) {
    const t = await read(ctx.orgId, THREADS_RECORD, connectionId);
    if (!t || t.status === "disconnected") throw notFound("threads_missing", "Threads is not connected.");
    let username = text(t.username);
    try {
      const me = await graph("threads", "GET", "me", { fields: "id,username" }, await appAccessToken(ctx.orgId, "threads", connectionId));
      username = text(me.username).slice(0, 100) || username;
    } catch { /* The name is read again on the next sign-in. */ }
    return publicThreads(await patch(ctx.orgId, THREADS_RECORD, connectionId, { status: "connected", userId: text(context.threadsUserId), username, authorizedAt: now(), lastError: "" }));
  },
  async revoked(org, connectionId) {
    await patch(org, THREADS_RECORD, connectionId, { status: "disconnected", disconnectedAt: now(), disconnectedBy: "threads" });
  },
};

