// Calendar sync with Outlook and Apple (integrations/calendar-sync.ts, outlook-calendar.ts, apple-calendar.ts;
// docs/architecture/calendar-sync.md). Google's own behaviour is in google-calendar.test.ts.
//
// Microsoft Graph and iCloud are not called: each runs against a small stand-in server here that answers as the
// service does (Graph's delta links and @removed entries, CalDAV's multistatus, sync tokens and ETags), so the clients'
// requests, translations and the engine run end to end.
import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
const servers: http.Server[] = [];

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}
function sessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {}) } });
    const session = readCookie(response.headers["set-cookie"], "fm_platform_session"), token = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (session || token) {
      cookie = [session || cookie.split("; ").find((p) => p.startsWith("fm_platform_session=")) || "", token || cookie.split("; ").find((p) => p.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((token || "").split("=")[1] || csrf);
    }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}
const FLAGS = { platform: { connections: true, google_calendar: true, outlook_calendar: true, apple_calendar: true } };
const ALL_ON = { "platform.connections": true, "platform.google_calendar": true, "platform.outlook_calendar": true, "platform.apple_calendar": true };

// ── A stand-in Microsoft Graph ──────────────────────────────────────────────────────────────────────────────────────
type GraphEvent = Record<string, any>;
function fakeGraph() {
  const calendars = new Map<string, { id: string; name: string; color: string }>();
  const events = new Map<string, GraphEvent & { calendarId: string }>();
  const log: Array<{ seq: number; calendarId: string; id: string }> = [];
  const transactions = new Map<string, string>();
  let seq = 0, ids = 0, root = "";
  const touch = (calendarId: string, id: string) => log.push({ seq: ++seq, calendarId, id });
  const shown = (e: GraphEvent) => { const { calendarId: _c, transactionId: _t, ...rest } = e; return rest; };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => body += c);
    req.on("end", () => {
      const send = (status: number, value?: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(value === undefined ? "" : JSON.stringify(value)); };
      if (req.headers.authorization !== "Bearer graph-token") return send(401, { error: { code: "InvalidAuthenticationToken" } });
      const url = new URL(req.url || "/", root), p = url.pathname, input = body ? JSON.parse(body) : {};
      let m: RegExpExecArray | null;
      if (p === "/me") return send(200, { mail: "pat@contoso.example", userPrincipalName: "pat@contoso.example" });
      if (p === "/me/calendars" && req.method === "GET") return send(200, { value: [...calendars.values()] });
      if (p === "/me/calendars" && req.method === "POST") {
        if ([...calendars.values()].some((c) => c.name === input.name)) return send(409, { error: { code: "ErrorFolderExists", message: "A folder with the specified name already exists." } });
        const calendar = { id: `cal-${++ids}`, name: input.name, color: input.color };
        calendars.set(calendar.id, calendar);
        return send(201, calendar);
      }
      if ((m = /^\/me\/calendars\/([^/]+)$/.exec(p))) {
        const calendar = calendars.get(decodeURIComponent(m[1]!));
        if (!calendar) return send(404, { error: { code: "ErrorItemNotFound" } });
        if (req.method === "PATCH") { Object.assign(calendar, input); return send(200, calendar); }
        if (req.method === "DELETE") { calendars.delete(calendar.id); for (const [id, e] of events) if (e.calendarId === calendar.id) events.delete(id); return send(204); }
        return send(200, calendar);
      }
      if ((m = /^\/me\/calendars\/([^/]+)\/calendarView\/delta$/.exec(p))) {
        const calendarId = decodeURIComponent(m[1]!);
        if (!calendars.has(calendarId)) return send(404, { error: { code: "ErrorItemNotFound" } });
        assert.ok(url.searchParams.get("startDateTime") && url.searchParams.get("endDateTime"), "a delta names its window");
        // The first page holds one event, so paging is followed.
        const all = [...events.values()].filter((e) => e.calendarId === calendarId).map(shown);
        if (all.length > 1 && !url.searchParams.get("page")) return send(200, { value: all.slice(0, 1), "@odata.nextLink": `${url.href}&page=2` });
        return send(200, { value: url.searchParams.get("page") ? all.slice(1) : all, "@odata.deltaLink": `${root}/delta/${encodeURIComponent(calendarId)}/${seq}` });
      }
      if ((m = /^\/delta\/([^/]+)\/(\d+)$/.exec(p))) {
        const calendarId = decodeURIComponent(m[1]!), since = Number(m[2]);
        const changed = [...new Set(log.filter((l) => l.seq > since && l.calendarId === calendarId).map((l) => l.id))];
        return send(200, { value: changed.map((id) => events.has(id) ? shown(events.get(id)!) : { id, "@removed": { reason: "deleted" } }), "@odata.deltaLink": `${root}/delta/${encodeURIComponent(calendarId)}/${seq}` });
      }
      if ((m = /^\/me\/calendars\/([^/]+)\/events$/.exec(p)) && req.method === "POST") {
        const calendarId = decodeURIComponent(m[1]!);
        if (input.transactionId && transactions.has(input.transactionId)) return send(201, shown(events.get(transactions.get(input.transactionId)!)!));
        const event = { ...input, id: `ev-${++ids}`, calendarId, lastModifiedDateTime: new Date().toISOString(), type: "singleInstance" };
        events.set(event.id, event);
        if (input.transactionId) transactions.set(input.transactionId, event.id);
        touch(calendarId, event.id);
        return send(201, shown(event));
      }
      if ((m = /^\/me\/events\/([^/]+)$/.exec(p))) {
        const event = events.get(decodeURIComponent(m[1]!));
        if (!event) return send(404, { error: { code: "ErrorItemNotFound" } });
        if (req.method === "PATCH") { Object.assign(event, input, { lastModifiedDateTime: new Date().toISOString() }); touch(event.calendarId, event.id); return send(200, shown(event)); }
        if (req.method === "DELETE") { events.delete(event.id); touch(event.calendarId, event.id); return send(204); }
        return send(200, shown(event));
      }
      send(404, { error: { code: "NotFound", message: p } });
    });
  });
  return {
    server, calendars, events,
    setRoot(value: string) { root = value; },
    /** What a person does in Outlook. */
    edit(id: string, patch: GraphEvent) { const event = events.get(id)!; Object.assign(event, patch, { lastModifiedDateTime: new Date(Date.now() + 1000).toISOString() }); touch(event.calendarId, id); },
    add(calendarId: string, event: GraphEvent) { const made = { type: "singleInstance", ...event, id: `ev-${++ids}`, calendarId, lastModifiedDateTime: new Date().toISOString() }; events.set(made.id, made); touch(calendarId, made.id); return made; },
    remove(id: string) { const event = events.get(id)!; events.delete(id); touch(event.calendarId, id); },
  };
}

// ── A stand-in iCloud CalDAV server ─────────────────────────────────────────────────────────────────────────────────
function fakeCalDav() {
  type Item = { ics: string; etag: string; seq: number };
  const collections = new Map<string, { name: string; color: string; items: Map<string, Item>; removed: Map<string, number> }>();
  let seq = 0, root = "";
  const AUTH = `Basic ${Buffer.from("pat@icloud.example:abcd-efgh-ijkl-mnop").toString("base64")}`;
  const ms = (inner: string, token = "") => `<?xml version="1.0" encoding="UTF-8"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${inner}${token ? `<sync-token>${token}</sync-token>` : ""}</multistatus>`;
  const collectionOf = (p: string) => { const at = p.lastIndexOf("/", p.length - 2); return p.endsWith("/") ? p : p.slice(0, p.lastIndexOf("/") + 1) || p.slice(0, at + 1); };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => body += c);
    req.on("end", () => {
      const send = (status: number, text = "", headers: Record<string, string> = {}) => { res.writeHead(status, { "Content-Type": "application/xml; charset=utf-8", ...headers }); res.end(text); };
      if (req.headers.authorization !== AUTH) return send(401);
      const p = decodeURIComponent(new URL(req.url || "/", root).pathname);
      if (req.method === "PROPFIND" && p === "/") return send(207, ms(`<response><href>/</href><propstat><prop><current-user-principal><href>/1234/principal/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response>`));
      if (req.method === "PROPFIND" && p === "/1234/principal/") return send(207, ms(`<response><href>/1234/principal/</href><propstat><prop><C:calendar-home-set><href>${root}/1234/calendars/</href></C:calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>`));
      if (req.method === "MKCALENDAR") {
        assert.match(body, /<c:comp name="VEVENT"\/>/);
        collections.set(p, { name: /<d:displayname>([^<]*)</.exec(body)![1]!.replace(/&amp;/g, "&"), color: /calendar-color>([^<]*)</.exec(body)?.[1] || "", items: new Map(), removed: new Map() });
        return send(201);
      }
      const collection = collections.get(p) || collections.get(collectionOf(p));
      if (req.method === "PROPFIND") return collections.has(p) ? send(207, ms(`<response><href>${p}</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>`)) : send(404);
      if (!collection) return send(404);
      if (req.method === "PROPPATCH") { collection.name = /<d:displayname>([^<]*)</.exec(body)?.[1] || collection.name; collection.color = /calendar-color>([^<]*)</.exec(body)?.[1] || collection.color; return send(207, ms(`<response><href>${p}</href><propstat><prop/><status>HTTP/1.1 200 OK</status></propstat></response>`)); }
      if (req.method === "DELETE" && collections.has(p)) { collections.delete(p); return send(204); }
      if (req.method === "REPORT" && body.includes("sync-collection")) {
        const token = /<d:sync-token>([^<]*)<\/d:sync-token>/.exec(body)?.[1] || "";
        if (token && !/^tok-\d+$/.test(token)) return send(403, `<error xmlns="DAV:"><valid-sync-token/></error>`);
        const since = token ? Number(token.slice(4)) : 0;
        // iCloud lists the calendar itself among its members.
        const rows = [`<response><href>${p}</href><propstat><prop><getetag>"c"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response>`];
        for (const [name, item] of collection.items) if (item.seq > since) rows.push(`<response><href>${p}${encodeURIComponent(name)}</href><propstat><prop><getetag>${item.etag}</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response>`);
        if (token) for (const [name, at] of collection.removed) if (at > since) rows.push(`<response><href>${p}${encodeURIComponent(name)}</href><status>HTTP/1.1 404 Not Found</status></response>`);
        return send(207, ms(rows.join(""), `tok-${seq}`));
      }
      if (req.method === "REPORT" && body.includes("calendar-multiget")) {
        const hrefs = [...body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((h) => h[1]!);
        return send(207, ms(hrefs.map((href) => {
          const item = collection.items.get(decodeURIComponent(href.split("/").pop()!));
          return item ? `<response><href>${href}</href><propstat><prop><getetag>${item.etag}</getetag><C:calendar-data>${item.ics.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>` : `<response><href>${href}</href><status>HTTP/1.1 404 Not Found</status></response>`;
        }).join("")));
      }
      const name = p.slice(p.lastIndexOf("/") + 1), existing = collection.items.get(name);
      if (req.method === "GET") return existing ? send(200, existing.ics, { ETag: existing.etag, "Content-Type": "text/calendar" }) : send(404);
      if (req.method === "PUT") {
        if (req.headers["if-none-match"] === "*" && existing) return send(412);
        if (req.headers["if-match"] && (!existing || req.headers["if-match"] !== existing.etag)) return send(412);
        assert.match(body, /^BEGIN:VCALENDAR\r\n/);
        assert.ok(body.split("\r\n").every((line) => Buffer.byteLength(line) <= 75), "lines are folded at 75 octets");
        seq++; collection.items.set(name, { ics: body, etag: `"e${seq}"`, seq }); collection.removed.delete(name);
        return send(existing ? 204 : 201, "", { ETag: `"e${seq}"` });
      }
      if (req.method === "DELETE") { if (!existing) return send(404); collection.items.delete(name); collection.removed.set(name, ++seq); return send(204); }
      send(405);
    });
  });
  return {
    server, collections,
    setRoot(value: string) { root = value; },
    /** What a person does on their iPhone. */
    put(collectionPath: string, name: string, ics: string) { const c = collections.get(collectionPath)!; seq++; c.items.set(name, { ics, etag: `"e${seq}"`, seq }); },
    remove(collectionPath: string, name: string) { const c = collections.get(collectionPath)!; c.items.delete(name); c.removed.set(name, ++seq); },
  };
}

const graph = fakeGraph(), caldav = fakeCalDav();

async function listen(server: http.Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as any).port}`;
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-calendars-test-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_LEAD_AI_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook") });
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: "true", FIRSTMEASURE_ARTIFACT_STORAGE: "local" });
  delete process.env.CONNECTIONS_PUBLIC_ORIGIN;
  const graphRoot = await listen(graph.server), davRoot = await listen(caldav.server);
  graph.setRoot(graphRoot); caldav.setRoot(davRoot);
  process.env.OUTLOOK_GRAPH_TEST_ROOT = graphRoot;
  process.env.APPLE_CALDAV_TEST_ROOT = `${davRoot}/`;
  const { allowFixtureOrigin } = await import("../integrations/transport.js");
  allowFixtureOrigin(graphRoot); allowFixtureOrigin(davRoot);
  await seedNewOrganizationAppFlags(FLAGS);
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  for (const server of servers) server.close();
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof sessionClient>, flags: Record<string, boolean> = ALL_ON) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User",
    company: "Calendar Test Org", organization_id: `org_cal_${suffix}`, global: { app_flags: FLAGS } });
  await enableExpandedPlatformFixture(data.organization.id, flags);
  return { orgId: String(data.organization.id), userId: String(data.user?.id || data.organization_user?.id || "") };
}
const base = (orgId: string, service: string) => `/v1/integrations/organizations/${encodeURIComponent(orgId)}/${service}`;
const hour = (h: number, day = 2) => new Date(Date.UTC(2027, 0, day, h, 0, 0)).toISOString();
async function jobFor(owner: ReturnType<typeof sessionClient>, orgId: string, userId: string, projectId: string) {
  const me = { kind: "organization_user", id: userId, name: "Owner User", role: "crew" };
  await owner.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, title: "Smith roof", customer_name: "Pat Smith", address: "12 Elm St", events: [] }, metadata: { kind: "platform_project" } });
  const events = `/v1/platform/organizations/${orgId}/projects/${projectId}/events`;
  await owner.request("POST", events, { event: { id: "ev_mine", type_id: "custom", title: "Tear-off", description: "Bring the big tarp", start_at: hour(14), end_at: hour(18), resource_refs: [me] } });
  return events;
}

test("Outlook and Apple routes refuse anonymous callers, other organizations and organizations with their switch off", async () => {
  const owner = sessionClient(), other = sessionClient(), anonymous = sessionClient(), off = sessionClient();
  const { orgId } = await register(owner);
  await register(other);
  for (const service of ["outlook-calendar", "apple-calendar"]) {
    for (const [method, url] of [["GET", base(orgId, service)], ["POST", base(orgId, service)], ["PATCH", base(orgId, service)], ["DELETE", base(orgId, service)], ["POST", `${base(orgId, service)}/sync`], ["POST", `${base(orgId, service)}/password`], ["GET", `${base(orgId, service)}/sample/events`]] as const) {
      const body = method === "GET" || method === "DELETE" ? undefined : {};
      assert.equal((await anonymous.raw(method, url, body)).statusCode, 401, `${method} ${url} anonymous`);
      assert.equal((await other.raw(method, url, body)).statusCode, 403, `${method} ${url} another organization`);
    }
  }
  const { orgId: offOrg } = await register(off, { "platform.connections": true, "platform.google_calendar": true, "platform.outlook_calendar": false, "platform.apple_calendar": false });
  for (const service of ["outlook_calendar", "apple_calendar"]) {
    const refused = await off.raw("GET", base(offOrg, service.replace("_", "-")));
    assert.equal(refused.statusCode, 403);
    assert.match(refused.body, new RegExp(service));
  }
  assert.equal((await off.raw("GET", base(offOrg, "google-calendar"))).statusCode, 200, "each service has its own switch");
  // Outlook sign-in needs the platform's Microsoft app and public origin; Apple needs an ID and app password.
  const outlook = await owner.raw("POST", base(orgId, "outlook-calendar"), { mode: "outlook" });
  assert.equal(outlook.statusCode, 409);
  assert.match(outlook.body, /outlook_calendar_unconfigured/);
  const apple = await owner.raw("POST", base(orgId, "apple-calendar"), { mode: "apple" });
  assert.equal(apple.statusCode, 400);
  assert.match(apple.body, /app-specific password/);
  const state = await owner.request("GET", base(orgId, "apple-calendar"));
  assert.equal(state.sign, "password");
  assert.equal(state.configured.ready, true, "Apple needs nothing configured on the server");
  const callback = await anonymous.raw("GET", "/v1/integrations/outlook-calendar/oauth/callback?state=ocal_aaaaaaaaaaaaaaaaaaaaaaaa&code=x");
  assert.equal(callback.statusCode, 200);
  assert.match(callback.body, /was not connected/);
});

test("one person can sync Google, Outlook and Apple sample calendars at once, each in its own calendars", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  await jobFor(owner, orgId, userId, "proj_three");
  for (const service of ["google-calendar", "outlook-calendar", "apple-calendar"]) {
    const { account } = await owner.request("POST", base(orgId, service), { mode: "sample", events: "mine" });
    assert.equal(account.status, "active");
    const synced = await owner.request("POST", `${base(orgId, service)}/sync`, {});
    assert.equal(synced.account.lastError, "", `${service}: ${synced.account.lastError}`);
    const listed = (await owner.request("GET", `${base(orgId, service)}/sample/events`)).events as any[];
    assert.equal(listed.length, 1, `${service} has the event`);
    assert.equal(listed[0].summary, "Tear-off");
  }
  // An edit in Apple's comes back, and goes out to the other two.
  const apple = (await owner.request("GET", `${base(orgId, "apple-calendar")}/sample/events`)).events[0];
  await owner.request("PATCH", `${base(orgId, "apple-calendar")}/sample/events/${apple.id}`, { summary: "Tear-off (Apple)", start: hour(15), end: hour(19) });
  const back = await owner.request("POST", `${base(orgId, "apple-calendar")}/sync`, {});
  assert.equal(back.result.counts.in, 1);
  await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  const outlook = (await owner.request("GET", `${base(orgId, "outlook-calendar")}/sample/events`)).events[0];
  assert.equal(outlook.summary, "Tear-off (Apple)");
  assert.equal(outlook.start.dateTime, hour(15));
  // An event made in Outlook's comes onto the schedule as an Outlook event.
  await owner.request("POST", `${base(orgId, "outlook-calendar")}/sample/events`, { summary: "Supplier call", start: hour(9, 4), end: hour(10, 4) });
  await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  const storage = await import("../platform/storage.js");
  const made = ((await storage.listDocuments(orgId, "calendar_events")) as any[]).find((d) => d.data.title === "Supplier call");
  assert.ok(made, "the Outlook event is on the schedule");
  assert.equal(made.data.source, "outlook_calendar");
  assert.match(made.id, /^ocal_/);
  // Disconnecting one leaves the others.
  await owner.request("DELETE", base(orgId, "outlook-calendar"));
  assert.equal((await owner.request("GET", base(orgId, "outlook-calendar"))).account, null);
  assert.equal((await owner.request("GET", base(orgId, "google-calendar"))).account.status, "active");
});

test("Outlook through Microsoft Graph: calendars made and colored, events out, edits, new events and deletions in", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  const events = await jobFor(owner, orgId, userId, "proj_graph");
  // The sign-in itself is Microsoft's; the connection it leaves behind is made here.
  const { OUTLOOK } = await import("../integrations/outlook-calendar.js");
  const { save } = await import("../integrations/storage.js");
  const { storeCredentials } = await import("../integrations/credentials.js");
  const key = `ocal_test_${Date.now().toString(36)}`;
  await save(orgId, "outlook-calendar", key, { provider: "outlook", mode: "outlook", owner: userId, branchId: "default", events: "mine", eventsBy: "person", pastDays: 30, calendars: {}, counts: {}, notices: [], status: "active", enabled: true, email: "pat@contoso.example", nextSyncAt: new Date().toISOString() }, 0);
  await storeCredentials(orgId, key, OUTLOOK.oauth!.vault, { accessToken: "graph-token", refreshToken: "r", expiresAt: Date.now() + 3_600_000 });
  // A calendar of the same name left from an earlier connection is reused, not refused.
  graph.calendars.set("cal-left", { id: "cal-left", name: "Calendar Test Org · Operations", color: "auto" });

  let synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.equal(synced.account.lastError, "", synced.account.lastError);
  const operations = synced.account.google.find((c: any) => c.calendar === "operations");
  assert.equal(operations.id, "cal-left");
  assert.equal(graph.calendars.get("cal-left")!.color, "lightGreen", "the calendar takes its column's color");
  const mine = [...graph.events.values()].filter((e) => e.calendarId === "cal-left");
  assert.equal(mine.length, 1);
  const out = mine[0]!;
  assert.equal(out.subject, "Tear-off");
  assert.equal(out.location.displayName, "12 Elm St");
  assert.deepEqual(out.start, { dateTime: hour(14).replace(/Z$/, ""), timeZone: "UTC" });
  assert.equal(out.body.contentType, "text");
  assert.match(out.body.content, /^Bring the big tarp\n\n──────── FirstMate ────────/);
  assert.match(out.transactionId, /^fm[0-9a-f]{40}$/);
  assert.equal(JSON.parse(out.singleValueExtendedProperties[0].value).fm_event, "ev_mine");

  // Nothing changed: nothing is written.
  const before = out.lastModifiedDateTime;
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.equal(synced.result.counts.out, 0);
  assert.equal(graph.events.get(out.id)!.lastModifiedDateTime, before);

  // Edited in Outlook, with the body as Outlook sends HTML back: the time, title and notes come in.
  graph.edit(out.id, { subject: "Tear-off (Outlook)", start: { dateTime: "2027-01-02T16:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-01-02T20:00:00.0000000", timeZone: "UTC" },
    body: { contentType: "html", content: `<html><body><p>Tarp &amp; magnets</p><p>──────── FirstMate ────────<br>Project: Smith roof</p></body></html>` } });
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.equal(synced.result.counts.in, 1, JSON.stringify(synced.account.notices));
  let project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/proj_graph`);
  let event = project.document.data.events.find((e: any) => e.id === "ev_mine");
  assert.equal(event.title, "Tear-off (Outlook)");
  assert.equal(event.description, "Tarp & magnets");
  assert.equal(event.start_at, hour(16));

  // Made in Outlook (a repeating one is left alone).
  graph.add("cal-left", { subject: "Permit pickup", isAllDay: true, start: { dateTime: "2027-01-05T00:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-01-06T00:00:00.0000000", timeZone: "UTC" }, body: { contentType: "text", content: "" } });
  graph.add("cal-left", { subject: "Weekly meeting", type: "seriesMaster", start: { dateTime: "2027-01-05T15:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-01-05T16:00:00.0000000", timeZone: "UTC" }, body: { contentType: "text", content: "" } });
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.equal(synced.result.counts.created, 1);
  const storage = await import("../platform/storage.js");
  const permit = ((await storage.listDocuments(orgId, "calendar_events")) as any[]).find((d) => d.data.title === "Permit pickup");
  assert.ok(permit);
  assert.equal(permit.data.all_day, true);
  assert.ok(!((await storage.listDocuments(orgId, "calendar_events")) as any[]).some((d) => d.data.title === "Weekly meeting"));

  // Deleted in Outlook: ours leaves that calendar and stays on the schedule; one made there is cancelled.
  graph.remove(out.id);
  const permitInOutlook = [...graph.events.values()].find((e) => e.subject === "Permit pickup")!;
  graph.remove(permitInOutlook.id);
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.equal(synced.account.lastError, "");
  project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/proj_graph`);
  assert.equal(project.document.data.events.find((e: any) => e.id === "ev_mine").status, "scheduled");
  assert.equal(((await storage.readDocument(orgId, "calendar_events", permit.id)) as any).data.status, "cancelled");
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.ok(![...graph.events.values()].some((e) => e.subject?.startsWith("Tear-off")), "and is not put back");

  // A new event here goes out; renaming the calendar reaches Outlook.
  await owner.request("POST", events, { event: { id: "ev_two", type_id: "custom", title: "Gutters", start_at: hour(9, 6), end_at: hour(12, 6), resource_refs: [{ kind: "organization_user", id: userId, name: "Owner User", role: "crew" }] } });
  const state = await owner.request("GET", base(orgId, "outlook-calendar"));
  await owner.request("PATCH", base(orgId, "outlook-calendar"), { layout: { calendars: state.layout.calendars.map((c: any) => c.id === "operations" ? { ...c, name: "Jobs", color: "#f97316" } : c), assign: state.layout.assign } });
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.equal(graph.calendars.get("cal-left")!.name, "Calendar Test Org · Jobs");
  assert.equal(graph.calendars.get("cal-left")!.color, "lightOrange");
  assert.ok([...graph.events.values()].some((e) => e.subject === "Gutters"));
  // An expired sign-in is said plainly.
  await storeCredentials(orgId, key, OUTLOOK.oauth!.vault, { accessToken: "revoked", refreshToken: "", expiresAt: Date.now() + 3_600_000 });
  synced = await owner.request("POST", `${base(orgId, "outlook-calendar")}/sync`, {});
  assert.match(synced.account.lastError, /Outlook sign-in expired/);
});

test("Apple through iCloud CalDAV: sign in with an app password, calendars made, events out, iPhone edits and events in", async () => {
  const owner = sessionClient();
  const { orgId, userId } = await register(owner);
  await jobFor(owner, orgId, userId, "proj_apple");
  const service = base(orgId, "apple-calendar");
  const wrong = await owner.raw("POST", service, { mode: "apple", username: "pat@icloud.example", password: "not-the-password" });
  assert.equal(wrong.statusCode, 403);
  assert.match(wrong.body, /did not accept/);
  assert.equal((await owner.request("GET", service)).account.status, "authorizing", "a refused sign-in can be tried again");
  const { account } = await owner.request("POST", service, { mode: "apple", username: "pat@icloud.example", password: "abcd-efgh-ijkl-mnop" });
  assert.equal(account.status, "active");
  assert.equal(account.email, "pat@icloud.example");
  assert.ok(!JSON.stringify(await owner.request("GET", service)).includes("abcd-efgh"), "the password is never shown again");

  let synced = await owner.request("POST", `${service}/sync`, {});
  assert.equal(synced.account.lastError, "", synced.account.lastError);
  const operations = synced.account.google.find((c: any) => c.calendar === "operations");
  const path = new URL(operations.id).pathname;
  const collection = caldav.collections.get(path)!;
  assert.equal(collection.name, "Calendar Test Org · Operations");
  assert.equal(collection.color, "#16A34AFF");
  const [name, item] = [...collection.items.entries()][0]!;
  assert.match(name, /^fm[0-9a-f]{40}\.ics$/);
  assert.match(item.ics, /\r\nSUMMARY:Tear-off\r\n/);
  assert.match(item.ics, /\r\nDTSTART:20270102T140000Z\r\n/);
  assert.match(item.ics, /\r\nLOCATION:12 Elm St\r\n/);
  assert.match(item.ics, /\r\nX-FIRSTMATE:/);

  // Nothing changed: nothing is written.
  synced = await owner.request("POST", `${service}/sync`, {});
  assert.equal(synced.result.counts.out, 0);
  assert.equal(collection.items.get(name)!.etag, item.etag);

  // Edited on an iPhone: a local time with its zone, an alarm the person added, notes; it all comes in or stays.
  const edited = item.ics
    .replace("SUMMARY:Tear-off", "SUMMARY:Tear-off (iPhone)")
    .replace(/DTSTART:20270102T140000Z/, "DTSTART;TZID=America/New_York:20270102T100000")
    .replace(/DTEND:20270102T180000Z/, "DTEND;TZID=America/New_York:20270102T150000")
    .replace(/DESCRIPTION:[^\r]*(\r\n [^\r]*)*/, "DESCRIPTION:Tarp\\, magnets\\nand rope\\n\\n──────── FirstMate ────────\\nProject: Smith roof")
    .replace("END:VEVENT", "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\nTRIGGER:-PT30M\r\nEND:VALARM\r\nATTENDEE;CN=\"Pat; Smith\":mailto:pat@icloud.example\r\nEND:VEVENT");
  caldav.put(path, name, edited);
  synced = await owner.request("POST", `${service}/sync`, {});
  assert.equal(synced.result.counts.in, 1, JSON.stringify(synced.account.notices));
  const project = await owner.request("GET", `/v1/platform/organizations/${orgId}/projects/proj_apple`);
  const event = project.document.data.events.find((e: any) => e.id === "ev_mine");
  assert.equal(event.title, "Tear-off (iPhone)");
  assert.equal(event.start_at, hour(15), "10:00 in New York");
  assert.equal(event.end_at, hour(20));
  assert.equal(event.description, "Tarp, magnets\nand rope");

  // Changed here: written back over the iPhone's copy, keeping its alarm and attendee.
  await owner.request("POST", `/v1/platform/organizations/${orgId}/projects/proj_apple/events`, { event: { id: "ev_mine", title: "Tear-off, day 1" } });
  synced = await owner.request("POST", `${service}/sync`, {});
  const rewritten = collection.items.get(name)!.ics;
  assert.match(rewritten, /\r\nSUMMARY:Tear-off\\, day 1\r\n/);
  assert.match(rewritten, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\n/, "the alarm and its own description stay");
  assert.match(rewritten, /ATTENDEE;CN="Pat; Smith":mailto:pat@icloud.example/);
  assert.match(rewritten, /\r\nSEQUENCE:[1-9]/);
  assert.equal((rewritten.match(/^SUMMARY:/gm) || []).length, 1);

  // Made on the iPhone, in its own file name and with a long, folded title: comes onto the schedule.
  const long = "Inspection with the county and the homeowner, bring ladder ".repeat(2).trim();
  const folded = `SUMMARY:${long}`.replace(/(.{70})/g, "$1\r\n ");
  caldav.put(path, "4B2C9F1A-1111-4E2B-9C3D-ABCDEF012345.ics", ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Apple Inc.//iPhone OS 18.2//EN", "BEGIN:VEVENT", "UID:4B2C9F1A-1111-4E2B-9C3D-ABCDEF012345", "DTSTAMP:20261220T120000Z", "LAST-MODIFIED:20261220T120000Z", folded, "DTSTART;VALUE=DATE:20270108", "DTEND;VALUE=DATE:20270109", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n"));
  caldav.put(path, "repeating.ics", ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:rep", "DTSTART:20270108T150000Z", "DTEND:20270108T160000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Standup", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n"));
  synced = await owner.request("POST", `${service}/sync`, {});
  assert.equal(synced.result.counts.created, 1);
  const storage = await import("../platform/storage.js");
  const inspection = ((await storage.listDocuments(orgId, "calendar_events")) as any[]).find((d) => d.data.title === long);
  assert.ok(inspection, "the iPhone event is on the schedule");
  assert.equal(inspection.data.source, "apple_calendar");
  assert.equal(inspection.data.all_day, true);
  assert.ok(!((await storage.listDocuments(orgId, "calendar_events")) as any[]).some((d) => d.data.title === "Standup"));

  // Deleted on the iPhone: made there is cancelled here; ours leaves the calendar only.
  caldav.remove(path, "4B2C9F1A-1111-4E2B-9C3D-ABCDEF012345.ics");
  synced = await owner.request("POST", `${service}/sync`, {});
  assert.equal(((await storage.readDocument(orgId, "calendar_events", inspection.id)) as any).data.status, "cancelled");
  // A token iCloud no longer knows is a full read, not a failure.
  const { read, save } = await import("../integrations/storage.js");
  const stored = (await read(orgId, "apple-calendar", account.id))!;
  const { id, revision, ...rest } = stored;
  await save(orgId, "apple-calendar", String(id), { ...rest, syncTokens: Object.fromEntries(Object.keys(stored.syncTokens as any).map((k) => [k, "expired-token"])) }, Number(revision));
  synced = await owner.request("POST", `${service}/sync`, {});
  assert.equal(synced.account.lastError, "");
  // A new app password replaces the old one.
  const replaced = await owner.request("POST", `${service}/password`, { username: "pat@icloud.example", password: "abcd-efgh-ijkl-mnop" });
  assert.equal(replaced.account.status, "active");
});

test("iCalendar: what FirstMate writes reads back the same, and an iPhone's own parts survive a rewrite", async () => {
  const { buildIcs, parseIcs, mergeIcs } = await import("../integrations/apple-calendar.js");
  const { editableFields } = await import("../integrations/calendar-sync.js");
  const event = { summary: "Roof; day 1, crew A", description: "Notes with é and emoji 🚧 ".repeat(8) + "\n\n──────── FirstMate ────────\nLink: https://x.example/?a=1,b=2", location: "12 Elm St, Springfield",
    start: { dateTime: "2027-03-14T13:30:00.000Z" }, end: { dateTime: "2027-03-14T15:00:00.000Z" }, extendedProperties: { private: { fm_event: "e1", fm_source: "project" } } };
  const ics = buildIcs("uid-1", event);
  assert.ok(ics.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  const back = parseIcs(ics, "uid-1.ics")!;
  assert.deepEqual(editableFields(back), editableFields(event));
  assert.equal(back.location, event.location);
  assert.equal(back.extendedProperties!.private.fm_event, "e1");
  const allDay = parseIcs(buildIcs("uid-2", { summary: "Off", start: { date: "2027-03-14" }, end: { date: "2027-03-16" } }), "uid-2.ics")!;
  assert.deepEqual(allDay.start, { date: "2027-03-14" });
  assert.deepEqual(allDay.end, { date: "2027-03-16" });
  // Floating times are read in the organization's zone; a DURATION stands in for DTEND.
  const floating = parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:f\r\nDTSTART:20270314T090000\r\nDURATION:PT1H30M\r\nSUMMARY:Float\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n", "f.ics", "America/Chicago")!;
  assert.equal(floating.start!.dateTime, "2027-03-14T14:00:00.000Z");
  assert.equal(floating.end!.dateTime, "2027-03-14T15:30:00.000Z");
  // A rewrite keeps the VTIMEZONE, alarms and an override of one occurrence as they were.
  const iphone = ["BEGIN:VCALENDAR", "BEGIN:VTIMEZONE", "TZID:America/New_York", "BEGIN:STANDARD", "DTSTART:20071104T020000", "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "END:STANDARD", "END:VTIMEZONE",
    "BEGIN:VEVENT", "UID:u", "SEQUENCE:4", "DTSTART;TZID=America/New_York:20270314T090000", "DTEND;TZID=America/New_York:20270314T100000", "SUMMARY:Old", "X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC", "BEGIN:VALARM", "TRIGGER:-PT15M", "DESCRIPTION:Alarm", "END:VALARM", "END:VEVENT",
    "BEGIN:VEVENT", "UID:u", "RECURRENCE-ID:20270321T130000Z", "DTSTART:20270321T140000Z", "DTEND:20270321T150000Z", "SUMMARY:Moved one", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
  const merged = mergeIcs(iphone, { summary: "New", start: { dateTime: "2027-03-14T13:00:00.000Z" }, end: { dateTime: "2027-03-14T14:00:00.000Z" } });
  assert.match(merged, /BEGIN:VTIMEZONE\r\nTZID:America\/New_York/);
  assert.match(merged, /\r\nSEQUENCE:5\r\n/);
  assert.match(merged, /\r\nSUMMARY:New\r\n/);
  assert.match(merged, /X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC/);
  assert.match(merged, /BEGIN:VALARM\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Alarm\r\nEND:VALARM/);
  assert.match(merged, /SUMMARY:Moved one/);
  assert.doesNotMatch(merged, /SUMMARY:Old/);
  const parsed = parseIcs(merged, "u.ics")!;
  assert.equal(parsed.summary, "New");
  assert.ok(parsed.recurrence, "an event with an overridden occurrence is repeating");
});

test("Graph: events translate both ways and bodies Outlook turns into HTML read as text", async () => {
  const { fromGraph, toGraph, graphBodyText, graphColor } = await import("../integrations/outlook-calendar.js");
  const { editableFields } = await import("../integrations/calendar-sync.js");
  const event = { summary: "Delivery", description: "Line one\nLine two\n\n──────── FirstMate ────────\nProject: X", start: { dateTime: "2027-03-14T13:30:00.000Z" }, end: { dateTime: "2027-03-14T15:00:00.000Z" }, extendedProperties: { private: { fm_event: "e1" } } };
  const graphEvent: any = { ...toGraph(event, "fmabc"), id: "AAMk1", lastModifiedDateTime: "2027-01-01T00:00:00Z", type: "singleInstance" };
  assert.equal(graphEvent.transactionId, "fmabc");
  assert.deepEqual(editableFields(fromGraph(graphEvent)), editableFields(event));
  assert.equal(fromGraph(graphEvent).extendedProperties!.private.fm_event, "e1");
  const allDay = toGraph({ summary: "Off", start: { date: "2027-03-14" }, end: { date: "2027-03-15" } });
  assert.deepEqual([allDay.isAllDay, allDay.start, allDay.end], [true, { dateTime: "2027-03-14T00:00:00", timeZone: "UTC" }, { dateTime: "2027-03-15T00:00:00", timeZone: "UTC" }]);
  assert.deepEqual(fromGraph({ ...allDay, id: "x" }).start, { date: "2027-03-14" });
  assert.equal(graphBodyText({ contentType: "html", content: "<div>Line one<br>Line two</div><p>&lt;b&gt; &amp; c</p>" }), "Line one\nLine two\n<b> & c");
  assert.equal(graphBodyText({ contentType: "text", content: "a  \r\nb" }), "a\nb");
  assert.deepEqual(fromGraph({ id: "gone", "@removed": { reason: "deleted" } }), { id: "gone", status: "cancelled" });
  assert.ok(fromGraph({ id: "o", type: "occurrence", seriesMasterId: "m", start: {}, end: {} }).recurringEventId);
  assert.equal(graphColor("#2563eb"), "lightBlue");
  assert.equal(graphColor("#0891b2"), "lightTeal");
});

test("Microsoft's keys are entered on the provider keys page and make Outlook sign-in ready", async () => {
  const { providerAppKeysStatus } = await import("../integrations/provider-app-keys.js");
  const before = (await providerAppKeysStatus()).find((app) => app.id === "microsoft")!;
  assert.deepEqual(before.fields.map((f) => [f.key, f.set]), [["microsoft_client_id", false], ["microsoft_client_secret", false]]);
  assert.equal(before.configured, false);
  const { saveInternalDocument } = await import("../internal/storage.js");
  for (const key of ["microsoft_client_id", "microsoft_client_secret"]) await saveInternalDocument("server_config", key, { data: { key, value: `test-${key}` } }, { replace: true });
  process.env.CONNECTIONS_PUBLIC_ORIGIN = "https://dev.example.test";
  try {
    const after = (await providerAppKeysStatus()).find((app) => app.id === "microsoft")!;
    assert.equal(after.configured, true);
    assert.equal(after.redirect_uri, "https://dev.example.test/v1/integrations/outlook-calendar/oauth/callback");
    assert.ok(!JSON.stringify(after).includes("test-microsoft_client_secret"), "a saved secret is never shown");
  } finally {
    delete process.env.CONNECTIONS_PUBLIC_ORIGIN;
    for (const key of ["microsoft_client_id", "microsoft_client_secret"]) await saveInternalDocument("server_config", key, { data: { key, value: "" } }, { replace: true });
  }
});

test("Outlook signs in with the server's certificate when it has one, never needing a secret", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { createVerify, X509Certificate } = await import("node:crypto");
  const dir = await mkdtemp(path.join(os.tmpdir(), "ms-cert-"));
  try {
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem")], { stdio: "ignore" });
    } catch { t.skip("openssl is not installed"); return; }
    const certificate = readFileSync(path.join(dir, "c.pem"), "utf8"), key = readFileSync(path.join(dir, "k.pem"), "utf8");
    const { saveInternalDocument } = await import("../internal/storage.js");
    const values: Record<string, string> = { microsoft_client_id: "test-client", microsoft_client_certificate: certificate, microsoft_client_key: key };
    for (const [name, value] of Object.entries(values)) await saveInternalDocument("server_config", name, { data: { key: name, value } }, { replace: true });
    process.env.CONNECTIONS_PUBLIC_ORIGIN = "https://dev.example.test";
    try {
      const { outlookCalendarConfig } = await import("../integrations/outlook-calendar.js");
      const config = await outlookCalendarConfig();
      assert.equal(config.clientSecret, "");
      assert.equal(config.oauthConfigured, true);
      const tokenUrl = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
      const sent = config.credentials!(tokenUrl);
      assert.equal(sent.client_assertion_type, "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      assert.ok(!("client_secret" in sent));
      const [head, body, signature] = sent.client_assertion!.split(".");
      const header = JSON.parse(Buffer.from(head!, "base64url").toString()), claims = JSON.parse(Buffer.from(body!, "base64url").toString());
      assert.equal(header.alg, "RS256");
      assert.equal(header.x5t, Buffer.from(new X509Certificate(certificate).fingerprint.replace(/:/g, ""), "hex").toString("base64url"));
      assert.deepEqual([claims.aud, claims.iss, claims.sub], [tokenUrl, "test-client", "test-client"]);
      assert.ok(claims.exp > claims.nbf && claims.jti);
      assert.ok(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(certificate, Buffer.from(signature!, "base64url")), "signed by the certificate's key");
    } finally {
      delete process.env.CONNECTIONS_PUBLIC_ORIGIN;
      for (const name of Object.keys(values)) await saveInternalDocument("server_config", name, { data: { key: name, value: "" } }, { replace: true });
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
