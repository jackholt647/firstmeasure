import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// GP-590: the assistant adds the role a person names when the organization has none ("I want the manager to do it")
// and gives it to people, through workforce.roles.add and workforce.users.roles.add (how-to add_access_role).
const dir = await mkdtemp(path.join(os.tmpdir(), "workforce-roles-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), WORKFORCE_STORAGE_ROOT: path.join(dir, "workforce"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_workforce_roles";
const flags = { "platform.people_access": true, "platform.expanded_access": true };
const person = (userId: string, extra: Record<string, unknown> = {}) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", organization: { data: {} }, capabilities: { effectiveByKey: flags }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } }, ...extra }) as any;
const owner = person("owner");
const limited = (permissions: Record<string, boolean>) => person("admin", { role: "member", permissions, applicationAccess: { management: { enabled: true, permissions } } });

let ready: Promise<void> | null = null;
const setup = () => ready ||= (async () => {
  const storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: ORG, name: "Roles" }).catch(() => {});
  await enableExpandedPlatformFixture(ORG, flags);
  for (const [id, name] of [["owner", "Olivia Owner"], ["admin", "Adam Admin"], ["mia", "Mia Moss"], ["sam", "Sam Seller"]]) await storage.upsertDocument(ORG, "users", { id, data: { name, email: `${id}@example.com`, status: "active", access_role_ids: id === "sam" ? ["salesperson"] : [] } }, { replace: false });
  (await import("../platform/publication/bootstrap.js")).initializePublication();
})();
const invoke = async (auth: any, action: string, input: Record<string, unknown>, key: string) => {
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  return ((await invokeAction(userPublicationContext(auth, { mode: "command" }), { action, target: { scope: "organization", organizationId: ORG } }, input, { idempotencyKey: key })) as any).value;
};

test("a missing role is added, once, starting like another role or granting nothing", async () => {
  await setup();
  const access = await import("../workforce/access.js");
  const added = await invoke(owner, "workforce.roles.add", { name: "General Manager", description: "Runs the company day to day." }, "add-gm");
  assert.equal(added.existed, false);
  assert.equal(added.role.name, "General Manager");
  const stored = await access.readAccessRole(ORG, added.role.id);
  assert.deepEqual(stored.permissions, {}, "without like_role_id it only receives work");
  // The same name again (any case) is the role there, not a second one.
  const again = await invoke(owner, "workforce.roles.add", { name: "general manager" }, "add-gm-2");
  assert.deepEqual([again.existed, again.role.id], [true, added.role.id]);
  assert.equal((await access.listAccessRoles(ORG)).filter((role) => role.name.toLowerCase() === "general manager").length, 1);
  // Started like the Manager role: its permissions and apps.
  const manager = await access.readAccessRole(ORG, "manager");
  const like = await invoke(owner, "workforce.roles.add", { name: "Branch Manager", like_role_id: "manager" }, "add-bm");
  const copied = await access.readAccessRole(ORG, like.role.id);
  assert.deepEqual(copied.permissions, manager.permissions);
  assert.deepEqual(copied.app_defaults, manager.app_defaults);
  await assert.rejects(() => invoke(owner, "workforce.roles.add", { name: "Ghost", like_role_id: "nope" }, "add-ghost"), /no active role/);
});

test("people are given the role, keeping theirs; never yourself, never more than you hold", async () => {
  await setup();
  const access = await import("../workforce/access.js"), storage = await import("../platform/storage.js");
  const role = (await invoke(owner, "workforce.roles.add", { name: "Warranty Lead" }, "add-wl")).role;
  const given = await invoke(owner, "workforce.users.roles.add", { role_id: role.id, user_ids: ["sam", "mia"] }, "give-wl");
  assert.deepEqual(given.people.map((row: any) => [row.user_id, row.changed]), [["sam", true], ["mia", true]]);
  const sam = await access.resolveAccessProfile(ORG, await storage.readDocument(ORG, "users", "sam"));
  assert.ok(sam.access_role_ids.includes("salesperson") && sam.access_role_ids.includes(role.id), "their other roles stay");
  const twice = await invoke(owner, "workforce.users.roles.add", { role_id: role.id, user_ids: ["sam"] }, "give-wl-2");
  assert.equal(twice.people[0].changed, false);
  await assert.rejects(() => invoke(owner, "workforce.users.roles.add", { role_id: role.id, user_ids: ["owner"] }, "give-self"), /own roles/);
  await assert.rejects(() => invoke(owner, "workforce.users.roles.add", { role_id: "nope", user_ids: ["sam"] }, "give-nope"), /no active role/);

  // A permissions manager who lacks what the Administrator role grants may neither copy it nor give it.
  const admin = limited({ manage_company_user_permissions: true, view_projects: true });
  await assert.rejects(() => invoke(admin, "workforce.roles.add", { name: "Second Admin", like_role_id: "admin" }, "add-admin-copy"), /do not hold/);
  await assert.rejects(() => invoke(admin, "workforce.users.roles.add", { role_id: "admin", user_ids: ["mia"] }, "give-admin"), /do not hold/);
  // A role that grants nothing they lack is fine.
  assert.equal((await invoke(admin, "workforce.users.roles.add", { role_id: role.id, user_ids: ["mia"] }, "give-wl-admin")).people[0].changed, false);
  // Without permission administration, neither action runs.
  const settingsOnly = limited({ manage_company_settings: true });
  await assert.rejects(() => invoke(settingsOnly, "workforce.roles.add", { name: "Foreman 2" }, "add-settings"));
  await assert.rejects(() => invoke(settingsOnly, "workforce.users.roles.add", { role_id: role.id, user_ids: ["mia"] }, "give-settings"));
});

test("a role of ours is read, changed and archived; FirstMate's own are only read (GP-789)", async () => {
  await setup();
  const access = await import("../workforce/access.js");
  const role = (await invoke(owner, "workforce.roles.add", { name: "Night Lead" }, "add-nl")).role;
  const read = await invoke(owner, "workforce.roles.list", { role_id: role.id }, "read-nl");
  assert.deepEqual(read.roles.map((one: any) => [one.name, one.built_in, one.may]), [["Night Lead", false, []]]);
  assert.ok(read.permissions.some((one: any) => one.key === "view_projects" && one.label));
  assert.ok((await invoke(owner, "workforce.roles.list", {}, "read-all")).roles.some((one: any) => one.built_in));
  const changed = await invoke(owner, "workforce.roles.update", { role_id: role.id, name: "Night Boss", allow: ["view_projects", "view_schedule"] }, "change-nl");
  assert.deepEqual([changed.role.name, changed.role.may.sort()], ["Night Boss", ["view_projects", "view_schedule"]]);
  await invoke(owner, "workforce.roles.update", { role_id: role.id, take_away: ["view_schedule"] }, "take-nl");
  assert.deepEqual((await access.readAccessRole(ORG, role.id)).permissions, { view_projects: true });
  // Full access is whole until something is taken out of it by name.
  await invoke(owner, "workforce.roles.update", { role_id: role.id, allow: ["*"], take_away: ["view_projects"] }, "all-nl");
  assert.deepEqual((await access.readAccessRole(ORG, role.id)).permissions, { "*": true, view_projects: false });
  await assert.rejects(() => invoke(owner, "workforce.roles.update", { role_id: role.id, allow: ["no_such_thing"] }, "typo-nl"), /no permission no_such_thing/);
  await assert.rejects(() => invoke(owner, "workforce.roles.update", { role_id: "manager", name: "Boss" }, "own-nl"), /FirstMate's own/);
  await assert.rejects(() => invoke(owner, "workforce.roles.archive", { role_id: "manager" }, "gone-manager"), /FirstMate's own/);
  const admin = limited({ manage_company_user_permissions: true });
  await assert.rejects(() => invoke(admin, "workforce.roles.update", { role_id: role.id, allow: ["manage_billing"] }, "more-nl"), /do not hold/);
  await assert.rejects(() => invoke(limited({ manage_company_settings: true }), "workforce.roles.update", { role_id: role.id, name: "Mine" }, "no-nl"));
  await invoke(owner, "workforce.roles.archive", { role_id: role.id }, "gone-nl");
  assert.equal((await access.listAccessRoles(ORG)).some((one) => one.id === role.id), false);
});
