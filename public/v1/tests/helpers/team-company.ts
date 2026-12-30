import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before } from "node:test";

// A company with people signed in, for what tests the Team page (GP-799): tests/team-posts.test.ts and
// tests/team-view-browser.test.ts. Importing this starts the server before the first test and stops it after the last.

export type Json = Record<string, any>;
export let app: any = null;
/** Where a browser finds this server after `listen()`: known before it starts, because only our own origins may write. */
export let origin = "";
let root = "", port = 0;
let starting: Promise<void> | null = null;
export const start = () => (starting ||= (async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "firstmate-team-test-"));
  port = await new Promise<number>(resolve => { const probe = createServer().listen(0, "127.0.0.1", () => { const free = (probe.address() as AddressInfo).port; probe.close(() => resolve(free)); }); });
  origin = `http://127.0.0.1:${port}`;
  Object.assign(process.env, {
    CORS_ALLOWED_ORIGINS: origin,
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CRM_STORAGE_ROOT: path.join(root, "crm"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  app = await (await import("../../src/app.js")).buildApp();
  await app.ready();
})());
export const listen = async () => { await start(); await app.listen({ port, host: "127.0.0.1" }); };
before(start);
after(async () => {
  app?.server.closeAllConnections?.(); if (app) await app.close();
  await (await import("../../channels/storage.js")).closeChannelsDatabase();
  await closePlatformFixtureStores();
  await (await import("../../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
export function client() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const response = await app.inject({ method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== "GET" ? { "x-platform-csrf": csrf } : {}), ...headers } });
    const set = [response.headers["set-cookie"] || []].flat() as string[], named = (name: string) => set.find(value => value.startsWith(`${name}=`))?.split(";")[0] || "";
    if (named("fm_platform_session")) { cookie = `${named("fm_platform_session")}; ${named("fm_platform_session_csrf")}`; csrf = decodeURIComponent(named("fm_platform_session_csrf").split("=")[1] || ""); }
    return response;
  };
  const request = async (method: string, url: string, payload?: unknown, expected = 0): Promise<Json> => {
    const response = await raw(method, url, payload);
    assert.ok(expected ? response.statusCode === expected : response.statusCode < 400, `${method} ${url}: ${response.statusCode} (wanted ${expected || "success"}) ${response.body.slice(0, 300)}`);
    return JSON.parse(response.body);
  };
  return { raw, request, cookies: () => cookie };
}
export async function company() {
  const owner = client(), suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const made = await owner.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `team-${suffix}@example.test`, password: "correct horse battery staple", name: "Olive Owner", company: "Team Test", organization_id: `org_team_${suffix}` });
  const org = String(made.organization.id), feed = `/v1/channels/organizations/${org}/feed`;
  await enableExpandedPlatformFixture(org, { "platform.photos_feed": true, "platform.project_photos": true, "crm.views": true, "apps.notifications": true });
  /** Someone else in the company, signed in; a normal employee unless `permissions` says otherwise. */
  const employee = async (name: string, options: { permissions?: Record<string, boolean>; status?: string } = {}) => {
    const email = `${name.toLowerCase().replace(/\W+/g, "-")}-${suffix}@example.test`, password = `${name} test password`;
    const created = await owner.request("POST", `/v1/platform/organizations/${org}/users`, { data: { email, password, name, status: options.status || "active", role: "member", org_permissions: { level: "custom", items: { view_projects: true, view_media: true, ...options.permissions } }, send_invite: false } });
    const session = client();
    await session.request("POST", "/v1/platform/auth/login", { email, password, organization_id: org });
    return { ...session, id: String(created.document.id), name };
  };
  const rows = async (who: ReturnType<typeof client>, body: Json = {}) => (await who.request("POST", `/v1/crm/organizations/${org}/kinds/team/query`, body)).rows as Json[];
  const project = async (id: string, data: Json = {}) => { await (await import("../../platform/storage.js")).upsertDocument(org, "projects", { id, data: { title: id, ...data } }); };
  const post = async (who: ReturnType<typeof client>, input: Json) => (await who.request("POST", `${feed}/posts/manual`, input));
  return { org, feed, owner, ownerId: String(made.user.id), employee, rows, project, post };
}
export async function photo(org: string, projectId: string, metadata: Json = {}, slot = "photos", bytes = PNG, contentType = "image/png") {
  const { storeMediaUpload } = await import("../../platform/storage.js");
  return String((await storeMediaUpload(org, { ownerType: "project", ownerId: projectId, slot, fileName: `p.${contentType.split("/")[1]}`, contentType, bytes, metadata })).id);
}
