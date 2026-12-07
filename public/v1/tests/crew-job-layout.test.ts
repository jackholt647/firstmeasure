/**
 * The crew job view's layout (docs/architecture/project-overview.md "The crew job view"): the platform's layouts are
 * valid data, the checks refuse what the crew view could not draw, a job's layout is chosen board by board (the
 * one an administrator set for the person, then the organization's, then the platform's), the browser draws every tile kind the server accepts,
 * and the published actions change the organization's layout only with permission to manage company settings.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const dir = await mkdtemp(path.join(os.tmpdir(), "crew-job-layout-"));
Object.assign(process.env, {
  NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PLATFORM_ACTIONS_DB_PATH: path.join(dir, "actions.sqlite"),
  WORKFORCE_STORAGE_ROOT: path.join(dir, "workforce"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1"
});
const { CREW_JOB_LAYOUT_KIND, CREW_JOB_TILE_KINDS, OVERVIEW_TILE_KINDS } = await import("../platform/overview/layout.js");
const { overviewLayoutProblems } = await import("../platform/overview/checks.js");
const { resolveCrewJobLayout, crewJobLayoutFor, organizationCrewJobLayouts, personCrewJobLayouts, boardKeys, crewJobVisitContext, visitKind } = await import("../platform/overview/crew-job.js");
const { crewJobValueProblems } = await import("../platform/overview/checks.js");
after(async () => {
  await (await import("../platform/publication/actions.js")).closeActionDatabase().catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

const here = path.dirname(fileURLToPath(import.meta.url));
const snapshot = (id: string) => JSON.parse(readFileSync(path.resolve(here, `../config-library/snapshot/${CREW_JOB_LAYOUT_KIND}/${id}.json`), "utf8"));
const browser = readFileSync(path.resolve(here, "../../libraries/apps/crew/job-layout.js"), "utf8");
const layout = (...tiles: string[]) => ({ version: 1 as const, tiles: tiles.map((tile) => ({ key: tile, tile, w: 2 })) });

test("the platform's crew job layouts are in the snapshot and check out, one per board that has its own", () => {
  for (const id of ["default", "roof_replacement", "gutters"]) {
    const entry = snapshot(id);
    assert.equal(entry.kind, CREW_JOB_LAYOUT_KIND);
    assert.deepEqual(overviewLayoutProblems(entry.data, "crew_job"), [], `${id} checks out`);
    const kinds = entry.data.tiles.map((tile: { tile: string }) => tile.tile);
    for (const kind of ["job_header", "actions", "todos", "arrival"]) assert.ok(kinds.includes(kind), `${id} shows ${kind}`);
    assert.equal(kinds.indexOf("todos"), 1, `${id}: the assignee's to-dos come first, under the address and phone`);
    assert.equal(kinds.indexOf("pinned"), 2, `${id}: what the office pinned for the crew comes next`);
    assert.ok(!kinds.includes("notes"), `${id}: the retired Instructions tile is gone`);
    assert.equal(kinds[kinds.length - 1], "actions", `${id}: the action bar sits at the bottom`);
  }
  assert.notDeepEqual(snapshot("gutters").data.tiles.map((t: { tile: string }) => t.tile), snapshot("roof_replacement").data.tiles.map((t: { tile: string }) => t.tile), "a gutters job and a roof job differ");
});

test("a crew job layout the phone could not draw is refused, and the two surfaces keep their own tile kinds", () => {
  assert.deepEqual(overviewLayoutProblems(layout("job_header", "actions", "checklists"), "crew_job"), []);
  assert.ok(overviewLayoutProblems(layout("money"), "crew_job").length, "a project Overview tile is not a crew tile");
  assert.ok(overviewLayoutProblems(layout("job_header"), "project").length, "and a crew tile is not an Overview tile");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "todos", w: 3 }] }, "crew_job").length, "wider than two columns");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "todos", w: 1, stages: ["lead"] }] }, "crew_job").length, "an Overview stage");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "todos", w: 1 }, { key: "a", tile: "photos", w: 1 }] }, "crew_job").some((p) => /same key/.test(p)));
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "todos", w: 1, config: { html: "<b>" } }] }, "crew_job").some((p) => /takes no config/.test(p)));
  assert.deepEqual(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "actions", w: 2, config: { buttons: ["call", "directions"] } }] }, "crew_job"), []);
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "actions", w: 2, config: { buttons: ["teleport"] } }] }, "crew_job").length, "an unknown button");
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "actions", w: 2, config: { buttons: ["call", "call"] } }] }, "crew_job").some((p) => /twice/.test(p)));
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "widget", w: 2, config: { id: "no.such.widget" } }] }, "crew_job").some((p) => /not a platform widget/.test(p)));
  assert.ok(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "widget", w: 2, config: { id: "payroll.mine" } }] }, "crew_job").every((p) => !/not a platform widget/.test(p)));
  assert.deepEqual(overviewLayoutProblems({ version: 1, tiles: [{ key: "a", tile: "widget", w: 2, config: { id: "scope.measurements" } }] }, "crew_job"), [], "a project widget");
  assert.ok(Object.keys(OVERVIEW_TILE_KINDS).includes("stat") && !Object.keys(CREW_JOB_TILE_KINDS).includes("stat"));
});

test("the crew view draws every tile kind the server accepts", () => {
  for (const id of Object.keys(CREW_JOB_TILE_KINDS)) {
    if (id === "visit") assert.match(browser, /tile\.tile === 'visit'/, "the visit tile mounts the field visit");
    else assert.match(browser, new RegExp(`\\b${id}: \\w+Tile\\b`), `${id} has a renderer`);
  }
});

test("a job's layout is chosen board by board: one set for the person, then the organization's, then the platform's", () => {
  const mine = layout("checklists");
  const org = layout("job_header", "materials");
  const orgDefault = layout("photos");
  const platform = (key: string) => key === "roof_replacement" ? layout("visit") : key === "default" ? layout("todos") : null;
  // A roof job copied from the library board: its own board, then the library's, then default.
  const keys = ["work_storm_insurance", "roof_replacement"];
  assert.deepEqual(resolveCrewJobLayout(keys, { platform }), { layout: layout("visit"), source: "platform", key: "roof_replacement" });
  assert.equal(resolveCrewJobLayout(keys, { organization: { default: orgDefault }, platform }).source, "platform", "the platform's roof layout beats the organization's general one");
  assert.deepEqual(resolveCrewJobLayout(keys, { organization: { roof_replacement: org }, platform }), { layout: org, source: "organization", key: "roof_replacement" });
  assert.deepEqual(resolveCrewJobLayout(keys, { organization: { work_storm_insurance: org, roof_replacement: orgDefault }, platform }).key, "work_storm_insurance", "the job's own board first");
  assert.deepEqual(resolveCrewJobLayout(keys, { person: { roof_replacement: mine }, organization: { roof_replacement: org }, platform }), { layout: mine, source: "person", key: "roof_replacement" });
  assert.equal(resolveCrewJobLayout(keys, { person: { default: mine }, organization: { roof_replacement: org }, platform }).source, "organization", "a person's general layout does not beat the organization's roof layout");
  assert.deepEqual(resolveCrewJobLayout(["gutters"], { platform }), { layout: layout("todos"), source: "platform", key: "default" }, "no gutters layout: the default");
  assert.equal(resolveCrewJobLayout(["gutters"], { organization: { gutters: { version: 1, tiles: [{ key: "x", tile: "money", w: 1 }] } }, platform }).key, "default", "an invalid saved layout is skipped");
  assert.deepEqual(resolveCrewJobLayout([], {}), { layout: { version: 1, tiles: [] }, source: "empty", key: "default" });
  assert.deepEqual(boardKeys({ id: "work_storm_insurance", definition: { metadata: { library_template_id: "roof_replacement" } } }), ["work_storm_insurance", "roof_replacement"]);
});

test("a key may hold variants: the first whose when holds for who is looking and the visit wins, from data alone", () => {
  const sales = layout("job_header", "visit");
  const crew = { ...layout("todos", "checklists"), tabs: ["project.crew_overview", "project.photos"] };
  const lead = layout("pinned");
  const variants = { version: 1 as const, variants: [
    { id: "sales", when: { field: "visit.kind", operator: "equals", value: "sales" }, layout: sales },
    { id: "lead", when: { field: "person.role_ids", operator: "contains", value: "role_foreman" }, layout: lead },
    { id: "crew", layout: crew }
  ] };
  assert.deepEqual(crewJobValueProblems(variants), []);
  const salesVisit = { person: { id: "u1", role_ids: ["role_foreman"] }, visit: crewJobVisitContext({ event_type_default_id: "sales_appointment" }, ["roof_replacement"]) };
  const workVisit = { person: { id: "u1", role_ids: ["role_crew"] }, visit: crewJobVisitContext({ event_type_default_id: "project_work" }, ["roof_replacement"]) };
  const foremanWork = { ...workVisit, person: { id: "u1", role_ids: ["role_foreman"] } };
  assert.deepEqual(resolveCrewJobLayout(["roof_replacement"], { organization: { roof_replacement: variants } }, salesVisit), { layout: sales, source: "organization", key: "roof_replacement", variant: "sales" });
  assert.deepEqual(resolveCrewJobLayout(["roof_replacement"], { organization: { roof_replacement: variants } }, foremanWork).variant, "lead");
  assert.deepEqual(resolveCrewJobLayout(["roof_replacement"], { organization: { roof_replacement: variants } }, workVisit), { layout: crew, source: "organization", key: "roof_replacement", variant: "crew" });
  // A value none of whose variants holds is skipped: the next source is tried.
  const onlySales = { version: 1 as const, variants: [variants.variants[0]!] };
  const platform = (key: string) => key === "default" ? layout("photos") : null;
  assert.deepEqual(resolveCrewJobLayout(["roof_replacement"], { organization: { roof_replacement: onlySales }, platform }, workVisit), { layout: layout("photos"), source: "platform", key: "default" });
  // Older events with no departments read as before: a sales appointment type is a sales visit.
  assert.equal(visitKind({ event_type_default_id: "sales_appointment" }), "sales");
  assert.equal(visitKind({ event_type_default_id: "roof_work" }), "production");
  assert.equal(visitKind({ event_type_default_id: "appointment", department_ids: ["dept_sales"] }, ["dept_sales"]), "sales");
  assert.equal(crewJobVisitContext({ scope_template_id: "work_storm" }, ["x"]).board, "work_storm");
});

test("variants are checked: what a when may read, unique ids, nothing after a variant for anyone, and each layout", () => {
  const ok = layout("todos");
  assert.match(crewJobValueProblems({ version: 1, variants: [{ id: "a", when: { field: "project.status", operator: "equals", value: "x" }, layout: ok }] }).join(" "), /project\.status cannot be read here/);
  assert.match(crewJobValueProblems({ version: 1, variants: [{ id: "a", layout: ok }, { id: "b", when: { field: "visit.kind", operator: "equals", value: "sales" }, layout: ok }] }).join(" "), /would never show/);
  assert.match(crewJobValueProblems({ version: 1, variants: [{ id: "a", when: { field: "visit.kind", operator: "equals", value: "sales" }, layout: ok }, { id: "a", layout: ok }] }).join(" "), /same id/);
  assert.match(crewJobValueProblems({ version: 1, variants: [{ id: "a", layout: { version: 1, tiles: [{ key: "x", tile: "money", w: 1 }] } }] }).join(" "), /money/);
  assert.match(crewJobValueProblems({ version: 1, tiles: [], tabs: ["Not An App"] }).join(" "), /tabs/);
  // The job window keeps only the layout's tabs, in its order, and never adds one.
  const project = readFileSync(path.resolve(here, "../../libraries/apps/project-request/app.js"), "utf8");
  assert.match(project, /const kept = named\.map\(\(appId\) => ordered\.find\(\(app\) => app\.appId === appId\)\)\.filter\(Boolean\);/);
  assert.match(browser, /fm:job-view:tabs/);
});

test("only someone who manages company settings changes a job view, the organization's or one person's; nobody changes their own", async () => {
  const storage = await import("../platform/storage.js");
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  const { listActions, invokeAction } = await import("../platform/publication/actions.js");
  const { listDataProviders, readPublishedData } = await import("../platform/publication/providers.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  initializePublication();
  assert.ok(listDataProviders().find((entry) => entry.id === "job-view")?.exports.layout, "job-view.layout is published");
  const permissions = Object.fromEntries(listActions().filter((entry) => entry.id.startsWith("job-view.layout.")).map((entry) => [entry.id, [...entry.policy.permissions]]));
  assert.deepEqual(permissions, {
    "job-view.layout.save": ["manage_company_settings"], "job-view.layout.reset": ["manage_company_settings"]
  });
  for (const id of Object.keys(permissions)) assert.ok(listActions().find((entry) => entry.id === id)!.executionKinds.includes("agent"), `${id} is open to agents`);

  const ORG = "org_crew_job_layout";
  await storage.createOrganization({ id: ORG, name: "Crew layouts" });
  const ownerIdentity = await storage.createIdentity({ email: "owner@example.test", name: "Owner" });
  const crewIdentity = await storage.createIdentity({ email: "chris@example.test", name: "Chris" });
  const base = { orgId: ORG, branchId: "default", identity: {}, organization: {}, user: {}, capabilities: { effectiveByKey: {} }, accessProfile: { roles: [] } };
  const owner = { ...base, userId: "owner", identityId: ownerIdentity.id, role: "owner", permissions: { "*": true }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
  const chris = { ...base, userId: "chris", identityId: crewIdentity.id, role: "member", permissions: { view_projects: true }, applicationAccess: { management: { enabled: true, permissions: { view_projects: true } } } } as any;
  const command = (auth: any) => ({ ...userPublicationContext(auth), executionKind: "agent" as const, mode: "command" as const });
  const target = { scope: "organization" as const, organizationId: ORG };
  const roof = { version: 1, tiles: [{ key: "checklists", tile: "checklists", w: 2 }, { key: "header", tile: "job_header", w: 2 }, { key: "roof3d", tile: "widget", w: 2, config: { id: "scope.measurements", version: "1" } }] };

  await assert.rejects(() => invokeAction(command(chris), { action: "job-view.layout.save", target }, { key: "roof_replacement", layout: roof }, { idempotencyKey: "chris-1" }), (error: any) => error?.statusCode === 403, "a crew member cannot change the organization's layout");
  await assert.rejects(() => invokeAction(command(owner), { action: "job-view.layout.save", target }, { key: "roof_replacement", layout: { version: 1, tiles: [{ key: "x", tile: "money", w: 1 }] } }, { idempotencyKey: "owner-bad" }), (error: any) => error?.statusCode === 400, "a layout the view could not draw is refused");
  await invokeAction(command(owner), { action: "job-view.layout.save", target }, { key: "roof_replacement", layout: roof }, { idempotencyKey: "owner-1" });
  assert.deepEqual(await organizationCrewJobLayouts(ORG), { roof_replacement: roof });

  const chrisRoof = await crewJobLayoutFor(ORG, "chris", ["work_storm_insurance", "roof_replacement"]);
  assert.deepEqual([chrisRoof.source, chrisRoof.key, chrisRoof.layout.tiles[0]!.tile], ["organization", "roof_replacement", "checklists"], "Chris's roof job shows the owner's change");
  assert.equal((await crewJobLayoutFor(ORG, "chris", ["gutters"])).key, "gutters", "a gutters job keeps the platform's gutters layout");

  const his = { version: 1, tiles: [{ key: "todos", tile: "todos", w: 2 }, { key: "photos", tile: "photos", w: 2 }] };
  await assert.rejects(() => invokeAction(command(chris), { action: "job-view.layout.save", target }, { key: "roof_replacement", layout: his, person: "chris" }, { idempotencyKey: "chris-own" }), (error: any) => error?.statusCode === 403, "Chris cannot change his own job view");
  assert.ok(!listActions().some((entry) => /save_own|reset_own/.test(entry.id)), "there is no self-service action");
  await invokeAction(command(owner), { action: "job-view.layout.save", target }, { key: "roof_replacement", layout: his, person: "chris" }, { idempotencyKey: "owner-chris" });
  assert.deepEqual(await personCrewJobLayouts(ORG, "chris"), { roof_replacement: his });
  assert.equal((await crewJobLayoutFor(ORG, "chris", ["roof_replacement"])).source, "person", "the owner set Chris's");
  assert.equal((await crewJobLayoutFor(ORG, "owner", ["roof_replacement"])).source, "organization", "Chris's layout changes nobody else's");
  assert.deepEqual(await organizationCrewJobLayouts(ORG), { roof_replacement: roof }, "the organization's is untouched");
  await invokeAction(command(owner), { action: "job-view.layout.reset", target }, { key: "roof_replacement", person: "chris" }, { idempotencyKey: "owner-chris-reset" });
  assert.equal((await crewJobLayoutFor(ORG, "chris", ["roof_replacement"])).source, "organization");

  const read = await readPublishedData(userPublicationContext(owner), { provider: "job-view", export: "layout", target } as any);
  assert.equal(read.status, "ready");
  if (read.status === "ready") {
    const value = read.value as any;
    assert.deepEqual(value.organization_layouts, { roof_replacement: roof });
    assert.ok(value.platform_layouts.default && value.platform_layouts.roof_replacement && value.platform_layouts.gutters);
    assert.equal(value.can_edit_organization, true);
    assert.ok(value.tiles.some((tile: { id: string }) => tile.id === "visit"));
  }
  await invokeAction(command(owner), { action: "job-view.layout.reset", target }, { key: "roof_replacement" }, { idempotencyKey: "owner-reset" });
  assert.deepEqual(await organizationCrewJobLayouts(ORG), {});
  assert.equal((await crewJobLayoutFor(ORG, "chris", ["roof_replacement"])).source, "platform");
});

test("a scope template's on-the-job to-dos go to whoever is on the scheduled job, and follow when that changes", async () => {
  (await import("../work/automations/builtins.js")).registerBuiltinWorkAutomations();
  const { workAutomation } = await import("../work/registry.js");
  const handler = workAutomation("work.createTodo.v1");
  assert.ok(handler, "the to-do automation is registered");
  const scheduled = { id: "evt_roof_1", kind: "project_work", resource_refs: [{ kind: "resource_group", id: "grp_alpha" }, { kind: "organization_user", id: "user_chris" }, { kind: "equipment_unit", id: "eq_1" }] };
  const result = await handler!({
    event: { organization_id: "org_crew_job_layout", branch_id: "default", type: "work.node.completed", idempotency_key: "k1", payload: { event_id: scheduled.id, event: scheduled } },
    plan: { id: "plan_1", project_id: "proj_1" }, node: { id: "node_1" }, project: { id: "proj_1" }, scope: {}, proposal: {}, now: new Date().toISOString(), idempotencyKey: "k1:job_todo_safety",
    data: { resolve: async () => undefined }, services: {}
  } as never, { title: "Complete the safety checklist", assign_to_event_assignees: true, metadata: { frontend_action: { kind: "open_checklist", checklist_key: "safety" } } }) as { tree: { root_nodes: Array<Record<string, unknown>> } };
  const todo = result.tree.root_nodes[0]!;
  assert.deepEqual(todo.assigned_user_ids, ["user_chris"]);
  assert.deepEqual(todo.assigned_resource_group_ids, ["grp_alpha"]);
  assert.equal((todo.metadata as Record<string, unknown>).event_id, "evt_roof_1", "tied to the job, so it follows the roster");

  // The job's people change: open to-dos tied to it follow, keeping anyone they were given otherwise; a done one stays.
  const make = async (key: string, extra: Record<string, unknown> = {}) => ((await handler!({
    event: { organization_id: "org_crew_job_layout", branch_id: "default", type: "work.node.completed", idempotency_key: key, payload: { event_id: scheduled.id, event: scheduled } },
    plan: { id: "plan_1", project_id: "proj_1" }, node: { id: "node_1" }, project: { id: "proj_1" }, scope: {}, proposal: {}, now: new Date().toISOString(), idempotencyKey: key,
    data: { resolve: async () => undefined }, services: {}
  } as never, { title: key, assign_to_event_assignees: true, ...extra })) as { tree: { root_nodes: Array<Record<string, unknown>> } }).tree.root_nodes[0]!;
  const withOffice = await make("k2", { assigned_user_ids: ["user_office"] });
  const done = await make("k3");
  const { transitionWorkNode } = await import("../work/service.js");
  const { readNodeRecord } = await import("../work/storage.js");
  await transitionWorkNode("org_crew_job_layout", String(done.id), "completed", { reason: "test" });
  const { syncEventTodoAssignees } = await import("../work/event-todos.js");
  const moved = { ...scheduled, resource_refs: [{ kind: "resource_group", id: "grp_beta" }, { kind: "organization_user", id: "user_dana" }] };
  const changed = await syncEventTodoAssignees("org_crew_job_layout", "proj_1", scheduled, moved);
  assert.ok(changed.includes(String(todo.id)) && changed.includes(String(withOffice.id)) && !changed.includes(String(done.id)));
  const after = await readNodeRecord("org_crew_job_layout", String(todo.id)) as Record<string, unknown>;
  assert.deepEqual([after.assigned_user_ids, after.assigned_resource_group_ids], [["user_dana"], ["grp_beta"]], "the new people have it, the old ones do not");
  assert.deepEqual((await readNodeRecord("org_crew_job_layout", String(withOffice.id)) as Record<string, unknown>).assigned_user_ids, ["user_office", "user_dana"], "someone given it otherwise keeps it");
  const doneAfter = await readNodeRecord("org_crew_job_layout", String(done.id)) as Record<string, unknown>;
  assert.deepEqual([doneAfter.assigned_user_ids, doneAfter.assigned_resource_group_ids], [["user_chris"], ["grp_alpha"]], "a done to-do is left as it was");
  assert.deepEqual(await syncEventTodoAssignees("org_crew_job_layout", "proj_1", moved, { ...moved, title: "renamed" }), [], "nothing changes when the people do not");

  for (const id of ["roof_replacement", "gutters", "siding_replacement"]) {
    const template = JSON.parse(readFileSync(path.resolve(here, `../config-library/snapshot/scope_template/${id}.json`), "utf8")).data;
    const bindings = JSON.stringify(template.work_plan);
    assert.ok(bindings.includes("\"assign_to_event_assignees\":true"), `${id} hands its on-the-job to-dos to the assignees`);
    assert.ok(bindings.includes("\"checklist_key\":\"safety\""), `${id} links the safety checklist`);
  }
});

test("a board's own binding on a scheduled crew visit gives whoever is on it the to-dos once per visit, with no pipeline step", async () => {
  const ORG = "org_crew_board_todos";
  await (await import("../platform/storage.js")).createOrganization({ id: ORG, name: "Crew board to-dos" });
  const { enableExpandedPlatformFixture } = await import("./helpers/platform-fixture.js");
  await enableExpandedPlatformFixture(ORG);
  const { createWorkPlan } = await import("../work/service.js");
  const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
  const { emitWorkEvent, drainWorkEvents } = await import("../work/engine.js");
  const binding = { id: "job_todo_call_customer", automation: "work.createTodo.v1",
    input: { title: "Call the customer before you arrive", assign_to_event_assignees: true, key: "call_customer" },
    conditions: { match: "all", rules: [{ field: "payload.event_kind", operator: "equals", value: "project_work" }, { field: "payload.parent_event_id", operator: "is_missing" }] } };
  // Two boards on one job (roof and gutters), each with the binding and only manual stages: no step completes on scheduling.
  for (const board of ["demo_roofing", "demo_gutters"]) await createWorkPlan({ organization_id: ORG, branch_id: "default", project_id: "proj_board", source_type: "scope", source_key: `scope:${board}`, template_id: board, title: board,
    automation_bindings: { "project.event_scheduled": [binding] }, root_nodes: [{ id: "scheduled", title: "Scheduled", terminology_key: "work.stage", completion_mode: "manual" }] } as never);
  const visit = (id: string, extra: Record<string, unknown> = {}) => ({ id, type_id: "project_work", resource_refs: [{ kind: "organization_user", id: "user_chris" }, { kind: "resource_group", id: "grp_alpha" }], ...extra });
  let n = 0;
  const schedule = async (event: Record<string, unknown>, kind = "project_work") => {
    await emitWorkEvent({ organization_id: ORG, branch_id: "default", project_id: "proj_board", type: "project.event_scheduled", idempotency_key: `scheduled:${event.id}:${++n}`,
      payload: { event_id: event.id, event_kind: kind, parent_event_id: String(event.parent_event_id || ""), event } });
    await drainWorkEvents();
  };
  const todos = async () => (await listNodeRecords(ORG, { project_id: "proj_board" }) as Array<Record<string, any>>).filter((node) => node.show_in_todo_list === true);

  await schedule(visit("evt_1"));
  let list = await todos();
  assert.equal(list.length, 1, "both boards fire, the visit gets one to-do");
  assert.deepEqual([list[0]!.assigned_user_ids, list[0]!.assigned_resource_group_ids, list[0]!.metadata.event_id], [["user_chris"], ["grp_alpha"], "evt_1"], "whoever is on the visit has it, tied to the visit");
  await schedule(visit("evt_1"));
  assert.equal((await todos()).length, 1, "a reschedule does not make another");
  await schedule(visit("evt_1_child", { parent_event_id: "evt_1" }));
  await schedule(visit("evt_sales"), "sales_appointment");
  assert.equal((await todos()).length, 1, "a child event or a sales appointment gives none");
  await schedule(visit("evt_2"));
  list = await todos();
  assert.deepEqual(list.map((node) => node.metadata.event_id).sort(), ["evt_1", "evt_2"], "another crew visit gets its own");
  assert.ok((await listPlanRecords(ORG, { project_id: "proj_board" })).length >= 4);

  // A visit that got the to-do from the old schedule step (keyed by that step's completion, not the visit) keeps it
  // when it moves after the board takes the binding.
  await createWorkPlan({ organization_id: ORG, branch_id: "default", project_id: "proj_board", source_type: "automation_todo",
    source_key: "automation_todo:work_node_step:completed:2026-12-06T04:11:49.675Z:job_todo_call_customer", title: "Call the customer before you arrive",
    root_nodes: [{ id: "task", title: "Call the customer before you arrive", terminology_key: "work.task", actionable: true, show_in_todo_list: true, metadata: { event_id: "evt_old" } }],
    start_immediately: true } as never);
  await schedule(visit("evt_old"));
  list = await todos();
  assert.equal(list.filter((node) => node.metadata.event_id === "evt_old").length, 1, "moving a visit the old step gave the to-do does not give it again");

  for (const id of ["roof_replacement", "gutters", "siding_replacement", "repairs", "maintenance"]) {
    const plan = JSON.parse(readFileSync(path.resolve(here, `../config-library/snapshot/scope_template/${id}.json`), "utf8")).data.work_plan;
    const onVisit = plan.automation_bindings?.["project.event_scheduled"] || [];
    assert.deepEqual(onVisit.map((entry: any) => entry.input.key), ["call_customer", "safety_checklist", "work_checklist"], `${id}: the board gives each crew visit its to-dos, once per visit`);
    assert.ok(!JSON.stringify(plan.root_nodes).includes("job_todo_"), `${id}: one pattern, not also on the schedule step`);
  }
  const { demoProductionBoardDefinition } = await import("../development/demo-company/board.js");
  for (const trade of ["roofing", "gutters", "siding"] as const) {
    const onVisit = (demoProductionBoardDefinition(trade) as any).work_plan.automation_bindings?.["project.event_scheduled"] || [];
    assert.equal(onVisit.length, 3, `the demo ${trade} board carries the library board's crew to-dos`);
  }
});

test("a stored layout that still names the retired Instructions tile draws its other tiles", () => {
  const stored = { version: 1, tiles: [{ key: "header", tile: "job_header", w: 2 }, { key: "notes", tile: "notes", w: 2 }, { key: "photos", tile: "photos", w: 1 }] };
  assert.ok(overviewLayoutProblems(stored, "crew_job").length, "a new save naming it is refused");
  const resolved = resolveCrewJobLayout(["default"], { organization: { default: stored as never }, platform: () => null });
  assert.equal(resolved.source, "organization");
  assert.deepEqual(resolved.layout.tiles.map((tile) => tile.tile), ["job_header", "photos"]);
  assert.ok(!("notes" in CREW_JOB_TILE_KINDS));
});

test("the platform's visit workflows (config library visit_workflow) give every visit exactly what the coded fallback gave", async () => {
  const { platformVisitWorkflow } = await import("../platform/overview/visit-workflow.js");
  const { beforeDefaultVisitWorkflow } = await import("./fixtures/visit-workflow-before.js");
  const folder = path.resolve(here, "../config-library/snapshot/visit_workflow");
  const entries = ["production", "sales"].map((id) => ({ id, data: JSON.parse(readFileSync(path.join(folder, `${id}.json`), "utf8")).data }));
  const types = ["", "sales_appointment", "Estimate", "consultation", "roof_work", "repair", "inspection", "project_work"];
  const texts = [undefined, { on_my_way: false }, { on_my_way: true }];
  for (const type of types) for (const customer_texts of texts) for (const field of ["event_type_default_id", "type_id", "kind"]) {
    const event = { [field]: type, department_ids: ["dept_sales"], appointment_configuration: customer_texts ? { customer_texts } : {} };
    assert.deepEqual(platformVisitWorkflow(event, entries, ["roof_replacement"]), beforeDefaultVisitWorkflow(event), `${field}=${type} ${JSON.stringify(customer_texts)}`);
  }
});

test("a visit is on its stored step while open, else its first open step, and on none once every step is done", async () => {
  const { currentVisitStepId } = await import("../workforce/crew_api.js");
  const steps = (done: string[]) => ["arrived", "work", "wrap_up"].map((id) => ({ id, completed: done.includes(id) }));
  assert.equal(currentVisitStepId(steps([]), ""), "arrived");
  assert.equal(currentVisitStepId(steps(["arrived"]), "work"), "work");
  assert.equal(currentVisitStepId(steps(["arrived"]), "arrived"), "work", "a stored step that is done moves on");
  assert.equal(currentVisitStepId(steps(["arrived", "work", "wrap_up"]), "wrap_up"), "", "a finished visit is on no step, not back on the first");
});
