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

test("a door stays where it was tapped: the same address further than a house away is another door (GP-640)", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const here = { lat: 47.69, lng: -122.37, address: "9221 Mary Ave NW, Seattle", place_id: "geo_9221" };
  const first = await client.request("POST", `${base}/knocks`, { door: here, outcome_id: "not_home", idempotency_key: "gp640-a" });
  // The neighbour's house (about 30 m north) looked up to the same address and place: its own door, at its own spot.
  const north = { ...here, lat: 47.69027 };
  const neighbour = await client.request("POST", `${base}/knocks`, { door: north, outcome_id: "not_interested", idempotency_key: "gp640-b" });
  assert.notEqual(neighbour.door.id, first.door.id);
  assert.equal(neighbour.door.lat, north.lat, "the new door is where it was tapped");
  const again = await client.request("GET", `${base}/doors/${first.door.id}`);
  assert.equal(again.door.lat, here.lat, "the first door did not move");
  assert.equal(again.door.knock_count, 1);
  // A tap a few metres from a door with that address is the same door.
  const near = await client.request("POST", `${base}/knocks`, { door: { ...here, lat: 47.69003 }, outcome_id: "follow_up", idempotency_key: "gp640-c" });
  assert.equal(near.door.id, first.door.id);
  assert.equal(near.door.knock_count, 2);

  // Saving a door before an appointment (no knock): finds the door at the spot, or makes one there.
  const found = await client.raw("POST", `${base}/doors`, { door: { ...here, lng: -122.37004 } });
  assert.equal(found.statusCode, 200);
  assert.equal(JSON.parse(found.body).door.id, first.door.id);
  const made = await client.raw("POST", `${base}/doors`, { door: { lat: 47.6911, lng: -122.3702, address: "9301 Mary Ave NW, Seattle" } });
  assert.equal(made.statusCode, 201);
  const madeDoor = JSON.parse(made.body).door;
  assert.equal(madeDoor.knock_count, 0);
  assert.equal(madeDoor.lat, 47.6911);
  const twice = await client.request("POST", `${base}/doors`, { door: { lat: 47.6911, lng: -122.3702, address: "9301 Mary Ave NW, Seattle" } });
  assert.equal(twice.door.id, madeDoor.id);
  assert.equal(twice.created, false);
  assert.equal((await client.raw("POST", `${base}/doors`, { door: { lat: "x", lng: 1 } })).statusCode, 400);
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
  const named = await client.request("PATCH", `${base}/doors/${notHome.door.id}`, { contact: { name: "Sam After", phone: "555-777-8888" } });
  assert.ok(named.contact_id && named.door.contact_ids.includes(named.contact_id), "a contact taken after the knock is linked");

  await client.request("POST", `${base}/knocks`, knockBody({ door_id: notHome.door.id, outcome_id: "follow_up", contact: { name: "Pat Door", email: "pat.door@example.test" } }));
  const promoted = await client.request("POST", `${base}/doors/${notHome.door.id}/promote`, { summary: "Wants a roof quote." });
  assert.equal(promoted.duplicate, false);
  assert.equal(promoted.door.project_id, promoted.project.id);
  const { readDocument } = await import("../platform/storage.js");
  const project = await readDocument(orgId, "projects", promoted.project.id) as any;
  assert.equal(project.data.source, "canvassing");
  assert.equal(project.data.lead_source.door_id, notHome.door.id);
  assert.equal(project.data.address, "22 Canvas Court, Seattle");
  assert.ok(project.data.contacts.some((contact: any) => contact.email === "pat.door@example.test"), "the door's contacts are the lead's");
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
    name: "Capitol Hill", color: "#2563eb", assignee_refs: [{ type: "organization_user", id: rep.userId }],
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

  assert.deepEqual(territory.territory.assignee_refs, [`organization_user:${rep.userId}`]);
  await rep.client.request("POST", `${base}/knocks`, knockBody({ door_id: repsDoor.door.id, outcome_id: "follow_up" }));
  const team = await owner.request("GET", `${base}/team`);
  const repToday = team.people.find((person: any) => person.user_id === rep.userId);
  assert.deepEqual([repToday.knocks, repToday.doors, repToday.conversations, repToday.appointments], [2, 1, 1, 0]);
});

test("the Team list is every rep, at zero until they knock, by team, and a manager sees only their teams (GP-663)", async () => {
  const owner = createSessionClient();
  const { orgId } = await register(owner);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const quiet = await createRep(owner, orgId, "quiet", ["canvasser"]);
  const busy = await createRep(owner, orgId, "busy", ["canvasser"]);
  const south = await createRep(owner, orgId, "south", ["canvasser"]);
  const office = await createRep(owner, orgId, "office", ["viewer"]);
  const director = await createRep(owner, orgId, "director", ["manager"]);
  const north = await createRep(owner, orgId, "northlead", ["manager"]);
  const southLead = await createRep(owner, orgId, "southlead", ["manager"]);
  await busy.client.request("POST", `${base}/knocks`, knockBody({ outcome_id: "follow_up" }));
  await office.client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.63, lng: -122.3, address: "1 Office Way" } }));

  // No teams yet: every canvasser is listed, the quiet one at zero; whoever knocked is listed too; nobody else.
  const flat = await owner.request("GET", `${base}/team`);
  assert.equal(flat.scope, "all");
  assert.deepEqual(flat.teams, []);
  const ids = flat.people.map((person: any) => person.user_id);
  assert.deepEqual(new Set(ids), new Set([quiet.userId, busy.userId, south.userId, office.userId]));
  assert.equal(ids[0], busy.userId, "most knocks first");
  assert.deepEqual(flat.people.find((person: any) => person.user_id === quiet.userId), {
    user_id: quiet.userId, name: "Rep quiet", knocks: 0, doors: 0, conversations: 0, appointments: 0, last_knock_at: "", team_ids: []
  });

  // Teams are ordinary groups whose type is marked a canvassing team; leads manage them. The director leads a team of
  // the two managers, each of whom leads a team of reps: three levels, with no group inside another.
  const storage = await import("../workforce/storage.js");
  const { revision } = await storage.readWorkforceDefinitions(orgId);
  await storage.saveWorkforceConfiguration(orgId, { expected_revision: revision || 1, resource_group_kinds: [{ id: "canvassing_team", name: "Canvassing team", canvassing_team: true }] });
  const team = async (name: string, lead: string, members: string[]) => (await storage.createResourceGroup(orgId, {
    name, kind_id: "canvassing_team", members: [{ user_id: lead, is_lead: true }, ...members.map((user_id) => ({ user_id }))]
  })).id as string;
  const managers = await team("Managers", director.userId, [north.userId, southLead.userId]);
  const northTeam = await team("North", north.userId, [quiet.userId, busy.userId]);
  const southTeam = await team("South", southLead.userId, [south.userId]);
  await storage.createResourceGroup(orgId, { name: "Roofers", kind_id: "crew", members: [{ user_id: office.userId, is_lead: true }, { user_id: quiet.userId }] });

  const all = await owner.request("GET", `${base}/team`);
  assert.equal(all.scope, "all", "an administrator who leads no team sees everyone");
  assert.deepEqual(all.teams.map((entry: any) => [entry.name, entry.depth]), [["Managers", 0], ["North", 1], ["South", 1]]);
  assert.deepEqual(all.teams.find((entry: any) => entry.id === northTeam).parent_team_ids, [managers]);
  assert.deepEqual(all.people.find((person: any) => person.user_id === quiet.userId).team_ids, [northTeam], "a crew is not a canvassing team");

  const northView = await north.client.request("GET", `${base}/team`);
  assert.equal(northView.scope, "teams");
  assert.deepEqual(northView.teams.map((entry: any) => [entry.id, entry.depth]), [[northTeam, 0]]);
  assert.deepEqual(new Set(northView.people.map((person: any) => person.user_id)), new Set([quiet.userId, busy.userId]));
  assert.equal(northView.names[office.userId], "Rep office", "names of everyone who knocked, so doors say who knocked them");

  const directorView = await director.client.request("GET", `${base}/team`);
  assert.equal(directorView.scope, "teams");
  assert.deepEqual(directorView.teams.map((entry: any) => entry.id), [managers, northTeam, southTeam]);
  assert.deepEqual(new Set(directorView.people.map((person: any) => person.user_id)),
    new Set([north.userId, southLead.userId, quiet.userId, busy.userId, south.userId]), "everyone under them, and nobody outside a team");

  const repView = await quiet.client.request("GET", `${base}/team`);
  assert.equal(repView.scope, "self");
  assert.deepEqual(repView.people.map((person: any) => person.user_id), [quiet.userId], "a rep sees only their own counts");
  assert.deepEqual(repView.teams, []);
});

test("outcomes are data: a branch's own list, never removing one knocks use", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const { readBranchModule } = await import("../platform/storage.js");
  await client.request("GET", `${base}/config`);
  await assert.rejects(readBranchModule(orgId, "default", "canvassing"), /./, "reading the settings writes nothing");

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
  const tagged = await client.request("PUT", `${base}/config`, { outcomes: own.outcomes.map((outcome: any) => outcome.id === "door_hanger" ? { ...outcome, tags: [" Flyer ", "flyer", "Gate"] } : outcome) });
  assert.deepEqual(tagged.outcomes.find((outcome: any) => outcome.id === "door_hanger").tags, ["flyer", "Gate"], "an outcome keeps its own tags, once each");
  assert.equal((await client.raw("PUT", `${base}/config`, { outcomes: own.outcomes.map((outcome: any) => ({ ...outcome, tags: ["x".repeat(31)] })) })).statusCode, 400);
  // Never picked: the branch's sales appointment types (the default catalog's `sales`), marked as the default (GP-661).
  const fresh = (await client.request("GET", `${base}/config`)).settings;
  assert.deepEqual([fresh.appointment_type_ids, fresh.appointment_types_default], [["sales"], true], "the default is the sales types");
  const typed = await client.request("PUT", `${base}/config`, { appointment_type_ids: ["sales_appointment", "sales_appointment", "bad id!"] });
  assert.deepEqual(typed.settings.appointment_type_ids, ["sales_appointment"], "the types a rep may book at a door, once each");
  assert.equal(typed.settings.appointment_types_default, false);
  assert.equal(typed.own_outcomes, true, "saving the types keeps the branch's own outcomes");
  const every = await client.request("PUT", `${base}/config`, { appointment_type_ids: ["sales", "production"] });
  assert.deepEqual(every.settings.appointment_type_ids, ["sales", "production"], "every type picked is kept as picked");
  const none = await client.raw("PUT", `${base}/config`, { appointment_type_ids: [] });
  assert.equal(none.statusCode, 400, "a door always has a type to book");
  assert.match(none.body, /appointment_types_required/);
  const reset = (await client.request("PUT", `${base}/config`, { appointment_type_ids: null })).settings;
  assert.deepEqual([reset.appointment_type_ids, reset.appointment_types_default], [["sales"], true], "null goes back to the default");
  const back = await client.request("PUT", `${base}/config`, { outcomes: null });
  assert.equal(back.own_outcomes, false);
});

test("only the organization switch closes canvassing; the old branch switch is not read (GP-656)", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const { saveBranchModule } = await import("../platform/storage.js");
  await saveBranchModule(orgId, "default", "canvassing", { data: { enabled: false } }, { replace: true });
  assert.equal((await client.raw("GET", `${base}/doors?bbox=0,0,1,1`)).statusCode, 200, "a branch switched off before GP-656 still canvasses");
  assert.equal((await client.request("PUT", `${base}/config`, { enabled: false })).settings.enabled, true, "PUT no longer takes a branch switch");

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

/** Puts a scheduled appointment on a project, as the booking writer leaves it (`project.events[]`). */
async function addProjectEvent(orgId: string, projectId: string, eventId: string) {
  const { readDocument, upsertDocument } = await import("../platform/storage.js");
  const project = await readDocument(orgId, "projects", projectId);
  const events = Array.isArray(project.data.events) ? project.data.events : [];
  const start = new Date(Date.now() + 86_400_000).toISOString();
  await upsertDocument(orgId, "projects", { id: projectId, data: { ...project.data, events: [...events, { id: eventId, title: "Inspection", type: "appointment", status: "scheduled", start_at: start, end_at: new Date(Date.parse(start) + 3_600_000).toISOString() }] } }, { replace: true });
}

test("an appointment set at the door names an event on the door's project (GP-643)", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const door = (await client.request("POST", `${base}/knocks`, knockBody({ outcome_id: "follow_up" }))).door;

  const missing = await client.raw("POST", `${base}/knocks`, knockBody({ door_id: door.id, outcome_id: "appointment_set" }));
  assert.equal(missing.statusCode, 400);
  assert.match(missing.body, /appointment_event_required/);
  // The door is no lead yet: no event can be on its project.
  const noProject = await client.raw("POST", `${base}/knocks`, knockBody({ door_id: door.id, outcome_id: "appointment_set", event_id: "evt_anything" }));
  assert.match(noProject.body, /appointment_event_mismatch/);

  const promoted = await client.request("POST", `${base}/doors/${door.id}/promote`, { force: true });
  const other = await client.request("POST", `/v1/platform/organizations/${orgId}/leads`, { branch_id: "default", source_kind: "embedded_form", address: "3 Elsewhere Way", summary: "Another lead" });
  await addProjectEvent(orgId, other.project.id, "evt_other_project");
  const elsewhere = await client.raw("POST", `${base}/knocks`, knockBody({ door_id: door.id, outcome_id: "appointment_set", event_id: "evt_other_project" }));
  assert.equal(elsewhere.statusCode, 400);
  assert.match(elsewhere.body, /appointment_event_mismatch/, "an event on another project is refused");

  await addProjectEvent(orgId, promoted.project.id, "evt_at_the_door");
  const set = await client.request("POST", `${base}/knocks`, knockBody({ door_id: door.id, outcome_id: "appointment_set", event_id: "evt_at_the_door", idempotency_key: "appt:evt_at_the_door" }));
  assert.equal(set.knock.event_id, "evt_at_the_door");
  assert.equal(set.door.outcome_id, "appointment_set");
  assert.ok(set.knock.user_id, "the rep who set it is the knock's user");
  assert.equal(set.door.last_knock_user_id, set.knock.user_id);
  const again = await client.request("POST", `${base}/knocks`, knockBody({ door_id: door.id, outcome_id: "appointment_set", event_id: "evt_at_the_door", idempotency_key: "appt:evt_at_the_door" }));
  assert.equal(again.duplicate, true, "recording the same booking twice is one knock");
  assert.equal(again.door.knock_count, 2);

  // GP-683: the door read names its appointment as it stands on the project, for the sheet's shortcut to its editor.
  const read = await client.request("GET", `${base}/doors/${door.id}`);
  assert.equal(read.appointment.event_id, "evt_at_the_door");
  assert.equal(read.appointment.project_id, promoted.project.id);
  assert.equal(read.appointment.status, "scheduled");
  assert.ok(Date.parse(read.appointment.start_at) > Date.now(), "its start time");
  const plain = (await client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.65, lng: -122.36, address: "9 Quiet Lane, Seattle" } }))).door;
  assert.equal((await client.request("GET", `${base}/doors/${plain.id}`)).appointment, null, "a door with no appointment has none");
});

test("knocks made offline arrive once: a door made on the device is found or made from its place (GP-643)", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const place = { lat: 47.63, lng: -122.31, address: "71 Offline Avenue" };
  // The device made the door (door_local_...), queued two knocks on it, and lost the first answer: replay sends both.
  const first = await client.request("POST", `${base}/knocks`, { door_id: "door_local_k1", door: place, outcome_id: "not_home", idempotency_key: "offline-k1", at: new Date(Date.now() - 600_000).toISOString() });
  assert.ok(first.door.id && !first.door.id.startsWith("door_local_"), "the server gives the door its own id");
  const replayed = await client.request("POST", `${base}/knocks`, { door_id: "door_local_k1", door: place, outcome_id: "not_home", idempotency_key: "offline-k1" });
  assert.equal(replayed.duplicate, true);
  const second = await client.request("POST", `${base}/knocks`, { door_id: "door_local_k1", door: place, outcome_id: "follow_up", idempotency_key: "offline-k2", at: new Date(Date.now() - 300_000).toISOString() });
  assert.equal(second.door.id, first.door.id, "the second knock on the device's door is the same door");
  assert.equal(second.door.knock_count, 2);
  const detail = await client.request("GET", `${base}/doors/${first.door.id}`);
  assert.deepEqual(detail.knocks.map((knock: any) => knock.outcome_id), ["follow_up", "not_home"]);
  // A device id with no place is not a door.
  assert.equal((await client.raw("POST", `${base}/knocks`, { door_id: "door_local_k9", outcome_id: "not_home", idempotency_key: "offline-k9" })).statusCode, 400);
});

test("contact and project merges reach doors and knocks (GP-643)", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const a = await client.request("POST", `${base}/knocks`, knockBody({ outcome_id: "follow_up", contact: { name: "Robin Roof", phone: "555-700-1000" } }));
  const b = await client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.64, lng: -122.3, address: "4 Merge Mews" }, outcome_id: "follow_up", contact: { name: "Robin R.", email: "robin@example.test" } }));
  const [survivor, merged] = [a.door.contact_ids[0], b.door.contact_ids[0]];
  assert.ok(survivor && merged && survivor !== merged);
  const { mergeContacts } = await import("../contacts/merge.js");
  const result = await mergeContacts(orgId, survivor, merged);
  assert.ok(Number((result as any).moved?.["canvassing-contacts"] ?? 1) >= 1);
  const doorB = await client.request("GET", `${base}/doors/${b.door.id}`);
  assert.deepEqual(doorB.door.contact_ids, [survivor], "the door names the contact that is left");
  assert.equal(doorB.door.revision, b.door.revision + 1, "a merge changes the door through its revision");
  assert.equal(doorB.knocks[0].contact_id, survivor, "the knock names the contact that is left");

  const promoted = await client.request("POST", `${base}/doors/${a.door.id}/promote`, {});
  const { projectReferenceAdapters } = await import("../contacts/references.js");
  const adapter = projectReferenceAdapters().find((entry) => entry.id === "canvassing-projects")!;
  assert.equal(await adapter.repoint(orgId, promoted.project.id, "project_survivor"), 1);
  assert.equal((await client.request("GET", `${base}/doors/${a.door.id}`)).door.project_id, "project_survivor");
  assert.equal(await adapter.repoint(orgId, promoted.project.id, "project_survivor"), 0, "nothing left to move");
});

// --- Events, automations, publication and pay (GP-644) ---------------------------------------------------------------

const RULE_DEFAULTS: Array<Record<string, any>> = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("./fixtures/canvassing-automation-rule-defaults.json", import.meta.url), "utf8"));

/** The canvassing default rules, saved to the library as `config-library/cli.mjs put` saves them on dev. */
async function saveCanvassingRuleDefaults() {
  const { checkEntry, saveEntry } = await import("../config-library/writes.js");
  const { TEST_LIBRARY_AUTHOR } = await import("./helpers/config-library.js");
  for (const rule of RULE_DEFAULTS) {
    assert.deepEqual(checkEntry("automation_rule_default", rule.id, rule).errors, [], rule.id);
    await saveEntry({ kind: "automation_rule_default", id: rule.id, data: rule, note: "GP-644 test" }, TEST_LIBRARY_AUTHOR);
  }
}

async function asPerson(orgId: string, userId: string, mode: "evaluate" | "command" = "evaluate") {
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  return userPublicationContext(await backgroundAuthContext(orgId, userId), { mode });
}

async function ownerId(client: ReturnType<typeof createSessionClient>, orgId: string) {
  return String((await client.request("GET", `/v1/canvassing/organizations/${orgId}/config`)).you.user_id);
}

/** A sales appointment on a door's project, with `userId` on it, whose time is `start` for an hour. */
async function bookOnProject(orgId: string, projectId: string, userId: string, start: string, id = `evt_door_${Math.random().toString(36).slice(2, 8)}`) {
  const { readDocument, upsertDocument } = await import("../platform/storage.js");
  const project = await readDocument(orgId, "projects", projectId);
  const events = [...((project.data as any).events || []), {
    id, title: "Sales appointment", event_type_default_id: "sales_appointment", kind: "sales_appointment", status: "scheduled",
    start_at: start, end_at: new Date(Date.parse(start) + 3_600_000).toISOString(), resource_refs: [{ kind: "organization_user", id: userId, name: "Closer" }]
  }];
  await upsertDocument(orgId, "projects", { id: projectId, data: { events } }, { replace: false });
  return id;
}

test("canvassing events are typed triggers, and the default rules make the follow-up to-do and tell the closer", async () => {
  const owner = createSessionClient();
  const { orgId } = await register(owner);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const rep = await createRep(owner, orgId, "auto");
  const closer = await ownerId(owner, orgId);
  await saveCanvassingRuleDefaults();

  const { automationCatalog } = await import("../work/catalog.js");
  const knockEvent = automationCatalog().events.find((event: any) => event.name === "canvassing.knock.recorded")!;
  const types = Object.fromEntries(knockEvent.fields.map((field: any) => [field.field, field.type]));
  for (const [field, type] of Object.entries({ "payload.outcome_id": "string", "payload.contact": "boolean", "payload.lead_eligible": "boolean", "payload.appointment": "boolean",
    "payload.do_not_knock": "boolean", "payload.territory_id": "id", "payload.new_door": "boolean", "payload.contact_id": "id", "payload.user_id": "id" })) assert.equal(types[field], type, field);
  for (const name of ["canvassing.door.promoted", "canvassing.territory.assigned"]) assert.ok(automationCatalog().events.find((event: any) => event.name === name)!.fields.every((field: any) => field.type), name);

  // Follow up: a to-do for the rep who knocked, due in two days, that opens the person taken at the door.
  const { drainWorkEvents } = await import("../work/engine.js");
  const followUp = await rep.client.request("POST", `${base}/knocks`, knockBody({ outcome_id: "follow_up", contact: { name: "Fran Follow", phone: "555-700-8000" } }));
  await drainWorkEvents();
  const work = await import("../work/storage.js");
  const todos = [];
  for (const plan of await work.listPlanRecords(orgId, { source_type: "automation_todo" })) todos.push(...await work.listNodeRecords(orgId, { plan_id: String(plan.id) }));
  const todo: any = todos.find((node: any) => String(node.title).startsWith("Follow up: 22 Canvas Court"));
  assert.ok(todo, `a follow-up to-do: ${JSON.stringify(todos.map((node: any) => node.title))}`);
  assert.deepEqual(todo.assigned_user_ids, [rep.userId]);
  const dueIn = (Date.parse(todo.due_at) - Date.parse(followUp.knock.at)) / 3_600_000;
  assert.ok(dueIn > 47 && dueIn < 49, `due in two days, not ${dueIn} hours`);
  assert.equal(todo.metadata.frontend_action?.kind, "open_contact");
  // Not home makes nothing.
  const before = todos.length;
  await rep.client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.63, lng: -122.3, address: "3 Nobody Home" } }));
  await drainWorkEvents();
  let after = 0;
  for (const plan of await work.listPlanRecords(orgId, { source_type: "automation_todo" })) after += (await work.listNodeRecords(orgId, { plan_id: String(plan.id) })).length;
  assert.equal(after, before);

  // An appointment set at the door: whoever it is with is told; the homeowner's text is off by default.
  const promoted = await rep.client.request("POST", `${base}/doors/${followUp.door.id}/promote`, {});
  const eventId = await bookOnProject(orgId, promoted.project.id, closer, new Date(Date.now() + 86_400_000).toISOString());
  const booked = await rep.client.request("POST", `${base}/knocks`, knockBody({ door_id: followUp.door.id, outcome_id: "appointment_set", event_id: eventId }));
  await drainWorkEvents();
  const { listDocuments } = await import("../platform/storage.js");
  const notes = (await listDocuments(orgId, "notifications")).map((doc) => doc.data as Record<string, any>);
  const told = notes.find((note) => note.id === `notification_canvassing_appointment_${booked.knock.id}`);
  assert.ok(told, `the closer is told: ${JSON.stringify(notes.map((note) => note.id))}`);
  assert.deepEqual([told!.target_user_ids, told!.broadcast, told!.frontend_action?.project_id], [[closer], false, promoted.project.id]);
  const runs = (await listDocuments(orgId, "communications").catch(() => [])).filter((doc) => (doc.data as any)?.source?.automation_id === "communications.sendSms.v1");
  assert.equal(runs.length, 0, "the homeowner's text is off until switched on");

  // The inventory lists the three defaults in plain words.
  const { readAutomationEntries } = await import("../automations/inventory.js");
  const entries = (await readAutomationEntries(orgId)).filter((entry: any) => entry.trigger.event === "canvassing.knock.recorded");
  assert.deepEqual(entries.map((entry: any) => [entry.edit.rule_id, entry.origin, entry.enabled, entry.missing]).sort(), [
    ["platform_canvassing_appointment_tell_closer", "platform_default", true, []],
    ["platform_canvassing_appointment_text_homeowner", "platform_default", false, []],
    ["platform_canvassing_follow_up_todo", "platform_default", true, []]
  ]);
  assert.ok(entries.every((entry: any) => entry.words.when === "When a rep records a knock at a door"));
});

test("an appointment with nobody on it tells nobody (an empty audience is not everyone)", async () => {
  const owner = createSessionClient();
  const { orgId } = await register(owner);
  const base = `/v1/canvassing/organizations/${orgId}`;
  await saveCanvassingRuleDefaults();
  const door = await owner.request("POST", `${base}/knocks`, knockBody({ outcome_id: "follow_up" }));
  const promoted = await owner.request("POST", `${base}/doors/${door.door.id}/promote`, {});
  const { readDocument, upsertDocument, listDocuments } = await import("../platform/storage.js");
  const project = await readDocument(orgId, "projects", promoted.project.id);
  await upsertDocument(orgId, "projects", { id: promoted.project.id, data: { events: [...((project.data as any).events || []), { id: "evt_nobody", title: "Sales appointment", status: "scheduled", start_at: new Date().toISOString(), resource_refs: [] }] } }, { replace: false });
  const booked = await owner.request("POST", `${base}/knocks`, knockBody({ door_id: door.door.id, outcome_id: "appointment_set", event_id: "evt_nobody" }));
  await (await import("../work/engine.js")).drainWorkEvents();
  assert.equal((await listDocuments(orgId, "notifications")).some((doc) => (doc.data as any).id === `notification_canvassing_appointment_${booked.knock.id}`), false);
});

test("canvassing is published: doors, knocks by period and rep, territories, and the four actions", async () => {
  const owner = createSessionClient();
  const { orgId } = await register(owner);
  const base = `/v1/canvassing/organizations/${orgId}`;
  const rep = await createRep(owner, orgId, "pub");
  const closer = await ownerId(owner, orgId);
  const { readPublishedData, describeDataProvider } = await import("../platform/publication/providers.js");
  const { invokeAction, describeAction } = await import("../platform/publication/actions.js");
  const { selectPublishedData } = await import("../platform/publication/select.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const target = { scope: "organization" as const, organizationId: orgId };
  const repRead = await asPerson(orgId, rep.userId), repCommand = await asPerson(orgId, rep.userId, "command"), ownerCommand = await asPerson(orgId, closer, "command");

  assert.equal(describeAction("canvassing.pins.list"), null, "the pin actions are gone");
  assert.equal(describeAction("canvassing.pin.save"), null);
  assert.deepEqual(Object.keys(describeDataProvider("canvassing")!.exports).sort(), ["doors", "knocks", "territories"]);

  // Recording, promoting and saving go through the service writers as the person.
  const recorded: any = (await invokeAction(repCommand, { action: "canvassing.knock.record", target }, { door: { lat: 47.61, lng: -122.33, address: "22 Canvas Court, Seattle" }, outcome_id: "not_home", at: "2026-06-02T16:00:00.000Z" }, { idempotencyKey: "pub-knock-1" })).value;
  assert.equal(recorded.door.knock_count, 1);
  const again: any = (await invokeAction(repCommand, { action: "canvassing.knock.record", target }, { door: { lat: 47.61, lng: -122.33, address: "22 Canvas Court, Seattle" }, outcome_id: "not_home", at: "2026-06-02T16:00:00.000Z" }, { idempotencyKey: "pub-knock-1" })).value;
  assert.equal(again.knock.id, recorded.knock.id, "the same request twice is one knock");
  const doorTarget = { ...target, id: recorded.door.id };
  await invokeAction(repCommand, { action: "canvassing.knock.record", target: doorTarget }, { outcome_id: "follow_up", at: "2026-06-02T17:00:00.000Z", contact: { name: "Pub Lic", email: "pub.lic@example.test" } }, { idempotencyKey: "pub-knock-2" });
  const saved: any = (await invokeAction(repCommand, { action: "canvassing.door.save", target: doorTarget }, { notes: "Back gate" }, { idempotencyKey: "pub-save-1" })).value;
  assert.equal(saved.door.notes, "Back gate");
  const promoted: any = (await invokeAction(repCommand, { action: "canvassing.door.promote", target: doorTarget }, { summary: "Hail damage" }, { idempotencyKey: "pub-promote-1" })).value;
  assert.equal(promoted.canvasser_user_id, rep.userId);

  // The rep credited fills the lead's Canvasser field, and it stays when the sales scope adds its own fields.
  await (await import("../work/engine.js")).drainWorkEvents();
  const { readDocument } = await import("../platform/storage.js");
  const project = (await readDocument(orgId, "projects", promoted.project.id)).data as any;
  assert.deepEqual(project.custom_field_values.assignments.canvasser, { subject_type: "organization_user", subject_id: rep.userId });
  assert.equal(project.custom_field_value_meta["assignments.canvasser"].source, "canvassing");

  // Territories need Manage canvassing.
  const polygon = [[47.6, -122.34], [47.6, -122.32], [47.62, -122.32], [47.62, -122.34]];
  await assert.rejects(invokeAction(repCommand, { action: "canvassing.territory.save", target }, { name: "Mine", polygon }, { idempotencyKey: "pub-territory-rep" }), /not permitted/);
  const territory: any = (await invokeAction(ownerCommand, { action: "canvassing.territory.save", target }, { name: "Capitol Hill", polygon, assignee_refs: [`organization_user:${rep.userId}`] }, { idempotencyKey: "pub-territory-1" })).value;
  assert.equal(territory.territory.name, "Capitol Hill");
  // Someone else's door needs Manage canvassing too.
  const ownersKnock = await owner.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.611, lng: -122.331, address: "7 Owner Way" } }));
  await assert.rejects(invokeAction(repCommand, { action: "canvassing.door.save", target: { ...target, id: ownersKnock.door.id } }, { notes: "mine" }, { idempotencyKey: "pub-save-other" }), /canvassing manager/);

  // An appointment set at the door, held yesterday.
  const eventId = await bookOnProject(orgId, promoted.project.id, closer, "2026-06-03T15:00:00.000Z");
  await invokeAction(repCommand, { action: "canvassing.knock.record", target: doorTarget }, { outcome_id: "appointment_set", event_id: eventId, at: "2026-06-02T17:30:00.000Z" }, { idempotencyKey: "pub-knock-3" });

  const doors = await readPublishedData(repRead, { provider: "canvassing", export: "doors", target, args: { territory_id: territory.territory.id } });
  assert.equal(doors.status, "ready");
  assert.deepEqual((doors as any).value.map((door: any) => [door.id, door.territory_id, door.project_id]).sort(),
    [[ownersKnock.door.id, territory.territory.id, ""], [recorded.door.id, territory.territory.id, promoted.project.id]].sort());
  const territories = await readPublishedData(repRead, { provider: "canvassing", export: "territories", target });
  assert.deepEqual((territories as any).value.map((row: any) => [row.name, row.assignee_refs]), [["Capitol Hill", [`organization_user:${rep.userId}`]]]);

  // Knocks by period and rep, answered from the index, with what each outcome means and whether the appointment sat.
  const week = await selectPublishedData(repRead, { provider: "canvassing", export: "knocks", target }, {
    period: { field: "at", from: "2026-06-01", through: "2026-06-07" }, where: { rules: [{ field: "assignee_key", operator: "equals", value: `organization_user:${rep.userId}` }] }, orderBy: { field: "at" }
  });
  if (week.status !== "ready") throw Error(JSON.stringify(week));
  assert.deepEqual(week.provenance, { selection: "indexed" });
  assert.deepEqual(week.rows.map((row) => [row.value.outcome_id, row.value.contact, row.value.lead_eligible, row.value.appointment, row.value.user_name]),
    [["not_home", false, false, false, "Rep pub"], ["follow_up", true, true, false, "Rep pub"], ["appointment_set", true, true, true, "Rep pub"]]);
  const sat = week.rows[2]!.value;
  assert.deepEqual([sat.event_id, sat.project_id, sat.territory_id, sat.appointment_at, sat.appointment_sat_at], [eventId, promoted.project.id, territory.territory.id, "2026-06-03T15:00:00.000Z", "2026-06-03T16:00:00.000Z"]);
  const conversations = await selectPublishedData(repRead, { provider: "canvassing", export: "knocks", target }, { where: { rules: [{ field: "contact", operator: "equals", value: true }] } });
  assert.equal((conversations as any).rows.length, 2);
  const outsideWeek = await selectPublishedData(repRead, { provider: "canvassing", export: "knocks", target }, { period: { field: "at", from: "2026-07-01", through: "2026-07-31" } });
  assert.equal((outsideWeek as any).rows.length, 0);

  // Someone without the app (and without view or manage canvassing, or payroll) reads none of it.
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const repAuth = await backgroundAuthContext(orgId, rep.userId);
  assert.ok(repAuth.accessProfile, "the rep has expanded access");
  const stranger = userPublicationContext({ ...repAuth, role: "member", permissions: {}, appEntitlements: [{ id: "portal.canvassing", allowed: false, offered: false, option_values: {} }] } as any);
  for (const name of ["knocks", "doors", "territories"]) assert.notEqual((await readPublishedData(stranger, { provider: "canvassing", export: name, target })).status, "ready", name);
});

test("the Canvasser pay plan pays appointments held, a share of the sale and a weekly knocking bonus", async () => {
  const owner = createSessionClient();
  const { orgId } = await register(owner);
  const rep = await createRep(owner, orgId, "paid");
  const closer = await ownerId(owner, orgId);
  const { SAMPLE_PAY_RULES, SAMPLE_PAY_PLANS, seedSamplePayRules } = await import("../payroll/sample-pay-rules.js");
  const { payRuleDefinitionSchema } = await import("../payroll/pay-rules.js");
  const plan = SAMPLE_PAY_PLANS.find((entry) => entry.id === "canvasser")!;
  assert.deepEqual(plan.rules.map((rule) => rule.rule_id), ["canvasser_appointment_sat", "canvasser_commission_sold", "canvasser_weekly_knocks_bonus"]);
  for (const id of plan.rules.map((rule) => rule.rule_id)) {
    const rule = SAMPLE_PAY_RULES.find((entry) => entry.id === id)!;
    assert.ok(payRuleDefinitionSchema.safeParse(rule.definition).success, id);
    for (const parameter of Object.values(rule.definition.parameters) as any[]) assert.ok(parameter.type, `${id}: every parameter is typed`);
  }

  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.payroll": true });
  const repCommand = await asPerson(orgId, rep.userId, "command");
  const { invokeAction } = await import("../platform/publication/actions.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const target = { scope: "organization" as const, organizationId: orgId };
  // Week of Monday 1 June 2026: three knocks, two of them conversations, and an appointment set at the door that was held.
  const knock = (key: string, values: Record<string, unknown>) => invokeAction(repCommand, { action: "canvassing.knock.record", target: values.door_id ? { ...target, id: String(values.door_id) } : target }, values, { idempotencyKey: key });
  const first: any = (await knock("pay-1", { door: { lat: 47.61, lng: -122.33, address: "1 Pay Street" }, outcome_id: "not_home", at: "2026-06-02T16:00:00.000Z" })).value;
  await knock("pay-2", { door_id: first.door.id, outcome_id: "follow_up", at: "2026-06-02T18:00:00.000Z" });
  const promoted: any = (await invokeAction(repCommand, { action: "canvassing.door.promote", target: { ...target, id: first.door.id } }, {}, { idempotencyKey: "pay-promote" })).value;
  const eventId = await bookOnProject(orgId, promoted.project.id, closer, "2026-06-04T15:00:00.000Z");
  await knock("pay-3", { door_id: first.door.id, outcome_id: "appointment_set", event_id: eventId, at: "2026-06-02T18:05:00.000Z" });

  const payroll = await import("../payroll/storage.js");
  const rules = await import("../payroll/pay-rules.js");
  const schedule = await payroll.createPayrollSchedule(orgId, { name: "Weekly", recurrence: { frequency: "weekly", weekday: 5 }, timezone: "UTC" } as any);
  await rules.savePayDefault(orgId, { subject: { type: "organization", id: orgId }, entries: [], schedules: [{ effective_from: "2026-01-01", schedule_id: schedule.id }] }, { userId: closer });
  await seedSamplePayRules(orgId, { userId: closer });
  await rules.savePaySetup(orgId, { payee: { type: "organization_user", id: rep.userId }, entries: [
    { kind: "plan", plan_id: "canvasser", effective_from: "2026-01-01" },
    { kind: "override", rule_id: "canvasser_weekly_knocks_bonus", params: { threshold: 2, conversations_only: true }, effective_from: "2026-01-01" }
  ] }, { userId: closer });
  const engine = await import("../payroll/pay-refresh.js");
  const context = await asPerson(orgId, closer);
  await engine.refreshOrganizationEarnings(orgId, { context, asOf: "2026-06-30T12:00:00.000Z" });
  const earned = (await payroll.listPayrollLedgerEntries(orgId, { limit: 500 })).filter((entry: any) => entry.payee.id === rep.userId && entry.state === "accrued");
  const byRule = (id: string) => earned.filter((entry: any) => entry.metadata?.pay_rule?.rule_id === id).reduce((sum: number, entry: any) => sum + entry.amount_cents, 0);
  assert.equal(byRule("canvasser_appointment_sat"), 5000, `the held appointment: ${JSON.stringify(earned)}`);
  assert.equal(byRule("canvasser_weekly_knocks_bonus"), 10000, "two conversations in the week reach the threshold of two");
  // The share of the sale waits for the project to be sold (and for project indexing): nothing is paid as zero.
  assert.equal(byRule("canvasser_commission_sold"), 0);
});

// --- Door-knocking lists (the list action door_knocking_list) --------------------------------------------------------

test("a door-knocking list places leads at their map points, says why the rest are left out, and knocks tick it off on the lead", async () => {
  const { setProjectGeocoder, projectLocationsIdle } = await import("../projects/location.js");
  const points: Record<string, { lat: number; lng: number }> = {
    "1 elm street, seattle": { lat: 47.6101, lng: -122.3301 },
    "3 elm street, seattle": { lat: 47.6103, lng: -122.3303 },
    "5 elm street, seattle": { lat: 47.6105, lng: -122.3305 }
  };
  setProjectGeocoder(async (address) => {
    const point = points[address.trim().toLowerCase()];
    return point ? { status: "found", ...point } : { status: "not_found" };
  });
  try {
    const owner = createSessionClient();
    const { orgId } = await register(owner);
    const base = `/v1/canvassing/organizations/${orgId}`;
    const lead = async (address: string, name: string) => {
      const created = await owner.request("POST", `/v1/platform/organizations/${orgId}/leads`, {
        branch_id: "default", source_kind: "embedded_form", ...(address ? { address } : {}), contacts: [{ name, email: `${name.toLowerCase().replace(/\W+/g, ".")}@example.test` }], summary: "Lead"
      });
      return { project_id: String(created.project.id), contact_id: String(created.contacts[0].id) };
    };
    const one = await lead("1 Elm Street, Seattle", "Ada One");
    const three = await lead("3 Elm Street, Seattle", "Bo Three");
    const five = await lead("5 Elm Street, Seattle", "Cy Five");
    const nowhere = await lead("9 Nowhere Road, Atlantis", "Di Nowhere");
    const blank = await lead("", "Ed Blank");
    await projectLocationsIdle();
    const { createContact } = await import("../contacts/records.js");
    const loner = await createContact(orgId, { name: "Fay Loner", branch_ids: ["default"] });

    // Someone at 5 Elm asked not to be knocked again before the list was made.
    await owner.request("POST", `${base}/knocks`, knockBody({ door: { ...points["5 elm street, seattle"], address: "5 Elm Street, Seattle" }, outcome_id: "do_not_knock" }));
    // A cold door at 3 Elm already exists: the lead takes it.
    const cold = await owner.request("POST", `${base}/knocks`, knockBody({ door: { ...points["3 elm street, seattle"], address: "3 Elm Street, Seattle" }, outcome_id: "not_home" }));
    assert.equal(cold.door.project_id, "");

    const rep = await createRep(owner, orgId, "lister");
    const other = await createRep(owner, orgId, "other");
    const people = await owner.request("GET", `${base}/door-lists/assignees`);
    assert.ok(people.assignees.some((a: any) => a.key === `organization_user:${rep.userId}`), "people of the organization are offered");
    const forbidden = await rep.client.raw("POST", `${base}/door-lists`, { name: "Nope", assignee_refs: [`organization_user:${rep.userId}`], subjects: [{ type: "project", ...one }] });
    assert.equal(forbidden.statusCode, 403, "making a list needs Manage canvassing");
    const noAssignee = await owner.raw("POST", `${base}/door-lists`, { name: "Nobody", subjects: [{ type: "project", ...one }] });
    assert.equal(noAssignee.statusCode, 400);

    const subjects = [one, three, five, nowhere, blank].map((s) => ({ type: "project", ...s })).concat([{ type: "contact", contact_id: String(loner.id) } as any]);
    const made = await owner.request("POST", `${base}/door-lists`, { key: "run-1", name: "Elm Street", assignee_refs: [`organization_user:${rep.userId}`], scheduled_on: "2026-12-16", subjects, source: { action_id: "door_knocking_list", scope: { kind: "stage", template_id: "sales_pipeline", stage_id: "new_lead_stage" } } });
    assert.equal(made.duplicate, false);
    assert.deepEqual(made.added.map((a: any) => a.project_id).sort(), [one.project_id, three.project_id].sort());
    const reasons = Object.fromEntries(made.skipped.map((s: any) => [s.project_id || s.contact_id, s.reason]));
    assert.deepEqual(reasons, { [five.project_id]: "do_not_knock", [nowhere.project_id]: "no_location", [blank.project_id]: "no_address", [String(loner.id)]: "no_project" }, "every lead left out is answered with why");
    assert.deepEqual(made.list.progress, { total: 2, knocked: 0, skipped: 0, remaining: 2 });
    const doorAtThree = made.entries.find((e: any) => e.project_id === three.project_id).door;
    assert.equal(doorAtThree.id, cold.door.id, "the lead takes the cold door at its address");
    assert.equal(doorAtThree.project_id, three.project_id);
    assert.ok(made.entries.every((e: any) => e.label && e.door), "entries carry the lead's name and the door");

    const again = await owner.request("POST", `${base}/door-lists`, { key: "run-1", name: "Elm Street", assignee_refs: [`organization_user:${rep.userId}`], subjects });
    assert.equal(again.duplicate, true, "a retried run answers the list it made");
    assert.equal(again.list.id, made.list.id);
    assert.equal(again.list.progress.total, 2);

    // Who sees it: the rep it is given to; not another rep.
    assert.deepEqual((await rep.client.request("GET", `${base}/door-lists`)).lists.map((l: any) => l.id), [made.list.id]);
    assert.deepEqual((await other.client.request("GET", `${base}/door-lists`)).lists, []);
    assert.equal((await other.client.raw("GET", `${base}/door-lists/${made.list.id}`)).statusCode, 404);

    // The rep knocks the lead at 1 Elm from the list: the list moves, and the knock is the lead's.
    const doorAtOne = made.entries.find((e: any) => e.project_id === one.project_id).door;
    const knocked = await rep.client.request("POST", `${base}/knocks`, knockBody({ door_id: doorAtOne.id, outcome_id: "follow_up", list_id: made.list.id }));
    assert.equal(knocked.knock.list_id, made.list.id);
    assert.equal(knocked.knock.lead_project_id, one.project_id);
    const read = await rep.client.request("GET", `${base}/door-lists/${made.list.id}`);
    assert.deepEqual(read.list.progress, { total: 2, knocked: 1, skipped: 0, remaining: 1 });
    const entry = read.entries.find((e: any) => e.door_id === doorAtOne.id);
    assert.deepEqual([entry.state, entry.outcome_id, entry.knock_id, entry.knocked_by], ["knocked", "follow_up", knocked.knock.id, rep.userId]);

    const { listEventRecords, listContactActivityRecords } = await import("../work/storage.js");
    const events = await listEventRecords(orgId, { type: "canvassing.knock.recorded", project_id: one.project_id });
    const payload = events[0]?.payload as Record<string, any>;
    assert.deepEqual([payload?.door_kind, payload?.lead_project_id, payload?.list_id, payload?.contact_id, payload?.summary], ["lead", one.project_id, made.list.id, one.contact_id, "Door knock: Follow up"]);
    const history = await listContactActivityRecords(orgId, { contact_id: one.contact_id, project_ids: [one.project_id] });
    assert.ok(history.events.some((event: any) => event.type === "canvassing.knock.recorded"), "the knock is in the lead's contact history");

    // A knock on a house that is no lead is a cold knock, on no list.
    const coldKnock = await rep.client.request("POST", `${base}/knocks`, knockBody({ door: { lat: 47.62, lng: -122.34, address: "77 Cold Lane, Seattle" }, outcome_id: "not_home" }));
    assert.deepEqual([coldKnock.knock.list_id, coldKnock.knock.lead_project_id], ["", ""]);
    const coldEvents = await listEventRecords(orgId, { type: "canvassing.knock.recorded" });
    const coldPayload = coldEvents.map((event: any) => event.payload).find((p: any) => p.knock_id === coldKnock.knock.id);
    assert.equal(coldPayload.door_kind, "cold");

    // Skipping and putting back; a knocked door stays knocked.
    const skipped = await rep.client.request("PATCH", `${base}/door-lists/${made.list.id}/entries/${doorAtThree.id}`, { state: "skipped" });
    assert.deepEqual(skipped.list.progress, { total: 2, knocked: 1, skipped: 1, remaining: 0 });
    assert.equal((await rep.client.raw("PATCH", `${base}/door-lists/${made.list.id}/entries/${doorAtOne.id}`, { state: "pending" })).statusCode, 400);
    await rep.client.request("PATCH", `${base}/door-lists/${made.list.id}/entries/${doorAtThree.id}`, { state: "pending" });

    // An offline knock made before the door was on the list does not tick it off; one made after does, whatever list it names.
    const before = await rep.client.request("POST", `${base}/knocks`, knockBody({ door_id: doorAtThree.id, outcome_id: "not_home", at: "2020-01-01T10:00:00.000Z" }));
    assert.equal(before.knock.list_id, "");
    const after = await rep.client.request("POST", `${base}/knocks`, knockBody({ door_id: doorAtThree.id, outcome_id: "not_interested" }));
    assert.equal(after.knock.list_id, made.list.id);
    assert.deepEqual((await owner.request("GET", `${base}/door-lists?ids=${made.list.id}`)).lists[0].progress, { total: 2, knocked: 2, skipped: 0, remaining: 0 });

    // Two leads at one address: a knock from the second lead's list is that lead's, not the door's first lead's.
    const twin = await lead("1 Elm Street, Seattle", "Gus Twin");
    await projectLocationsIdle();
    const second = await owner.request("POST", `${base}/door-lists`, { name: "Twins", assignee_refs: [`organization_user:${rep.userId}`], subjects: [{ type: "project", ...twin }] });
    assert.equal(second.entries[0].door_id, doorAtOne.id, "the same house is the same door");
    assert.equal(second.entries[0].label, "Gus Twin", "the rep sees the lead's person");
    const twinKnock = await rep.client.request("POST", `${base}/knocks`, knockBody({ door_id: doorAtOne.id, outcome_id: "not_home", list_id: second.list.id }));
    assert.deepEqual([twinKnock.knock.list_id, twinKnock.knock.lead_project_id], [second.list.id, twin.project_id]);
    const twinEvents = await listEventRecords(orgId, { type: "canvassing.knock.recorded", project_id: twin.project_id });
    assert.equal((twinEvents[0]?.payload as any)?.contact_id, twin.contact_id);

    // More leads later; the list can be put away.
    const added = await owner.request("POST", `${base}/door-lists/${made.list.id}/entries`, { subjects: [{ type: "project", ...one }] });
    assert.deepEqual(added.skipped.map((s: any) => s.reason), ["already_on_list"]);
    const archived = await owner.request("PATCH", `${base}/door-lists/${made.list.id}`, { status: "archived" });
    assert.equal(archived.list.status, "archived");
    await owner.request("PATCH", `${base}/door-lists/${second.list.id}`, { status: "archived" });
    assert.deepEqual((await rep.client.request("GET", `${base}/door-lists`)).lists, []);

    // A project merge reaches the list's entries and the knocks' lead.
    const { projectReferenceAdapters } = await import("../contacts/references.js");
    const adapter = projectReferenceAdapters().find((item) => item.id === "canvassing-projects")!;
    assert.ok(await adapter.repoint(orgId, one.project_id, "project_merged") >= 2);
    const merged = await owner.request("GET", `${base}/door-lists/${made.list.id}`);
    assert.ok(merged.entries.some((e: any) => e.project_id === "project_merged"));
  } finally {
    setProjectGeocoder(null);
  }
});
