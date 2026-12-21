import type { PlatformAuthContext } from "../platform/auth.js";
import { requestExternal } from "./transport.js";
import type { Connector, Obj } from "./contracts.js";
import * as sync from "./calendar-sync.js";
import { CalendarError, object, text, type CalendarClient, type CalendarProvider, type RemoteEvent } from "./calendar-sync.js";

// Google Calendar: one of the services the calendar sync engine (calendar-sync.ts, docs/architecture/calendar-sync.md)
// keeps in step with a person's schedule, and the one it was first written for (google-calendar-sync.md).
//
// The scope is `calendar.app.created`: FirstMate can see and change only calendars it made, never the person's others.
// Events carry their calendar's color as Google's `colorId`, because Google refuses setting a calendar's own color with
// that scope. Its event shape is the engine's, so the client below passes events through as they are.

export const GOOGLE_CALENDAR_KIND = "google-calendar";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
const EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email";
const API = "https://www.googleapis.com/calendar/v3";
export { FOOTER_MARK, DEFAULT_PAST_DAYS, pastDaysOf, DEFAULT_CALENDARS, defaultCalendarFor, calendarGroups, calendarLayout, groupOf, editableFields, ourChangesFrom, samplesAllowed } from "./calendar-sync.js";
export type { CalendarGroup, CalendarSet, CalendarClient } from "./calendar-sync.js";
/** Named when Google was the only service. */
export const GoogleCalendarError = CalendarError;
export type GoogleEvent = RemoteEvent;

// The vault entry's identity is a hash of this definition: change it and stored Google sign-ins no longer open.
const VAULT: Connector = { name: "Google Calendar", baseUrl: API, auth: { kind: "oauth2", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopes: [CALENDAR_SCOPE, EMAIL_SCOPE] }, credentialFields: [] } as unknown as Connector;

/** The platform's Google OAuth client: its own if configured, otherwise the one Gmail and Google LSA use. */
export async function googleCalendarConfig() {
  const clientId = await sync.serverConfig("google_calendar_client_id") || await sync.serverConfig("gmail_client_id");
  const clientSecret = await sync.serverConfig("google_calendar_client_secret") || await sync.serverConfig("gmail_client_secret");
  const origin = sync.publicOrigin();
  return {
    clientId, clientSecret, origin,
    redirectUri: /^https:\/\//.test(origin) ? `${origin}/v1/integrations/google-calendar/oauth/callback` : "",
    oauthConfigured: !!(clientId && clientSecret && /^https:\/\//.test(origin))
  };
}

function googleReason(body: string) {
  try { const error = object(object(JSON.parse(body)).error); return [text(error.status), ...(Array.isArray(error.errors) ? error.errors.map(e => text(object(e).reason)) : [])].filter(Boolean).join(" ").slice(0, 200); } catch { return ""; }
}

export function googleClient(org: string, acct: Obj): CalendarClient {
  const key = text(acct.id);
  const call = async (url: string, method = "GET", body?: Obj) => {
    const response = await requestExternal(url, { method, headers: { Authorization: `Bearer ${await sync.oauthAccessToken(GOOGLE, org, key)}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}), maxBytes: 10_000_000 });
    if (response.status === 204) return {};
    if (response.status < 200 || response.status >= 300) throw new CalendarError(response.status, googleReason(response.body), "Google Calendar API");
    return object(JSON.parse(response.body || "{}"));
  };
  const cal = (id: string) => `${API}/calendars/${encodeURIComponent(id)}`;
  const gone = (error: unknown) => error instanceof CalendarError && (error.status === 404 || error.status === 410);
  return {
    async email() { return text((await call("https://www.googleapis.com/oauth2/v2/userinfo")).email); },
    async calendarExists(id) { try { await call(cal(id)); return true; } catch (error) { if (gone(error)) return false; throw error; } },
    async createCalendar(summary, timeZone) { return text((await call(`${API}/calendars`, "POST", { summary, timeZone, description: "Kept in step with your FirstMate schedule. Changes you make here go back to FirstMate." })).id); },
    // Google refuses a calendar's color with calendar.app.created: the color goes on each event instead (eventColor).
    async renameCalendar(id, summary) { await call(cal(id), "PATCH", { summary }); },
    async deleteCalendar(id) { try { await call(cal(id), "DELETE"); } catch (error) { if (!gone(error)) throw error; } },
    async changes(id, syncToken, timeMin) {
      const items: RemoteEvent[] = []; let pageToken = "";
      for (let page = 0; page < 50; page++) {
        const url = new URL(`${cal(id)}/events`);
        url.searchParams.set("maxResults", "250");
        if (syncToken) url.searchParams.set("syncToken", syncToken); else { url.searchParams.set("timeMin", timeMin); url.searchParams.set("showDeleted", "false"); }
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const result = await call(url.href);
        items.push(...(Array.isArray(result.items) ? result.items.map(object) as RemoteEvent[] : []));
        pageToken = text(result.nextPageToken);
        if (!pageToken) return { items, nextSyncToken: text(result.nextSyncToken) };
      }
      throw new CalendarError(413, "too many changes");
    },
    async insert(id, event) { return await call(`${cal(id)}/events`, "POST", event) as RemoteEvent; },
    async patch(id, eventId, event) { return await call(`${cal(id)}/events/${encodeURIComponent(eventId)}`, "PATCH", event) as RemoteEvent; },
    async remove(id, eventId) { try { await call(`${cal(id)}/events/${encodeURIComponent(eventId)}`, "DELETE"); } catch (error) { if (!gone(error)) throw error; } }
  };
}

/** Google's eleven event colors. */
const GOOGLE_COLORS: Record<string, string> = { 1: "#7986cb", 2: "#33b679", 3: "#8e24aa", 4: "#e67c73", 5: "#f6bf26", 6: "#f4511e", 7: "#039be5", 8: "#616161", 9: "#3f51b5", 10: "#0b8043", 11: "#d50000" };
/** The colors Settings offers, matched by hand so that no two of them become the same one. */
const COLUMN_COLORS: Record<string, string> = { "#2563eb": "9", "#16a34a": "10", "#db2777": "4", "#f97316": "6", "#7c3aed": "3", "#0891b2": "7", "#ca8a04": "5", "#64748b": "8" };
/**
 * A calendar column's color as Google has it: on each event, because Google answers 401 to setting a calendar's own
 * color (calendarList.patch) with the calendar.app.created permission.
 */
export function googleColorId(color: string) {
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const far = (hex: string) => rgb(hex).reduce((sum, v, i) => sum + (v - rgb(color)[i]!) ** 2, 0);
  return COLUMN_COLORS[color.toLowerCase()] || Object.entries(GOOGLE_COLORS).sort((a, b) => far(a[1]) - far(b[1]))[0]![0];
}

export const GOOGLE: CalendarProvider = {
  id: "google", name: "Google Calendar", brand: "Google", service: "google_calendar", capability: "platform.google_calendar",
  kind: GOOGLE_CALENDAR_KIND, linkKind: "google-calendar-link", sampleKind: "google-calendar-sample", oauthKind: "google-calendar-oauth", idPrefix: "gcal",
  sign: "oauth",
  oauth: {
    vault: VAULT, authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: [CALENDAR_SCOPE, EMAIL_SCOPE], params: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
    granted: scope => scope.split(/\s+/).includes(CALENDAR_SCOPE),
    config: googleCalendarConfig,
  },
  configured: async () => (await googleCalendarConfig()).oauthConfigured,
  email: client => client.email(),
  client: googleClient,
  eventColor: hex => ({ colorId: googleColorId(hex) }),
  calendarUrl: (_acct, id) => `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(id)}`,
};

// The engine bound to Google, under the names the routes, worker and tests have always used.
export const publicAccount = (account: Obj) => sync.publicAccount(GOOGLE, account);
export const calendarState = (ctx: PlatformAuthContext) => sync.calendarState(GOOGLE, ctx);
export const connectCalendar = (ctx: PlatformAuthContext, raw: unknown) => sync.connectCalendar(GOOGLE, ctx, raw);
export const updateCalendar = (ctx: PlatformAuthContext, raw: unknown) => sync.updateCalendar(GOOGLE, ctx, raw);
export const disconnectCalendar = (ctx: PlatformAuthContext) => sync.disconnectCalendar(GOOGLE, ctx);
export const beginAuthorization = (ctx: PlatformAuthContext) => sync.beginAuthorization(GOOGLE, ctx);
export const authorizationOrganization = (state: string) => sync.authorizationOrganization(GOOGLE, state);
export const completeAuthorization = (ctx: PlatformAuthContext, state: string, code: string) => sync.completeAuthorization(GOOGLE, ctx, state, code);
export const syncSoon = (org: string, key: string) => sync.syncSoon(GOOGLE, org, key);
export const syncAccount = (org: string, key: string) => sync.syncAccount(GOOGLE, org, key);
export const googleCalendarTick = () => sync.calendarTick(GOOGLE);
export const syncNow = (ctx: PlatformAuthContext, raw?: unknown) => sync.syncNow(GOOGLE, ctx, raw);
export const listSampleEvents = (ctx: PlatformAuthContext) => sync.listSampleEvents(GOOGLE, ctx);
export const saveSampleEvent = (ctx: PlatformAuthContext, eventId: string, raw: unknown) => sync.saveSampleEvent(GOOGLE, ctx, eventId, raw);
export const deleteSampleEvent = (ctx: PlatformAuthContext, eventId: string) => sync.deleteSampleEvent(GOOGLE, ctx, eventId);
export const sampleClient = (org: string, acct: Obj) => sync.sampleClient(GOOGLE, org, acct);
export const setGoogleCalendarClientForTests = (factory: ((org: string, acct: Obj) => CalendarClient) | null) => sync.setCalendarClientForTests("google", factory);
export const googlePayload = sync.eventPayload;
export const googleEventId = sync.remoteEventId;
export const ourKey = sync.ourKey;
