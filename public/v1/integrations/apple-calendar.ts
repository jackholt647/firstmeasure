import { randomBytes } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import type { PlatformAuthContext } from "../platform/auth.js";
import { zonedInstant } from "../platform/timezone.js";
import { requestExternal } from "./transport.js";
import { secrets, storeCredentials } from "./credentials.js";
import type { Connector, Obj } from "./contracts.js";
import * as sync from "./calendar-sync.js";
import { CalendarError, object, text, type CalendarClient, type CalendarProvider, type RemoteEvent } from "./calendar-sync.js";

// Apple Calendar (iCloud): one of the services the calendar sync engine keeps in step with a person's schedule
// (calendar-sync.ts, docs/architecture/calendar-sync.md "Apple Calendar").
//
// iCloud offers apps no sign-in for calendars: a person makes an app-specific password for FirstMate at
// account.apple.com and enters it with their Apple ID. FirstMate keeps both in the vault and speaks CalDAV to
// caldav.icloud.com: calendars are collections it makes (MKCALENDAR) in the person's calendar home, changes come from
// sync-collection reports (RFC 6578), and each event is one iCalendar resource. The client translates between
// iCalendar and the engine's event shape. iCloud colors a calendar, so each takes its column's color.

export const APPLE_CALENDAR_KIND = "apple-calendar";
const ROOT = "https://caldav.icloud.com/";
/** Tests point the client at a stand-in CalDAV server. */
const root = () => process.env.NODE_ENV === "test" && process.env.APPLE_CALDAV_TEST_ROOT ? process.env.APPLE_CALDAV_TEST_ROOT : ROOT;
const DAV = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"';
/** Our private properties on each event, as JSON in one property of our own. */
const PRIVATE = "X-FIRSTMATE";

// The vault entry's identity is a hash of this definition: change it and stored iCloud sign-ins no longer open.
const VAULT: Connector = { name: "Apple Calendar", baseUrl: ROOT, auth: { kind: "basic" }, credentialFields: [] } as unknown as Connector;

// ── iCalendar ────────────────────────────────────────────────────────────────

const escapeText = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const unescapeText = (value: string) => value.replace(/\\([\\;,nN])/g, (_m, c: string) => c === "n" || c === "N" ? "\n" : c);
/** Lines longer than 75 octets are folded (RFC 5545 3.1), never inside a character. */
function fold(line: string) {
  const out: string[] = []; let current = "", size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > (out.length ? 74 : 75)) { out.push(current); current = ""; size = 0; }
    current += ch; size += bytes;
  }
  out.push(current);
  return out.join("\r\n ");
}
const compact = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
const dateValue = (date: string) => date.replace(/-/g, "");

type Property = { name: string; params: Record<string, string>; value: string; raw: string };
function parseLine(raw: string): Property | null {
  let quoted = false, colon = -1;
  for (let i = 0; i < raw.length; i++) { if (raw[i] === '"') quoted = !quoted; else if (raw[i] === ":" && !quoted) { colon = i; break; } }
  if (colon < 0) return null;
  const [name = "", ...parts] = raw.slice(0, colon).split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const params: Record<string, string> = {};
  for (const part of parts) { const eq = part.indexOf("="); if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, ""); }
  return { name: name.toUpperCase(), params, value: raw.slice(colon + 1), raw };
}
const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/).filter(Boolean);

const validZone = (zone: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; } };
/** A DATE-TIME as an instant: UTC (Z), in its TZID, or floating (in the organization's zone). */
function instantOf(prop: Property, fallbackZone: string) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(prop.value.trim());
  if (!m) return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  if (m[7]) return Date.UTC(y, mo - 1, d, h, mi, s);
  // A TZID that is not an IANA zone (a custom VTIMEZONE) is read in the organization's zone rather than guessed.
  const zone = prop.params.TZID && validZone(prop.params.TZID) ? prop.params.TZID : fallbackZone || "UTC";
  return zonedInstant(y, mo, d, h, mi, zone).getTime() + s * 1000;
}
const isDate = (prop: Property) => prop.params.VALUE === "DATE" || /^\d{8}$/.test(prop.value.trim());
const asDate = (value: string) => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
function durationMs(value: string) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m) return 0;
  const [, sign, w, d, h, mi, s] = m;
  return (sign === "-" ? -1 : 1) * (((Number(w || 0) * 7 + Number(d || 0)) * 24 + Number(h || 0)) * 3600 + Number(mi || 0) * 60 + Number(s || 0)) * 1000;
}

/** The main VEVENT of an iCalendar object in the engine's shape. `id` is the resource's name in its calendar. */
export function parseIcs(ics: string, id: string, zone = "UTC"): RemoteEvent | null {
  const lines = unfold(ics);
  let depth = 0, inEvent = false, event: Property[] | null = null, master: Property[] | null = null, recurring = false;
  for (const raw of lines) {
    const upper = raw.toUpperCase();
    if (upper.startsWith("BEGIN:")) { depth++; if (upper === "BEGIN:VEVENT") { inEvent = true; event = []; } continue; }
    if (upper.startsWith("END:")) {
      depth--;
      if (upper === "END:VEVENT" && event) {
        const override = event.some(p => p.name === "RECURRENCE-ID");
        if (event.some(p => p.name === "RRULE" || p.name === "RDATE")) recurring = true;
        if (!override && !master) master = event;
        if (override) recurring = true;
        inEvent = false; event = null;
      }
      continue;
    }
    // Properties of components inside the event (an alarm's DESCRIPTION) are not the event's.
    if (inEvent && event && depth === 2) { const prop = parseLine(raw); if (prop) event.push(prop); }
  }
  const props = master;
  if (!props) return null;
  const get = (name: string) => props.find(p => p.name === name);
  const start = get("DTSTART");
  if (!start) return null;
  const end = get("DTEND"), duration = get("DURATION");
  const allDay = isDate(start);
  let startValue: Obj, endValue: Obj;
  if (allDay) {
    const first = asDate(start.value.trim());
    const last = end && isDate(end) ? asDate(end.value.trim()) : new Date(Date.parse(`${first}T00:00:00Z`) + Math.max(86_400_000, duration ? durationMs(duration.value) : 86_400_000)).toISOString().slice(0, 10);
    startValue = { date: first }; endValue = { date: last };
  } else {
    const from = instantOf(start, zone);
    const to = end ? instantOf(end, zone) : from + (duration ? durationMs(duration.value) : 0);
    if (!Number.isFinite(from)) return null;
    startValue = { dateTime: new Date(from).toISOString() }; endValue = { dateTime: new Date(Number.isFinite(to) ? to : from).toISOString() };
  }
  const modified = get("LAST-MODIFIED") || get("DTSTAMP");
  let priv: Obj = {};
  try { priv = get(PRIVATE) ? object(JSON.parse(unescapeText(get(PRIVATE)!.value))) : {}; } catch { priv = {}; }
  return {
    id, status: text(get("STATUS")?.value).toUpperCase() === "CANCELLED" ? "cancelled" : "confirmed",
    updated: modified ? new Date(instantOf(modified, "UTC")).toISOString() : "",
    summary: unescapeText(text(get("SUMMARY")?.value)), description: unescapeText(get("DESCRIPTION")?.value || "").replace(/\r\n?/g, "\n").trim(),
    ...(get("LOCATION") ? { location: unescapeText(get("LOCATION")!.value) } : {}),
    start: startValue, end: endValue,
    ...(recurring ? { recurrence: ["RRULE"] } : {}),
    uid: text(get("UID")?.value),
    ...(Object.keys(priv).length ? { extendedProperties: { private: priv } } : {}),
  };
}

/** Our properties of an event, as iCalendar lines. Only what the engine's event names is written. */
function eventLines(event: Obj, sequence: number): string[] {
  const start = object(event.start), end = object(event.end);
  const lines: string[] = [`DTSTAMP:${compact(new Date().toISOString())}`, `LAST-MODIFIED:${compact(new Date().toISOString())}`, `SEQUENCE:${sequence}`];
  if (start.date) lines.push(`DTSTART;VALUE=DATE:${dateValue(text(start.date))}`, `DTEND;VALUE=DATE:${dateValue(text(end.date || start.date))}`);
  else if (start.dateTime) lines.push(`DTSTART:${compact(new Date(Date.parse(text(start.dateTime))).toISOString())}`, `DTEND:${compact(new Date(Date.parse(text(end.dateTime || start.dateTime))).toISOString())}`);
  if (event.summary !== undefined) lines.push(`SUMMARY:${escapeText(text(event.summary))}`);
  if (event.description !== undefined) lines.push(`DESCRIPTION:${escapeText(String(event.description))}`);
  if (event.location !== undefined && text(event.location)) lines.push(`LOCATION:${escapeText(text(event.location))}`);
  if (event.status === "cancelled") lines.push("STATUS:CANCELLED");
  const priv = object(object(event.extendedProperties).private);
  if (Object.keys(priv).length) lines.push(`${PRIVATE}:${escapeText(JSON.stringify(priv))}`);
  return lines;
}
const OURS = new Set(["DTSTAMP", "LAST-MODIFIED", "SEQUENCE", "DTSTART", "DTEND", "DURATION", "SUMMARY", "DESCRIPTION", "LOCATION", "STATUS", PRIVATE]);
/** A new iCalendar object for an event. */
export function buildIcs(uid: string, event: Obj) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FirstMate//Calendar sync//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT", `UID:${uid}`, ...eventLines(event, 0), "END:VEVENT", "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
/**
 * An existing iCalendar object with our properties of its main event replaced. Everything else (alarms, attendees,
 * time zones, what the person's own apps keep) stays as it was, so editing an event made on an iPhone loses nothing.
 */
export function mergeIcs(ics: string, event: Obj) {
  const out: string[] = [];
  let depth = 0, done = false, master: Array<{ line: string; depth: number }> | null = null;
  for (const raw of unfold(ics)) {
    const upper = raw.toUpperCase();
    if (upper.startsWith("BEGIN:")) depth++;
    if (master) master.push({ line: raw, depth });
    else if (upper === "BEGIN:VEVENT" && !done && depth === 2) master = [{ line: raw, depth }];
    else out.push(raw);
    if (upper.startsWith("END:")) {
      depth--;
      if (master && upper === "END:VEVENT" && depth === 1) {
        if (master.some(e => e.depth === 2 && /^RECURRENCE-ID[;:]/i.test(e.line))) out.push(...master.map(e => e.line));
        else {
          // Ours go right after BEGIN:VEVENT; the event's other lines and its own components (alarms) follow.
          const sequence = Number(parseLine(master.find(e => e.depth === 2 && /^SEQUENCE[;:]/i.test(e.line))?.line || "")?.value) || 0;
          const kept = master.slice(1).filter(e => { if (e.depth !== 2) return true; const p = parseLine(e.line); return !p || !OURS.has(p.name); }).map(e => e.line);
          out.push(master[0]!.line, ...eventLines(event, sequence + 1), ...kept);
          done = true;
        }
        master = null;
      }
    }
  }
  return out.map(fold).join("\r\n") + "\r\n";
}

// ── CalDAV ───────────────────────────────────────────────────────────────────

const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, trimValues: true, isArray: name => name === "response" || name === "propstat" || name === "href" });
const xmlText = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
type DavResponse = { href: string; status: string; props: Obj };
function multistatus(body: string): { responses: DavResponse[]; syncToken: string } {
  const root = object(object(xml.parse(body)).multistatus);
  const responses = (Array.isArray(root.response) ? root.response : []).map(object).map(r => {
    const props: Obj = {};
    let status = text(r.status);
    for (const ps of (Array.isArray(r.propstat) ? r.propstat : []).map(object)) {
      if (/\s2\d\d\s/.test(` ${text(ps.status)} `)) Object.assign(props, object(ps.prop));
      else if (!status) status = text(ps.status);
    }
    const hrefs = Array.isArray(r.href) ? r.href : [r.href];
    return { href: text(hrefs[0]), status, props };
  });
  return { responses, syncToken: text(root["sync-token"]) };
}
const nodeText = (value: unknown): string => typeof value === "string" ? value : value && typeof value === "object" ? text((value as Obj)["#text"]) : "";
const hrefOf = (value: unknown) => { const v = object(value).href; return nodeText(Array.isArray(v) ? v[0] : v); };

/** A URL the server named, kept on iCloud's own hosts: it is where the person's password goes. */
function icloudUrl(href: string, base: string) {
  const url = new URL(href, base);
  if (url.origin === new URL(root()).origin) return url.href;
  if (url.protocol !== "https:" || !/(^|\.)icloud\.com$/i.test(url.hostname)) throw new CalendarError(502, "iCloud named a calendar home outside icloud.com", "iCloud");
  return url.href;
}

async function dav(auth: string, url: string, method: string, body = "", headers: Record<string, string> = {}) {
  const response = await requestExternal(url, { method, headers: { Authorization: auth, ...(body ? { "Content-Type": method === "PUT" ? "text/calendar; charset=utf-8" : "application/xml; charset=utf-8" } : {}), ...headers }, ...(body ? { body } : {}), maxBytes: 20_000_000, timeoutMs: 30_000 });
  return response;
}
const basic = (username: string, password: string) => `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
function davError(status: number, body: string) {
  const reason = (/<(?:[\w-]+:)?(valid-sync-token|no-uid-conflict|[\w-]+)\s*\/>/.exec(body)?.[1] || "").slice(0, 80);
  return new CalendarError(status, reason, "iCloud");
}

/** Finds the person's calendar home: their principal, then its calendar-home-set. 401 means a wrong ID or password. */
export async function discoverHome(username: string, password: string) {
  const auth = basic(username, password);
  const principal = await dav(auth, root(), "PROPFIND", `<?xml version="1.0" encoding="utf-8"?><d:propfind ${DAV}><d:prop><d:current-user-principal/></d:prop></d:propfind>`, { Depth: "0" });
  if (principal.status !== 207) throw davError(principal.status, principal.body);
  const principalHref = hrefOf(multistatus(principal.body).responses[0]?.props["current-user-principal"]);
  if (!principalHref) throw new CalendarError(502, "no principal", "iCloud");
  const principalUrl = icloudUrl(principalHref, root());
  const home = await dav(auth, principalUrl, "PROPFIND", `<?xml version="1.0" encoding="utf-8"?><d:propfind ${DAV}><d:prop><c:calendar-home-set/></d:prop></d:propfind>`, { Depth: "0" });
  if (home.status !== 207) throw davError(home.status, home.body);
  const homeHref = hrefOf(multistatus(home.body).responses[0]?.props["calendar-home-set"]);
  if (!homeHref) throw new CalendarError(502, "no calendar home", "iCloud");
  const url = icloudUrl(homeHref, principalUrl);
  return url.endsWith("/") ? url : `${url}/`;
}

const resourceName = (href: string) => decodeURIComponent(href.replace(/\/+$/, "").split("/").pop() || "");
const resourceFile = (id: string) => /\.ics$/i.test(id) ? id : `${id}.ics`;

export function appleClient(org: string, acct: Obj): CalendarClient {
  const key = text(acct.id), zone = text(acct.timezone) || "UTC";
  let stored: Obj | null = null;
  const creds = async () => stored ??= await secrets(org, key, VAULT);
  const auth = async () => { const c = await creds(); return basic(text(c.username), text(c.password)); };
  const request = async (url: string, method: string, body = "", headers: Record<string, string> = {}) => {
    const response = await dav(await auth(), url, method, body, headers);
    if (response.status === 401) throw new CalendarError(401, "", "iCloud");
    return response;
  };
  const inCalendar = (calendarId: string, id: string) => `${calendarId.endsWith("/") ? calendarId : `${calendarId}/`}${encodeURIComponent(resourceFile(id))}`;
  const props = (name: string, color?: string) => `<d:displayname>${xmlText(name)}</d:displayname>${color && /^#[0-9a-f]{6}$/i.test(color) ? `<a:calendar-color>${color.toUpperCase()}FF</a:calendar-color>` : ""}`;
  const fetchMany = async (calendarId: string, hrefs: string[]) => {
    const out: RemoteEvent[] = [];
    for (let i = 0; i < hrefs.length; i += 100) {
      const batch = hrefs.slice(i, i + 100);
      const response = await request(calendarId, "REPORT", `<?xml version="1.0" encoding="utf-8"?><c:calendar-multiget ${DAV}><d:prop><d:getetag/><c:calendar-data/></d:prop>${batch.map(h => `<d:href>${xmlText(h)}</d:href>`).join("")}</c:calendar-multiget>`, { Depth: "1" });
      if (response.status !== 207) throw davError(response.status, response.body);
      for (const r of multistatus(response.body).responses) {
        const data = nodeText(r.props["calendar-data"]);
        if (!data) { if (/404/.test(r.status)) out.push({ id: resourceName(r.href), status: "cancelled" }); continue; }
        const event = parseIcs(data, resourceName(r.href), zone);
        if (event) out.push(event);
      }
    }
    return out;
  };
  return {
    async email() { return text((await creds()).username); },
    async calendarExists(id) {
      const response = await request(id, "PROPFIND", `<?xml version="1.0" encoding="utf-8"?><d:propfind ${DAV}><d:prop><d:resourcetype/></d:prop></d:propfind>`, { Depth: "0" });
      if (response.status === 404 || response.status === 410) return false;
      if (response.status !== 207) throw davError(response.status, response.body);
      return true;
    },
    async createCalendar(name, _timeZone, color) {
      const home = text((await creds()).home);
      if (!home) throw new CalendarError(401, "no calendar home", "iCloud");
      const url = `${home}firstmate-${randomBytes(8).toString("hex")}/`;
      const response = await request(url, "MKCALENDAR", `<?xml version="1.0" encoding="utf-8"?><c:mkcalendar ${DAV}><d:set><d:prop>${props(name, color)}<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`);
      if (response.status !== 201) throw davError(response.status, response.body);
      return url;
    },
    async renameCalendar(id, name, color) {
      const response = await request(id, "PROPPATCH", `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate ${DAV}><d:set><d:prop>${props(name, color)}</d:prop></d:set></d:propertyupdate>`);
      if (response.status !== 207 && response.status !== 200) throw davError(response.status, response.body);
    },
    async deleteCalendar(id) {
      const response = await request(id, "DELETE");
      if (response.status >= 300 && response.status !== 404 && response.status !== 410) throw davError(response.status, response.body);
    },
    async changes(id, syncToken, timeMin) {
      const response = await request(id, "REPORT", `<?xml version="1.0" encoding="utf-8"?><d:sync-collection ${DAV}>${syncToken ? `<d:sync-token>${xmlText(syncToken)}</d:sync-token>` : "<d:sync-token/>"}<d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`);
      if (response.status === 404) throw new CalendarError(404, "calendar not found", "iCloud");
      // Any refusal of a token (RFC 6578 names the precondition, not the status) is a full read.
      if (syncToken && response.status >= 400 && response.status < 500 && response.status !== 401) throw new CalendarError(410, "valid-sync-token", "iCloud");
      if (response.status !== 207) throw davError(response.status, response.body);
      const result = multistatus(response.body);
      const self = new URL(id).pathname.replace(/\/+$/, "");
      const items: RemoteEvent[] = [], changed: string[] = [];
      for (const r of result.responses) {
        // iCloud lists the calendar itself among its members.
        if (new URL(r.href, id).pathname.replace(/\/+$/, "") === self) continue;
        if (/\s404\s/.test(` ${r.status} `)) { items.push({ id: resourceName(r.href), status: "cancelled" }); continue; }
        changed.push(r.href);
      }
      const fetched = await fetchMany(id, changed);
      const since = Date.parse(timeMin);
      items.push(...(syncToken ? fetched : fetched.filter(e => e.status !== "cancelled" && Date.parse(text(object(e.end).dateTime || object(e.end).date)) >= since)));
      return { items, nextSyncToken: result.syncToken };
    },
    async insert(id, event) {
      const uid = text(event.id) || `fm${randomBytes(12).toString("hex")}`;
      const ics = buildIcs(uid, event);
      const response = await request(inCalendar(id, uid), "PUT", ics, { "If-None-Match": "*" });
      // 412: there is already an event there (a retried insert), which the engine then patches.
      if (response.status === 412) throw new CalendarError(409, "duplicate", "iCloud");
      if (response.status >= 300) throw davError(response.status, response.body);
      return { ...parseIcs(ics, resourceFile(uid), zone)!, updated: new Date().toISOString() };
    },
    async patch(id, eventId, event) {
      const url = inCalendar(id, eventId);
      const current = await request(url, "GET");
      if (current.status === 404 || current.status === 410) throw new CalendarError(404, "notFound", "iCloud");
      if (current.status !== 200) throw davError(current.status, current.body);
      const ics = mergeIcs(current.body, event), etag = text(current.headers.etag);
      const response = await request(url, "PUT", ics, etag ? { "If-Match": etag } : {});
      if (response.status >= 300) throw davError(response.status, response.body);
      return { ...parseIcs(ics, resourceFile(eventId), zone)!, updated: new Date().toISOString() };
    },
    async remove(id, eventId) {
      const response = await request(inCalendar(id, eventId), "DELETE");
      if (response.status >= 300 && response.status !== 404 && response.status !== 410) throw davError(response.status, response.body);
    },
  };
}

export const APPLE: CalendarProvider = {
  id: "apple", name: "Apple Calendar", brand: "Apple", service: "apple_calendar", capability: "platform.apple_calendar",
  kind: APPLE_CALENDAR_KIND, linkKind: "apple-calendar-link", sampleKind: "apple-calendar-sample", oauthKind: "apple-calendar-oauth", idPrefix: "acal",
  sign: "password",
  async signIn(org, key, { username, password }) {
    const home = await discoverHome(username, password);
    await storeCredentials(org, key, VAULT, { username, password, home });
    return { email: username };
  },
  // Needs nothing of the server: each person brings their own app-specific password.
  configured: async () => true,
  client: appleClient,
  calendarUrl: () => "https://www.icloud.com/calendar/",
};

export const calendarState = (ctx: PlatformAuthContext) => sync.calendarState(APPLE, ctx);
export const appleCalendarTick = () => sync.calendarTick(APPLE);
