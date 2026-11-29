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

test("at most three navigations per reply", async () => {
  const turn = run();
  for (let index = 0; index < 3; index += 1) await tool.execute(turn, { target: { app: "contacts" } });
  assert.equal((await tool.execute(turn, { target: { app: "contacts" } }) as any).reason, "too_many");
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
});

test("the shared instructions name the three ways to do a task", () => {
  assert.match(navigationInstructions, /Answer directly/);
  assert.match(navigationInstructions, /platform_show_widget/);
  assert.match(navigationInstructions, /platform_navigate/);
});
