import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { runPlatformTask } from "../platform/worker_tasks.js";
import { db, id as newId, list, read, save, now } from "./storage.js";
import { secrets, storeCredentials } from "./credentials.js";
import { requestExternal } from "./transport.js";
import type { Connector, Obj } from "./contracts.js";
import { resolveOrganizationTimezone, zonedInstant } from "../platform/timezone.js";

// Two-way sync between a person's FirstMate schedule and a Google Calendar (docs/architecture/google-calendar-sync.md).
//
// Each person connects their own Google account from Settings › Connections. FirstMate makes a calendar of its own in
// that account (the `calendar.app.created` scope: it can see and change only calendars it made) and keeps it in step:
//
// - Out: every schedule event the person is on (or, if they chose it and may see the schedule, every event) is written
//   to the calendar as a Google event that wraps ours. The title, time and notes are the editable part; the job,
//   customer, people and a link back sit in the description under a FirstMate line, and our ids are kept in the event's
//   private extended properties.
// - In: the platform worker reads the calendar's changes with a sync token. A changed title, time or notes is written
//   back through the ordinary event writers (saveProjectScheduleEvent, saveCalendarEventDocument) as the person, so
//   permissions, locks, overlap checks, history and notifications apply exactly as if they had made the change here.
//   An event made in Google becomes a calendar event assigned to them. Deleting one of our events in Google only takes
//   it off that calendar; deleting one made in Google cancels it here.
//
// This is a host adapter, like Google Local Services Ads: it needs the platform's Google OAuth client and maps to the
// schedule's own writers, which a tenant-authored connector cannot reach.

export const GOOGLE_CALENDAR_KIND = "google-calendar";
const LINK_KIND = "google-calendar-link";
const OAUTH_KIND = "google-calendar-oauth";
const SAMPLE_KIND = "google-calendar-sample";
const SYSTEM_ORG = "__system__";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
const EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email";
const API = "https://www.googleapis.com/calendar/v3";
/** The part of a Google description below this line is ours and is rewritten on every push. */
export const FOOTER_MARK = "──────── FirstMate ────────";
const SYNC_MINUTES = 2;
/** What goes out: from a week back to a year ahead (an event leaving the window by age stays in Google as it was). */
const PAST_DAYS = 7, FUTURE_DAYS = 365;
/** Google writes per sync of one account; the rest wait for the next. */
const WRITE_BUDGET = 150;

const VAULT: Connector = { name: "Google Calendar", baseUrl: API, auth: { kind: "oauth2", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopes: [CALENDAR_SCOPE, EMAIL_SCOPE] }, credentialFields: [] } as unknown as Connector;

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// ── Platform configuration ────────────────────────────────────────────────────

async function serverConfig(key: string) {
  const { readInternalDocument } = await import("../internal/storage.js");
  const document = await readInternalDocument("server_config", key).catch(() => null);
  const value = object(object(document?.data)).value;
  if (value !== undefined && value !== null && value !== "") return text(value);
  return text(process.env[key.toUpperCase()]);
}
/** The platform's Google OAuth client: its own if configured, otherwise the one Gmail and Google LSA use. */
export async function googleCalendarConfig() {
  const clientId = await serverConfig("google_calendar_client_id") || await serverConfig("gmail_client_id");
  const clientSecret = await serverConfig("google_calendar_client_secret") || await serverConfig("gmail_client_secret");
  const origin = text(process.env.CONNECTIONS_PUBLIC_ORIGIN).replace(/\/$/, "");
  return {
    clientId, clientSecret, origin,
    redirectUri: /^https:\/\//.test(origin) ? `${origin}/v1/integrations/google-calendar/oauth/callback` : "",
    oauthConfigured: !!(clientId && clientSecret && /^https:\/\//.test(origin))
  };
}
/** A sample calendar stands in for Google on development and test hosts, never production. */
export function samplesAllowed() {
  return !env.isProduction || process.env.GOOGLE_CALENDAR_SAMPLES === "1";
}

const SCHEDULE_VIEW = "manage_schedule|manage_projects|view_projects";
const SCHEDULE_MANAGE = "manage_schedule|manage_projects";

// ── Accounts (one per person) ─────────────────────────────────────────────────

export function publicAccount(account: Obj) {
  return {
    id: account.id, revision: account.revision, mode: account.mode, status: account.status, enabled: account.enabled === true,
    events: account.events === "all" ? "all" : "mine", layers: layerChoices(account), googleEmail: account.googleEmail || "", calendarName: account.calendarName || "",
    calendarUrl: account.calendarId && account.mode === "google" ? `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(text(account.calendarId))}` : "",
    lastSyncAt: account.lastSyncAt || "", nextSyncAt: account.nextSyncAt || "", lastError: account.lastError || "",
    counts: object(account.counts), notices: Array.isArray(account.notices) ? account.notices.slice(-10) : [], connectedAt: account.connectedAt || ""
  };
}
async function ownAccount(ctx: PlatformAuthContext) {
  return (await list(ctx.orgId, GOOGLE_CALENDAR_KIND)).find(a => text(a.owner) === ctx.userId && a.status !== "disconnected") || null;
}
async function requireOwnAccount(ctx: PlatformAuthContext) {
  const found = await ownAccount(ctx);
  if (!found) throw notFound("google_calendar_missing", "You have not connected a Google Calendar.");
  return found;
}

// ── Schedule layers (docs/architecture/google-calendar-sync.md, "What to share") ─────────────────────────────────
// Action events (scheduled texts, emails, to-dos, posts) belong to a schedule layer. A connection keeps the person's
// own on/off per layer in `layers`; a layer they never chose uses its library default (`google_calendar`: follow
// shares it like any event, off keeps it out). A change reaches Google on the next sync: an event no longer shared is
// taken off the calendar there, like one no longer assigned to them.

async function scheduleLayerList() {
  const { libraryEntries } = await import("../config-library/library.js");
  const { SCHEDULE_LAYER } = await import("../config-library/kinds/schedule_layer.js");
  return libraryEntries<Obj>(SCHEDULE_LAYER)
    .map((entry) => ({ id: entry.id, title: text(entry.data.title), icon: text(entry.data.icon), color: text(entry.data.color), order: Number(entry.data.order ?? 100), shared_by_default: entry.data.google_calendar !== "off" }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
function layerChoices(account: Obj): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(object(account.layers))) if (typeof on === "boolean") out[id] = on;
  return out;
}
/** The layers whose events this connection shares. */
async function sharedLayers(account: Obj) {
  const choices = layerChoices(account);
  return new Set((await scheduleLayerList()).filter((layer) => choices[layer.id] ?? layer.shared_by_default).map((layer) => layer.id));
}
async function checkedLayers(raw: Record<string, boolean> | undefined) {
  if (!raw) return undefined;
  const known = new Set((await scheduleLayerList()).map((layer) => layer.id));
  const unknown = Object.keys(raw).filter((id) => !known.has(id));
  if (unknown.length) throw badRequest("google_calendar_layer", `There is no schedule layer ${unknown.join(", ")}.`);
  return raw;
}

export async function calendarState(ctx: PlatformAuthContext) {
  const config = await googleCalendarConfig(), account = await ownAccount(ctx);
  return { configured: { oauth: config.oauthConfigured }, samplesAllowed: samplesAllowed(), layers: await scheduleLayerList(), canSyncAll: hasPermission(ctx, SCHEDULE_VIEW), canEdit: hasPermission(ctx, SCHEDULE_MANAGE), account: account ? publicAccount(account) : null };
}

const layersSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), z.boolean());
const connectSchema = z.object({ mode: z.enum(["google", "sample"]).default("google"), events: z.enum(["mine", "all"]).default("mine"), layers: layersSchema.optional() }).strict();
const updateSchema = z.object({ events: z.enum(["mine", "all"]).optional(), layers: layersSchema.optional(), enabled: z.boolean().optional(), expectedRevision: z.number().int().optional() }).strict();

export async function connectCalendar(ctx: PlatformAuthContext, raw: unknown) {
  const input = connectSchema.parse(raw ?? {});
  if (input.events === "all" && !hasPermission(ctx, SCHEDULE_VIEW)) throw forbidden("google_calendar_all", "Only people who can see the whole schedule can sync every event.");
  if (input.mode === "sample" && !samplesAllowed()) throw forbidden("google_calendar_samples", "Sample calendars are for development hosts.");
  const config = await googleCalendarConfig();
  if (input.mode === "google" && !config.oauthConfigured) throw conflict("google_calendar_unconfigured", "Google sign-in for Google Calendar is not configured on this server yet.");
  const existing = await ownAccount(ctx);
  if (existing) {
    // Connecting again while a sign-in is unfinished starts the sign-in again; a working connection stays as it is.
    if (existing.mode === "google" && existing.status === "authorizing" && input.mode === "google") return { account: publicAccount(existing), authorizeUrl: (await beginAuthorization(ctx)).url };
    if (existing.mode === input.mode) return { account: publicAccount(existing) };
    throw conflict("google_calendar_connected", "Disconnect your current calendar first.");
  }
  const key = newId("gcal"), time = now();
  const layers = await checkedLayers(input.layers) || {};
  const base: Obj = { mode: input.mode, owner: ctx.userId, branchId: text(ctx.branchId) || "default", events: input.events, layers, connectedAt: time, counts: {}, notices: [],
    status: input.mode === "sample" ? "active" : "authorizing", enabled: input.mode === "sample", nextSyncAt: time };
  if (input.mode === "sample") Object.assign(base, { calendarId: `sample_${key}`, calendarName: await calendarTitle(ctx.orgId), googleEmail: "sample@calendar.invalid" });
  const saved = await save(ctx.orgId, GOOGLE_CALENDAR_KIND, key, base, 0);
  return { account: publicAccount(saved), ...(input.mode === "google" ? { authorizeUrl: (await beginAuthorization(ctx)).url } : {}) };
}

export async function updateCalendar(ctx: PlatformAuthContext, raw: unknown) {
  const input = updateSchema.parse(raw ?? {});
  const current = await requireOwnAccount(ctx);
  if (input.events === "all" && !hasPermission(ctx, SCHEDULE_VIEW)) throw forbidden("google_calendar_all", "Only people who can see the whole schedule can sync every event.");
  if (input.enabled && current.status !== "active") throw conflict("google_calendar_not_ready", "Finish signing in to Google first.");
  const layers = await checkedLayers(input.layers);
  const { id: key, revision, ...rest } = current;
  return publicAccount(await save(ctx.orgId, GOOGLE_CALENDAR_KIND, text(key), { ...rest, ...(input.events ? { events: input.events } : {}), ...(layers ? { layers: { ...layerChoices(current), ...layers } } : {}), ...(input.enabled !== undefined ? { enabled: input.enabled } : {}), nextSyncAt: now() }, input.expectedRevision ?? Number(revision)));
}

/** Stops syncing and forgets the Google tokens. The calendar stays in the person's Google account; they can delete it there. */
export async function disconnectCalendar(ctx: PlatformAuthContext) {
  const current = await requireOwnAccount(ctx);
  const key = text(current.id);
  await db().prepare("DELETE FROM integration_secrets WHERE organization_id=? AND connection_id=?").run(ctx.orgId, key);
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND (kind=? OR kind=?) AND id LIKE ?").run(ctx.orgId, LINK_KIND, SAMPLE_KIND, `${key}:%`);
  const { id: _id, revision, ...rest } = current;
  await save(ctx.orgId, GOOGLE_CALENDAR_KIND, key, { ...rest, status: "disconnected", enabled: false, syncToken: "", disconnectedAt: now() }, Number(revision));
  return { disconnected: true };
}

async function calendarTitle(org: string) {
  const { readOrganization } = await import("../platform/storage.js");
  const company = text(object(await readOrganization(org).catch(() => null)).name);
  return company ? `${company} (FirstMate)` : "FirstMate";
}

// ── OAuth (platform client, PKCE, single-use state bound to the person) ───────

export async function beginAuthorization(ctx: PlatformAuthContext) {
  const current = await requireOwnAccount(ctx);
  if (current.mode !== "google") throw conflict("google_calendar_sample", "A sample calendar does not sign in to Google.");
  const config = await googleCalendarConfig();
  if (!config.oauthConfigured) throw conflict("google_calendar_unconfigured", "Google sign-in for Google Calendar is not configured on this server yet.");
  const state = `gcal_${randomBytes(24).toString("base64url")}`, verifier = randomBytes(32).toString("base64url");
  await save(SYSTEM_ORG, OAUTH_KIND, state, { org: ctx.orgId, user: ctx.userId, account: current.id, verifier, redirectUri: config.redirectUri, expiresAt: Date.now() + 600_000, used: false }, 0);
  const url = new URL(VAULT.auth.authorizationUrl!);
  for (const [name, value] of Object.entries({ response_type: "code", client_id: config.clientId, redirect_uri: config.redirectUri, scope: `${CALENDAR_SCOPE} ${EMAIL_SCOPE}`, state, access_type: "offline", prompt: "consent", include_granted_scopes: "true", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })) url.searchParams.set(name, value);
  return { url: url.href };
}

/** The organization a callback's state belongs to, before the session is checked against it. */
export async function authorizationOrganization(state: string) {
  const record = /^gcal_[A-Za-z0-9_-]{20,64}$/.test(state) ? await read(SYSTEM_ORG, OAUTH_KIND, state) : null;
  if (!record) throw forbidden("oauth_state", "This Google authorization expired or is already used. Start again from Settings.");
  return text(record.org);
}

export async function completeAuthorization(ctx: PlatformAuthContext, state: string, code: string) {
  const claimed = await db().transaction(async () => {
    const record = await read(SYSTEM_ORG, OAUTH_KIND, state);
    if (!record || record.org !== ctx.orgId || record.user !== ctx.userId || record.used || Number(record.expiresAt) < Date.now()) throw forbidden("oauth_state", "This Google authorization expired or is already used. Start again from Settings.");
    await save(SYSTEM_ORG, OAUTH_KIND, state, { ...record, used: true }, Number(record.revision));
    return record;
  }, `gcal-oauth:${state}`);
  if (!code) throw badRequest("oauth_code", "Google did not return an authorization code.");
  const config = await googleCalendarConfig();
  const response = await requestExternal(VAULT.auth.tokenUrl!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: text(claimed.redirectUri), code_verifier: text(claimed.verifier), client_id: config.clientId, client_secret: config.clientSecret }).toString() });
  if (response.status !== 200) throw conflict("oauth_exchange", "Google refused the authorization. Start again from Settings.");
  const token = object(JSON.parse(response.body));
  if (typeof token.access_token !== "string") throw conflict("oauth_exchange", "Google did not return an access token.");
  if (!text(token.scope).split(/\s+/).includes(CALENDAR_SCOPE)) throw conflict("oauth_scope", "Calendar access was not granted. Start again and allow FirstMate to make its calendar.");
  const key = text(claimed.account);
  const current = await read(ctx.orgId, GOOGLE_CALENDAR_KIND, key);
  if (!current || current.status === "disconnected" || text(current.owner) !== ctx.userId) throw notFound("google_calendar_missing", "You have not connected a Google Calendar.");
  await storeCredentials(ctx.orgId, key, VAULT, { accessToken: token.access_token, refreshToken: text(token.refresh_token), expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000 });
  const client = clientFor(ctx.orgId, current);
  const googleEmail = await client.email().catch(() => "");
  // A reconnection keeps the calendar it made before, if Google still has it.
  let calendarId = text(current.calendarId), calendarName = text(current.calendarName);
  if (calendarId && !(await client.calendarExists(calendarId).catch(() => false))) calendarId = "";
  if (!calendarId) {
    calendarName = await calendarTitle(ctx.orgId);
    calendarId = await client.createCalendar(calendarName, await resolveOrganizationTimezone(ctx.orgId, text(current.branchId) || "default"));
    await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id LIKE ?").run(ctx.orgId, LINK_KIND, `${key}:%`);
  }
  const { id: _id, revision, ...rest } = current;
  return publicAccount(await save(ctx.orgId, GOOGLE_CALENDAR_KIND, key, { ...rest, googleEmail, calendarId, calendarName, syncToken: calendarId === text(current.calendarId) ? rest.syncToken : "", status: "active", enabled: true, lastError: "", failures: 0, authorizedAt: now(), nextSyncAt: now() }, Number(revision)));
}

// ── Google Calendar API client ────────────────────────────────────────────────

export class GoogleCalendarError extends Error {
  constructor(public status: number, public reason: string) { super(`Google Calendar API ${status}${reason ? ` ${reason}` : ""}`); }
}
function safeMessage(error: unknown) {
  if (error instanceof GoogleCalendarError) {
    if (error.status === 401) return "Google sign-in expired. Reconnect your calendar.";
    if (error.status === 403) return `Google refused access (${error.reason || "permission denied"}).`;
    if (error.status === 404) return "The FirstMate calendar is gone from Google. Reconnect to make a new one.";
    return error.message;
  }
  if (text(object(error).code) === "oauth_reconnect") return "Google sign-in expired. Reconnect your calendar.";
  return error instanceof Error ? error.message.slice(0, 300) : "The sync failed.";
}

export type GoogleEvent = Obj & { id: string; status?: string; updated?: string; summary?: string; description?: string; location?: string; start?: Obj; end?: Obj; recurrence?: unknown; recurringEventId?: string; extendedProperties?: Obj };
export type CalendarClient = {
  email(): Promise<string>;
  calendarExists(calendarId: string): Promise<boolean>;
  createCalendar(summary: string, timeZone: string): Promise<string>;
  /** Changed events since the token (everything from `timeMin` without one). Throws GoogleCalendarError 410 when the token expired. */
  changes(calendarId: string, syncToken: string, timeMin: string): Promise<{ items: GoogleEvent[]; nextSyncToken: string }>;
  insert(calendarId: string, event: Obj): Promise<GoogleEvent>;
  patch(calendarId: string, eventId: string, event: Obj): Promise<GoogleEvent>;
  remove(calendarId: string, eventId: string): Promise<void>;
};

async function accessToken(org: string, key: string) {
  return db().transaction(async () => {
    const stored = await secrets(org, key, VAULT);
    if (Number(stored.expiresAt) > Date.now() + 60_000 && stored.accessToken) return text(stored.accessToken);
    if (!stored.refreshToken) throw conflict("oauth_reconnect", "Reconnect your Google Calendar.");
    const config = await googleCalendarConfig();
    const response = await requestExternal(VAULT.auth.tokenUrl!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: text(stored.refreshToken), client_id: config.clientId, client_secret: config.clientSecret }).toString() });
    if (response.status !== 200) throw conflict("oauth_reconnect", "Reconnect your Google Calendar.");
    const token = object(JSON.parse(response.body));
    if (typeof token.access_token !== "string") throw conflict("oauth_reconnect", "Reconnect your Google Calendar.");
    await storeCredentials(org, key, VAULT, { ...stored, accessToken: token.access_token, refreshToken: text(token.refresh_token) || stored.refreshToken, expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000 });
    return token.access_token as string;
  }, `gcal-token:${org}:${key}`);
}

function googleReason(body: string) {
  try { const error = object(object(JSON.parse(body)).error); return [text(error.status), ...(Array.isArray(error.errors) ? error.errors.map(e => text(object(e).reason)) : [])].filter(Boolean).join(" ").slice(0, 200); } catch { return ""; }
}

export function googleClient(org: string, acct: Obj): CalendarClient {
  const key = text(acct.id);
  const call = async (url: string, method = "GET", body?: Obj) => {
    const response = await requestExternal(url, { method, headers: { Authorization: `Bearer ${await accessToken(org, key)}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}), maxBytes: 10_000_000 });
    if (response.status === 204) return {};
    if (response.status < 200 || response.status >= 300) throw new GoogleCalendarError(response.status, googleReason(response.body));
    return object(JSON.parse(response.body || "{}"));
  };
  const cal = (id: string) => `${API}/calendars/${encodeURIComponent(id)}`;
  return {
    async email() { return text((await call("https://www.googleapis.com/oauth2/v2/userinfo")).email); },
    async calendarExists(id) { try { await call(cal(id)); return true; } catch (error) { if (error instanceof GoogleCalendarError && (error.status === 404 || error.status === 410)) return false; throw error; } },
    async createCalendar(summary, timeZone) { return text((await call(`${API}/calendars`, "POST", { summary, timeZone, description: "Kept in step with your FirstMate schedule. Changes you make here go back to FirstMate." })).id); },
    async changes(id, syncToken, timeMin) {
      const items: GoogleEvent[] = []; let pageToken = "";
      for (let page = 0; page < 50; page++) {
        const url = new URL(`${cal(id)}/events`);
        url.searchParams.set("maxResults", "250");
        if (syncToken) url.searchParams.set("syncToken", syncToken); else { url.searchParams.set("timeMin", timeMin); url.searchParams.set("showDeleted", "false"); }
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const result = await call(url.href);
        items.push(...(Array.isArray(result.items) ? result.items.map(object) as GoogleEvent[] : []));
        pageToken = text(result.nextPageToken);
        if (!pageToken) return { items, nextSyncToken: text(result.nextSyncToken) };
      }
      throw new GoogleCalendarError(413, "too many changes");
    },
    async insert(id, event) { return await call(`${cal(id)}/events`, "POST", event) as GoogleEvent; },
    async patch(id, eventId, event) { return await call(`${cal(id)}/events/${encodeURIComponent(eventId)}`, "PATCH", event) as GoogleEvent; },
    async remove(id, eventId) {
      try { await call(`${cal(id)}/events/${encodeURIComponent(eventId)}`, "DELETE"); }
      catch (error) { if (!(error instanceof GoogleCalendarError && (error.status === 404 || error.status === 410))) throw error; }
    }
  };
}

// The sample calendar: Google's behaviour (ids, `updated`, sync tokens, deleted events in changes, 409 on a taken id)
// over stored rows, so the whole sync runs on a development host without a Google account.
const sampleSeqKey = (acct: string) => `${acct}:~seq`;
async function nextSampleSeq(org: string, acct: string) {
  const current = await read(org, SAMPLE_KIND, sampleSeqKey(acct));
  const seq = Number(current?.seq || 0) + 1;
  await save(org, SAMPLE_KIND, sampleSeqKey(acct), { seq }, current ? Number(current.revision) : 0);
  return seq;
}
async function sampleRows(org: string, acct: string) {
  return (await list(org, SAMPLE_KIND)).filter(r => text(r.id).startsWith(`${acct}:`) && text(r.id) !== sampleSeqKey(acct));
}
async function sampleWrite(org: string, acct: string, eventId: string, event: Obj) {
  return db().transaction(async () => {
    const existing = await read(org, SAMPLE_KIND, `${acct}:${eventId}`);
    const seq = await nextSampleSeq(org, acct);
    const value = { ...event, id: eventId, updated: new Date().toISOString(), etag: `"${seq}"`, seq };
    await save(org, SAMPLE_KIND, `${acct}:${eventId}`, value, existing ? Number(existing.revision) : 0);
    return value as GoogleEvent;
  }, `gcal-sample:${org}:${acct}`);
}
export function sampleClient(org: string, acctValue: Obj): CalendarClient {
  const acct = text(acctValue.id);
  // Stored under `<account>:<event id>`; Google's id is the part after the account.
  const strip = (row: Obj) => { const { revision: _r, seq: _s, ...event } = row; const key = text(row.id); return { ...event, id: key.startsWith(`${acct}:`) ? key.slice(acct.length + 1) : key } as GoogleEvent; };
  return {
    async email() { return "sample@calendar.invalid"; },
    async calendarExists() { return true; },
    async createCalendar() { return `sample_${acct}`; },
    async changes(_id, syncToken, timeMin) {
      const rows = await sampleRows(org, acct), seq = Number((await read(org, SAMPLE_KIND, sampleSeqKey(acct)))?.seq || 0);
      if (syncToken && !/^\d+$/.test(syncToken)) throw new GoogleCalendarError(410, "fullSyncRequired");
      const items = syncToken ? rows.filter(r => Number(r.seq) > Number(syncToken)) : rows.filter(r => r.status !== "cancelled" && Date.parse(text(object(r.end).dateTime || object(r.end).date)) >= Date.parse(timeMin));
      return { items: items.map(strip), nextSyncToken: String(seq) };
    },
    async insert(_id, event) {
      const eventId = text(event.id) || `s${randomBytes(10).toString("hex")}`;
      const existing = await read(org, SAMPLE_KIND, `${acct}:${eventId}`);
      if (existing) throw new GoogleCalendarError(409, "duplicate");
      return strip(await sampleWrite(org, acct, eventId, { ...event, status: "confirmed" }));
    },
    async patch(_id, eventId, event) {
      const existing = await read(org, SAMPLE_KIND, `${acct}:${eventId}`);
      // Like Google, a deleted event comes back when it is patched to confirmed (the sync re-adds one that way).
      if (!existing || existing.status === "cancelled" && event.status !== "confirmed") throw new GoogleCalendarError(404, "notFound");
      return strip(await sampleWrite(org, acct, eventId, { ...strip(existing), ...event }));
    },
    async remove(_id, eventId) {
      const existing = await read(org, SAMPLE_KIND, `${acct}:${eventId}`);
      if (!existing || existing.status === "cancelled") return;
      await sampleWrite(org, acct, eventId, { ...strip(existing), status: "cancelled" });
    }
  };
}

let clientOverride: ((org: string, acct: Obj) => CalendarClient) | null = null;
/** Tests substitute a scripted client. */
export function setGoogleCalendarClientForTests(factory: ((org: string, acct: Obj) => CalendarClient) | null) { clientOverride = factory; }
function clientFor(org: string, acct: Obj) {
  return clientOverride ? clientOverride(org, acct) : acct.mode === "sample" ? sampleClient(org, acct) : googleClient(org, acct);
}

// ── Mapping ──────────────────────────────────────────────────────────────────

type OurEvent = { source: "project" | "calendar"; projectId: string; eventId: string; event: Obj; project: Obj };
export const ourKey = (e: { source: string; projectId: string; eventId: string }) => `${e.source}:${e.projectId}:${e.eventId}`;
/** Google's event id for one of ours: base32hex characters, the same every time, so a retried insert finds the first. */
export const googleEventId = (acct: string, key: string) => `fm${createHash("sha256").update(`${acct}|${key}`).digest("hex").slice(0, 40)}`;

function localDate(instant: number, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant));
}
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Our event's own notes: what the person edits as the description in Google. */
const eventNotes = (event: Obj) => text(event.description || event.notes);

/** The editable part of a Google event, compared to tell an edit made in Google from our own write coming back. */
export function editableFields(event: Obj) {
  const start = object(event.start), end = object(event.end);
  const description = text(event.description), cut = description.indexOf(FOOTER_MARK);
  return {
    summary: text(event.summary), notes: (cut >= 0 ? description.slice(0, cut) : description).trim(),
    allDay: !!start.date && !start.dateTime,
    start: start.date ? text(start.date) : new Date(Date.parse(text(start.dateTime))).toISOString(),
    end: end.date ? text(end.date) : new Date(Date.parse(text(end.dateTime))).toISOString()
  };
}

/** The Google event that wraps one of ours. Pure, so the same event always gives the same payload. */
export function googlePayload(acct: Obj, our: OurEvent, options: { origin: string; timezone: string }): Obj {
  const event = our.event, project = our.project;
  const start = Date.parse(text(event.start_at));
  const explicitEnd = Date.parse(text(event.end_at));
  const end = Number.isFinite(explicitEnd) && explicitEnd > start ? explicitEnd : start + Math.max(1, Number(event.duration_minutes || 60)) * 60_000;
  const allDay = event.all_day === true;
  const startDate = localDate(start, options.timezone);
  const endDate = allDay ? nextDay(localDate(Math.max(start, end - 1), options.timezone)) : "";
  const people = [...(Array.isArray(event.resource_refs) ? event.resource_refs.map(object) : []).filter(r => text(r.role) !== "equipment").map(r => text(r.name)),
    ...(Array.isArray(event.assigned_users) ? event.assigned_users.map(u => text(object(u).name)) : [])].filter(Boolean);
  const equipment = (Array.isArray(event.resource_refs) ? event.resource_refs.map(object) : []).filter(r => text(r.role) === "equipment").map(r => text(r.name)).filter(Boolean);
  const address = text(project.address || event.project_address || event.location || event.address);
  const link = our.source === "project" && options.origin ? `${options.origin}/portal/?project=${encodeURIComponent(our.projectId)}` : options.origin ? `${options.origin}/portal/` : "";
  const details = [
    our.source === "project" && text(project.title) ? `Project: ${text(project.title)}` : "",
    text(project.customer_name) ? `Customer: ${text(project.customer_name)}` : "",
    text(event.event_type_name || event.type_name) ? `Type: ${text(event.event_type_name || event.type_name)}` : "",
    text(event.status) && text(event.status) !== "scheduled" ? `Status: ${text(event.status)}` : "",
    people.length ? `People: ${[...new Set(people)].join(", ")}` : "",
    equipment.length ? `Equipment: ${[...new Set(equipment)].join(", ")}` : "",
    text(event.list_title) ? `For: ${text(event.list_title)}` : "",
    link ? `Open in FirstMate: ${link}` : "",
    "Edit the title, time or notes above the line and FirstMate is updated. The rest is kept by FirstMate."
  ].filter(Boolean);
  const notes = eventNotes(event);
  return {
    summary: text(event.title) || "FirstMate event",
    description: `${notes ? `${notes}\n\n` : ""}${FOOTER_MARK}\n${details.join("\n")}`,
    ...(address ? { location: address } : {}),
    start: allDay ? { date: startDate } : { dateTime: new Date(start).toISOString(), timeZone: options.timezone },
    end: allDay ? { date: endDate } : { dateTime: new Date(end).toISOString(), timeZone: options.timezone },
    extendedProperties: { private: { fm_org: text(acct.organization_id || ""), fm_account: text(acct.id), fm_source: our.source, fm_project: our.projectId, fm_event: our.eventId } },
    source: link ? { title: "FirstMate", url: link } : undefined
  };
}

/** Our fields for an edit made in Google: title, notes and time. All-day dates are local days of the organization. */
export function ourChangesFrom(google: Obj, timezone: string, current: Obj) {
  const fields = editableFields(google);
  const atLocalMidnight = (date: string) => { const [y, m, d] = date.split("-").map(Number); return zonedInstant(y!, m!, d!, 0, 0, timezone).getTime(); };
  const start = fields.allDay ? atLocalMidnight(fields.start) : Date.parse(fields.start);
  const end = fields.allDay ? atLocalMidnight(fields.end) : Date.parse(fields.end);
  const patch: Obj = {};
  if (fields.summary && fields.summary !== text(current.title)) patch.title = fields.summary;
  if (fields.notes !== eventNotes(current)) { patch.description = fields.notes; patch.notes = fields.notes; }
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    const before = Date.parse(text(current.start_at)), beforeEnd = Date.parse(text(current.end_at));
    if (start !== before || end !== beforeEnd || fields.allDay !== (current.all_day === true)) {
      Object.assign(patch, { start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), duration_minutes: Math.max(1, Math.round((end - start) / 60_000)), all_day: fields.allDay });
      if (text(current.status).toLowerCase() === "unscheduled") patch.status = "scheduled";
    }
  }
  return patch;
}

// ── Our side ─────────────────────────────────────────────────────────────────

async function ourEvents(org: string, acct: Obj, ctx: PlatformAuthContext): Promise<Map<string, OurEvent>> {
  const { readScheduleRange } = await import("../scheduling/event-store.js");
  const { eventAssigneeKeys } = await import("../scheduling/event-model.js");
  const { canViewAppointmentDepartment } = await import("../appointments/department-access.js");
  const from = Date.now() - PAST_DAYS * 86_400_000, until = Date.now() + FUTURE_DAYS * 86_400_000;
  const range = await readScheduleRange(org, from, until);
  const all = acct.events === "all" && hasPermission(ctx, SCHEDULE_VIEW);
  let assigned: (event: Obj) => boolean = () => true;
  if (!all) {
    const { activeResourceGroupIdsForUser } = await import("../workforce/assignment_scope.js");
    const keys = new Set([`organization_user:${text(acct.owner).toLowerCase()}`, ...[...await activeResourceGroupIdsForUser(org, text(acct.owner)).catch(() => new Set<string>())].map(id => `resource_group:${id.toLowerCase()}`)]);
    assigned = event => eventAssigneeKeys(event).some(key => keys.has(key));
  }
  // An action event (a scheduled text, email, to-do or post) goes out only when its layer is shared, and is the
  // person's own when they planned it: it is assigned to nobody.
  const layers = await sharedLayers(acct);
  const owner = text(acct.owner).toLowerCase();
  const mine = (event: Obj) => {
    const layer = text(event.schedule_layer);
    if (!layer) return assigned(event);
    if (!layers.has(layer)) return false;
    return all || text(event.created_by_user_id).toLowerCase() === owner || assigned(event);
  };
  const out = new Map<string, OurEvent>();
  for (const project of range.projects) {
    const data = object(project.data);
    for (const raw of Array.isArray(data.events) ? data.events : []) {
      const event = object(raw);
      if (!text(event.id) || !mine(event) || (all && !canViewAppointmentDepartment(ctx, event as never))) continue;
      const our: OurEvent = { source: "project", projectId: text(project.id), eventId: text(event.id), event, project: data };
      out.set(ourKey(our), our);
    }
  }
  for (const document of range.calendar) {
    const event = { ...object(document.data), id: text(object(document.data).id) || text(document.id) };
    if (!mine(event) || (all && !canViewAppointmentDepartment(ctx, event as never))) continue;
    const our: OurEvent = { source: "calendar", projectId: "", eventId: text(document.id), event, project: {} };
    out.set(ourKey(our), our);
  }
  return out;
}

/** One of ours, read directly (it may have left the window, been cancelled or deleted). */
async function readOurEvent(org: string, key: string): Promise<OurEvent | null> {
  const { readDocument } = await import("../platform/storage.js");
  const [source, projectId, eventId] = key.split(":");
  if (source === "project") {
    const project = object(object(await readDocument(org, "projects", projectId!).catch(() => null))?.data);
    const event = (Array.isArray(project.events) ? project.events.map(object) : []).find(e => text(e.id) === eventId);
    return event ? { source: "project", projectId: projectId!, eventId: eventId!, event, project } : null;
  }
  const document = await readDocument(org, "calendar_events", eventId!).catch(() => null);
  return document ? { source: "calendar", projectId: "", eventId: eventId!, event: { ...object(document.data), id: eventId }, project: {} } : null;
}

async function writeOurEvent(org: string, ctx: PlatformAuthContext, our: { source: string; projectId: string; eventId: string }, patch: Obj) {
  const { withChangeSource } = await import("../history/source.js");
  const api = await import("../platform/api.js");
  await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "google_calendar" }, async () => {
    if (our.source === "project") await api.saveProjectScheduleEvent(org, our.projectId, ctx, { branch_id: text(ctx.branchId) || "default", event: { id: our.eventId, ...patch } });
    else await api.saveCalendarEventDocument(org, our.eventId, { data: patch }, false, ctx);
  });
}

async function createOurEvent(org: string, ctx: PlatformAuthContext, acct: Obj, google: GoogleEvent, timezone: string) {
  const { withChangeSource } = await import("../history/source.js");
  const api = await import("../platform/api.js");
  const { readDocument } = await import("../platform/storage.js");
  const user = object(object(await readDocument(org, "users", ctx.userId).catch(() => null))?.data);
  const name = text(user.name || user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" ") || user.email);
  const fields = ourChangesFrom(google, timezone, {});
  const eventId = `gcal_${createHash("sha256").update(`${text(acct.id)}|${google.id}`).digest("hex").slice(0, 24)}`;
  const data: Obj = { id: eventId, title: fields.title || "Busy", description: text(fields.description), notes: text(fields.notes), start_at: fields.start_at, end_at: fields.end_at, duration_minutes: fields.duration_minutes, all_day: fields.all_day === true,
    status: "scheduled", event_type_id: "custom", type_id: "custom", branch_id: text(acct.branchId) || "default", source: "google_calendar",
    resource_refs: [{ kind: "organization_user", id: ctx.userId, name, role: "crew" }], ...(text(google.location) ? { location: text(google.location) } : {}),
    created_at: now(), updated_at: now() };
  await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "google_calendar" }, async () => {
    await api.saveCalendarEventDocument(org, eventId, { id: eventId, data, metadata: { google_calendar: { account_id: text(acct.id), google_event_id: google.id } } }, true, ctx);
  });
  return { source: "calendar" as const, projectId: "", eventId };
}

// ── Sync ─────────────────────────────────────────────────────────────────────

type Link = Obj & { id: string; ourKey: string; googleId: string; origin: "firstmate" | "google"; ours: string; pushed: string; state?: string };
const linkKey = (acct: string, googleId: string) => `${acct}:${googleId}`;

async function saveAccountPatch(org: string, key: string, patch: Obj) {
  return db().transaction(async () => {
    const current = await read(org, GOOGLE_CALENDAR_KIND, key);
    if (!current) return null;
    const { id: _id, revision, ...rest } = current;
    return save(org, GOOGLE_CALENDAR_KIND, key, { ...rest, ...patch }, Number(revision));
  }, `${org}:${GOOGLE_CALENDAR_KIND}:${key}`);
}
async function putLink(org: string, link: Omit<Link, "id"> & { id?: string }, acct: string) {
  const key = linkKey(acct, link.googleId);
  const existing = await read(org, LINK_KIND, key);
  const { id: _id, revision: _revision, ...value } = link as Obj;
  await save(org, LINK_KIND, key, { ...value, at: now() }, existing ? Number(existing.revision) : 0);
}
async function dropLink(org: string, acct: string, googleId: string) {
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(org, LINK_KIND, linkKey(acct, googleId));
}

/** One sync of one account: Google's changes come in, then ours go out. */
export async function syncAccount(org: string, key: string) {
  return runPlatformTask(`google-calendar:${org}:${key}`, 0, async () => {
    const acct = await read(org, GOOGLE_CALENDAR_KIND, key);
    if (!acct || acct.enabled !== true || acct.status !== "active" || !text(acct.calendarId)) return { skipped: true };
    const counts = { out: 0, in: 0, created: 0, removed: 0, undone: 0 };
    const notices: Obj[] = Array.isArray(acct.notices) ? [...acct.notices.map(object)] : [];
    const notice = (message: string) => { notices.push({ at: now(), message }); while (notices.length > 20) notices.shift(); };
    try {
      const ctx = await backgroundAuthContext(org, text(acct.owner));
      const timezone = await resolveOrganizationTimezone(org, text(acct.branchId) || "default");
      const config = await googleCalendarConfig();
      const client = clientFor(org, { ...acct, organization_id: org });
      const calendarId = text(acct.calendarId), acctId = text(acct.id);
      const canEdit = hasPermission(ctx, SCHEDULE_MANAGE);
      const payloadOf = (our: OurEvent) => googlePayload({ ...acct, organization_id: org }, our, { origin: config.origin, timezone });
      const hashOf = (our: OurEvent) => sha(payloadOf(our));
      const fieldsHash = (event: Obj) => sha(editableFields(event));

      // 1. Google's changes.
      let syncToken = text(acct.syncToken), pulled: { items: GoogleEvent[]; nextSyncToken: string };
      const timeMin = new Date(Date.now() - PAST_DAYS * 86_400_000).toISOString();
      try { pulled = await client.changes(calendarId, syncToken, timeMin); }
      catch (error) {
        if (!(error instanceof GoogleCalendarError && error.status === 410)) throw error;
        syncToken = ""; pulled = await client.changes(calendarId, "", timeMin);
      }
      const links = new Map<string, Link>(), byOur = new Map<string, Link>();
      for (const row of (await list(org, LINK_KIND)).filter(r => text(r.id).startsWith(`${acctId}:`))) {
        const link = row as Link; links.set(text(link.googleId), link); byOur.set(text(link.ourKey), link);
      }
      let ours = await ourEvents(org, acct, ctx);
      let changedOurs = false;
      for (const google of pulled.items) {
        const link = links.get(google.id);
        if (google.status === "cancelled") {
          if (!link) continue;
          if (link.origin === "google") {
            const our = await readOurEvent(org, link.ourKey);
            if (our && !["cancelled", "canceled"].includes(text(our.event.status)) && canEdit) {
              try { await writeOurEvent(org, ctx, our, { status: "cancelled" }); counts.in++; changedOurs = true; }
              catch (error) { notice(`"${text(our.event.title)}" was deleted in Google but could not be cancelled here: ${safeMessage(error)}`); }
            }
            await dropLink(org, acctId, google.id); byOur.delete(link.ourKey); links.delete(google.id);
          } else {
            // One of ours deleted in Google: it leaves that calendar and stays on the schedule.
            await putLink(org, { ...link, state: "removed_in_google" }, acctId); link.state = "removed_in_google"; counts.removed++;
          }
          continue;
        }
        if (google.recurrence || google.recurringEventId) continue; // Repeating Google events are not brought in.
        if (!link) {
          const priv = object(object(google.extendedProperties).private);
          if (text(priv.fm_account) === acctId && text(priv.fm_event)) {
            // Our own event whose link was lost: link it again, as already pushed.
            const relinked: Link = { id: "", ourKey: ourKey({ source: text(priv.fm_source), projectId: text(priv.fm_project), eventId: text(priv.fm_event) }), googleId: google.id, origin: "firstmate", ours: "", pushed: fieldsHash(google) };
            await putLink(org, relinked, acctId); links.set(google.id, relinked); byOur.set(relinked.ourKey, relinked);
            continue;
          }
          if (!canEdit) { notice(`"${text(google.summary) || "An event"}" was added in Google, but you cannot add to the schedule, so it stays only in Google.`); continue; }
          try {
            const created = await createOurEvent(org, ctx, acct, google, timezone);
            const made: Link = { id: "", ourKey: ourKey(created), googleId: google.id, origin: "google", ours: "", pushed: fieldsHash(google) };
            await putLink(org, made, acctId); links.set(google.id, made); byOur.set(made.ourKey, made);
            counts.created++; changedOurs = true;
          } catch (error) { notice(`"${text(google.summary) || "An event"}" from Google could not be added: ${safeMessage(error)}`); }
          continue;
        }
        if (link.state === "removed_in_google") continue;
        if (fieldsHash(google) === link.pushed) continue; // Our own write coming back.
        const our = ours.get(link.ourKey) || await readOurEvent(org, link.ourKey);
        if (!our) continue;
        const oursChanged = !!link.ours && hashOf(our) !== link.ours;
        const googleNewer = Date.parse(text(google.updated)) > Date.parse(text(our.event.updated_at || "0"));
        if (oursChanged && !googleNewer) continue; // Both changed and ours is newer: ours goes out below.
        const patch = ourChangesFrom(google, timezone, our.event);
        if (!Object.keys(patch).length) { await putLink(org, { ...link, pushed: fieldsHash(google) }, acctId); link.pushed = fieldsHash(google); continue; }
        if (!canEdit) {
          notice(`Your change to "${text(our.event.title)}" in Google was undone: you cannot change the schedule.`);
          link.ours = ""; counts.undone++; continue; // Forces our version back out.
        }
        try {
          await writeOurEvent(org, ctx, our, patch);
          link.pushed = fieldsHash(google);
          const after = await readOurEvent(org, link.ourKey);
          link.ours = after ? hashOf(after) : "";
          await putLink(org, link, acctId);
          counts.in++; changedOurs = true;
        } catch (error) {
          const code = text(object(error).code);
          notice(code === "project_event_locked" ? `"${text(our.event.title)}" is locked in FirstMate, so its new time in Google was undone.` : `Your change to "${text(our.event.title)}" in Google could not be saved and was undone: ${safeMessage(error)}`);
          link.ours = ""; counts.undone++;
        }
      }
      if (changedOurs) ours = await ourEvents(org, acct, ctx);

      // 2. Ours go out.
      let budget = WRITE_BUDGET;
      for (const [key, our] of ours) {
        if (budget <= 0) break;
        const link = byOur.get(key), payload = payloadOf(our), hash = sha(payload);
        if (link?.state === "removed_in_google") continue;
        if (link && link.ours === hash) continue;
        budget--;
        try {
          let written: GoogleEvent;
          if (link) {
            try { written = await client.patch(calendarId, link.googleId, payload); }
            catch (error) { if (!(error instanceof GoogleCalendarError && (error.status === 404 || error.status === 410))) throw error; written = await client.insert(calendarId, { ...payload, id: googleEventId(acctId, key) + "r" + Date.now().toString(32) }); await dropLink(org, acctId, link.googleId); }
          } else {
            const gid = googleEventId(acctId, key);
            try { written = await client.insert(calendarId, { ...payload, id: gid }); }
            catch (error) { if (!(error instanceof GoogleCalendarError && error.status === 409)) throw error; written = await client.patch(calendarId, gid, { ...payload, status: "confirmed" }); }
          }
          const next: Link = { id: "", ourKey: key, googleId: text(written.id), origin: link?.origin || "firstmate", ours: hash, pushed: fieldsHash(written) };
          await putLink(org, next, acctId); byOur.set(key, next); links.set(next.googleId, next);
          counts.out++;
        } catch (error) {
          if (error instanceof GoogleCalendarError && (error.status === 401 || error.status === 403 || error.status === 404 && /calendar/i.test(error.reason))) throw error;
          notice(`"${text(our.event.title)}" could not be written to Google: ${safeMessage(error)}`);
        }
      }
      // Linked events no longer ours to show: gone, cancelled, unscheduled or no longer assigned. An event that only aged
      // out of the window stays in Google as it was.
      for (const link of [...byOur.values()]) {
        if (budget <= 0) break;
        if (ours.has(link.ourKey)) continue;
        const our = await readOurEvent(org, link.ourKey);
        const end = our ? Date.parse(text(our.event.end_at || our.event.start_at)) : NaN;
        const cancelled = our ? ["cancelled", "canceled", "unscheduled", "deleted"].includes(text(our.event.status).toLowerCase()) : true;
        if (our && !cancelled && Number.isFinite(end) && end < Date.now() - PAST_DAYS * 86_400_000) continue;
        if (our && !cancelled && Number.isFinite(end) && end > Date.now() + FUTURE_DAYS * 86_400_000) continue;
        budget--;
        if (link.state !== "removed_in_google") await client.remove(calendarId, link.googleId);
        await dropLink(org, acctId, link.googleId); byOur.delete(link.ourKey);
        counts.out++;
      }
      const previous = object(acct.counts);
      const total = { out: Number(previous.out || 0) + counts.out, in: Number(previous.in || 0) + counts.in + counts.created, removed: Number(previous.removed || 0) + counts.removed, undone: Number(previous.undone || 0) + counts.undone, linked: byOur.size };
      await saveAccountPatch(org, key, { syncToken: pulled.nextSyncToken || syncToken, counts: total, notices, lastSyncAt: now(), lastError: "", failures: 0, nextSyncAt: new Date(Date.now() + (budget <= 0 ? 15_000 : SYNC_MINUTES * 60_000)).toISOString() });
      return { skipped: false, counts };
    } catch (error) {
      const failures = Number(acct.failures || 0) + 1;
      await saveAccountPatch(org, key, { lastSyncAt: now(), lastError: safeMessage(error), failures, notices, nextSyncAt: new Date(Date.now() + Math.min(6 * 3_600_000, SYNC_MINUTES * 60_000 * 2 ** Math.min(failures, 7))).toISOString() });
      return { skipped: false, error: safeMessage(error) };
    }
  });
}

/** The worker lane: due accounts across organizations, a few per tick. */
export async function googleCalendarTick() {
  const rows = await db().prepare(`SELECT organization_id,id,value_json FROM integration_objects WHERE kind='${GOOGLE_CALENDAR_KIND}' ORDER BY updated_at`).all();
  const due = rows.map(r => ({ org: String(r.organization_id), key: String(r.id), value: object(JSON.parse(String(r.value_json))) }))
    .filter(r => r.value.enabled === true && r.value.status === "active" && text(r.value.nextSyncAt) <= now()).slice(0, 5);
  const { isCapabilityEnabled } = await import("../platform/capabilities.js");
  for (const row of due) {
    // The switch off stops the sync where it is; turning it on again carries on.
    if (!(await Promise.resolve(isCapabilityEnabled(row.org, "platform.google_calendar")).catch(() => false))) { await saveAccountPatch(row.org, row.key, { nextSyncAt: new Date(Date.now() + 10 * 60_000).toISOString() }); continue; }
    await syncAccount(row.org, row.key).catch(() => undefined);
  }
}

export async function syncNow(ctx: PlatformAuthContext) {
  const acct = await requireOwnAccount(ctx);
  const result = await syncAccount(ctx.orgId, text(acct.id));
  return { result: result.ran ? result.value : { busy: true }, account: publicAccount(await requireOwnAccount(ctx)) };
}

// ── The sample calendar's own page (development) ─────────────────────────────
// What a person would do in Google: list, add, change and delete events on the sample calendar.

const sampleEventSchema = z.object({ summary: z.string().trim().max(300).optional(), description: z.string().max(8000).optional(), start: z.string().max(40), end: z.string().max(40), allDay: z.boolean().default(false) }).strict();
async function sampleAccount(ctx: PlatformAuthContext) {
  const acct = await requireOwnAccount(ctx);
  if (acct.mode !== "sample") throw conflict("google_calendar_not_sample", "This is a real Google Calendar: change it in Google.");
  return acct;
}
export async function listSampleEvents(ctx: PlatformAuthContext) {
  const acct = await sampleAccount(ctx);
  return { events: (await sampleRows(ctx.orgId, text(acct.id))).filter(r => r.status !== "cancelled").map(r => { const { revision: _r, seq: _s, ...e } = r; return { ...e, id: text(r.id).slice(text(acct.id).length + 1) } as Obj; })
    .sort((a, b) => text(object(a.start).dateTime || object(a.start).date).localeCompare(text(object(b.start).dateTime || object(b.start).date))) };
}
export async function saveSampleEvent(ctx: PlatformAuthContext, eventId: string, raw: unknown) {
  const acct = await sampleAccount(ctx), input = sampleEventSchema.parse(raw ?? {});
  const client = sampleClient(ctx.orgId, acct);
  const times = input.allDay ? { start: { date: input.start.slice(0, 10) }, end: { date: input.end.slice(0, 10) } } : { start: { dateTime: new Date(input.start).toISOString() }, end: { dateTime: new Date(input.end).toISOString() } };
  if (!input.allDay && !(Date.parse(input.end) > Date.parse(input.start))) throw badRequest("google_calendar_sample_time", "The end must be after the start.");
  const body = { ...(input.summary !== undefined ? { summary: input.summary } : {}), ...(input.description !== undefined ? { description: input.description } : {}), ...times };
  const event = eventId ? await client.patch(text(acct.calendarId), eventId, body) : await client.insert(text(acct.calendarId), body);
  await saveAccountPatch(ctx.orgId, text(acct.id), { nextSyncAt: now() });
  return { event };
}
export async function deleteSampleEvent(ctx: PlatformAuthContext, eventId: string) {
  const acct = await sampleAccount(ctx);
  await sampleClient(ctx.orgId, acct).remove(text(acct.calendarId), eventId);
  await saveAccountPatch(ctx.orgId, text(acct.id), { nextSyncAt: now() });
  return { deleted: true };
}
