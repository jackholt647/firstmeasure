import { createSign, randomUUID, X509Certificate } from "node:crypto";
import type { PlatformAuthContext } from "../platform/auth.js";
import { requestExternal } from "./transport.js";
import type { Connector, Obj } from "./contracts.js";
import * as sync from "./calendar-sync.js";
import { CalendarError, object, text, type CalendarClient, type CalendarProvider, type RemoteEvent } from "./calendar-sync.js";

// Outlook (Microsoft 365, Outlook.com, Hotmail, Live): one of the services the calendar sync engine keeps in step with a
// person's schedule (calendar-sync.ts, docs/architecture/calendar-sync.md "Outlook").
//
// Through Microsoft Graph, signed in with the platform's Microsoft Entra app (multitenant and personal accounts, the
// `common` endpoint). Graph has no scope limited to calendars an app made, so FirstMate asks for Calendars.ReadWrite and,
// by its own rule, only ever reads and writes the calendars it made. Graph colors a calendar, so each calendar takes its
// column's color and events carry none. The client translates between Graph's events and the engine's shape.

export const OUTLOOK_CALENDAR_KIND = "outlook-calendar";
const GRAPH = "https://graph.microsoft.com/v1.0";
/** Tests point the client at a stand-in Graph. */
const graphRoot = () => process.env.NODE_ENV === "test" && process.env.OUTLOOK_GRAPH_TEST_ROOT ? process.env.OUTLOOK_GRAPH_TEST_ROOT : GRAPH;
const LOGIN = "https://login.microsoftonline.com/common/oauth2/v2.0";
const SCOPES = ["offline_access", "User.Read", "Calendars.ReadWrite"];
/** Our private properties, kept on each event as one Graph extended property under FirstMate's own GUID. */
const PRIVATE_PROPERTY = "String {6f1c2a9e-5b4d-4c8e-9a71-3d2f0e8b7c54} Name firstmate";
/** Graph answers every call in UTC and gives event bodies as plain text, so our hashes see what we wrote. */
const PREFER = 'outlook.timezone="UTC", outlook.body-content-type="text"';
/** A delta token is kept this long, then the calendar is read again from the start of the window (its end moves on). */
const TOKEN_DAYS = 7;

// The vault entry's identity is a hash of this definition: change it and stored Microsoft sign-ins no longer open.
const VAULT: Connector = { name: "Outlook Calendar", baseUrl: GRAPH, auth: { kind: "oauth2", authorizationUrl: `${LOGIN}/authorize`, tokenUrl: `${LOGIN}/token`, scopes: SCOPES }, credentialFields: [] } as unknown as Connector;

/**
 * The platform's Microsoft Entra app: `microsoft_client_id` plus a certificate (`microsoft_client_certificate`, the
 * public half uploaded to the app in Entra, and `microsoft_client_key`, its private key, made on the server and never
 * shown) or a client secret (`microsoft_client_secret`). The certificate wins when both are set.
 */
export async function outlookCalendarConfig() {
  const clientId = await sync.serverConfig("outlook_calendar_client_id") || await sync.serverConfig("microsoft_client_id");
  const clientSecret = await sync.serverConfig("outlook_calendar_client_secret") || await sync.serverConfig("microsoft_client_secret");
  const certificate = await sync.serverConfig("microsoft_client_certificate"), key = await sync.serverConfig("microsoft_client_key");
  const signer = certificate && key ? certificateSigner(clientId, certificate, key) : null;
  const origin = sync.publicOrigin();
  return {
    clientId, clientSecret, origin,
    redirectUri: /^https:\/\//.test(origin) ? `${origin}/v1/integrations/outlook-calendar/oauth/callback` : "",
    oauthConfigured: !!(clientId && (clientSecret || signer) && /^https:\/\//.test(origin)),
    ...(signer ? { credentials: signer } : {}),
  };
}

/**
 * A certificate credential (RFC 7523 client assertion): a short-lived JWT for the token endpoint, signed RS256 with the
 * key, naming the certificate by its SHA-1 thumbprint (`x5t`) so Entra finds the public half it was given.
 */
export function certificateSigner(clientId: string, certificatePem: string, keyPem: string) {
  let x5t = "";
  try { x5t = Buffer.from(new X509Certificate(certificatePem).fingerprint.replace(/:/g, ""), "hex").toString("base64url"); } catch { return null; }
  return (tokenUrl: string) => {
    const now = Math.floor(Date.now() / 1000), part = (value: Obj) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${part({ alg: "RS256", typ: "JWT", x5t })}.${part({ aud: tokenUrl, iss: clientId, sub: clientId, jti: randomUUID(), nbf: now, iat: now, exp: now + 300 })}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(keyPem).toString("base64url");
    return { client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: `${unsigned}.${signature}` };
  };
}

/** Graph's calendar colors; each column takes the nearest. */
const GRAPH_COLORS: Record<string, string> = { lightBlue: "#a6d1f5", lightGreen: "#87d28e", lightOrange: "#fcab73", lightGray: "#c0c0c0", lightYellow: "#f4d07a", lightTeal: "#79dfe1", lightPink: "#ee99c7", lightBrown: "#e2ad8b", lightRed: "#f29599" };
const COLUMN_COLORS: Record<string, string> = { "#2563eb": "lightBlue", "#16a34a": "lightGreen", "#db2777": "lightPink", "#f97316": "lightOrange", "#7c3aed": "lightRed", "#0891b2": "lightTeal", "#ca8a04": "lightYellow", "#64748b": "lightGray" };
export function graphColor(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return "auto";
  const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const far = (h: string) => rgb(h).reduce((sum, v, i) => sum + (v - rgb(hex)[i]!) ** 2, 0);
  return COLUMN_COLORS[hex.toLowerCase()] || Object.entries(GRAPH_COLORS).sort((a, b) => far(a[1]) - far(b[1]))[0]![0];
}

/** Graph's times carry no offset; every answer is in UTC because every call asks for it (PREFER). */
const graphTime = (value: Obj) => {
  const at = text(value.dateTime);
  if (!at) return "";
  return new Date(Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(at) ? at : `${at.replace(/(\.\d{3})\d+$/, "$1")}Z`)).toISOString();
};
/** A Graph body as plain text: tags out and line ends made one kind, so a body Graph sends back as HTML reads as we wrote it. */
export function graphBodyText(body: Obj) {
  let content = text(body.content);
  if (text(body.contentType).toLowerCase() === "html") {
    content = content.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  }
  return content.replace(/\r\n?/g, "\n").split("\n").map(line => line.replace(/\s+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
/** A Graph event in the engine's shape. */
export function fromGraph(event: Obj): RemoteEvent {
  if (event["@removed"]) return { id: text(event.id), status: "cancelled" };
  const allDay = event.isAllDay === true;
  const start = object(event.start), end = object(event.end);
  const priv = Array.isArray(event.singleValueExtendedProperties) ? event.singleValueExtendedProperties.map(object).find(p => text(p.id).toLowerCase() === PRIVATE_PROPERTY.toLowerCase()) : undefined;
  let privateProps: Obj = {};
  try { privateProps = priv ? object(JSON.parse(text(priv.value))) : {}; } catch { privateProps = {}; }
  return {
    id: text(event.id), status: event.isCancelled === true ? "cancelled" : "confirmed", updated: text(event.lastModifiedDateTime),
    summary: text(event.subject), description: graphBodyText(object(event.body)),
    ...(text(object(event.location).displayName) ? { location: text(object(event.location).displayName) } : {}),
    start: allDay ? { date: text(start.dateTime).slice(0, 10) } : { dateTime: graphTime(start) },
    end: allDay ? { date: text(end.dateTime).slice(0, 10) } : { dateTime: graphTime(end) },
    ...(text(event.type) === "seriesMaster" || event.recurrence ? { recurrence: ["graph"] } : {}),
    ...(text(event.seriesMasterId) ? { recurringEventId: text(event.seriesMasterId) } : {}),
    ...(Object.keys(privateProps).length ? { extendedProperties: { private: privateProps } } : {}),
  };
}
/** The engine's event as Graph writes it. `transactionId` keeps a retried create from making a second event. */
export function toGraph(event: Obj, transactionId = ""): Obj {
  const start = object(event.start), end = object(event.end), allDay = !!start.date && !start.dateTime;
  const at = (value: Obj) => allDay ? { dateTime: `${text(value.date)}T00:00:00`, timeZone: "UTC" } : { dateTime: new Date(Date.parse(text(value.dateTime))).toISOString().replace(/Z$/, ""), timeZone: "UTC" };
  const priv = object(object(event.extendedProperties).private);
  return {
    ...(event.summary !== undefined ? { subject: text(event.summary) } : {}),
    ...(event.description !== undefined ? { body: { contentType: "text", content: String(event.description) } } : {}),
    ...(event.location !== undefined ? { location: { displayName: text(event.location) } } : {}),
    ...(start.date || start.dateTime ? { isAllDay: allDay, start: at(start), end: at(end) } : {}),
    ...(event.status === "cancelled" ? { isCancelled: true } : {}),
    ...(Object.keys(priv).length ? { singleValueExtendedProperties: [{ id: PRIVATE_PROPERTY, value: JSON.stringify(priv) }] } : {}),
    ...(transactionId ? { transactionId } : {}),
  };
}

function graphReason(body: string) {
  try { const error = object(object(JSON.parse(body)).error); return [text(error.code), text(error.message).slice(0, 120)].filter(Boolean).join(" "); } catch { return ""; }
}

export function outlookClient(org: string, acct: Obj): CalendarClient {
  const key = text(acct.id);
  const call = async (url: string, method = "GET", body?: Obj) => {
    const response = await requestExternal(/^https?:\/\//.test(url) ? url : `${graphRoot()}${url}`, { method, headers: { Authorization: `Bearer ${await sync.oauthAccessToken(OUTLOOK, org, key)}`, "Content-Type": "application/json", Prefer: `${PREFER}, odata.maxpagesize=100` }, ...(body ? { body: JSON.stringify(body) } : {}), maxBytes: 10_000_000, timeoutMs: 30_000 });
    if (response.status === 204 || response.status === 202) return {};
    if (response.status < 200 || response.status >= 300) {
      const reason = graphReason(response.body);
      // An expired delta token is a full read, as Google's 410.
      if (response.status === 410 || /syncStateNotFound|syncStateInvalid|resyncRequired/i.test(reason)) throw new CalendarError(410, reason || "fullSyncRequired", "Microsoft Graph");
      throw new CalendarError(response.status, reason, "Microsoft Graph");
    }
    return object(JSON.parse(response.body || "{}"));
  };
  const cal = (id: string) => `/me/calendars/${encodeURIComponent(id)}`;
  const ev = (id: string) => `/me/events/${encodeURIComponent(id)}`;
  const gone = (error: unknown) => error instanceof CalendarError && (error.status === 404 || error.status === 410);
  const calendarGone = (error: unknown) => { if (error instanceof CalendarError && error.status === 404) throw new CalendarError(404, `calendar ${error.reason}`, "Microsoft Graph"); throw error; };
  return {
    async email() { const me = await call("/me?$select=mail,userPrincipalName"); return text(me.mail || me.userPrincipalName); },
    async calendarExists(id) { try { await call(cal(id)); return true; } catch (error) { if (gone(error)) return false; throw error; } },
    async createCalendar(name, _timeZone, color) {
      try { return text((await call("/me/calendars", "POST", { name, color: graphColor(text(color)) })).id); }
      catch (error) {
        // A calendar of that name is already there (left from an earlier connection, which keeps its calendars): reuse it.
        if (!(error instanceof CalendarError && (error.status === 409 || /ErrorFolderExists/i.test(error.reason)))) throw error;
        let url = "/me/calendars?$select=id,name&$top=100";
        for (let page = 0; page < 20 && url; page++) {
          const result = await call(url);
          const found = (Array.isArray(result.value) ? result.value.map(object) : []).find(c => text(c.name) === name);
          if (found) { await call(cal(text(found.id)), "PATCH", { color: graphColor(text(color)) }).catch(() => undefined); return text(found.id); }
          url = text(result["@odata.nextLink"]);
        }
        throw error;
      }
    },
    async renameCalendar(id, name, color) { await call(cal(id), "PATCH", { name, ...(color ? { color: graphColor(color) } : {}) }); },
    async deleteCalendar(id) { try { await call(cal(id), "DELETE"); } catch (error) { if (!gone(error)) throw error; } },
    async changes(id, syncToken, timeMin) {
      // The token is when it was made and Graph's deltaLink. Graph fixes a delta's window when it starts, so a token older
      // than TOKEN_DAYS is dropped and the calendar read again, carrying the window's end forward.
      const [madeAt, deltaLink] = syncToken.includes("|") ? [Number(syncToken.slice(0, syncToken.indexOf("|"))), syncToken.slice(syncToken.indexOf("|") + 1)] : [0, ""];
      if (syncToken && (!deltaLink.startsWith(graphRoot()) || Date.now() - madeAt > TOKEN_DAYS * 86_400_000)) throw new CalendarError(410, "fullSyncRequired", "Microsoft Graph");
      const end = new Date(Date.now() + (sync.FUTURE_DAYS + TOKEN_DAYS + 1) * 86_400_000).toISOString();
      let url = deltaLink || `${cal(id)}/calendarView/delta?startDateTime=${encodeURIComponent(timeMin)}&endDateTime=${encodeURIComponent(end)}`;
      const raw: Obj[] = [];
      for (let page = 0; page < 200; page++) {
        const result = await call(url).catch(error => deltaLink ? Promise.reject(error) : calendarGone(error));
        raw.push(...(Array.isArray(result.value) ? result.value.map(object) : []));
        if (text(result["@odata.nextLink"])) { url = text(result["@odata.nextLink"]); continue; }
        const items: RemoteEvent[] = [];
        for (const item of raw) {
          if (!item["@removed"]) { items.push(fromGraph(item)); continue; }
          // Graph also reports an event that only left the window as removed: a removal counts only when the event is gone.
          try { const still = await call(`${ev(text(item.id))}?$expand=singleValueExtendedProperties($filter=id eq '${PRIVATE_PROPERTY}')`); items.push(fromGraph(still)); }
          catch (error) { if (gone(error)) items.push({ id: text(item.id), status: "cancelled" }); else throw error; }
        }
        return { items, nextSyncToken: `${Date.now()}|${text(result["@odata.deltaLink"])}` };
      }
      throw new CalendarError(413, "too many changes", "Microsoft Graph");
    },
    async insert(id, event) { return fromGraph(await call(`${cal(id)}/events`, "POST", toGraph(event, text(event.id)))); },
    async patch(_id, eventId, event) { return fromGraph(await call(ev(eventId), "PATCH", toGraph(event))); },
    async remove(_id, eventId) { try { await call(ev(eventId), "DELETE"); } catch (error) { if (!gone(error)) throw error; } },
    async privateOf(_id, eventId) {
      const event = await call(`${ev(eventId)}?$select=id&$expand=singleValueExtendedProperties($filter=id eq '${PRIVATE_PROPERTY}')`);
      return object(object(fromGraph({ ...event, isAllDay: false }).extendedProperties).private);
    },
  };
}

/** Graph returns granted scopes as short names or as https://graph.microsoft.com/... URIs. */
const grantedScopes = (scope: string) => scope.split(/\s+/).map(s => s.slice(s.lastIndexOf("/") + 1).toLowerCase());

export const OUTLOOK: CalendarProvider = {
  id: "outlook", name: "Outlook Calendar", brand: "Outlook", service: "outlook_calendar", capability: "platform.outlook_calendar",
  kind: OUTLOOK_CALENDAR_KIND, linkKind: "outlook-calendar-link", sampleKind: "outlook-calendar-sample", oauthKind: "outlook-calendar-oauth", idPrefix: "ocal",
  sign: "oauth",
  oauth: {
    vault: VAULT, authorizationUrl: `${LOGIN}/authorize`, tokenUrl: `${LOGIN}/token`, scopes: SCOPES,
    // select_account: someone signed in to Microsoft with a work and a personal account chooses which calendar.
    params: { prompt: "select_account", response_mode: "query" },
    granted: scope => grantedScopes(scope).includes("calendars.readwrite"),
    config: outlookCalendarConfig,
  },
  configured: async () => (await outlookCalendarConfig()).oauthConfigured,
  email: client => client.email(),
  client: outlookClient,
  // Outlook on the web: personal accounts at outlook.live.com, work and school ones at outlook.office.com.
  calendarUrl: acct => /@(outlook|hotmail|live|msn)\.[a-z.]+$/i.test(text(acct.email)) ? "https://outlook.live.com/calendar/" : "https://outlook.office.com/calendar/",
};

export const calendarState = (ctx: PlatformAuthContext) => sync.calendarState(OUTLOOK, ctx);
export const outlookCalendarTick = () => sync.calendarTick(OUTLOOK);
