// Slot contracts (docs/architecture/slots.md): declarations, the save checks of defaults and overlays, the settings
// rule, permission fields refused in `when`, link rules, injectable handlers only, and stale overlay changes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { declarationProblems, slotDeclaration, SLOT_DECLARATIONS } from "../platform/slots/registry.js";
import { validateSlotDefaults, validateSlotOverlay } from "../platform/slots/validate.js";
import { slotDefaultsSchema } from "../platform/slots/contracts.js";
import { SLOT_HANDLERS } from "../platform/slots/handlers.js";

const myProjects = JSON.parse(readFileSync(new URL("./fixtures/slots/projects.header.end.json", import.meta.url), "utf8"));
const button = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "button", label: "Go", action: { type: "route", route: { url: "https://example.com" } }, ...extra });

test("declarations are well formed and every slot belongs to an app", () => {
  assert.deepEqual(declarationProblems(), []);
  for (const slot of SLOT_DECLARATIONS) assert.ok(slot.app, `${slot.id} names its app`);
  assert.ok(slotDeclaration("projects.header.end"));
});

test("My Projects' defaults entry is valid and names only declared handlers", () => {
  const parsed = slotDefaultsSchema.parse(myProjects);
  assert.deepEqual(validateSlotDefaults("projects.header.end", parsed.items), []);
  const declared = new Set(SLOT_HANDLERS.map((handler) => handler.id));
  for (const item of parsed.items) if (item.action?.type === "handler") assert.ok(declared.has(item.action.id));
});

test("defaults: unknown slot, duplicate ids, undeclared handlers and Settings off 1000 are refused", () => {
  assert.match(validateSlotDefaults("nope.slot", [])[0] ?? "", /not a declared slot/);
  const items = slotDefaultsSchema.parse({ slot: "projects.header.end", items: [
    { id: "a", kind: "button", label: "A", action: { type: "handler", id: "projects.nothing" } },
    { id: "a", kind: "button", label: "A2", group: "settings", priority: 900, action: { type: "handler", id: "projects.manage_view" } },
    { id: "b", kind: "button", label: "B", priority: 1000, action: { type: "handler", id: "projects.manage_view" } }
  ] }).items;
  const problems = validateSlotDefaults("projects.header.end", items).join("\n");
  assert.match(problems, /a twice/);
  assert.match(problems, /projects\.nothing is not declared/);
  assert.match(problems, /Settings item is at priority 1000/);
  assert.match(problems, /reserved for the Settings item/);
});

test("an overlay may add, hide, move and relabel, and its added ids are prefixed org:", () => {
  const result = validateSlotOverlay("projects.header.end", {
    added: [button("help", { icon: "fa-circle-question" })],
    changes: { manage_view: { label: "View options", emphasis: "quiet", priority: 150 }, views: { hidden: true } }
  });
  assert.ok(result.ok, JSON.stringify(result));
  if (result.ok) assert.equal(result.overlay.added[0]?.id, "org:help");
});

test("nothing goes right of Settings: no added item in settings or at 1000, nothing moves into settings", () => {
  const result = validateSlotOverlay("projects.header.end", {
    added: [button("x", { group: "settings" }), button("y", { priority: 1000 })],
    changes: { manage_view: { group: "settings", priority: 1000 } }
  });
  assert.equal(result.ok, false);
  const problems = result.ok ? "" : result.problems.join("\n");
  assert.match(problems, /cannot go in the settings group/);
  assert.match(problems, /priority 1000 is Settings' alone/);
  assert.match(problems, /nothing moves into the settings group/);
});

test("a condition that reads a permission, or a field the slot does not have, is refused", () => {
  for (const field of ["person.permissions.manage_company_settings", "permissions.view_all", "access.anything"]) {
    const result = validateSlotOverlay("projects.header.end", { changes: { manage_view: { when: { match: "all", rules: [{ field, operator: "equals", value: true }] } } } });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.problems.join(), /slot_condition_reads_permission/);
  }
  const unknown = validateSlotOverlay("projects.header.end", { changes: { manage_view: { when: { "project.total": 3 } } } });
  assert.match(unknown.ok ? "" : unknown.problems.join(), /not a context field/);
  const ok = validateSlotOverlay("projects.header.end", { changes: { manage_view: { when: { match: "any", rules: [
    { field: "person.role_ids", operator: "contains", value: "role_sales" },
    { field: "device", operator: "equals", value: "desktop" },
    { field: "app.options.map_first", operator: "equals", value: true },
    { field: "projects.boards", operator: "equals", value: true }
  ] } } } });
  assert.ok(ok.ok, JSON.stringify(ok));
});

test("links are https: or a path on this site; handlers must be injectable; markup and colours are not data", () => {
  for (const url of ["http://example.com", "javascript:alert(1)", "//evil.example", "data:text/html,x"]) {
    const result = validateSlotOverlay("projects.header.end", { added: [{ id: "l", kind: "button", label: "L", action: { type: "route", route: { url } } }] });
    assert.equal(result.ok, false, url);
  }
  assert.ok(validateSlotOverlay("projects.header.end", { added: [{ id: "l", kind: "button", label: "L", action: { type: "route", route: { url: "/portal/?tab=contacts" } } }] }).ok);
  const handler = validateSlotOverlay("projects.header.end", { added: [{ id: "h", kind: "button", label: "H", action: { type: "handler", id: "projects.manage_view" } }] });
  assert.match(handler.ok ? "" : handler.problems.join(), /not injectable/);
  assert.equal(validateSlotOverlay("projects.header.end", { changes: { manage_view: { label: "<b>x</b>" } } }).ok, false);
  assert.equal(validateSlotOverlay("projects.header.end", { changes: { manage_view: { color: "#f00" } } }).ok, false);
  assert.equal(validateSlotOverlay("projects.header.end", { added: [{ ...button("c"), html: "<i>" }] }).ok, false);
});

test("a change naming an item the defaults no longer have is kept (stale), not refused", () => {
  const result = validateSlotOverlay("projects.header.end", { changes: { gone_button: { hidden: true } } });
  assert.ok(result.ok);
  if (result.ok) assert.deepEqual(Object.keys(result.overlay.changes), ["gone_button"]);
});

test("flows and published actions are checked through the caller's lookups", () => {
  const checks = { flow: (id: string) => id === "project_closeout", action: (id: string) => id === "documents.instance.send" };
  assert.ok(validateSlotOverlay("projects.header.end", { added: [{ id: "f", kind: "button", label: "F", action: { type: "flow", flow_id: "project_closeout" } }] }, checks).ok);
  assert.equal(validateSlotOverlay("projects.header.end", { added: [{ id: "f", kind: "button", label: "F", action: { type: "flow", flow_id: "nope" } }] }, checks).ok, false);
  assert.equal(validateSlotOverlay("projects.header.end", { added: [{ id: "a", kind: "button", label: "A", action: { type: "action", action_id: "nope.do" } }] }, checks).ok, false);
});

test("styles: every open and locked style has a look, variants refine it, and declarations name real variants", async () => {
  const { SLOT_STYLES, slotLook } = await import("../platform/slots/styles.js");
  const { OPEN_SLOT_STYLE_IDS, LOCKED_SLOT_STYLE_IDS } = await import("../platform/slots/contracts.js");
  for (const id of [...OPEN_SLOT_STYLE_IDS, ...LOCKED_SLOT_STYLE_IDS]) {
    const style = SLOT_STYLES[id];
    assert.ok(style?.look.height > 0 && style.look.fills.primary, `${id} has a look`);
    assert.equal(!!style.locked, (LOCKED_SLOT_STYLE_IDS as readonly string[]).includes(id), `${id} locked`);
    for (const variant of Object.keys(style.variants || {})) assert.ok(slotLook(id, variant).height > 0, `${id}/${variant}`);
  }
  assert.equal(slotLook("app_header", "money").height, 38);
  assert.equal(slotLook("cta").label, "full");
  assert.equal(SLOT_STYLES.cta.max_items, 1);
});

test("the new item kinds: options for filters and selects, a handler for panels and values, no organization status or control", async () => {
  const { validateSlotDefaults, validateSlotOverlay } = await import("../platform/slots/validate.js");
  const kinds = [
    { id: "f", kind: "filter", label: "Status", action: { type: "handler", id: "projects.set_view" }, options: [{ id: "open", label: "Open" }] },
    { id: "s", kind: "select", label: "Sort", action: { type: "handler", id: "projects.set_view" }, options: [{ id: "name", label: "Name" }] },
    { id: "p", kind: "popover", label: "Display", action: { type: "handler", id: "projects.manage_view" } },
    { id: "d", kind: "date_range", label: "Dates", action: { type: "handler", id: "projects.set_view" } },
    { id: "t", kind: "toggle", label: "Live", action: { type: "handler", id: "projects.set_view" } },
    { id: "st", kind: "status", label: "Saved" }
  ];
  assert.deepEqual(validateSlotDefaults("projects.header.end", kinds as never), []);
  const bad = validateSlotDefaults("projects.header.end", [{ id: "f", kind: "filter", label: "Status", action: { type: "handler", id: "projects.set_view" } }, { id: "p", kind: "popover", label: "Display", action: { type: "route", route: { url: "/x" } } }, { id: "st", kind: "status", label: "Saved", action: { type: "handler", id: "projects.set_view" } }] as never);
  assert.ok(bad.some((p) => /filter item needs options/.test(p)) && bad.some((p) => /popover item names a handler/.test(p)) && bad.some((p) => /status is not clickable/.test(p)), bad.join("\n"));
  const overlay = validateSlotOverlay("projects.header.end", { added: [{ id: "x", kind: "status", label: "Hi" }, { id: "y", kind: "button", label: "Y", pinned: "first", action: { type: "route", route: { url: "/y" } } }] });
  assert.equal(overlay.ok, false);
  assert.ok(!overlay.ok && overlay.problems.some((p) => /cannot add a status/.test(p)) && overlay.problems.some((p) => /pinned or locked/.test(p)));
});

test("a locked item, and every built-in item of a locked slot, can only be restyled", async () => {
  const { validateSlotOverlay } = await import("../platform/slots/validate.js");
  const locked = validateSlotOverlay("projects.header.end", { changes: { manage_view: { hidden: true, label: "View" } } }, { locked: (id) => id === "manage_view" });
  assert.ok(!locked.ok && locked.problems.some((p) => /slot_item_locked/.test(p) && /hidden/.test(p)));
  assert.equal(validateSlotOverlay("projects.header.end", { changes: { manage_view: { label: "View", icon: "fa-eye", emphasis: "danger" } } }, { locked: () => true }).ok, true);
});

test("an overlay may put an item in the More menu or keep it in the row, but not a locked one (GP-376)", async () => {
  const { validateSlotOverlay } = await import("../platform/slots/validate.js");
  const more = [{ below: 4000, show: "overflow" }];
  assert.equal(validateSlotOverlay("project.operations.header.end", { changes: { work_order_open: { presentation: more }, settings: { presentation: [] } } }, {}, "library").ok, true);
  const locked = validateSlotOverlay("projects.header.end", { changes: { manage_view: { presentation: more } } }, { locked: (id) => id === "manage_view" });
  assert.ok(!locked.ok && locked.problems.some((p) => /slot_item_locked/.test(p) && /presentation/.test(p)));
  assert.equal(validateSlotOverlay("project.operations.header.end", { changes: { settings: { presentation: [{ below: 4000, show: "sideways" }] } } }).ok, false);
});

test("group wrappers: declaration data only (a known group, a plain tag, a class, a role, aria and data attributes)", async () => {
  const { groupWrapperProblems } = await import("../platform/slots/contracts.js");
  const groups = ["status", "host", "danger", "settings"];
  assert.deepEqual(groupWrapperProblems("demo.dock", { host: { tag: "div", class: "pf-seldock-group", role: "group", attributes: { "aria-label": "Host", "data-host": "" } } }, groups), []);
  const problems = groupWrapperProblems("demo.dock", {
    nope: {}, settings: {},
    host: { tag: "script" as never, class: "a\"b", role: "Group!", attributes: { onclick: "x", "data-x": "<b>" } },
    danger: { html: "<b>" } as never
  }, groups);
  for (const pattern of [/nope names no group/, /settings group is never wrapped/, /tag script/, /class is not/, /role is not/, /onclick is not an aria or data attribute/, /data-x is not plain text/, /unknown html/]) {
    assert.ok(problems.some((problem) => pattern.test(problem)), `${pattern}: ${problems.join(" | ")}`);
  }
});
