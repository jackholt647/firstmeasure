import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    return await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""]
        .filter(Boolean)
        .join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

// New organizations' app flags are the config library entry app_flag_defaults/new_organization.
async function seedAppFlagDefaults(_platformRoot: string) {
  await seedNewOrganizationAppFlags({
    canvassing: { app: true }
  });
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-canvassing-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CANVASSING_STORAGE_ROOT = path.join(storageRoot, "canvassing");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.V1_LOG_LEVEL = "error";
  await seedAppFlagDefaults(process.env.PLATFORM_STORAGE_ROOT);

  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await (await import("../canvassing/store.js")).closeCanvassingStore();
  await closePlatformFixtureStores();
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Owner User",
    company: "Canvassing Test Org",
    organization_id: `org_canvas_${suffix}`,
    global: {
      app_flags: { canvassing: { app: true } }
    }
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string };
}

test("Generic Platform lead endpoint creates the project and contacts, and the lead.received rules notify", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const created = await client.request("POST", `/v1/platform/organizations/${orgId}/leads`, {
    branch_id: "default",
    source_kind: "embedded_form",
    address: "10 Lead Lane",
    contacts: [{ name: "Pat Prospect", email: "pat@example.test", phone: "555-100-2000" }],
    summary: "Website form lead"
  });

  assert.equal(created.project.data.source, "embedded_form");
  const leadProjection = created.project.data.work_projection;
  assert.equal(leadProjection.lifecycle.status, "open");
  assert.equal(leadProjection.active_instances[0].template_id, "sales_pipeline");
  assert.equal(leadProjection.active_instances[0].stage_id, "new_lead_stage");
  assert.equal(created.project.data.contacts[0].email, "pat@example.test");
  assert.equal(created.contacts[0].email, "pat@example.test");
  // The organization's default rule on lead.received sends the notification (docs/architecture/opportunities.md).
  await (await import("../work/engine.js")).drainWorkEvents();
  const notes = (await (await import("../platform/storage.js")).listDocuments(orgId, "notifications")).map((doc) => doc.data as Record<string, any>);
  const note = notes.find((item) => item.context?.project_id === created.project.id);
  assert.deepEqual([note?.title, note?.frontend_action?.kind, note?.target_role_ids], ["Contact new lead", "open_project", ["inside_sales", "sales_appointments"]]);
});


async function createRep(owner: ReturnType<typeof createSessionClient>, orgId: string, label: string, roleIds = ["viewer"]) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const email = `canvass-${label}-${suffix}@example.test`, password = `canvass ${label} password`;
  const created = await owner.request("POST", `/v1/platform/organizations/${orgId}/users`, { data: { email, password, name: `Rep ${label}`, status: "active", role: "viewer", send_invite: false } });
  const userId = String(created.document.id);
  await owner.request("PATCH", `/v1/workforce/organizations/${orgId}/users/${userId}/profile`, { access_role_ids: roleIds });
  const client = createSessionClient();
  await client.request("POST", "/v1/platform/auth/login", { email, password, organization_id: orgId });
  return { userId, client };
}

const knockBody = (extra: Record<string, unknown> = {}) => ({
  door: { lat: 47.61, lng: -122.33, address: "22 Canvas Court, Seattle" },
  outcome_id: "not_home",
  idempotency_key: `k_${Math.random().toString(36).slice(2)}`,
  ...extra
});

test("a knock finds or makes one door per address, and a replayed knock is one knock", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;

  const config = await client.request("GET", `${base}/config`);
  assert.ok(config.outcomes.some((outcome: any) => outcome.id === "follow_up" && outcome.label === "Follow up"));
  assert.equal(config.you.can_manage, true);

  const first = await client.request("POST", `${base}/knocks`, knockBody({ idempotency_key: "replay-1", device: { lat: 47.6101, lng: -122.33, accuracy_m: 8 } }));
  assert.equal(first.duplicate, false);
  assert.equal(first.door.knock_count, 1);
  assert.equal(first.door.outcome_id, "not_home");
  assert.ok(first.door.revisit_after > first.knock.at, "Not home is due again");
  assert.ok(first.knock.distance_m > 10 && first.knock.distance_m < 12, `distance ${first.knock.distance_m}`);
  assert.equal(first.door.organization_id, undefined);

  const replay = await client.request("POST", `${base}/knocks`, knockBody({ idempotency_key: "replay-1" }));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.knock.id, first.knock.id);

  // Same address, written differently: the same door.
  const second = await client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.61001, lng: -122.33001, address: "22 canvas court seattle" }, outcome_id: "follow_up", contact: { name: "Casey Canvas", phone: "555-300-4000" } }));
  assert.equal(second.door.id, first.door.id);
  assert.equal(second.door.knock_count, 2);
  assert.equal(second.door.outcome_id, "follow_up");
  assert.equal(second.door.contact_ids.length, 1, "the contact taken at the door is a contact");

  const detail = await client.request("GET", `${base}/doors/${first.door.id}`);
  assert.deepEqual(detail.knocks.map((knock: any) => knock.outcome_id), ["follow_up", "not_home"]);

  const inView = await client.request("GET", `${base}/doors?bbox=47.6,-122.34,47.62,-122.32`);
  assert.deepEqual(inView.doors.map((door: any) => door.id), [first.door.id]);
  const elsewhere = await client.request("GET", `${base}/doors?bbox=40,-75,41,-74`);
  assert.equal(elsewhere.doors.length, 0);
  assert.equal((await client.raw("GET", `${base}/doors`)).statusCode, 400, "a list needs an area");

  const bad = await client.raw("POST", `${base}/knocks`, knockBody({ outcome_id: "made_up" }));
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body, /invalid_outcome/);
  const noKey = await client.raw("POST", `${base}/knocks`, { ...knockBody(), idempotency_key: "" });
  assert.equal(noKey.statusCode, 400);
});

test("a door becomes one lead through receiveLead, and the server owns the door's project", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const notHome = await client.request("POST", `${base}/knocks`, knockBody());
  const refused = await client.raw("POST", `${base}/doors/${notHome.door.id}/promote`, {});
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body, /outcome_not_lead_eligible/);

  // A body cannot point the door at another project, or mark it a lead.
  const other = await client.request("POST", `/v1/platform/organizations/${orgId}/leads`, { branch_id: "default", source_kind: "embedded_form", address: "1 Other Street", summary: "Not this door" });
  const patched = await client.request("PATCH", `${base}/doors/${notHome.door.id}`, { project_id: other.project.id, platform_project_id: other.project.id, knock_count: 99, notes: "Dog in the yard" });
  assert.equal(patched.door.project_id, "");
  assert.equal(patched.door.knock_count, 1);
  assert.equal(patched.door.notes, "Dog in the yard");
  const cleared = await client.request("PATCH", `${base}/doors/${notHome.door.id}`, { notes: "" });
  assert.equal(cleared.door.notes, "", "an empty note clears it");

  await client.request("POST", `${base}/knocks`, knockBody({ door_id: notHome.door.id, outcome_id: "follow_up", contact: { name: "Pat Door", email: "pat.door@example.test" } }));
  const promoted = await client.request("POST", `${base}/doors/${notHome.door.id}/promote`, { summary: "Wants a roof quote." });
  assert.equal(promoted.duplicate, false);
  assert.equal(promoted.door.project_id, promoted.project.id);
  const { readDocument } = await import("../platform/storage.js");
  const project = await readDocument(orgId, "projects", promoted.project.id);
  assert.equal(project.data.source, "canvassing");
  assert.equal(project.data.lead_source.door_id, notHome.door.id);
  assert.equal(project.data.address, "22 Canvas Court, Seattle");
  assert.equal(project.data.contacts[0].email, "pat.door@example.test");
  const again = await client.request("POST", `${base}/doors/${notHome.door.id}/promote`, {});
  assert.equal(again.duplicate, true);
  assert.equal(again.project.id, promoted.project.id);
});

test("reps change only their own doors; managers archive doors and draw territories", async () => {
  const owner = createSessionClient();
  const { orgId } = await register(owner);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const rep = await createRep(owner, orgId, "rep");
  const repConfig = await rep.client.request("GET", `${base}/config`);
  assert.deepEqual([repConfig.you.can_manage, repConfig.you.can_configure], [false, false]);

  const ownersDoor = await owner.request("POST", `${base}/knocks`, knockBody());
  const repsDoor = await rep.client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.62, lng: -122.35, address: "9 Rep Road" } }));
  assert.equal((await rep.client.raw("PATCH", `${base}/doors/${ownersDoor.door.id}`, { notes: "mine now" })).statusCode, 403);
  assert.equal((await rep.client.request("PATCH", `${base}/doors/${repsDoor.door.id}`, { notes: "Gate code 1234" })).door.notes, "Gate code 1234");
  assert.equal((await rep.client.raw("DELETE", `${base}/doors/${repsDoor.door.id}`)).statusCode, 403);
  assert.equal((await rep.client.raw("POST", `${base}/territories`, { name: "Mine", polygon: [[47, -123], [48, -123], [48, -122]] })).statusCode, 403);
  assert.equal((await rep.client.raw("PUT", `${base}/config`, { enabled: false })).statusCode, 403);

  const territory = await owner.request("POST", `${base}/territories`, {
    name: "Capitol Hill", color: "#2563eb", assignee_refs: [`user:${rep.userId}`],
    polygon: [[47.6, -122.34], [47.6, -122.32], [47.62, -122.32], [47.62, -122.34]]
  });
  assert.equal(territory.territory.kind, "turf");
  const inside = await owner.request("GET", `${base}/doors/${ownersDoor.door.id}`);
  assert.equal(inside.door.territory_id, territory.territory.id, "a door inside a territory takes its id");
  assert.equal((await owner.request("GET", `${base}/doors/${repsDoor.door.id}`)).door.territory_id, "");
  const listed = await rep.client.request("GET", `${base}/territories`);
  assert.deepEqual(listed.territories.map((entry: any) => entry.id), [territory.territory.id]);
  const inTerritory = await rep.client.request("GET", `${base}/doors?territory_id=${territory.territory.id}`);
  assert.deepEqual(inTerritory.doors.map((door: any) => door.id), [ownersDoor.door.id]);

  const archived = await owner.request("DELETE", `${base}/doors/${repsDoor.door.id}`);
  assert.ok(archived.door.archived_at);
  const view = await owner.request("GET", `${base}/doors?bbox=47,-123,48,-122`);
  assert.deepEqual(view.doors.map((door: any) => door.id), [ownersDoor.door.id]);

  const team = await owner.request("GET", `${base}/team`);
  assert.deepEqual(team.people.map((person: any) => person.knocks).sort(), [1, 1]);
});

test("outcomes are data: a branch's own list, never removing one knocks use", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const { readBranchModule } = await import("../platform/storage.js");
  await client.request("GET", `${base}/config`);
  await assert.rejects(readBranchModule(orgId, "default", "canvassing"), undefined, "reading the settings writes nothing");

  const library = (await client.request("GET", `${base}/config`)).outcomes;
  await client.request("POST", `${base}/knocks`, knockBody({ outcome_id: "not_interested" }));
  const removing = await client.raw("PUT", `${base}/config`, { outcomes: library.filter((outcome: any) => outcome.id !== "not_interested") });
  assert.equal(removing.statusCode, 400);
  assert.match(removing.body, /outcome_in_use/);
  const own = await client.request("PUT", `${base}/config`, { outcomes: [...library.map((outcome: any) => outcome.id === "not_interested" ? { ...outcome, retired: true } : outcome), { id: "door_hanger", label: "Door hanger left", color: "#0ea5e9", icon: "fa-tag", order: 15 }] });
  assert.equal(own.own_outcomes, true);
  assert.ok(own.outcomes.some((outcome: any) => outcome.id === "door_hanger"));
  const retired = await client.raw("POST", `${base}/knocks`, knockBody({ outcome_id: "not_interested" }));
  assert.equal(retired.statusCode, 400, "a retired outcome is not picked again");
  assert.equal((await client.request("POST", `${base}/knocks`, knockBody({ outcome_id: "door_hanger" }))).door.outcome_id, "door_hanger");
  const back = await client.request("PUT", `${base}/config`, { outcomes: null });
  assert.equal(back.own_outcomes, false);
});

test("the branch switch and the organization switch close canvassing", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  await client.request("PUT", `${base}/config`, { enabled: false });
  const closed = await client.raw("GET", `${base}/doors?bbox=0,0,1,1`);
  assert.equal(closed.statusCode, 403);
  assert.match(closed.body, /canvassing_disabled/);
  assert.equal((await client.request("GET", `${base}/config`)).settings.enabled, false);

  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true }, canvassing: { app: false } } } }, { replace: false });
  const off = await client.raw("GET", `${base}/config`);
  assert.equal(off.statusCode, 403);
  assert.match(off.body, /app_flag_disabled/);
});

test("old pins become doors and knocks once; the geocoding proxy is gone", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const pinDir = path.join(storageRoot, "canvassing", "organizations", orgId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"), "branches", "default", "pins");
  await mkdir(pinDir, { recursive: true });
  await writeFile(path.join(pinDir, "pin_old.json"), JSON.stringify({
    id: "pin_old", coordinates: { lat: 47.61, lng: -122.33 }, status_id: "follow_up", address: "5 Legacy Lane", platform_project_id: "",
    contact: { name: "Lee Legacy", phone: "555-111-2222" }, notes: "Old note", created_at: "2026-01-02T03:04:05.000Z", updated_at: "2026-01-03T03:04:05.000Z",
    status_history: [{ status_id: "new", at: "2026-01-02T03:04:05.000Z" }, { status_id: "no_answer", at: "2026-01-02T04:00:00.000Z" }, { status_id: "follow_up", at: "2026-01-03T03:04:05.000Z", note: "Call back" }]
  }));
  const base = `/v1/canvassing/organizations/${orgId}`;
  const doors = await client.request("GET", `${base}/doors?bbox=47,-123,48,-122`);
  assert.equal(doors.doors.length, 1);
  const door = doors.doors[0];
  assert.deepEqual([door.address, door.outcome_id, door.knock_count], ["5 Legacy Lane", "follow_up", 2]);
  assert.match(door.notes, /Old note[\s\S]*Lee Legacy/);
  const detail = await client.request("GET", `${base}/doors/${door.id}`);
  assert.deepEqual(detail.knocks.map((knock: any) => knock.outcome_id), ["follow_up", "not_home"]);
  assert.equal((await client.request("GET", `${base}/doors?bbox=47,-123,48,-122`)).doors.length, 1, "read once");

  assert.equal((await createSessionClient().raw("GET", "/v1/canvassing/geocode/reverse?lat=40.7&lng=-74")).statusCode, 401, "no anonymous geocoding");
});
