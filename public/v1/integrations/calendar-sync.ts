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

// Two-way sync between a person's FirstMate schedule and their calendar service (docs/architecture/calendar-sync.md).
// One engine, one service per provider: Google Calendar (google-calendar.ts), Outlook (outlook-calendar.ts) and Apple
// iCloud Calendar (apple-calendar.ts). A person may connect each of them, at once.
//
// Each person connects their own account from Settings › Connections. FirstMate makes calendars of its own there and
// keeps them in step:
//
// - Out: every schedule event the person is on (or, if they chose it and may see the schedule, every event) is written
//   as an event that wraps ours. The title, time and notes are the editable part; the job, customer, people and a link
//   back sit in the description under a FirstMate line, and our ids are kept in the event's private properties.
// - In: the platform worker reads each calendar's changes since its last sync token. A changed title, time or notes is
//   written back through the ordinary event writers (saveProjectScheduleEvent, saveCalendarEventDocument) as the
//   person, so permissions, locks, overlap checks, history and notifications apply exactly as if they had made the
//   change here. An event made there becomes a calendar event assigned to them. Deleting one of our events there only
//   takes it off that calendar; deleting one made there cancels it here.
//
// The engine speaks one event shape, Google's (summary, description, location, start/end as {date} or {dateTime},
// status, updated, recurrence, extendedProperties.private); each provider's client translates to and from its own API.
// These are host adapters, like Google Local Services Ads: they need the platform's own app credentials and map to the
// schedule's own writers, which a tenant-authored connector cannot reach.

/** The part of a description below this line is ours and is rewritten on every push. */
export const FOOTER_MARK = "──────── FirstMate ────────";
const SYSTEM_ORG = "__system__";
const SYNC_MINUTES = 2;
/**
 * What goes out: from how far back the person chose (`pastDays`, 30 by default, or "all") to a year ahead. An event
 * leaving the window by age stays there as it was.
 */
export const DEFAULT_PAST_DAYS = 30;
export const FUTURE_DAYS = 365;
const DAY_MS = 86_400_000, EARLIEST = Date.UTC(2000, 0, 1);
const pastDaysSchema = z.union([z.number().int().min(0).max(36_500), z.literal("all")]);
export function pastDaysOf(account: Obj): number | "all" {
  const v = account.pastDays;
  return v === "all" ? "all" : Number.isInteger(v) && Number(v) >= 0 ? Number(v) : DEFAULT_PAST_DAYS;
}
/** The start of the window: midnight UTC that many days back, so it does not creep between syncs. */
export function windowStart(account: Obj) {
  const days = pastDaysOf(account);
  if (days === "all") return EARLIEST;
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  return today.getTime() - days * DAY_MS;
}
/** Writes per sync of one account; the rest wait for the next. */
const WRITE_BUDGET = 150;

export const text = (value: unknown) => String(value ?? "").trim();
export const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// ── Providers ────────────────────────────────────────────────────────────────

export type ProviderId = "google" | "outlook" | "apple";
export type OAuthSettings = {
  vault: Connector;
  authorizationUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** Extra query parameters for the authorization URL. */
  params: Record<string, string>;
  /** Whether the token answer granted the calendar scope. */
  granted(scope: string): boolean;
  /** `credentials`, when given, proves the app to the token endpoint in place of the client secret (a certificate). */
  config(): Promise<{ clientId: string; clientSecret: string; origin: string; redirectUri: string; oauthConfigured: boolean; credentials?: (tokenUrl: string) => Record<string, string> }>;
};
export type CalendarProvider = {
  id: ProviderId;
  /** "Google Calendar": the connection's name. */
  name: string;
  /** "Google": what people call the place their calendar lives, in messages ("changed in Google"). */
  brand: string;
  /** "google_calendar": the service key in Connections, error codes, the change source's tool and an event's source. */
  service: string;
  /** "platform.google_calendar": the organization switch. */
  capability: string;
  /** Storage kinds: accounts, links between our events and theirs, the sample calendar, OAuth states. */
  kind: string; linkKind: string; sampleKind: string; oauthKind: string;
  /** Account ids and ids of events made there start with it ("gcal"). */
  idPrefix: string;
  /** How a person signs in: through the platform's OAuth app, or with an app password they make themselves. */
  sign: "oauth" | "password";
  oauth?: OAuthSettings;
  /** Password sign-in: checks the credentials with the service, stores them and returns the account's address. */
  signIn?(org: string, key: string, input: { username: string; password: string }): Promise<{ email: string } & Obj>;
  /** Whether a real account can be connected on this server. */
  configured(): Promise<boolean>;
  /** The signed-in person's address, after OAuth. */
  email?(client: CalendarClient): Promise<string>;
  client(org: string, acct: Obj): CalendarClient;
  /** Fields added to each event for its calendar's color, where the service cannot color a calendar (Google). */
  eventColor?(hex: string): Obj;
  /** A link that opens one of the calendars in the service's own app, if there is one. */
  calendarUrl?(acct: Obj, calendarId: string): string;
};

// ── Platform configuration ────────────────────────────────────────────────────

export async function serverConfig(key: string) {
  const { readInternalDocument } = await import("../internal/storage.js");
  const document = await readInternalDocument("server_config", key).catch(() => null);
  const value = object(object(document?.data)).value;
  if (value !== undefined && value !== null && value !== "") return text(value);
  return text(process.env[key.toUpperCase()]);
}
export const publicOrigin = () => text(process.env.CONNECTIONS_PUBLIC_ORIGIN).replace(/\/$/, "");
/** A sample calendar stands in for the service on development and test hosts, never production. */
export function samplesAllowed() {
  return !env.isProduction || process.env.GOOGLE_CALENDAR_SAMPLES === "1" || process.env.CALENDAR_SAMPLES === "1";
}

const SCHEDULE_VIEW = "manage_schedule|manage_projects|view_projects";
const SCHEDULE_MANAGE = "manage_schedule|manage_projects";
/**
 * What a connection sends until the person chooses: someone who runs the schedule gets all of it, because they are
 * rarely assigned to its events themselves; everyone else gets the events they are on.
 */
const defaultEvents = (ctx: PlatformAuthContext): "mine" | "all" => hasPermission(ctx, "manage_schedule") ? "all" : "mine";

// ── Accounts (one per person and service) ─────────────────────────────────────

/** A sync that started this long ago and never finished (its process stopped) no longer counts as running. */
const SYNC_STALE_MS = 10 * 60_000;
/** The account's address: `email`, or `googleEmail` on Google connections made before there were other services. */
const accountEmail = (account: Obj) => text(account.email || account.googleEmail);
export function publicAccount(p: CalendarProvider, account: Obj) {
  const syncing = object(account.syncing);
  const running = !!syncing.since && Date.now() - Date.parse(text(syncing.since)) < SYNC_STALE_MS;
  const calendarUrl = (id: string) => id && account.mode === p.id && p.calendarUrl ? p.calendarUrl(account, id) : "";
  const email = accountEmail(account);
  return {
    id: account.id, revision: account.revision, provider: p.id, mode: account.mode, status: account.status, enabled: account.enabled === true,
    events: account.events === "all" ? "all" : "mine", pastDays: pastDaysOf(account), email, googleEmail: email,
    // The layout (calendars and where each kind of event goes) is filled in by calendarState, which knows the kinds.
    // `google` is the calendars made in the service (named when Google was the only one).
    google: Object.entries(object(account.calendars)).map(([calendar, value]) => ({ calendar, id: text(object(value).id), name: text(object(value).name), url: calendarUrl(text(object(value).id)) })).filter(c => c.id),
    syncing: running ? { since: text(syncing.since), done: Number(syncing.done || 0), total: Number(syncing.total || 0) } : null,
    lastSyncAt: account.lastSyncAt || "", nextSyncAt: account.nextSyncAt || "", lastError: account.lastError || "",
    counts: object(account.counts), notices: Array.isArray(account.notices) ? account.notices.slice(-10) : [], connectedAt: account.connectedAt || ""
  };
}
async function ownAccount(p: CalendarProvider, ctx: PlatformAuthContext) {
  return (await list(ctx.orgId, p.kind)).find(a => text(a.owner) === ctx.userId && a.status !== "disconnected") || null;
}
async function requireOwnAccount(p: CalendarProvider, ctx: PlatformAuthContext) {
  const found = await ownAccount(p, ctx);
  if (!found) throw notFound(`${p.service}_missing`, `You have not connected ${/^[AEIOU]/.test(p.name) ? "an" : "a"} ${p.name}.`);
  return found;
}

// ── Schedule layers ─────────────────────────────────────────────────────────────────────────────────────────────
// Action events (scheduled texts, emails, to-dos, posts) belong to a schedule layer; each layer is a kind of event that
// goes into one of the person's calendars like an event type (see "Calendars" below).

async function scheduleLayerList() {
  const { libraryEntries } = await import("../config-library/library.js");
  const { SCHEDULE_LAYER } = await import("../config-library/kinds/schedule_layer.js");
  return libraryEntries<Obj>(SCHEDULE_LAYER)
    .map((entry) => ({ id: entry.id, title: text(entry.data.title), icon: text(entry.data.icon), color: text(entry.data.color), order: Number(entry.data.order ?? 100), shared_by_default: entry.data.google_calendar !== "off" }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
// ── Calendars (docs/architecture/calendar-sync.md, "Calendars") ─────────────────────────────────────────────────────
// Every kind of event, each event type of the organization (Sales Appointment, Project Work, its own types), each
// schedule layer of planned actions (Sales actions, Marketing) and "Other events" (no known type), goes into one of
// the person's calendars, each a calendar in the service named "<Company> · <Calendar>". By default there are three,
// Sales, Operations and Marketing, and each kind goes where its name says; the person drags kinds between calendars,
// adds, renames or removes calendars, or leaves a kind out. A calendar with nothing in it is not made in the service;
// one removed, or emptied, is deleted there with its events (the schedule keeps them).

export type CalendarGroup = { id: string; kind: "type" | "layer" | "other"; key: string; title: string; color: string; icon: string; default_calendar: string };
export type CalendarSet = { id: string; name: string; color: string };
export const DEFAULT_CALENDARS: CalendarSet[] = [
  { id: "sales", name: "Sales", color: "#2563eb" },
  { id: "operations", name: "Operations", color: "#16a34a" },
  { id: "marketing", name: "Marketing", color: "#db2777" },
];
const groupId = { type: (id: string) => `type:${id.toLowerCase()}`, layer: (id: string) => `layer:${id.toLowerCase()}`, other: "other" };
const titleized = (id: string) => id.replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
/** Event types with a default label; the organization's own scheduling settings add theirs. */
const DEFAULT_TYPE_COLORS: Record<string, string> = { sales_follow_up: "#7c3aed", sales_appointment: "#2563eb", project_work: "#16a34a", material_delivery: "#f97316", equipment_maintenance: "#64748b", equipment_booking: "#2563eb", equipment_reservation: "#f59e0b" };
/** Which of the default calendars a kind of event starts in, read from its id, name and roles. */
export function defaultCalendarFor(words: string) {
  const w = words.toLowerCase().replace(/[_-]+/g, " ");
  if (/\b(marketing|campaigns?|canvass\w*|social|posts?|ads?)\b/.test(w)) return "marketing";
  if (/\b(sales?|appointments?|estimates?|inspections?|consultations?|leads?|follow ?ups?|closings?)\b/.test(w)) return "sales";
  return "operations";
}

export async function calendarGroups(org: string, branchId: string): Promise<CalendarGroup[]> {
  const { readBranchModule } = await import("../platform/storage.js");
  await import("../platform/localization/terminology-defaults.js");
  const { terminologyContract, terminologyDefault, terminologyOverride } = await import("../platform/localization/terminology.js");
  const branch = text(branchId) || "default";
  const scheduling = object(object(await readBranchModule(org, branch, "scheduling").catch(() => null))?.data);
  const mappings = object(object(await readBranchModule(org, branch, "variable_mappings").catch(() => null))?.data);
  const configured = object(scheduling.event_types);
  const ids = [...new Set([...Object.keys(terminologyContract()).filter(k => k.startsWith("event_types.")).map(k => k.slice(12)), ...Object.keys(DEFAULT_TYPE_COLORS), ...Object.keys(configured)])];
  const types: CalendarGroup[] = [];
  for (const id of ids) {
    const type = object(configured[id]);
    if (["inactive", "archived", "deleted"].includes(text(type.status).toLowerCase()) || id === "custom") continue;
    const key = `event_types.${id}`;
    const title = text(type.label || type.name || type.title) || text(terminologyOverride(key, "en-US", mappings as never)) || text(terminologyDefault(key)) || titleized(id);
    const roles = [...(Array.isArray(type.role_ids) ? type.role_ids : []), ...(Array.isArray(type.required_role_ids) ? type.required_role_ids : [])].map(text).join(" ");
    types.push({ id: groupId.type(id), kind: "type", key: id, title, color: text(type.color) || DEFAULT_TYPE_COLORS[id] || "#64748b", icon: text(type.icon) || "fa-calendar", default_calendar: defaultCalendarFor(`${id} ${title} ${roles}`) });
  }
  types.sort((a, b) => a.title.localeCompare(b.title));
  // A layer reads as planned actions ("Marketing actions"), so it is never mistaken for a calendar of the same name.
  const layers: CalendarGroup[] = (await scheduleLayerList()).map(l => ({ id: groupId.layer(l.id), kind: "layer", key: l.id, title: /\bactions?\b/i.test(l.title) ? l.title : `${l.title} actions`, color: l.color, icon: l.icon, default_calendar: defaultCalendarFor(`${l.id} ${l.title}`) }));
  return [...types, ...layers, { id: groupId.other, kind: "other", key: "", title: "Other events", color: "#64748b", icon: "fa-calendar", default_calendar: "operations" }];
}
/** Choices made before calendars were grouped: per kind on/off (`groups`), and per layer before that (`layers`). */
function legacyChoices(account: Obj): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(object(account.layers))) if (typeof on === "boolean") out[groupId.layer(id)] = on;
  for (const [id, on] of Object.entries(object(account.groups))) if (typeof on === "boolean") out[id] = on;
  return out;
}
function savedCalendars(account: Obj): CalendarSet[] {
  const list = Array.isArray(object(account.layout).calendars) ? (object(account.layout).calendars as unknown[]).map(object) : [];
  const valid = list.filter(c => /^[a-z][a-z0-9_]{0,40}$/.test(text(c.id)) && text(c.name)).map(c => ({ id: text(c.id), name: text(c.name), color: /^#[0-9a-f]{6}$/i.test(text(c.color)) ? text(c.color) : "#64748b" }));
  return Object.keys(object(account.layout)).length ? valid : DEFAULT_CALENDARS.map(c => ({ ...c }));
}
/** The person's calendars and which calendar each kind of event goes to ("" for not sent), defaults filled in. */
export function calendarLayout(account: Obj, groups: CalendarGroup[]) {
  const calendars = savedCalendars(account), ids = new Set(calendars.map(c => c.id));
  const saved = object(object(account.layout).assign), legacy = legacyChoices(account);
  const assign: Record<string, string> = {};
  for (const g of groups) {
    const chosen = saved[g.id];
    if (typeof chosen === "string" && (chosen === "" || ids.has(chosen))) assign[g.id] = chosen;
    else if (legacy[g.id] === false) assign[g.id] = "";
    else assign[g.id] = ids.has(g.default_calendar) ? g.default_calendar : ids.has("operations") ? "operations" : calendars[0]?.id || "";
  }
  return { calendars, assign };
}
async function sharedGroups(org: string, account: Obj) {
  const groups = await calendarGroups(org, text(account.branchId));
  const layout = calendarLayout(account, groups);
  const calendarOf = new Map(Object.entries(layout.assign).filter(([, c]) => c));
  return { groups, calendars: layout.calendars, calendarOf, on: new Set(calendarOf.values()) };
}
type Shared = Awaited<ReturnType<typeof sharedGroups>>;
/** Which kind of event one of ours is. */
export function groupOf(event: Obj, known: Set<string>) {
  const layer = text(event.schedule_layer);
  if (layer) return groupId.layer(layer);
  const type = groupId.type(text(event.event_type_default_id || event.type_id || event.event_type_id));
  return known.has(type) ? type : groupId.other;
}
const layoutSchema = z.object({
  calendars: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), name: z.string().trim().min(1).max(60), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#64748b") }).strict()).max(12),
  assign: z.record(z.string().regex(/^(other|type:[a-z0-9_-]{1,60}|layer:[a-z0-9_]{1,60})$/), z.string().max(41)).default({}),
}).strict();
/** A new layout, checked against the organization's kinds of event; on/off choices from older clients move kinds in or out. */
async function checkedLayout(p: CalendarProvider, org: string, account: Obj, input: { layout?: z.infer<typeof layoutSchema>; groups?: Record<string, boolean>; layers?: Record<string, boolean> }) {
  if (!input.layout && !input.groups && !input.layers) return undefined;
  const groups = await calendarGroups(org, text(account.branchId));
  const known = new Set(groups.map(g => g.id));
  const current = calendarLayout(account, groups);
  const calendars = input.layout ? input.layout.calendars : current.calendars;
  if (new Set(calendars.map(c => c.id)).size !== calendars.length) throw badRequest(`${p.service}_layout`, "Two calendars have the same id.");
  const ids = new Set(calendars.map(c => c.id));
  const assign: Record<string, string> = { ...current.assign };
  for (const [id, value] of Object.entries(input.layout?.assign || {})) {
    if (!known.has(id)) throw badRequest(`${p.service}_layer`, `There is no kind of event ${id}.`);
    if (value && !ids.has(value)) throw badRequest(`${p.service}_layout`, `There is no calendar ${value}.`);
    assign[id] = value;
  }
  const toggles = { ...Object.fromEntries(Object.entries(input.layers || {}).map(([id, on]) => [groupId.layer(id), on])), ...(input.groups || {}) };
  for (const [id, on] of Object.entries(toggles)) {
    const group = groups.find(g => g.id === id);
    if (!group) throw badRequest(`${p.service}_layer`, `There is no calendar for ${id}.`);
    assign[id] = on ? (ids.has(group.default_calendar) ? group.default_calendar : calendars[0]?.id || "") : "";
  }
  // A calendar that was taken away takes its kinds out of the service.
  for (const id of Object.keys(assign)) if (assign[id] && !ids.has(assign[id])) assign[id] = "";
  return { calendars, assign };
}

export async function calendarState(p: CalendarProvider, ctx: PlatformAuthContext) {
  const account = await ownAccount(p, ctx);
  const groups = await calendarGroups(ctx.orgId, text(account?.branchId || ctx.branchId));
  const layout = calendarLayout(account || {}, groups);
  const configured = await p.configured();
  return { provider: p.id, name: p.name, brand: p.brand, sign: p.sign, configured: { oauth: configured, ready: configured }, samplesAllowed: samplesAllowed(), groups, defaultCalendars: DEFAULT_CALENDARS, layout, canSyncAll: hasPermission(ctx, SCHEDULE_VIEW), canEdit: hasPermission(ctx, SCHEDULE_MANAGE), account: account ? publicAccount(p, account) : null };
}

const layersSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), z.boolean());
const groupsSchema = z.record(z.string().regex(/^(other|type:[a-z0-9_-]{1,60}|layer:[a-z0-9_]{1,60})$/), z.boolean());
const choiceFields = { events: z.enum(["mine", "all"]).optional(), pastDays: pastDaysSchema.optional(), layout: layoutSchema.optional(), groups: groupsSchema.optional(), layers: layersSchema.optional() };
/** A password sign-in (Apple): the account's address and an app password the person made for FirstMate. */
const passwordFields = { username: z.string().trim().min(3).max(200).optional(), password: z.string().min(4).max(200).optional() };
const updateSchema = z.object({ ...choiceFields, enabled: z.boolean().optional(), expectedRevision: z.number().int().optional() }).strict();

/** Runs passes until nothing is left to write (a big first sync takes several), in the background. */
export function syncSoon(p: CalendarProvider, org: string, key: string) {
  void (async () => {
    for (let pass = 0; pass < 30; pass++) {
      const result = await syncAccount(p, org, key).catch(() => null);
      if (!result?.ran) { await new Promise(r => setTimeout(r, 2000)); continue; }
      if (!(result.value as Obj).more) return;
    }
  })();
}

const notConfigured = (p: CalendarProvider) => conflict(`${p.service}_unconfigured`, `${p.id === "outlook" ? "Microsoft" : p.brand} sign-in for ${p.name} is not configured on this server yet.`);

export async function connectCalendar(p: CalendarProvider, ctx: PlatformAuthContext, raw: unknown) {
  const input = z.object({ mode: z.enum([p.id, "sample"]).default(p.id), ...choiceFields, ...passwordFields }).strict().parse(raw ?? {});
  if (input.events === "all" && !hasPermission(ctx, SCHEDULE_VIEW)) throw forbidden(`${p.service}_all`, "Only people who can see the whole schedule can sync every event.");
  if (input.mode === "sample" && !samplesAllowed()) throw forbidden(`${p.service}_samples`, "Sample calendars are for development hosts.");
  const real = input.mode !== "sample";
  if (real && !(await p.configured())) throw notConfigured(p);
  if (real && p.sign === "password" && (!input.username || !input.password)) throw badRequest(`${p.service}_credentials`, `Enter your ${p.brand} ID and an app-specific password.`);
  const existing = await ownAccount(p, ctx);
  if (existing) {
    // Connecting again while a sign-in is unfinished starts the sign-in again; a working connection stays as it is.
    if (real && existing.mode === p.id && existing.status === "authorizing") {
      if (p.sign === "oauth") return { account: publicAccount(p, existing), authorizeUrl: (await beginAuthorization(p, ctx)).url };
      return { account: await signInWithPassword(p, ctx, existing, input.username!, input.password!) };
    }
    if (existing.mode === input.mode) return { account: publicAccount(p, existing) };
    throw conflict(`${p.service}_connected`, "Disconnect your current calendar first.");
  }
  const key = newId(p.idPrefix), time = now(), branchId = text(ctx.branchId) || "default";
  const layout = await checkedLayout(p, ctx.orgId, { branchId }, input);
  const base: Obj = { provider: p.id, mode: input.mode, owner: ctx.userId, branchId, events: input.events ?? defaultEvents(ctx), eventsBy: input.events ? "person" : "default", pastDays: input.pastDays ?? DEFAULT_PAST_DAYS, ...(layout ? { layout } : {}), calendars: {}, connectedAt: time, counts: {}, notices: [],
    status: input.mode === "sample" ? "active" : "authorizing", enabled: input.mode === "sample", nextSyncAt: time };
  if (input.mode === "sample") Object.assign(base, { email: "sample@calendar.invalid" });
  const saved = await save(ctx.orgId, p.kind, key, base, 0);
  // A sample calendar is ready at once; a real one starts its first sync when the sign-in completes.
  if (input.mode === "sample") { syncSoon(p, ctx.orgId, key); return { account: publicAccount(p, saved) }; }
  if (p.sign === "password") return { account: await signInWithPassword(p, ctx, saved, input.username!, input.password!) };
  return { account: publicAccount(p, saved), authorizeUrl: (await beginAuthorization(p, ctx)).url };
}

/**
 * A password sign-in: the service checks the address and app password, which are then kept in the vault. A refused
 * sign-in leaves the connection waiting for a sign-in, so the person can try again.
 */
async function signInWithPassword(p: CalendarProvider, ctx: PlatformAuthContext, account: Obj, username: string, password: string) {
  const key = text(account.id);
  let identity: { email: string } & Obj;
  try { identity = await p.signIn!(ctx.orgId, key, { username, password }); }
  catch (error) {
    if (error instanceof CalendarError && (error.status === 401 || error.status === 403)) throw forbidden(`${p.service}_sign_in`, `${p.brand} did not accept that ${p.brand} ID and app-specific password.`);
    throw conflict(`${p.service}_sign_in`, `${p.brand} could not be reached to sign in: ${safeMessage(p, error)}`);
  }
  const { id: _id, revision, email: _email, ...rest } = account;
  const saved = await saveAccountPatch(p, ctx.orgId, key, { ...rest, email: identity.email || username, status: "active", enabled: true, lastError: "", failures: 0, authorizedAt: now(), nextSyncAt: now(), checkCalendars: true });
  syncSoon(p, ctx.orgId, key);
  return publicAccount(p, saved || account);
}
/** Signs in again with a new app password (the old one was revoked, or the person changed it). */
export async function replacePassword(p: CalendarProvider, ctx: PlatformAuthContext, raw: unknown) {
  if (p.sign !== "password") throw conflict(`${p.service}_sign_in`, `${p.name} signs in with ${p.brand}, not a password.`);
  const input = z.object({ username: z.string().trim().min(3).max(200), password: z.string().min(4).max(200) }).strict().parse(raw ?? {});
  const current = await requireOwnAccount(p, ctx);
  if (current.mode !== p.id) throw conflict(`${p.service}_sample`, `A sample calendar does not sign in to ${p.brand}.`);
  return { account: await signInWithPassword(p, ctx, current, input.username, input.password) };
}

export async function updateCalendar(p: CalendarProvider, ctx: PlatformAuthContext, raw: unknown) {
  const input = updateSchema.parse(raw ?? {});
  const current = await requireOwnAccount(p, ctx);
  if (input.events === "all" && !hasPermission(ctx, SCHEDULE_VIEW)) throw forbidden(`${p.service}_all`, "Only people who can see the whole schedule can sync every event.");
  if (input.enabled && current.status !== "active") throw conflict(`${p.service}_not_ready`, `Finish signing in to ${p.brand} first.`);
  const layout = await checkedLayout(p, ctx.orgId, current, input);
  const { id: key, revision, ...rest } = current;
  const saved = await save(ctx.orgId, p.kind, text(key), { ...rest, ...(input.events ? { events: input.events, eventsBy: "person" } : {}), ...(input.pastDays !== undefined ? { pastDays: input.pastDays } : {}), ...(layout ? { layout } : {}), ...(input.enabled !== undefined ? { enabled: input.enabled } : {}), nextSyncAt: now() }, input.expectedRevision ?? Number(revision));
  if (saved.enabled === true && saved.status === "active") syncSoon(p, ctx.orgId, text(key));
  return publicAccount(p, saved);
}

/** Stops syncing and forgets the sign-in. The calendars stay in the person's account; they can delete them there. */
export async function disconnectCalendar(p: CalendarProvider, ctx: PlatformAuthContext) {
  const current = await requireOwnAccount(p, ctx);
  const key = text(current.id);
  await db().prepare("DELETE FROM integration_secrets WHERE organization_id=? AND connection_id=?").run(ctx.orgId, key);
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND (kind=? OR kind=?) AND id LIKE ?").run(ctx.orgId, p.linkKind, p.sampleKind, `${key}:%`);
  const { id: _id, revision, ...rest } = current;
  await save(ctx.orgId, p.kind, key, { ...rest, status: "disconnected", enabled: false, syncToken: "", syncTokens: {}, syncing: null, disconnectedAt: now() }, Number(revision));
  return { disconnected: true };
}

async function companyName(org: string) {
  const { readOrganization } = await import("../platform/storage.js");
  return text(object(await readOrganization(org).catch(() => null)).name) || "FirstMate";
}
const calendarName = (company: string, calendar: CalendarSet) => `${company} · ${calendar.name}`;

// ── OAuth (the platform's app, PKCE, single-use state bound to the person) ────

export async function beginAuthorization(p: CalendarProvider, ctx: PlatformAuthContext) {
  const current = await requireOwnAccount(p, ctx);
  if (current.mode !== p.id) throw conflict(`${p.service}_sample`, `A sample calendar does not sign in to ${p.brand}.`);
  if (p.sign !== "oauth" || !p.oauth) throw conflict(`${p.service}_sign_in`, `${p.name} signs in with a password.`);
  const config = await p.oauth.config();
  if (!config.oauthConfigured) throw notConfigured(p);
  const state = `${p.idPrefix}_${randomBytes(24).toString("base64url")}`, verifier = randomBytes(32).toString("base64url");
  await save(SYSTEM_ORG, p.oauthKind, state, { org: ctx.orgId, user: ctx.userId, account: current.id, verifier, redirectUri: config.redirectUri, expiresAt: Date.now() + 600_000, used: false }, 0);
  const url = new URL(p.oauth.authorizationUrl);
  for (const [name, value] of Object.entries({ response_type: "code", client_id: config.clientId, redirect_uri: config.redirectUri, scope: p.oauth.scopes.join(" "), state, ...p.oauth.params, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })) url.searchParams.set(name, value);
  return { url: url.href };
}

/** How the app proves itself at the token endpoint: its certificate when it has one, otherwise its secret. */
const clientAuth = (config: Awaited<ReturnType<OAuthSettings["config"]>>, tokenUrl: string) =>
  config.credentials ? config.credentials(tokenUrl) : { client_secret: config.clientSecret };
const oauthExpired = (p: CalendarProvider) => forbidden("oauth_state", `This ${p.brand} authorization expired or is already used. Start again from Settings.`);
/** The organization a callback's state belongs to, before the session is checked against it. */
export async function authorizationOrganization(p: CalendarProvider, state: string) {
  const record = new RegExp(`^${p.idPrefix}_[A-Za-z0-9_-]{20,64}$`).test(state) ? await read(SYSTEM_ORG, p.oauthKind, state) : null;
  if (!record) throw oauthExpired(p);
  return text(record.org);
}

export async function completeAuthorization(p: CalendarProvider, ctx: PlatformAuthContext, state: string, code: string) {
  const oauth = p.oauth!;
  const claimed = await db().transaction(async () => {
    const record = await read(SYSTEM_ORG, p.oauthKind, state);
    if (!record || record.org !== ctx.orgId || record.user !== ctx.userId || record.used || Number(record.expiresAt) < Date.now()) throw oauthExpired(p);
    await save(SYSTEM_ORG, p.oauthKind, state, { ...record, used: true }, Number(record.revision));
    return record;
  }, `${p.idPrefix}-oauth:${state}`);
  if (!code) throw badRequest("oauth_code", `${p.brand} did not return an authorization code.`);
  const config = await oauth.config();
  const response = await requestExternal(oauth.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: text(claimed.redirectUri), code_verifier: text(claimed.verifier), client_id: config.clientId, ...clientAuth(config, oauth.tokenUrl), ...(p.id === "google" ? {} : { scope: oauth.scopes.join(" ") }) }).toString() });
  if (response.status !== 200) throw conflict("oauth_exchange", `${p.brand} refused the authorization. Start again from Settings.`);
  const token = object(JSON.parse(response.body));
  if (typeof token.access_token !== "string") throw conflict("oauth_exchange", `${p.brand} did not return an access token.`);
  if (!oauth.granted(text(token.scope))) throw conflict("oauth_scope", "Calendar access was not granted. Start again and allow FirstMate to make its calendars.");
  const key = text(claimed.account);
  const current = await read(ctx.orgId, p.kind, key);
  if (!current || current.status === "disconnected" || text(current.owner) !== ctx.userId) throw notFound(`${p.service}_missing`, `You have not connected ${/^[AEIOU]/.test(p.name) ? "an" : "a"} ${p.name}.`);
  await storeCredentials(ctx.orgId, key, oauth.vault, { accessToken: token.access_token, refreshToken: text(token.refresh_token), expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000 });
  const client = clientFor(p, ctx.orgId, current);
  const email = p.email ? await p.email(client).catch(() => "") : "";
  // The calendars are made by the first sync; a reconnection keeps those the service still has (the sync checks each).
  const { id: _id, revision, ...rest } = current;
  const saved = await save(ctx.orgId, p.kind, key, { ...rest, email, status: "active", enabled: true, lastError: "", failures: 0, authorizedAt: now(), nextSyncAt: now(), checkCalendars: true }, Number(revision));
  syncSoon(p, ctx.orgId, key);
  return publicAccount(p, saved);
}

/** A current access token for an OAuth account, refreshed when it is about to expire. */
export async function oauthAccessToken(p: CalendarProvider, org: string, key: string) {
  const oauth = p.oauth!;
  return db().transaction(async () => {
    const stored = await secrets(org, key, oauth.vault);
    if (Number(stored.expiresAt) > Date.now() + 60_000 && stored.accessToken) return text(stored.accessToken);
    if (!stored.refreshToken) throw conflict("oauth_reconnect", `Reconnect your ${p.name}.`);
    const config = await oauth.config();
    const response = await requestExternal(oauth.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: text(stored.refreshToken), client_id: config.clientId, ...clientAuth(config, oauth.tokenUrl), ...(p.id === "google" ? {} : { scope: oauth.scopes.join(" ") }) }).toString() });
    if (response.status !== 200) throw conflict("oauth_reconnect", `Reconnect your ${p.name}.`);
    const token = object(JSON.parse(response.body));
    if (typeof token.access_token !== "string") throw conflict("oauth_reconnect", `Reconnect your ${p.name}.`);
    await storeCredentials(org, key, oauth.vault, { ...stored, accessToken: token.access_token, refreshToken: text(token.refresh_token) || stored.refreshToken, expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000 });
    return token.access_token as string;
  }, `${p.idPrefix}-token:${org}:${key}`);
}

// ── The client each service implements ───────────────────────────────────────

/** An answer from the service that is not a success: its HTTP status and a short reason. */
export class CalendarError extends Error {
  constructor(public status: number, public reason: string, label = "Calendar API") { super(`${label} ${status}${reason ? ` ${reason}` : ""}`); }
}
function safeMessage(p: CalendarProvider, error: unknown) {
  if (error instanceof CalendarError) {
    if (error.status === 401) return `${p.brand} sign-in expired. Reconnect your calendar.`;
    if (error.status === 403) return `${p.brand} refused access (${error.reason || "permission denied"}).`;
    if (error.status === 404) return `The FirstMate calendar is gone from ${p.brand}. Reconnect to make a new one.`;
    return error.message;
  }
  if (text(object(error).code) === "oauth_reconnect") return `${p.brand} sign-in expired. Reconnect your calendar.`;
  return error instanceof Error ? error.message.slice(0, 300) : "The sync failed.";
}

/** An event in the engine's shape (Google's). */
export type RemoteEvent = Obj & { id: string; status?: string; updated?: string; summary?: string; description?: string; location?: string; start?: Obj; end?: Obj; recurrence?: unknown; recurringEventId?: string; extendedProperties?: Obj };
export type CalendarClient = {
  email(): Promise<string>;
  calendarExists(calendarId: string): Promise<boolean>;
  /** Makes a calendar and returns its id. `color` is the column's color, for services that color calendars. */
  createCalendar(summary: string, timeZone: string, color?: string): Promise<string>;
  renameCalendar(calendarId: string, summary: string, color?: string): Promise<void>;
  deleteCalendar(calendarId: string): Promise<void>;
  /** Changed events since the token (everything from `timeMin` without one). Throws CalendarError 410 when the token expired. */
  changes(calendarId: string, syncToken: string, timeMin: string): Promise<{ items: RemoteEvent[]; nextSyncToken: string }>;
  /** `event.id` is the id the engine would like (derived from ours), so a retried insert finds the first. */
  insert(calendarId: string, event: Obj): Promise<RemoteEvent>;
  patch(calendarId: string, eventId: string, event: Obj): Promise<RemoteEvent>;
  remove(calendarId: string, eventId: string): Promise<void>;
  /** Our private properties of an event, where `changes` does not return them (Outlook). */
  privateOf?(calendarId: string, eventId: string): Promise<Obj>;
};

// The sample calendar: the service's behaviour (ids, `updated`, sync tokens, deleted events in changes, 409 on a taken
// id) over stored rows, so the whole sync runs on a development host without an account.
const sampleSeqKey = (acct: string) => `${acct}:~seq`;
async function nextSampleSeq(p: CalendarProvider, org: string, acct: string) {
  const current = await read(org, p.sampleKind, sampleSeqKey(acct));
  const seq = Number(current?.seq || 0) + 1;
  await save(org, p.sampleKind, sampleSeqKey(acct), { seq }, current ? Number(current.revision) : 0);
  return seq;
}
async function sampleRows(p: CalendarProvider, org: string, acct: string) {
  return (await list(org, p.sampleKind)).filter(r => text(r.id).startsWith(`${acct}:`) && text(r.id) !== sampleSeqKey(acct));
}
async function sampleWrite(p: CalendarProvider, org: string, acct: string, eventId: string, event: Obj) {
  return db().transaction(async () => {
    const existing = await read(org, p.sampleKind, `${acct}:${eventId}`);
    const seq = await nextSampleSeq(p, org, acct);
    const value = { ...event, id: eventId, updated: new Date().toISOString(), etag: `"${seq}"`, seq };
    await save(org, p.sampleKind, `${acct}:${eventId}`, value, existing ? Number(existing.revision) : 0);
    return value as RemoteEvent;
  }, `${p.idPrefix}-sample:${org}:${acct}`);
}
export function sampleClient(p: CalendarProvider, org: string, acctValue: Obj): CalendarClient {
  const acct = text(acctValue.id);
  // Stored under `<account>:<event id>` with the calendar it is on; the service's id is the part after the account.
  // Rows from before calendars were split per type have no calendar and belong to the first one (`sample_<account>`).
  const strip = (row: Obj) => { const { revision: _r, seq: _s, ...event } = row; const key = text(row.id); return { ...event, id: key.startsWith(`${acct}:`) ? key.slice(acct.length + 1) : key } as RemoteEvent; };
  const on = (row: Obj | null, calendarId: string) => !!row && (text(row.calendarId) || `sample_${acct}`) === calendarId;
  return {
    async email() { return "sample@calendar.invalid"; },
    async calendarExists(id) { const known = Object.values(object((await read(org, p.kind, acct))?.calendars)).map(c => text(object(c).id)); return known.includes(id) || id === `sample_${acct}`; },
    async createCalendar() { return `sample_${acct}_${randomBytes(6).toString("hex")}`; },
    async renameCalendar() {},
    async deleteCalendar(id) {
      for (const row of await sampleRows(p, org, acct)) if (on(row, id)) await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(org, p.sampleKind, text(row.id));
    },
    async changes(id, syncToken, timeMin) {
      const rows = (await sampleRows(p, org, acct)).filter(r => on(r, id)), seq = Number((await read(org, p.sampleKind, sampleSeqKey(acct)))?.seq || 0);
      if (syncToken && !/^\d+$/.test(syncToken)) throw new CalendarError(410, "fullSyncRequired");
      const items = syncToken ? rows.filter(r => Number(r.seq) > Number(syncToken)) : rows.filter(r => r.status !== "cancelled" && Date.parse(text(object(r.end).dateTime || object(r.end).date)) >= Date.parse(timeMin));
      return { items: items.map(strip), nextSyncToken: String(seq) };
    },
    async insert(id, event) {
      const eventId = text(event.id) || `s${randomBytes(10).toString("hex")}`;
      const existing = await read(org, p.sampleKind, `${acct}:${eventId}`);
      if (existing && on(existing, id)) throw new CalendarError(409, "duplicate");
      return strip(await sampleWrite(p, org, acct, eventId, { ...event, calendarId: id, status: "confirmed" }));
    },
    async patch(id, eventId, event) {
      const existing = await read(org, p.sampleKind, `${acct}:${eventId}`);
      // Like Google, a deleted event comes back when it is patched to confirmed (the sync re-adds one that way).
      if (!existing || !on(existing, id) || existing.status === "cancelled" && event.status !== "confirmed") throw new CalendarError(404, "notFound");
      return strip(await sampleWrite(p, org, acct, eventId, { ...strip(existing), ...event, calendarId: id }));
    },
    async remove(id, eventId) {
      const existing = await read(org, p.sampleKind, `${acct}:${eventId}`);
      if (!existing || !on(existing, id) || existing.status === "cancelled") return;
      await sampleWrite(p, org, acct, eventId, { ...strip(existing), status: "cancelled" });
    }
  };
}

const clientOverrides = new Map<ProviderId, (org: string, acct: Obj) => CalendarClient>();
/** Tests substitute a scripted client. */
export function setCalendarClientForTests(provider: ProviderId, factory: ((org: string, acct: Obj) => CalendarClient) | null) {
  if (factory) clientOverrides.set(provider, factory); else clientOverrides.delete(provider);
}
export function clientFor(p: CalendarProvider, org: string, acct: Obj) {
  const override = clientOverrides.get(p.id);
  return override ? override(org, acct) : acct.mode === "sample" ? sampleClient(p, org, acct) : p.client(org, acct);
}

// ── Mapping ──────────────────────────────────────────────────────────────────

export type OurEvent = { source: "project" | "calendar"; projectId: string; eventId: string; event: Obj; project: Obj; group?: string };
export const ourKey = (e: { source: string; projectId: string; eventId: string }) => `${e.source}:${e.projectId}:${e.eventId}`;
/** The service's event id for one of ours: base32hex characters, the same every time, so a retried insert finds the first. */
export const remoteEventId = (acct: string, key: string) => `fm${createHash("sha256").update(`${acct}|${key}`).digest("hex").slice(0, 40)}`;

function localDate(instant: number, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instant));
}
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Our event's own notes: what the person edits as the description there. */
const eventNotes = (event: Obj) => text(event.description || event.notes);

/** The editable part of an event, compared to tell an edit made there from our own write coming back. */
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

/** The event that wraps one of ours, in the engine's shape. Pure, so the same event always gives the same payload. */
export function eventPayload(acct: Obj, our: OurEvent, options: { origin: string; timezone: string }): Obj {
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

/** Our fields for an edit made there: title, notes and time. All-day dates are local days of the organization. */
export function ourChangesFrom(remote: Obj, timezone: string, current: Obj) {
  const fields = editableFields(remote);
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

async function ourEvents(org: string, acct: Obj, ctx: PlatformAuthContext, shared: Shared): Promise<Map<string, OurEvent>> {
  const { readScheduleRange } = await import("../scheduling/event-store.js");
  const { eventAssigneeKeys } = await import("../scheduling/event-model.js");
  const { canViewAppointmentDepartment } = await import("../appointments/department-access.js");
  const from = windowStart(acct), until = Date.now() + FUTURE_DAYS * DAY_MS;
  const range = await readScheduleRange(org, from, until);
  const all = acct.events === "all" && hasPermission(ctx, SCHEDULE_VIEW);
  let assigned: (event: Obj) => boolean = () => true;
  if (!all) {
    const { activeResourceGroupIdsForUser } = await import("../workforce/assignment_scope.js");
    const keys = new Set([`organization_user:${text(acct.owner).toLowerCase()}`, ...[...await activeResourceGroupIdsForUser(org, text(acct.owner)).catch(() => new Set<string>())].map(id => `resource_group:${id.toLowerCase()}`)]);
    assigned = event => eventAssigneeKeys(event).some(key => keys.has(key));
  }
  // Each event goes to the calendar its kind is in, and not at all when its kind is not sent. An action event (a
  // scheduled text, email, to-do or post) is assigned to nobody, so it is the person's own when they planned it.
  const known = new Set(shared.groups.map(g => g.id)), titles = new Map(shared.groups.map(g => [g.id, g.title]));
  const owner = text(acct.owner).toLowerCase();
  const mine = (event: Obj) => {
    if (!shared.calendarOf.has(groupOf(event, known))) return false;
    if (!text(event.schedule_layer)) return assigned(event);
    return all || text(event.created_by_user_id).toLowerCase() === owner || assigned(event);
  };
  const out = new Map<string, OurEvent>();
  const add = (our: OurEvent) => {
    const kind = groupOf(our.event, known);
    our.group = shared.calendarOf.get(kind);
    if (!text(our.event.event_type_name || our.event.type_name) && kind !== "other") our.event = { ...our.event, event_type_name: titles.get(kind) };
    out.set(ourKey(our), our);
  };
  for (const project of range.projects) {
    const data = object(project.data);
    for (const raw of Array.isArray(data.events) ? data.events : []) {
      const event = object(raw);
      if (!text(event.id) || !mine(event) || (all && !canViewAppointmentDepartment(ctx, event as never))) continue;
      add({ source: "project", projectId: text(project.id), eventId: text(event.id), event, project: data });
    }
  }
  for (const document of range.calendar) {
    const event = { ...object(document.data), id: text(object(document.data).id) || text(document.id) };
    if (!mine(event) || (all && !canViewAppointmentDepartment(ctx, event as never))) continue;
    add({ source: "calendar", projectId: "", eventId: text(document.id), event, project: {} });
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

async function writeOurEvent(p: CalendarProvider, org: string, ctx: PlatformAuthContext, our: { source: string; projectId: string; eventId: string }, patch: Obj) {
  const { withChangeSource } = await import("../history/source.js");
  const api = await import("../platform/api.js");
  await withChangeSource({ kind: "person", user_id: ctx.userId, tool: p.service }, async () => {
    if (our.source === "project") await api.saveProjectScheduleEvent(org, our.projectId, ctx, { branch_id: text(ctx.branchId) || "default", event: { id: our.eventId, ...patch } });
    else await api.saveCalendarEventDocument(org, our.eventId, { data: patch }, false, ctx);
  });
}

/** An event made there takes the type of the calendar it was made in; if that type will not take it, a plain one. */
async function createOurEvent(p: CalendarProvider, org: string, ctx: PlatformAuthContext, acct: Obj, remote: RemoteEvent, timezone: string, group?: CalendarGroup) {
  if (group?.kind === "type") {
    try { return await createOurEventOfType(p, org, ctx, acct, remote, timezone, group.key); }
    catch { /* The type's own rules refused it (who may be assigned, for one): fall back to a plain event. */ }
  }
  return createOurEventOfType(p, org, ctx, acct, remote, timezone, "custom");
}
async function createOurEventOfType(p: CalendarProvider, org: string, ctx: PlatformAuthContext, acct: Obj, remote: RemoteEvent, timezone: string, typeId: string) {
  const { withChangeSource } = await import("../history/source.js");
  const api = await import("../platform/api.js");
  const { readDocument } = await import("../platform/storage.js");
  const user = object(object(await readDocument(org, "users", ctx.userId).catch(() => null))?.data);
  const name = text(user.name || user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" ") || user.email);
  const fields = ourChangesFrom(remote, timezone, {});
  const eventId = `${p.idPrefix}_${createHash("sha256").update(`${text(acct.id)}|${remote.id}`).digest("hex").slice(0, 24)}`;
  const data: Obj = { id: eventId, title: fields.title || "Busy", description: text(fields.description), notes: text(fields.notes), start_at: fields.start_at, end_at: fields.end_at, duration_minutes: fields.duration_minutes, all_day: fields.all_day === true,
    status: "scheduled", event_type_id: typeId, type_id: typeId, event_type_default_id: typeId, branch_id: text(acct.branchId) || "default", source: p.service,
    resource_refs: [{ kind: "organization_user", id: ctx.userId, name, role: "crew" }], ...(text(remote.location) ? { location: text(remote.location) } : {}),
    created_at: now(), updated_at: now() };
  // Google's metadata keeps the name it had before there were other services.
  const metadata = p.id === "google" ? { google_calendar: { account_id: text(acct.id), google_event_id: remote.id } } : { [p.service]: { account_id: text(acct.id), event_id: remote.id } };
  await withChangeSource({ kind: "person", user_id: ctx.userId, tool: p.service }, async () => {
    await api.saveCalendarEventDocument(org, eventId, { id: eventId, data, metadata }, true, ctx);
  });
  return { source: "calendar" as const, projectId: "", eventId };
}

// ── Sync ─────────────────────────────────────────────────────────────────────

/** A link between one of ours and the service's event. `googleId` is the service's event id (named when only Google synced). */
type Link = Obj & { id: string; ourKey: string; googleId: string; origin: "firstmate" | "google"; ours: string; pushed: string; state?: string };
const linkKey = (acct: string, remoteId: string) => `${acct}:${remoteId}`;

async function saveAccountPatch(p: CalendarProvider, org: string, key: string, patch: Obj) {
  return db().transaction(async () => {
    const current = await read(org, p.kind, key);
    if (!current) return null;
    const { id: _id, revision, ...rest } = current;
    return save(org, p.kind, key, { ...rest, ...patch }, Number(revision));
  }, `${org}:${p.kind}:${key}`);
}
async function putLink(p: CalendarProvider, org: string, link: Omit<Link, "id"> & { id?: string }, acct: string) {
  const key = linkKey(acct, link.googleId);
  const existing = await read(org, p.linkKind, key);
  const { id: _id, revision: _revision, ...value } = link as Obj;
  await save(org, p.linkKind, key, { ...value, at: now() }, existing ? Number(existing.revision) : 0);
}
async function dropLink(p: CalendarProvider, org: string, acct: string, remoteId: string) {
  await db().prepare("DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?").run(org, p.linkKind, linkKey(acct, remoteId));
}

/** One sync of one account: its calendars are made or tidied, the service's changes come in, then ours go out. */
export async function syncAccount(p: CalendarProvider, org: string, key: string) {
  return runPlatformTask(`${p.kind}:${org}:${key}`, 0, async () => {
    let acct = await read(org, p.kind, key);
    if (!acct || acct.enabled !== true || acct.status !== "active") return { skipped: true, more: false };
    const counts = { out: 0, in: 0, created: 0, removed: 0, undone: 0 };
    const notices: Obj[] = Array.isArray(acct.notices) ? [...acct.notices.map(object)] : [];
    const notice = (message: string) => { notices.push({ at: now(), message }); while (notices.length > 20) notices.shift(); };
    const syncing = { since: now(), done: 0, total: 0 };
    await saveAccountPatch(p, org, key, { syncing });
    try {
      const ctx = await backgroundAuthContext(org, text(acct.owner));
      // A connection from before it was recorded who chose "Events I'm on" had it as the default: it takes today's.
      if (!text(acct.eventsBy)) acct = (await saveAccountPatch(p, org, key, { events: acct.events === "all" ? "all" : defaultEvents(ctx), eventsBy: "default" })) || acct;
      const timezone = await resolveOrganizationTimezone(org, text(acct.branchId) || "default");
      const origin = publicOrigin();
      const client = clientFor(p, org, { ...acct, organization_id: org, timezone });
      const acctId = text(acct.id), legacyCalendar = text(acct.calendarId);
      const canEdit = hasPermission(ctx, SCHEDULE_MANAGE);
      const fieldsHash = (event: Obj) => sha(editableFields(event));
      const shared = await sharedGroups(org, acct);
      const colorOf = new Map(shared.calendars.map(c => [c.id, c.color]));
      const payloadOf = (our: OurEvent) => ({ ...eventPayload({ ...acct, organization_id: org }, our, { origin, timezone }), ...(our.group && colorOf.has(our.group) && p.eventColor ? p.eventColor(colorOf.get(our.group)!) : {}) });
      const hashOf = (our: OurEvent) => sha(payloadOf(our));
      const company = await companyName(org);
      const brand = p.brand;

      // 0. A calendar in the service for each of the person's calendars that has something in it. The single calendar
      // of a Google connection made before calendars were split becomes Operations (or the first one in use); links
      // from then name no calendar and are on it. Calendars of an earlier layout (one per event type) are deleted below
      // like any other calendar no longer in use, and their events written again to the calendars they belong in now.
      const calendars: Record<string, { id: string; name: string; color?: string }> = {};
      for (const [group, value] of Object.entries(object(acct.calendars))) if (text(object(value).id)) calendars[group] = { id: text(object(value).id), name: text(object(value).name), ...(text(object(value).color) ? { color: text(object(value).color) } : {}) };
      const tokens: Record<string, string> = Object.fromEntries(Object.entries(object(acct.syncTokens)).map(([id, token]) => [id, text(token)]));
      if (legacyCalendar && !Object.values(calendars).some(c => c.id === legacyCalendar)) {
        const adopt = shared.on.has("operations") ? "operations" : [...shared.on][0];
        if (adopt && !calendars[adopt]) calendars[adopt] = { id: legacyCalendar, name: text(acct.calendarName) };
        tokens[legacyCalendar] ??= text(acct.syncToken);
      }
      const linkCalendar = (link: Obj) => text(link.calendarId) || legacyCalendar;
      const links = new Map<string, Link>(), byOur = new Map<string, Link>();
      for (const row of (await list(org, p.linkKind)).filter(r => text(r.id).startsWith(`${acctId}:`))) {
        const link = row as Link; links.set(text(link.googleId), link); byOur.set(text(link.ourKey), link);
      }
      const forgetCalendar = async (group: string) => {
        const id = calendars[group]!.id;
        for (const link of [...byOur.values()]) if (linkCalendar(link) === id) { await dropLink(p, org, acctId, link.googleId); byOur.delete(link.ourKey); links.delete(link.googleId); }
        delete calendars[group]; delete tokens[id];
      };
      if (acct.checkCalendars === true) {
        for (const group of Object.keys(calendars)) if (!(await client.calendarExists(calendars[group]!.id).catch(() => true))) await forgetCalendar(group);
      }
      for (const group of Object.keys(calendars)) {
        if (shared.on.has(group)) continue;
        // A calendar removed, emptied or from an earlier layout: it leaves the service with the events on it.
        await client.deleteCalendar(calendars[group]!.id);
        await forgetCalendar(group);
      }
      for (const set of shared.calendars.filter(c => shared.on.has(c.id))) {
        const name = calendarName(company, set);
        if (!calendars[set.id]) calendars[set.id] = { id: await client.createCalendar(name, timezone, set.color), name, color: set.color };
        else if (calendars[set.id]!.name !== name || (!p.eventColor && calendars[set.id]!.color !== set.color)) {
          await client.renameCalendar(calendars[set.id]!.id, name, set.color).catch(() => undefined);
          calendars[set.id] = { ...calendars[set.id]!, name, color: set.color };
        }
      }
      await saveAccountPatch(p, org, key, { calendars, checkCalendars: false });
      // An event made there takes the first event type in the calendar it was made in.
      const groupByCalendar = new Map(Object.entries(calendars).map(([set, c]) => [c.id, shared.groups.find(g => g.kind === "type" && shared.calendarOf.get(g.id) === set)]));

      // 1. The service's changes, calendar by calendar.
      const timeMin = new Date(windowStart(acct)).toISOString();
      let ours = await ourEvents(org, acct, ctx, shared);
      let changedOurs = false;
      for (const calendar of Object.values(calendars)) {
        let pulled: { items: RemoteEvent[]; nextSyncToken: string };
        try { pulled = await client.changes(calendar.id, tokens[calendar.id] || "", timeMin); }
        catch (error) {
          if (!(error instanceof CalendarError && error.status === 410)) throw error;
          pulled = await client.changes(calendar.id, "", timeMin);
        }
        for (const remote of pulled.items) {
          const found = links.get(remote.id);
          const link = found && linkCalendar(found) === calendar.id ? found : undefined;
          if (found && !link) continue; // The event moved to another of our calendars: this is the old copy.
          if (remote.status === "cancelled") {
            if (!link) continue;
            if (link.origin === "google") {
              const our = await readOurEvent(org, link.ourKey);
              if (our && !["cancelled", "canceled"].includes(text(our.event.status)) && canEdit) {
                try { await writeOurEvent(p, org, ctx, our, { status: "cancelled" }); counts.in++; changedOurs = true; }
                catch (error) { notice(`"${text(our.event.title)}" was deleted in ${brand} but could not be cancelled here: ${safeMessage(p, error)}`); }
              }
              await dropLink(p, org, acctId, remote.id); byOur.delete(link.ourKey); links.delete(remote.id);
            } else {
              // One of ours deleted there: it leaves that calendar and stays on the schedule.
              await putLink(p, org, { ...link, state: "removed_in_google" }, acctId); link.state = "removed_in_google"; counts.removed++;
            }
            continue;
          }
          if (remote.recurrence || remote.recurringEventId) continue; // Repeating events are not brought in.
          if (!link) {
            let priv = object(object(remote.extendedProperties).private);
            // A service whose changes leave out private properties is asked for them, only for events that look like ours.
            if (!text(priv.fm_event) && client.privateOf && text(remote.description).includes(FOOTER_MARK)) priv = await client.privateOf(calendar.id, remote.id).catch(() => ({}));
            if (text(priv.fm_account) === acctId && text(priv.fm_event)) {
              // Our own event whose link was lost: link it again, as already pushed.
              const relinked: Link = { id: "", ourKey: ourKey({ source: text(priv.fm_source), projectId: text(priv.fm_project), eventId: text(priv.fm_event) }), googleId: remote.id, calendarId: calendar.id, origin: "firstmate", ours: "", pushed: fieldsHash(remote) };
              await putLink(p, org, relinked, acctId); links.set(remote.id, relinked); byOur.set(relinked.ourKey, relinked);
              continue;
            }
            if (text(priv.fm_event)) continue; // One of ours from another connection (a copied calendar): never brought in.
            if (!canEdit) { notice(`"${text(remote.summary) || "An event"}" was added in ${brand}, but you cannot add to the schedule, so it stays only in ${brand}.`); continue; }
            try {
              const created = await createOurEvent(p, org, ctx, acct, remote, timezone, groupByCalendar.get(calendar.id));
              const made: Link = { id: "", ourKey: ourKey(created), googleId: remote.id, calendarId: calendar.id, origin: "google", ours: "", pushed: fieldsHash(remote) };
              await putLink(p, org, made, acctId); links.set(remote.id, made); byOur.set(made.ourKey, made);
              counts.created++; changedOurs = true;
            } catch (error) { notice(`"${text(remote.summary) || "An event"}" from ${brand} could not be added: ${safeMessage(p, error)}`); }
            continue;
          }
          if (link.state === "removed_in_google") continue;
          if (fieldsHash(remote) === link.pushed) continue; // Our own write coming back.
          const our = ours.get(link.ourKey) || await readOurEvent(org, link.ourKey);
          if (!our) continue;
          const oursChanged = !!link.ours && hashOf(our) !== link.ours;
          const remoteNewer = Date.parse(text(remote.updated)) > Date.parse(text(our.event.updated_at || "0"));
          if (oursChanged && !remoteNewer) continue; // Both changed and ours is newer: ours goes out below.
          const patch = ourChangesFrom(remote, timezone, our.event);
          if (!Object.keys(patch).length) { await putLink(p, org, { ...link, pushed: fieldsHash(remote) }, acctId); link.pushed = fieldsHash(remote); continue; }
          if (!canEdit) {
            notice(`Your change to "${text(our.event.title)}" in ${brand} was undone: you cannot change the schedule.`);
            link.ours = ""; counts.undone++; continue; // Forces our version back out.
          }
          try {
            await writeOurEvent(p, org, ctx, our, patch);
            link.pushed = fieldsHash(remote);
            const after = await readOurEvent(org, link.ourKey);
            link.ours = after ? hashOf({ ...after, group: our.group, event: { ...after.event, ...(our.event.event_type_name && !after.event.event_type_name ? { event_type_name: our.event.event_type_name } : {}) } }) : "";
            await putLink(p, org, link, acctId);
            counts.in++; changedOurs = true;
          } catch (error) {
            const code = text(object(error).code);
            notice(code === "project_event_locked" ? `"${text(our.event.title)}" is locked in FirstMate, so its new time in ${brand} was undone.` : `Your change to "${text(our.event.title)}" in ${brand} could not be saved and was undone: ${safeMessage(p, error)}`);
            link.ours = ""; counts.undone++;
          }
        }
        tokens[calendar.id] = pulled.nextSyncToken || tokens[calendar.id] || "";
      }
      if (changedOurs) ours = await ourEvents(org, acct, ctx, shared);

      // 2. Ours go out, each to its group's calendar (an event whose type changed moves calendar).
      const pending: Array<[string, OurEvent, string]> = [];
      for (const [key, our] of ours) {
        const target = our.group ? calendars[our.group]?.id : undefined;
        if (!target) continue;
        const link = byOur.get(key);
        if (link && linkCalendar(link) === target && (link.state === "removed_in_google" || link.ours === hashOf(our))) continue;
        pending.push([key, our, target]);
      }
      const stale = [...byOur.values()].filter(link => !ours.has(link.ourKey));
      syncing.total = Math.min(WRITE_BUDGET, pending.length + stale.length);
      const progress = async () => { syncing.done++; if (syncing.done % 10 === 0) await saveAccountPatch(p, org, key, { syncing }); };
      let budget = WRITE_BUDGET;
      for (const [key, our, target] of pending) {
        if (budget <= 0) break;
        let link = byOur.get(key);
        const payload = payloadOf(our), hash = sha(payload);
        budget--;
        try {
          const origin = link?.origin || "firstmate";
          if (link && linkCalendar(link) !== target) {
            if (link.state !== "removed_in_google") await client.remove(linkCalendar(link), link.googleId);
            await dropLink(p, org, acctId, link.googleId); links.delete(link.googleId); byOur.delete(key); link = undefined;
          }
          let written: RemoteEvent;
          if (link) {
            try { written = await client.patch(target, link.googleId, payload); }
            catch (error) { if (!(error instanceof CalendarError && (error.status === 404 || error.status === 410))) throw error; written = await client.insert(target, { ...payload, id: remoteEventId(acctId, key) + "r" + Date.now().toString(32) }); await dropLink(p, org, acctId, link.googleId); }
          } else {
            const gid = remoteEventId(acctId, key);
            try { written = await client.insert(target, { ...payload, id: gid }); }
            catch (error) { if (!(error instanceof CalendarError && error.status === 409)) throw error; written = await client.patch(target, gid, { ...payload, status: "confirmed" }); }
          }
          const next: Link = { id: "", ourKey: key, googleId: text(written.id), calendarId: target, origin, ours: hash, pushed: fieldsHash(written) };
          await putLink(p, org, next, acctId); byOur.set(key, next); links.set(next.googleId, next);
          counts.out++;
        } catch (error) {
          if (error instanceof CalendarError && (error.status === 401 || error.status === 403 || error.status === 404 && /calendar/i.test(error.reason))) throw error;
          notice(`"${text(our.event.title)}" could not be written to ${brand}: ${safeMessage(p, error)}`);
        }
        await progress();
      }
      // Linked events no longer ours to show: gone, cancelled, unscheduled, no longer assigned or in a group turned
      // off. An event that only aged out of the window stays there as it was.
      for (const link of stale) {
        if (budget <= 0) break;
        const our = await readOurEvent(org, link.ourKey);
        const end = our ? Date.parse(text(our.event.end_at || our.event.start_at)) : NaN;
        const cancelled = our ? ["cancelled", "canceled", "unscheduled", "deleted"].includes(text(our.event.status).toLowerCase()) : true;
        if (our && !cancelled && Number.isFinite(end) && end < windowStart(acct)) continue;
        if (our && !cancelled && Number.isFinite(end) && end > Date.now() + FUTURE_DAYS * DAY_MS) continue;
        budget--;
        if (link.state !== "removed_in_google") await client.remove(linkCalendar(link), link.googleId);
        await dropLink(p, org, acctId, link.googleId); byOur.delete(link.ourKey);
        counts.out++;
        await progress();
      }
      const more = budget <= 0;
      const previous = object(acct.counts);
      // Nothing is the person's own: say how many they would see with every event, so the page can offer that.
      let elsewhere = 0;
      if (acct.events !== "all" && ours.size === 0 && hasPermission(ctx, SCHEDULE_VIEW)) elsewhere = (await ourEvents(org, { ...acct, events: "all" }, ctx, shared)).size;
      const total = { elsewhere, out: Number(previous.out || 0) + counts.out, in: Number(previous.in || 0) + counts.in + counts.created, removed: Number(previous.removed || 0) + counts.removed, undone: Number(previous.undone || 0) + counts.undone, linked: byOur.size };
      await saveAccountPatch(p, org, key, { calendars, syncTokens: tokens, counts: total, notices, syncing: null, lastSyncAt: now(), lastError: "", failures: 0, nextSyncAt: new Date(Date.now() + (more ? 15_000 : SYNC_MINUTES * 60_000)).toISOString() });
      return { skipped: false, more, counts };
    } catch (error) {
      const failures = Number(acct.failures || 0) + 1;
      await saveAccountPatch(p, org, key, { syncing: null, lastSyncAt: now(), lastError: safeMessage(p, error), failures, notices, nextSyncAt: new Date(Date.now() + Math.min(6 * 3_600_000, SYNC_MINUTES * 60_000 * 2 ** Math.min(failures, 7))).toISOString() });
      return { skipped: false, more: false, error: safeMessage(p, error) };
    }
  });
}

/** The worker lane of one service: due accounts across organizations, a few per tick. */
export async function calendarTick(p: CalendarProvider) {
  const rows = await db().prepare("SELECT organization_id,id,value_json FROM integration_objects WHERE kind=? ORDER BY updated_at").all(p.kind);
  const due = rows.map(r => ({ org: String(r.organization_id), key: String(r.id), value: object(JSON.parse(String(r.value_json))) }))
    .filter(r => r.value.enabled === true && r.value.status === "active" && text(r.value.nextSyncAt) <= now()).slice(0, 5);
  const { isCapabilityEnabled } = await import("../platform/capabilities.js");
  for (const row of due) {
    // The switch off stops the sync where it is; turning it on again carries on.
    if (!(await Promise.resolve(isCapabilityEnabled(row.org, p.capability)).catch(() => false))) { await saveAccountPatch(p, row.org, row.key, { nextSyncAt: new Date(Date.now() + 10 * 60_000).toISOString() }); continue; }
    await syncAccount(p, row.org, row.key).catch(() => undefined);
  }
}

/**
 * Syncs now. `full` reads every calendar from the start of the window again instead of from the service's last changes,
 * which is how events made there before the window was widened come in (ours go out on any sync).
 */
export async function syncNow(p: CalendarProvider, ctx: PlatformAuthContext, raw?: unknown) {
  const { full } = z.object({ full: z.boolean().optional() }).strict().parse(raw ?? {});
  let acct = await requireOwnAccount(p, ctx);
  if (full) { await saveAccountPatch(p, ctx.orgId, text(acct.id), { syncTokens: {}, syncToken: "" }); acct = await requireOwnAccount(p, ctx); }
  // A sync already running (the first one after connecting, or the worker's) finishes first; then this one runs.
  let result = await syncAccount(p, ctx.orgId, text(acct.id));
  for (let wait = 0; !result.ran && wait < 120; wait++) { await new Promise(r => setTimeout(r, 250)); result = await syncAccount(p, ctx.orgId, text(acct.id)); }
  // A big sync carries on in the background; the settings page shows its progress.
  if (result.ran && (result.value as Obj).more) syncSoon(p, ctx.orgId, text(acct.id));
  return { result: result.ran ? result.value : { busy: true }, account: publicAccount(p, await requireOwnAccount(p, ctx)) };
}

// ── The sample calendar's own page (development) ─────────────────────────────
// What a person would do in the service: list, add, change and delete events on the sample calendar.

const sampleEventSchema = z.object({ summary: z.string().trim().max(300).optional(), description: z.string().max(8000).optional(), start: z.string().max(40), end: z.string().max(40), allDay: z.boolean().default(false), calendarId: z.string().max(120).optional() }).strict();
async function sampleAccount(p: CalendarProvider, ctx: PlatformAuthContext) {
  const acct = await requireOwnAccount(p, ctx);
  if (acct.mode !== "sample") throw conflict(`${p.service}_not_sample`, `This is a real ${p.name}: change it in ${p.brand}.`);
  return acct;
}
/** The sample's calendars, as the service lists them (the first, from before calendars were split per type, included). */
function sampleCalendars(acct: Obj) {
  const out = Object.values(object(acct.calendars)).map(object).map(c => ({ id: text(c.id), name: text(c.name) })).filter(c => c.id);
  if (text(acct.calendarId) && !out.some(c => c.id === text(acct.calendarId))) out.push({ id: text(acct.calendarId), name: text(acct.calendarName) });
  return out;
}
export async function listSampleEvents(p: CalendarProvider, ctx: PlatformAuthContext) {
  const acct = await sampleAccount(p, ctx), calendars = sampleCalendars(acct), legacy = `sample_${text(acct.id)}`;
  return { calendars, events: (await sampleRows(p, ctx.orgId, text(acct.id))).filter(r => r.status !== "cancelled" && calendars.some(c => c.id === (text(r.calendarId) || legacy))).map(r => { const { revision: _r, seq: _s, ...e } = r; return { ...e, calendarId: text(r.calendarId) || legacy, id: text(r.id).slice(text(acct.id).length + 1) } as Obj; })
    .sort((a, b) => text(object(a.start).dateTime || object(a.start).date).localeCompare(text(object(b.start).dateTime || object(b.start).date))) };
}
async function sampleEventCalendar(p: CalendarProvider, ctx: PlatformAuthContext, acct: Obj, eventId: string) {
  const row = await read(ctx.orgId, p.sampleKind, `${text(acct.id)}:${eventId}`);
  if (!row) throw notFound(`${p.service}_sample_event`, "That event is not in the sample calendar.");
  return text(row.calendarId) || `sample_${text(acct.id)}`;
}
export async function saveSampleEvent(p: CalendarProvider, ctx: PlatformAuthContext, eventId: string, raw: unknown) {
  const acct = await sampleAccount(p, ctx), input = sampleEventSchema.parse(raw ?? {});
  const client = sampleClient(p, ctx.orgId, acct), calendars = sampleCalendars(acct);
  const times = input.allDay ? { start: { date: input.start.slice(0, 10) }, end: { date: input.end.slice(0, 10) } } : { start: { dateTime: new Date(input.start).toISOString() }, end: { dateTime: new Date(input.end).toISOString() } };
  if (!input.allDay && !(Date.parse(input.end) > Date.parse(input.start))) throw badRequest(`${p.service}_sample_time`, "The end must be after the start.");
  const body = { ...(input.summary !== undefined ? { summary: input.summary } : {}), ...(input.description !== undefined ? { description: input.description } : {}), ...times };
  let event: RemoteEvent;
  if (eventId) event = await client.patch(await sampleEventCalendar(p, ctx, acct, eventId), eventId, body);
  else {
    const calendarId = text(input.calendarId) || text(object(object(acct.calendars).other).id) || calendars[0]?.id || "";
    if (!calendars.some(c => c.id === calendarId)) throw badRequest(`${p.service}_sample_calendar`, "Choose one of the sample's calendars.");
    event = await client.insert(calendarId, body);
  }
  await saveAccountPatch(p, ctx.orgId, text(acct.id), { nextSyncAt: now() });
  return { event };
}
export async function deleteSampleEvent(p: CalendarProvider, ctx: PlatformAuthContext, eventId: string) {
  const acct = await sampleAccount(p, ctx);
  await sampleClient(p, ctx.orgId, acct).remove(await sampleEventCalendar(p, ctx, acct, eventId), eventId);
  await saveAccountPatch(p, ctx.orgId, text(acct.id), { nextSyncAt: now() });
  return { deleted: true };
}
