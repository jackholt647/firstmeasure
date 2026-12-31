import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { PlatformAuthContext } from "../platform/auth.js";

// GP-788: everything Settings › Project Scopes saves is an action the assistant can run as the person
// (scopes/publication.ts), through the page's own writers.
// node --experimental-sqlite --import tsx --test --test-force-exit tests/scopes-publication.test.ts

const orgId = "scopes-publication";
let root = "", runs = 0;
let actions: typeof import("../platform/publication/actions.js"), context: typeof import("../platform/publication/context.js");
let scopes: typeof import("../scopes/storage.js"), router: typeof import("../scopes/router.js");
const principal = (userId: string, permissions: Record<string, boolean>) =>
  ({ orgId, userId, branchId: "default", role: "member", permissions, identity: { email: `${userId}@example.test` }, organization: {}, user: {}, applicationAccess: { management: { enabled: true, permissions: {} } } }) as unknown as PlatformAuthContext;
const manager = () => principal("manager", { "*": true });
async function run(action: string, input: Record<string, unknown> = {}, auth = manager()) {
  const ctx = context.userPublicationContext(auth, { mode: "command", executionKind: "agent" });
  return (await actions.invokeAction(ctx, { action, target: { scope: "organization", organizationId: orgId } }, input, { idempotencyKey: `run-${++runs}` })).value as any;
}
const refused = (code: string) => (error: any) => { assert.equal(error.code, code, `${error.code}: ${error.message}`); return true; };
const template = async (id: string) => await scopes.readScopeTemplate(orgId, "default", id) as any;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "scopes-publication-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CRM_STORAGE_ROOT: path.join(root, "crm") });
  const storage = await import("../platform/storage.js");
  await import("../platform/capability_defs.js");
  await storage.createOrganization({ id: orgId });
  const identity = await storage.createIdentity({ email: "manager@example.test", name: "manager" });
  await storage.addIdentityMembership(String(identity.id), orgId, "manager", "owner");
  await storage.upsertDocument(orgId, "users", { id: "manager", data: { identity_id: identity.id, name: "manager", status: "active", org_permissions: { level: "owner", items: {} } } });
  await enableExpandedPlatformFixture(orgId, {});
  actions = await import("../platform/publication/actions.js"); context = await import("../platform/publication/context.js");
  scopes = await import("../scopes/storage.js"); router = await import("../scopes/router.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
});
after(async () => {
  await actions.closeActionDatabase();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStores();
  await rm(root, { recursive: true, force: true });
});

test("the page's settings are read as they are, one scope with what it makes", async () => {
  const all = await run("scopes.settings.read");
  assert.ok(all.scopes.length > 3); assert.ok(all.library.length); assert.ok(all.categories.some((one: any) => one.id === "sales" && one.built_in));
  assert.equal(all.starting.new_leads_scope_id, "sales_pipeline");
  assert.equal(all.scope, undefined);
  const one = await run("scopes.settings.read", { scope_id: "roofing_sales_appointment" });
  assert.equal(one.scope.name, (await template("roofing_sales_appointment")).name);
  assert.ok(one.items.length > 3); assert.ok(one.stages.length); assert.equal(one.definition, undefined);
  assert.equal((await run("scopes.settings.read", { scope_id: "roofing_sales_appointment", definition: true })).definition.id, "roofing_sales_appointment");
});

test("only someone who may change the company's settings runs them", async () => {
  for (const [action, input] of [["scopes.settings.read", {}], ["scopes.scope.turn", { scope_id: "repairs", on: false }], ["scopes.categories.save", { categories: [{ label: "A" }] }]] as const)
    await assert.rejects(run(action, input, principal("rep", { view_projects: true })), (error: any) => error.statusCode === 403);
});

test("a scope changes one thing at a time and the rest stays as it was", async () => {
  const before = await template("repairs"), stage = (await run("scopes.settings.read", { scope_id: "repairs" })).stages[0];
  const saved = await run("scopes.scope.save", { scope_id: "repairs", name: "Small repairs", color: "#16a34a", department_ids: ["field"], stages: [{ stage_id: stage.stage_id, department_ids: ["office"] }], rescheduling: { enabled: true, min_notice_minutes: 60 } });
  const now = await template("repairs");
  assert.equal(saved.version, before.version + 1);
  assert.deepEqual([now.name, now.color, now.icon, now.description, now.sort_order], ["Small repairs", "#16a34a", before.icon, before.description, before.sort_order]);
  assert.deepEqual([now.definition.department_ids, now.definition.work_plan.department_ids], [["field"], ["field"]]);
  assert.deepEqual(now.definition.customer_scheduling, { ...(before.definition.customer_scheduling || {}), enabled: true, min_notice_minutes: 60, actions: ["reschedule"] });
  assert.deepEqual(now.definition.work_plan.root_nodes.length, before.definition.work_plan.root_nodes.length);
  assert.deepEqual(now.definition.work_plan.automation_bindings, before.definition.work_plan.automation_bindings);
  assert.deepEqual((await run("scopes.settings.read", { scope_id: "repairs" })).stages[0].department_ids, ["office"]);
  await run("scopes.scope.save", { scope_id: "repairs", stages: [{ stage_id: stage.stage_id, department_ids: null }] });
  assert.equal((await run("scopes.settings.read", { scope_id: "repairs" })).stages[0].department_ids, null);

  await assert.rejects(run("scopes.scope.save", { scope_id: "repairs" }), refused("scope_change_empty"));
  await assert.rejects(run("scopes.scope.save", { scope_id: "repairs", category_ids: ["sales", "intake"] }), refused("scope_category_conflict"));
  await assert.rejects(run("scopes.scope.save", { scope_id: "repairs", category_ids: ["nothing"] }), refused("scope_category_unknown"));
  await assert.rejects(run("scopes.scope.save", { scope_id: "repairs", new_leads_column: true }), refused("scope_not_sales"));
  await assert.rejects(run("scopes.scope.save", { scope_id: "repairs", stages: [{ stage_id: "nowhere", department_ids: [] }] }), refused("scope_stage_not_found"));
  await run("scopes.scope.save", { scope_id: "roofing_sales_appointment", new_leads_column: true });
  assert.equal((await template("roofing_sales_appointment")).definition.work_plan.metadata.new_leads_column, true);
  await run("scopes.scope.save", { scope_id: "roofing_sales_appointment", new_leads_column: false });
  assert.equal("new_leads_column" in (await template("roofing_sales_appointment")).definition.work_plan.metadata, false);
});

test("the whole definition needs the version it was read at", async () => {
  const { scope, definition } = await run("scopes.settings.read", { scope_id: "maintenance", definition: true });
  await assert.rejects(run("scopes.scope.save", { scope_id: "maintenance", definition }), refused("scope_version_required"));
  await assert.rejects(run("scopes.scope.save", { scope_id: "maintenance", definition, expected_version: scope.version + 4 }), refused("scope_template_version_conflict"));
  await assert.rejects(run("scopes.scope.save", { scope_id: "maintenance", definition, name: "Both", expected_version: scope.version }), refused("scope_change_mixed"));
  await run("scopes.scope.save", { scope_id: "maintenance", definition: { ...definition, details: "Typed" }, expected_version: scope.version });
  assert.equal((await template("maintenance")).details, "Typed");
});

test("a scope is added from the library or from nothing, with a name and board of its own", async () => {
  const { library } = await run("scopes.settings.read"), from = library.find((one: any) => one.library_id === "roofing_sales_appointment");
  const copy = await run("scopes.scope.add", { name: "Storm sales", library_id: from.library_id }), made = await template(copy.scope_id);
  assert.equal(copy.scope_id, "storm_sales"); assert.equal(made.enabled, true); assert.equal(made.definition.work_plan.title, "Storm sales");
  assert.equal(JSON.stringify(made.definition).includes('"board_id":"roofing_sales_appointment"'), false);
  assert.equal(made.definition.metadata.library_template_id, "roofing_sales_appointment");
  const own = await run("scopes.scope.add", { name: "Chimneys", category_id: "production" });
  assert.equal((await run("scopes.settings.read", { scope_id: own.scope_id })).stages.length, 1);
  await assert.rejects(run("scopes.scope.add", { name: "chimneys" }), refused("scope_name_taken"));
  await assert.rejects(run("scopes.scope.add", { name: "Else", library_id: "no_such" }), refused("scope_library_not_found"));
});

test("a scope turns off and on, except where new leads start", async () => {
  await run("scopes.scope.turn", { scope_id: "repairs", on: false });
  assert.equal((await template("repairs")).enabled, false);
  await assert.rejects(run("scopes.starting.save", { manual_scope_id: "repairs" }), refused("scope_turned_off"));
  await run("scopes.scope.turn", { scope_id: "repairs", on: true });
  assert.equal((await template("repairs")).enabled, true);
  await assert.rejects(run("scopes.scope.turn", { scope_id: "sales_pipeline", on: false }), refused("scope_starts_leads"));
});

test("one thing a scope makes is added and changed", async () => {
  const added = await run("scopes.item.save", { scope_id: "repairs", type: "todos", changes: { title: "Ring the bell", message: "Twice" }, when: { at: "plan", it: "starts" } });
  const item = (await run("scopes.settings.read", { scope_id: "repairs" })).items.find((one: any) => one.item_id === added.item_id);
  assert.deepEqual([item.type, item.title, item.values.message], ["todos", "Ring the bell", "Twice"]); assert.ok(item.can_change.includes("title"));
  await run("scopes.item.save", { scope_id: "repairs", item_id: added.item_id, changes: { title: "Ring the bell now" } });
  assert.ok((await run("scopes.settings.read", { scope_id: "repairs" })).items.some((one: any) => one.title === "Ring the bell now" && one.values.message === "Twice"));
  await assert.rejects(run("scopes.item.save", { scope_id: "repairs", item_id: added.item_id, changes: { nonsense: 1 } }), refused("invalid_artifact_field"));
  await assert.rejects(run("scopes.item.save", { scope_id: "repairs", changes: {} }), refused("scope_item_choice"));
});

test("how projects start changes piece by piece, and rules keep what was not given", async () => {
  await run("scopes.starting.save", { new_leads_scope_id: "", missed_call_new_number: "log", max_open_sales: 2, rules_on: true, rules: [{ title: "Repair calls", conditions: [{ field: "lead_source.kind", operator: "in", value: "web_form,email_lead" }], scope_id: "repairs" }] });
  let now = await router.readIntakeRouting(orgId, "default") as any;
  assert.deepEqual([now.default_entry, now.default_template_id, now.call_leads, now.max_open_opportunities, now.routing_mode], ["unscoped", "sales_pipeline", { unknown_numbers: "log", known_contacts: "log" }, 2, "formula"]);
  assert.deepEqual([now.rules.length, now.rules[0].template_id, now.rules[0].formula.conditions[0].value], [1, "repairs", "web_form,email_lead"]);
  assert.deepEqual(router.matchIntakeRule(now, { lead_source: { kind: "email_lead" } } as any)?.template_id, "repairs");
  await router.saveIntakeRouting(orgId, "default", { expected_revision: now.revision, data: { ...now, rules: [{ ...now.rules[0], description: "Kept" }] } });
  await run("scopes.starting.save", { rules: [{ id: now.rules[0].id, title: "Repairs", on: false, conditions: [{ field: "summary", operator: "contains", value: "leak" }], scope_id: "repairs" }], new_leads_scope_id: "sales_pipeline" });
  now = await router.readIntakeRouting(orgId, "default");
  assert.deepEqual([now.default_entry, now.max_open_opportunities, now.rules[0].title, now.rules[0].enabled, now.rules[0].description], ["scope", 2, "Repairs", false, "Kept"]);
  await assert.rejects(run("scopes.starting.save", { new_leads_scope_id: "no_such" }), refused("scope_template_not_found"));
  await assert.rejects(run("scopes.starting.save", {}), refused("scope_change_empty"));
});

test("categories are saved as a list, and one in use stays", async () => {
  const { categories } = await run("scopes.categories.save", { categories: [{ id: "sales", label: "Selling" }, { id: "production", label: "Production" }, { label: "Service calls" }] });
  assert.deepEqual(categories.map((one: any) => [one.id, one.label]), [["sales", "Selling"], ["intake", "Intake"], ["production", "Production"], ["service_calls", "Service calls"]]);
  await assert.rejects(run("scopes.categories.save", { categories: [{ id: "sales", label: "Sales" }] }), refused("scope_category_used"));
  assert.equal((await run("scopes.categories.save", { categories: [{ id: "sales", label: "Sales" }, { id: "production", label: "Production" }] })).categories.length, 3);
});
