// resolveSlot (docs/architecture/slots.md, "Resolution"): order by group, priority and arrival; overlay patching in
// layers (defaults, library, organization, draft); devices; `when` against person and context fields. The browser copy
// (generated) is up to date and decides the same on a shared fixture set.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { resolveSlot, type ResolveSlotInput } from "../platform/slots/resolve.js";
import { generatedBrowserFiles } from "../scripts/build-browser-conditions.js";

const groups = [{ id: "views" }, { id: "actions" }, { id: "settings", overlay_add: false }];
const slot = { id: "demo.toolbar.end", groups };
const defaults = [
  { id: "settings", kind: "button", group: "settings", priority: 1000, label: "Settings" },
  { id: "closeout", kind: "button", group: "actions", priority: 900, label: "Closeout",
    when: { match: "all", rules: [{ field: "project.labor_line_count", operator: "greater_than", value: 0 }] } },
  { id: "regenerate", kind: "button", group: "actions", priority: 100, label: "Regenerate" },
  { id: "order", kind: "button", group: "actions", priority: 100, label: "Order materials" },
  { id: "views", kind: "segmented", group: "views", priority: 100, label: "View", options: [
    { id: "a", label: "A" }, { id: "b", label: "B", when: { "person.role_ids": "role_sales" } }
  ] },
  { id: "desk", kind: "button", group: "actions", priority: 200, label: "Desk only", devices: ["desktop"] }
];
const ids = (input: ResolveSlotInput) => resolveSlot(input).items.map((item) => item.id);

const FIXTURE_LIST: Array<[string, ResolveSlotInput]> = [
  ["defaults", { slot, defaults, context: { project: { labor_line_count: 2 } }, device: "desktop" }],
  ["closeout hidden by its condition", { slot, defaults, context: { project: { labor_line_count: 0 } }, device: "desktop" }],
  ["phone drops a desktop item", { slot, defaults, context: {}, device: "mobile" }],
  ["overlay adds before settings, hides, moves", { slot, defaults, device: "desktop", context: { project: { labor_line_count: 1 } },
    overlay: { added: [{ id: "org:walk", kind: "button", label: "Final walkthrough" }], changes: { regenerate: { hidden: true }, order: { priority: 950 } } } }],
  ["overlay cannot pass settings", { slot, defaults, device: "desktop", context: {},
    overlay: { added: [{ id: "org:x", kind: "button", label: "X", group: "settings", priority: 1000 }], changes: { order: { group: "settings", priority: 1000 }, settings: { priority: 1 } } } }],
  ["library then organization then draft", { slot, defaults, device: "desktop", context: {},
    library: { added: [{ id: "lib", kind: "button", label: "Lib", priority: 150 }], changes: { order: { label: "Order" } } },
    overlay: { changes: { order: { label: "Buy" }, lib: { priority: 50 } } },
    draft: { changes: { desk: { hidden: true } } } }],
  ["edit mode keeps hidden items", { slot, defaults, device: "desktop", context: {}, overlay: { changes: { order: { hidden: true } } }, includeHidden: true }],
  ["segmented option by role", { slot, defaults, device: "desktop", context: { person: { role_ids: ["role_sales"] } } }],
  ["stale changes", { slot, defaults, context: {}, overlay: { changes: { removed: { hidden: true } } } }],
  ["into and out of the More menu", { slot, device: "desktop", context: {},
    defaults: defaults.map((item) => (item.id === "settings" ? { ...item, presentation: [{ below: 4000, show: "overflow" }] } : item)),
    library: { changes: { order: { presentation: [{ below: 4000, show: "overflow" }] } } }, overlay: { changes: { settings: { presentation: [] } } } }]
];

/** By position, as the tests below name them. */
const input = (index: number) => FIXTURE_LIST[index]![1];

test("an overlay puts an item in the More menu or takes it out (GP-376): its presentation", () => {
  const items = resolveSlot(input(FIXTURE_LIST.length - 1)).items;
  assert.deepEqual(items.find((item) => item.id === "order")?.presentation, [{ below: 4000, show: "overflow" }], "the library puts Order in More");
  assert.deepEqual(items.find((item) => item.id === "settings")?.presentation, [], "the organization keeps Settings in the row");
});

test("groups first, then priority, then arrival", () => {
  assert.deepEqual(ids(input(0)), ["views", "regenerate", "order", "desk", "closeout", "settings"]);
  assert.deepEqual(ids(input(1)), ["views", "regenerate", "order", "desk", "settings"]);
  assert.deepEqual(ids(input(2)), ["views", "regenerate", "order", "settings"]);
});

test("an organization's added item lands before Settings; hidden and moved items follow the overlay", () => {
  assert.deepEqual(ids(input(3)), ["views", "desk", "closeout", "org:walk", "order", "settings"]);
  const items = resolveSlot(input(4)).items;
  assert.equal(items.at(-1)!.id, "settings");
  assert.equal(items.find((item) => item.id === "org:x")!.group, "actions");
  assert.equal(items.find((item) => item.id === "order")!.group, "actions");
  assert.equal(items.find((item) => item.id === "settings")!.priority, 1000);
});

test("layers apply in order and the organization's own change wins", () => {
  const items = resolveSlot(input(5)).items;
  assert.equal(items.find((item) => item.id === "order")!.label, "Buy");
  assert.equal(items.find((item) => item.id === "lib")!.priority, 50);
  assert.equal(items.find((item) => item.id === "lib")!.origin, "library");
  assert.ok(!items.some((item) => item.id === "desk"), "the draft hides it");
});

test("edit mode sees hidden items, marked; options follow their own conditions; stale changes are reported", () => {
  assert.equal(resolveSlot(input(6)).items.find((item) => item.id === "order")!.hidden, true);
  assert.deepEqual((resolveSlot(input(0)).items[0]!.options as Array<{ id: string }>).map((option) => option.id), ["a"]);
  assert.deepEqual((resolveSlot(input(7)).items[0]!.options as Array<{ id: string }>).map((option) => option.id), ["a", "b"]);
  assert.deepEqual(resolveSlot(input(8)).stale, ["removed"]);
});

test("the browser copies are generated from the server modules and decide the same", () => {
  const generated = generatedBrowserFiles();
  for (const [relative, content] of Object.entries(generated)) {
    assert.equal(readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"), content, `${relative} is out of date: run npx tsx scripts/build-browser-conditions.ts`);
  }
  const context = vm.createContext({});
  vm.runInContext(generated["libraries/conditions/conditions.js"]!, context);
  vm.runInContext(generated["libraries/app-runtime/slot-resolve.js"]!, context);
  for (const [name, fixture] of FIXTURE_LIST) {
    const browser = (context as unknown as { FirstMateSlotResolve: { resolveSlot(input: unknown): unknown } }).FirstMateSlotResolve.resolveSlot(JSON.parse(JSON.stringify(fixture)));
    assert.deepEqual(JSON.parse(JSON.stringify(browser)), JSON.parse(JSON.stringify(resolveSlot(fixture))), name);
  }
});

test("pinned items lead or close the slot, Settings still last; locked items and locked styles are restyle-only; max_items caps", () => {
  const items = [
    { id: "settings", kind: "button", group: "settings", priority: 1000, label: "Settings" },
    { id: "close", kind: "button", group: "actions", priority: 10, label: "Close", pinned: "last" },
    { id: "gear", kind: "button", group: "actions", priority: 500, label: "Gear", pinned: "first" },
    { id: "a", kind: "button", group: "actions", priority: 100, label: "A", locked: true },
    { id: "b", kind: "button", group: "actions", priority: 200, label: "B" }
  ];
  const overlay = { added: [{ id: "org:x", kind: "button", label: "X", pinned: "first" }], changes: { a: { hidden: true, label: "Renamed", priority: 900 }, b: { hidden: true } } };
  const out = resolveSlot({ slot, defaults: items, overlay, context: {} }).items;
  assert.deepEqual(out.map((item) => item.id), ["gear", "a", "org:x", "close", "settings"], "an overlay cannot pin; a locked item is not hidden or moved");
  assert.equal(out.find((item) => item.id === "a")!.label, "Renamed", "but it can be relabelled");
  const locked = resolveSlot({ slot: { ...slot, locked: true }, defaults: items, overlay: { added: [], changes: { b: { hidden: true, icon: "fa-star" } } }, context: {} }).items;
  assert.ok(locked.some((item) => item.id === "b" && item.icon === "fa-star"), "a locked style's built-in items keep showing; restyle applies");
  assert.deepEqual(resolveSlot({ slot: { ...slot, max_items: 1 }, defaults: items, context: {} }).items.map((item) => item.id), ["gear"]);
});

test("a CRM view's header carries New contact on a view of contacts, and only there (GP-718)", async () => {
  const { slotDeclaration, slotGroups, slotAccepts } = await import("../platform/slots/registry.js");
  const declared = slotDeclaration("crm.view.header")!;
  assert.ok(declared, "crm.view.header is declared");
  const declaration = { id: declared.id, groups: slotGroups(declared), accepts: slotAccepts(declared) };
  const shipped = JSON.parse(readFileSync(new URL("./fixtures/slots/crm.view.header.json", import.meta.url), "utf8"));
  const on = (collection: string) => ids({ slot: declaration, defaults: shipped.items, context: { crm: { collection, view: "v1" } }, device: "desktop" });
  assert.deepEqual(on("contacts"), ["new_contact"]);
  assert.deepEqual(on("opportunities"), []);
  assert.deepEqual(on("projects"), []);
  assert.equal(shipped.items[0].action.id, "crm.new_contact");
});
