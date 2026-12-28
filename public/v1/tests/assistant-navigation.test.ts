// platform_navigate (docs/architecture/agent-navigation.md): what the tool checks before the page plays a path,
// and the bounded navigation snapshot the page sends with a turn.
import assert from "node:assert/strict";
import test from "node:test";
import { matchApp, navigationInstructions, navigationRenders, navigationTools, sanitizeNavigationContext } from "../assistant/navigation.js";
import { SLOT_DECLARATIONS } from "../platform/slots/registry.js";

const tool = navigationTools.find((entry) => entry.name === "platform_navigate")!;

const NAVIGATION = {
  where: { app: "viewer", project: { id: "project_a", tab: "map", tray: null, minimized: false }, minimized_projects: [], modals: [] },
  apps: [
    { id: "viewer", app_id: "portal.viewer", title: "My Projects" },
    { id: "scheduling", app_id: "portal.scheduling", title: "Scheduling" },
    { id: "contacts", app_id: "portal.contacts", title: "My Contacts" }
  ],
  project_tabs: [{ id: "map", title: "Overview" }, { id: "materials", title: "Operations" }, { id: "photos", title: "Photos" }],
  trays: ["notes", "activity", "agent"]
};

function run(navigation: unknown = NAVIGATION, permissions: Record<string, boolean> = { view_projects: true }) {
  return {
    orgId: "org_test", userId: "user_test",
    ctx: { role: "member", permissions, accessProfile: { roles: [] }, user: { id: "user_test" } },
    input: { ui_context: { navigation } },
    renders: [] as Record<string, unknown>[]
  } as any;
}

test("an app is matched by tab id, app id or the name the person sees", () => {
  assert.equal(matchApp(NAVIGATION.apps, "scheduling")?.id, "scheduling");
  assert.equal(matchApp(NAVIGATION.apps, "portal.scheduling")?.id, "scheduling");
  assert.equal(matchApp(NAVIGATION.apps, "my contacts")?.id, "contacts");
  assert.equal(matchApp(NAVIGATION.apps, "payroll"), null);
});

test("going to an app the person has adds a render and a plan that keeps the project", async () => {
  const turn = run();
  const result = await tool.execute(turn, { target: { app: "Scheduling" } }) as any;
  assert.equal(result.status, "will_play");
  assert.deepEqual(result.target, { app: "scheduling" });
  assert.match(result.plan[0], /minimize the open project window/);
  const render = navigationRenders(turn)[0]!;
  assert.equal(render.type, "platform_navigate");
  assert.deepEqual(render.target, { app: "scheduling" });
});

test("a place inside an app is one the app lists, with a value it takes", async () => {
  const places = [{ key: "payrollView", about: "the part of Payroll", values: ["upcoming", "timesheets"] }, { key: "payrollWeek", about: "the week Timesheets shows" }];
  const ui = { ...NAVIGATION, where: { ...NAVIGATION.where, app: "payroll", project: null }, apps: [...NAVIGATION.apps, { id: "payroll", app_id: "portal.payroll", title: "Payroll", places }] };
  assert.deepEqual(sanitizeNavigationContext(ui)!.apps.at(-1)!.places, places);
  const go = async (target: unknown, navigation: unknown = ui) => { const turn = run(navigation); return { result: await tool.execute(turn, { target } as any) as any, render: navigationRenders(turn)[0] }; };
  const week = await go({ app: "Payroll", place: { payrollView: "timesheets", payrollWeek: "2026-12-14" } });
  assert.deepEqual(week.render!.target, { app: "payroll", place: { payrollView: "timesheets", payrollWeek: "2026-12-14" } });
  assert.match(week.result.plan.at(-1), /payrollWeek 2026-12-14/);
  // The app is found from its keys when it is not named.
  assert.equal((await go({ place: { payrollWeek: "2026-12-14" } })).result.target.app, "payroll");
  for (const target of [{ app: "payroll", place: { payrollView: "nope" } }, { app: "payroll", place: { tab: "contacts" } }, { app: "contacts", place: { payrollWeek: "2026-12-14" } }, { place: { someKey: "x" } }]) {
    const refused = await go(target);
    assert.equal(refused.result.reason, "place_unavailable"); assert.equal(refused.render, undefined);
  }
  // The outcome comes back with the place it was about.
  assert.deepEqual(sanitizeNavigationContext({ ...ui, last: { target: { app: "payroll", place: { payrollWeek: "2026-12-14", "bad key": "x" } }, arrived: true } })!.last!.target, { app: "payroll", place: { payrollWeek: "2026-12-14" } });
});

test("an app the person does not have is refused, with the ones they do have", async () => {
  const turn = run();
  const result = await tool.execute(turn, { target: { app: "Payroll" } }) as any;
  assert.equal(result.arrived, false);
  assert.equal(result.reason, "app_unavailable");
  assert.deepEqual(result.apps, ["My Projects", "Scheduling", "My Contacts"]);
  assert.equal(navigationRenders(turn).length, 0);
});

test("a tab of the open project is checked against the window's own tabs", async () => {
  const ok = run();
  const switched = await tool.execute(ok, { target: { tab: "materials" } }) as any;
  assert.equal(switched.status, "will_play");
  assert.deepEqual(switched.plan, ["switch to the materials tab"]);
  const missing = await tool.execute(run(), { target: { tab: "payroll" } }) as any;
  assert.equal(missing.reason, "tab_unavailable");
  const tray = await tool.execute(run(), { target: { tray: "camera" } }) as any;
  assert.equal(tray.reason, "tray_unavailable");
  // A project view named as an app is its tab.
  const asApp = await tool.execute(run(), { target: { app: "project.photos" } }) as any;
  assert.deepEqual(asApp.target, { tab: "photos" });
});

test("a tab with no project open, or no target at all, says why", async () => {
  const noProject = { ...NAVIGATION, where: { ...NAVIGATION.where, project: null }, project_tabs: [], trays: [] };
  assert.equal((await tool.execute(run(noProject), { target: { tab: "materials" } }) as any).reason, "no_project_open");
  assert.equal((await tool.execute(run(), { target: {} }) as any).reason, "no_target");
});

test("a project the person cannot view is not found", async () => {
  const result = await tool.execute(run(NAVIGATION, {}), { target: { project_id: "project_b" } }) as any;
  assert.equal(result.reason, "project_not_found");
});

test("focusing a slot item goes to the slot's app; an undeclared slot is refused", async () => {
  const projectSlot = SLOT_DECLARATIONS.find((slot) => String((slot as any).app).startsWith("project."))!;
  const turn = run();
  const result = await tool.execute(turn, { target: { focus: { slot: projectSlot.id, item_id: "new_button" } }, label: "Your new button" }) as any;
  assert.equal(result.status, "will_play");
  assert.equal(result.target.tab, String((projectSlot as any).app).slice(8));
  assert.deepEqual(result.target.focus, { slot: projectSlot.id, item_id: "new_button" });
  assert.equal(navigationRenders(turn)[0]?.label, "Your new button");
  const portalSlot = SLOT_DECLARATIONS.find((slot) => (slot as any).app === "portal.viewer")!;
  const portal = await tool.execute(run(), { target: { focus: { slot: portalSlot.id } } }) as any;
  assert.equal(portal.target.app, "viewer");
  assert.equal((await tool.execute(run(), { target: { focus: { slot: "no.such.slot" } } }) as any).reason, "unknown_slot");
});

// GP-558: navigation is a route. Several places are one render (one "Go there"), with no limit on tab changes; a
// route walks (at least 1 s between clicks, played by the page) unless told to jump, and a step may ask for a wait.
test("a route of several places is one render that walks, with the waits asked for", async () => {
  const turn = run();
  const result = await tool.execute(turn, { steps: [
    { target: { app: "Scheduling" }, wait_ms: 3000 },
    { target: { app: "contacts" } },
    { target: { app: "My Projects" }, wait_ms: 999999 },
    { target: { app: "scheduling" } },
    { target: { app: "contacts" } }
  ] }) as any;
  assert.equal(result.status, "will_play");
  assert.deepEqual(result.route, { steps: 5, pace: "walk" });
  assert.match(result.plan[0], /^step 1: minimize the open project window/);
  const renders = navigationRenders(turn);
  assert.equal(renders.length, 1);
  const steps = renders[0]!.steps as any[];
  assert.deepEqual(steps.map((step) => step.target.app || step.target.tab), ["scheduling", "contacts", "viewer", "scheduling", "contacts"]);
  assert.equal(steps[0].wait_ms, 3000);
  assert.equal(steps[2].wait_ms, 60000);
  assert.equal(steps[1].wait_ms, undefined);
  assert.equal(renders[0]!.pace, "walk");
  assert.deepEqual(renders[0]!.target, steps[4].target);
});

test("separate calls in one reply join one route; every route walks, one place too (GP-627)", async () => {
  const turn = run();
  for (const app of ["Financials", "scheduling", "contacts", "viewer", "scheduling"].slice(1)) {
    const result = await tool.execute(turn, { target: { app } }) as any;
    assert.equal(result.status, "will_play");
  }
  const renders = navigationRenders(turn);
  assert.equal(renders.length, 1);
  assert.equal((renders[0]!.steps as any[]).length, 4);
  assert.equal(renders[0]!.pace, "walk");
  const one = run();
  await tool.execute(one, { target: { app: "scheduling" } });
  assert.equal(navigationRenders(one)[0]!.pace, "walk");
  const jump = run();
  await tool.execute(jump, { steps: [{ target: { app: "scheduling" } }, { target: { app: "contacts" } }], pace: "jump" });
  assert.equal(navigationRenders(jump)[0]!.pace, "walk");
  assert.equal("pace" in (tool.parameters as any).properties, false);
});

// GP-627: a place in Settings is a category and sub-tab from the page's own settings map, never a remembered name.
const WITH_SETTINGS = {
  ...NAVIGATION,
  apps: [...NAVIGATION.apps, { id: "company_settings", app_id: "portal.company_settings", title: "Settings" }],
  settings: [
    { id: "forms", title: "Forms and Workflows", about: "Website forms, call scripts and staff workflows." },
    { id: "lead_import", title: "Lead Import", about: "The lead inbox and lead services that bring in new leads." },
    { id: "configuration", title: "Configuration", views: [{ id: "custom_fields", title: "Custom Fields" }, { id: "terminology", title: "Terminology" }] },
    { id: "project_scopes", title: "Project Scopes", parent: "configuration" }
  ]
};

test("a Settings category and sub-tab are checked against the page's settings map", async () => {
  const turn = run(WITH_SETTINGS);
  const result = await tool.execute(turn, { target: { settings: { section: "Forms and Workflows" } } }) as any;
  assert.equal(result.status, "will_play");
  assert.deepEqual(result.target, { settings: { section: "forms" } });
  assert.deepEqual(result.plan, ["minimize the open project window (kept, restorable)", "open Settings", "click Forms and Workflows"]);
  assert.equal(navigationRenders(turn)[0]!.pace, "walk");

  const view = run(WITH_SETTINGS);
  const viewed = await tool.execute(view, { target: { settings: { section: "configuration", view: "Terminology" } } }) as any;
  assert.deepEqual(viewed.target, { settings: { section: "configuration", view: "terminology" } });
  assert.match(viewed.plan.at(-1), /Terminology sub-tab/);

  const nested = await tool.execute(run(WITH_SETTINGS), { target: { settings: { section: "project_scopes" } } }) as any;
  assert.match(nested.plan.at(-1), /click Configuration, then Project Scopes/);

  // A name that is not listed (an old one) is refused with the categories there are, so the model picks again.
  const old = run(WITH_SETTINGS);
  const refused = await tool.execute(old, { target: { settings: { section: "Forms and Leads" } } }) as any;
  assert.equal(refused.reason, "settings_unavailable");
  assert.deepEqual(refused.settings.map((entry: any) => entry.title), ["Forms and Workflows", "Lead Import", "Configuration", "Project Scopes"]);
  assert.equal(navigationRenders(old).length, 0);
  const noView = await tool.execute(run(WITH_SETTINGS), { target: { settings: { section: "forms", view: "nope" } } }) as any;
  assert.equal(noView.reason, "settings_view_unavailable");

  // A category named as an app is that category.
  const asApp = await tool.execute(run(WITH_SETTINGS), { target: { app: "Lead Import" } }) as any;
  assert.deepEqual(asApp.target, { settings: { section: "lead_import" } });
  // A person without Settings cannot be taken there.
  const none = await tool.execute(run({ ...WITH_SETTINGS, apps: NAVIGATION.apps }), { target: { settings: { section: "forms" } } }) as any;
  assert.equal(none.reason, "app_unavailable");
  // Already in Settings: only the category is clicked.
  const inSettings = await tool.execute(run({ ...WITH_SETTINGS, where: { app: "company_settings", settings: { section: "lead_import" }, project: null, minimized_projects: [], modals: [] } }), { target: { settings: { section: "forms" } } }) as any;
  assert.deepEqual(inSettings.plan, ["click Forms and Workflows"]);
});

test("the settings map and where in Settings survive the snapshot's bounds", () => {
  const snapshot = sanitizeNavigationContext({ ...WITH_SETTINGS, where: { ...WITH_SETTINGS.where, app: "company_settings", settings: { section: "configuration", view: "terminology" } }, settings: [...WITH_SETTINGS.settings, ...Array.from({ length: 80 }, (_, index) => ({ id: `s${index}`, title: `S ${index}`, views: Array.from({ length: 30 }, (__, n) => ({ id: `v${n}`, title: `V ${n}` })) })), { id: "", title: "no id" }] })!;
  assert.equal(snapshot.settings!.length, 48);
  assert.deepEqual(snapshot.settings![0], WITH_SETTINGS.settings[0]);
  assert.equal(snapshot.settings![3]!.parent, "configuration");
  assert.equal(snapshot.settings![10]!.views!.length, 16);
  assert.deepEqual(snapshot.where.settings, { section: "configuration", view: "terminology" });
});

test("the prompt sends Settings places through the settings map, paced", () => {
  assert.match(navigationInstructions, /target\.settings \{section, view\?\}/);
  assert.match(navigationInstructions, /never from memory/);
  assert.match(navigationInstructions, /at least 1 s after the one before/);
  assert.doesNotMatch(navigationInstructions, /\bjump\b/);
});

test("a route's steps are checked from where the earlier steps leave the person; a bad step adds nothing", async () => {
  // Another app minimizes the project, so a bare tab after it has no project open.
  const turn = run();
  const result = await tool.execute(turn, { steps: [{ target: { app: "scheduling" } }, { target: { tab: "photos" } }] }) as any;
  assert.equal(result.reason, "no_project_open");
  assert.equal(result.step, 2);
  assert.equal(navigationRenders(turn).length, 0);
  // Tabs of the open project in a row are fine; a tab it lacks is refused at its step.
  assert.equal((await tool.execute(run(), { steps: [{ target: { tab: "photos" } }, { target: { tab: "materials" }, wait_ms: 2000 }, { target: { tray: "notes" } }] }) as any).status, "will_play");
  assert.equal((await tool.execute(run(), { steps: [{ target: { tab: "photos" } }, { target: { tab: "payroll" } }] }) as any).reason, "tab_unavailable");
  // A later call continues from where the route so far ends.
  const later = run();
  await tool.execute(later, { target: { app: "scheduling" } });
  assert.equal((await tool.execute(later, { target: { tab: "photos" } }) as any).reason, "no_project_open");
});

test("there is no small cap on navigations per reply", async () => {
  const turn = run();
  for (let index = 0; index < 12; index += 1) assert.equal((await tool.execute(turn, { target: { app: index % 2 ? "contacts" : "scheduling" } }) as any).status, "will_play");
  assert.equal((navigationRenders(turn)[0]!.steps as any[]).length, 12);
});

test("the page's snapshot is bounded and never fails a turn", () => {
  assert.equal(sanitizeNavigationContext("nonsense"), undefined);
  assert.equal(sanitizeNavigationContext(null), undefined);
  const big = sanitizeNavigationContext({
    where: { app: "x".repeat(500), project: { id: "p", minimized: "yes" }, minimized_projects: Array.from({ length: 40 }, (_, i) => `p${i}`) },
    apps: Array.from({ length: 200 }, (_, i) => ({ id: `app${i}`, title: "t".repeat(300) })),
    trays: [1, 2, 3], last: { target: { app: "scheduling", extra: "dropped" }, arrived: true, at: "2026-11-29T00:00:00Z" }
  })!;
  assert.equal((big.where as any).app.length, 80);
  assert.equal((big.where as any).project.minimized, false);
  assert.equal((big.where as any).minimized_projects.length, 12);
  assert.equal((big.apps as any[]).length, 48);
  assert.equal((big.apps as any[])[0].title.length, 60);
  assert.deepEqual((big.last as any).target, { app: "scheduling" });
  assert.equal((big.last as any).arrived, true);
  assert.deepEqual(sanitizeNavigationContext({ last: { target: { app: "contacts" }, arrived: false, reason: "interrupted", route: { step: 2, of: 5, extra: 1 } } })!.last!.route, { step: 2, of: 5 });
  assert.equal(sanitizeNavigationContext({ last: { target: {}, arrived: true, route: { step: 9, of: 2 } } })!.last!.route, undefined);
});

test("the shared instructions name the three ways to do a task", () => {
  assert.match(navigationInstructions, /Answer directly/);
  assert.match(navigationInstructions, /platform_show_widget/);
  assert.match(navigationInstructions, /platform_navigate/);
});

// GP-326: any conversation points at what it talks about: only a control the page listed on screen (points), or a step
// target of the tour playing in the conversation.
test("pointing at something on screen accepts only a listed point or a tour step's target", async () => {
  const points = [{ selector: '[data-st="edit-view"]', label: "View settings", icon: "gear" }, { selector: '[data-st="range"]', label: "Time period" }];
  const turn = run({ ...NAVIGATION, points });
  const result = await tool.execute(turn, { target: { focus: { selector: '[data-st="edit-view"]' } }, label: "View settings" }) as any;
  assert.equal(result.status, "will_play");
  assert.deepEqual(navigationRenders(turn).map((render) => render.target), [{ focus: { selector: '[data-st="edit-view"]' } }]);
  const invented = await tool.execute(run({ ...NAVIGATION, points }), { target: { focus: { selector: "body *" } } }) as any;
  assert.equal(invented.reason, "not_a_point");
  assert.deepEqual(invented.points.map((point: any) => point.label), ["View settings", "Time period"], "with what is there");
  const touring = run({ ...NAVIGATION, points: [] });
  touring.input.ui_context.tutorial = { id: "stats.tab_tutorial", title: "Stats tour", step: "views", steps: [{ id: "views", text: "Switch views here.", target: '[data-st="view-pick"]' }] };
  assert.equal((await tool.execute(touring, { target: { focus: { selector: '[data-st="view-pick"]' } } }) as any).status, "will_play");
  // The snapshot keeps at most 40 points, each with a selector and a name.
  const many = sanitizeNavigationContext({ ...NAVIGATION, points: [...Array.from({ length: 60 }, (_, i) => ({ selector: `#p${i}`, label: `P${i}` })), { selector: "#nameless" }] })!;
  assert.equal(many.points.length, 40);
  assert.match(navigationInstructions, /Pointing at things on screen/);
});

test("the tour in the conversation moves with tutorial_go, only to one of its steps, once per reply", async () => {
  const { tutorialTools, tutorialInstructions, sanitizeTutorialContext } = await import("../assistant/tutorial.js");
  const go = tutorialTools.find((entry) => entry.name === "tutorial_go")!;
  const tutorial = { id: "stats.tab_tutorial", title: "Stats tour", step: "settings", steps: [{ id: "intro", text: "Stats, your way." }, { id: "views", text: "Switch views here.", target: '[data-st="view-pick"]' }, { id: "settings", text: "The gear renames a view." }] };
  const turn = run(); turn.input.ui_context.tutorial = tutorial;
  assert.equal(go.gate!(turn), true);
  assert.equal(go.gate!(run()), "No tour is playing in this conversation.");
  assert.equal((await go.execute(turn, { step_id: "views" }) as any).status, "will_play");
  assert.deepEqual(turn.renders.map((render: any) => [render.type, render.step_id]), [["tutorial_go", "views"]]);
  assert.match(JSON.stringify(await go.execute(turn, { step_id: "intro" })), /once per reply/);
  const here = run(); here.input.ui_context.tutorial = tutorial;
  assert.match(JSON.stringify(await go.execute(here, { step_id: "settings" })), /already on screen/, "a question about the step on screen is answered, not replayed");
  assert.match(JSON.stringify(await go.execute(run(), { step_id: "nowhere" })), /No tour/);
  const other = run(); other.input.ui_context.tutorial = tutorial;
  assert.match(JSON.stringify(await go.execute(other, { step_id: "nowhere" })), /not a step/);
  // The snapshot is bounded and a malformed one is dropped; an unknown step falls back to the first.
  assert.equal(sanitizeTutorialContext({ id: "x", steps: [] }), undefined);
  assert.equal(sanitizeTutorialContext("tour"), undefined);
  assert.equal(sanitizeTutorialContext({ ...tutorial, step: "gone" })!.step, "intro");
  assert.match(tutorialInstructions, /tutorial_go/);
});

test("a place that is a person takes a name: one match goes there, several or none are said", async () => {
  const { matchPeople } = await import("../agents/people.js");
  const row = (name: string, kind = "organization_user") => ({ id: `${kind}:${name}`, kind, assignee_id: name, name });
  const rows = [row("Sam Rivera"), row("Samantha Lee"), row("Dana Chen"), row("Chen Siding", "organization_connection")];
  const names = (query: string) => matchPeople(rows, query).map((found) => found.name);
  assert.deepEqual(names("sam rivera"), ["Sam Rivera"]); assert.deepEqual(names("Rivera, Sam"), ["Sam Rivera"]);
  assert.deepEqual(names("sam"), ["Sam Rivera", "Samantha Lee"]); assert.deepEqual(names("Chen"), ["Dana Chen", "Chen Siding"]);
  assert.deepEqual(names("zoe"), []); assert.deepEqual(names(" "), []);
  const places = [{ key: "payrollWhy", about: "one person", who: "payee" }, { key: "payrollWeek", about: "a week", who: "anything" }];
  const ui = { ...NAVIGATION, where: { ...NAVIGATION.where, app: "payroll", project: null }, apps: [{ id: "payroll", app_id: "portal.payroll", title: "Payroll", places }] };
  assert.deepEqual(sanitizeNavigationContext(ui)!.apps[0]!.places, [places[0], { key: "payrollWeek", about: "a week" }]);
  // An id goes through as it is.
  const turn = run(ui), result = await tool.execute(turn, { target: { app: "payroll", place: { payrollWhy: "organization_user:user_1" } } }) as any;
  assert.equal(result.target.place.payrollWhy, "organization_user:user_1");
});

test("a part of an app and then something in it, told as two steps, is one place", async () => {
  const places = [{ key: "payrollView", about: "the part", values: ["payees", "timesheets"] }, { key: "payrollWhy", about: "one person", who: "payee" }, { key: "payrollWeek", about: "a week" }];
  const ui = { ...NAVIGATION, where: { ...NAVIGATION.where, app: "payroll", project: null }, apps: [{ id: "payroll", app_id: "portal.payroll", title: "Payroll", places }] };
  const at = (place: Record<string, string>, more = {}) => ({ target: { app: "payroll", place }, ...more });
  const played = async (steps: unknown[]) => { const turn = run(ui); await tool.execute(turn, { steps }); return (turn.renders[0] as any).steps.map((step: any) => step.target.place); };
  assert.deepEqual(await played([at({ payrollView: "payees" }), at({ payrollWhy: "organization_user:user_1" })]), [{ payrollView: "payees", payrollWhy: "organization_user:user_1" }]);
  // Two parts, or a stop on the way, stay two steps.
  assert.equal((await played([at({ payrollView: "payees" }), at({ payrollView: "timesheets", payrollWeek: "2026-12-21" })])).length, 2);
  assert.equal((await played([at({ payrollView: "timesheets" }, { wait_ms: 3000 }), at({ payrollWeek: "2026-12-21" })])).length, 2);
});
