// Slot defaults (docs/architecture/slots.md, "The config library kind"): every declared slot has a defaults entry
// that the running code accepts, item ids once shipped keep meaning what they meant (an organization's overlay may
// name them), and every language key a slot names is in the catalog source.
//
// The entries are edited on dev with the config library CLI, never in code; tests/fixtures/slots/<slot>.json is the
// copy each migration wrote there (what the CLI `put` sends), and the snapshot (config-library/snapshot/slot_defaults)
// is what production reads once it is exported. Both are checked here.
//
// Run: node --import tsx --test tests/slots-defaults.test.ts   (in public/v1)
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SLOT_DECLARATIONS } from "../platform/slots/registry.js";
import { validateSlotDefaults, validateSlotOverlay } from "../platform/slots/validate.js";
import { resolveSlot } from "../platform/slots/resolve.js";
import { declarationsForClient } from "../platform/slots/registry.js";
import type { SlotDefaults } from "../platform/slots/contracts.js";

const v1 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = path.join(v1, "tests/fixtures/slots");
const snapshot = path.join(v1, "config-library/snapshot/slot_defaults");
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const fixture = (slot: string): SlotDefaults => readJson(path.join(fixtures, `${slot}.json`));

/**
 * Every item id that has shipped, with its kind, per slot. Add a line when a slot gains an item; never change or drop
 * one: an id once shipped is never reused for something else (an overlay may name it, even after the item is gone).
 */
const SHIPPED: Record<string, Record<string, string>> = {
  "projects.header.end": { views: "segmented", manage_view: "button" },
  "projects.selection.dock": { selection: "control", actions_separator: "control", actions: "control" },
  "project.operations.header.end": { new_category: "button", icon_toggles: "control", regenerate: "button", reserve_equipment: "button", order_materials: "button", download: "button", new_sublist: "button", edit_formulas: "button", schedule_job: "button", closeout: "button", settings: "button",
    // From the source materials.work_order_actions.
    work_order_generate: "button", work_order_open: "button", work_order_download: "button", work_order_update: "button" },
  "project.money.header.end": { take_payment: "button", upload_receipts: "button", receipt_input: "control", invoice: "button", separator: "control", reports: "button", add_menu: "button", settings: "button" },
  "project.comms.header": { compose: "menu", icon: "control", channels: "control", spacer: "control", send: "control", search: "control", settings: "button" },
  "project.customer_portal.header.end": { sync: "control", preview: "control" },
  "project.checklists.header.end": { settings: "button", department: "control", new_checklist: "button", new_audio: "button", send: "button", download: "button" },
  "contacts.header.end": { count: "control", views: "control", type_filter: "control", import: "button", manage_view: "control", new_contact: "button" },
  // Wave 1c: the shared media gallery. Host actions come from the source photos.gallery.toolbar_actions.
  "photos.gallery.toolbar": { search: "control", density: "control", tags: "control", upload: "button",
    shown: "button", new_document: "button", new_folder: "button" },
  "photos.gallery.dock": { selection: "control", actions_separator: "control", more: "control", primary_separator: "control", download: "control",
    restore: "button", delete_separator: "control", delete: "button", delete_forever: "button",
    // From the source photos.gallery.selection_actions.
    move: "button", trash: "button", pin_top: "button", share_customer_portal: "button", unshare_customer_portal: "button" },
  // Host actions come from the source documents.viewer.host_actions (Invoices' own ids are its to list when it ships them).
  "documents.viewer.rail": { host_heading: "control", document_heading: "control", edit: "button", send: "button", pdf: "button", project: "button", void: "button" },
  // No built-in buttons: an organization adds its own (docs/architecture/project-overview.md "Buttons").
  "crew_job.actions": {},
  "project.overview.actions": {},
  "crm.view.header": { new_contact: "button" },
  "comms.lists.toolbar": { start: "button", mode: "button", add: "button", edit: "button" },
  "communications.header.end": { send: "menu", settings: "button" },
  "comms.conversation.header.end": { call: "button", resolve: "button", reopen: "button", assign: "button", unassign: "button", snooze: "button", unsnooze: "button", project: "button" },
  "payroll.header.end": { attention: "button", export: "button", settings: "button" }
};

test("every declared slot has a defaults entry the running code accepts", () => {
  for (const slot of SLOT_DECLARATIONS) {
    const file = path.join(fixtures, `${slot.id}.json`);
    assert.ok(existsSync(file), `${slot.id}: tests/fixtures/slots/${slot.id}.json (the entry written with the config library CLI)`);
    const entry = fixture(slot.id);
    assert.equal(entry.slot, slot.id);
    assert.deepEqual(validateSlotDefaults(slot.id, entry.items), [], slot.id);
  }
  for (const file of readdirSync(fixtures).filter((name) => name.endsWith(".json"))) {
    assert.ok(SLOT_DECLARATIONS.some((slot) => `${slot.id}.json` === file), `${file} names a declared slot`);
  }
});

test("shipped item ids keep their meaning, and every item is recorded as shipped", () => {
  for (const slot of SLOT_DECLARATIONS) {
    const shipped = SHIPPED[slot.id];
    assert.ok(shipped, `${slot.id}: list its item ids in SHIPPED`);
    for (const item of fixture(slot.id).items) {
      assert.ok(shipped[item.id], `${slot.id}/${item.id}: add it to SHIPPED`);
      assert.equal(item.kind, shipped[item.id], `${slot.id}/${item.id} shipped as a ${shipped[item.id]}; an id is never reused for something else`);
    }
  }
});

test("the exported snapshot, when it has slot defaults, is valid and keeps every shipped id's kind", () => {
  if (!existsSync(snapshot)) return; // Not exported yet (scripts/config-library-snapshot.ts before a production release).
  for (const file of readdirSync(snapshot).filter((name) => name.endsWith(".json"))) {
    const entry = readJson(path.join(snapshot, file));
    const data = (entry.data || entry) as SlotDefaults;
    assert.deepEqual(validateSlotDefaults(data.slot, data.items), [], file);
    for (const item of data.items) if (SHIPPED[data.slot]?.[item.id]) assert.equal(item.kind, SHIPPED[data.slot]![item.id], `${data.slot}/${item.id}`);
  }
});

// The library's own overlays (config library kind `slot_overlay`): tests/fixtures/slot-overlays/<slot>.json is what the
// CLI `put` sends. They change only items a slot has (its defaults, or its sources' ids listed in SHIPPED).
test("every library overlay fixture is valid and names only shipped items", () => {
  const folder = path.join(v1, "tests/fixtures/slot-overlays");
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".json"))) {
    const entry = readJson(path.join(folder, file)) as { slot: string; added: unknown[]; changes: Record<string, unknown> };
    assert.equal(`${entry.slot}.json`, file);
    const checked = validateSlotOverlay(entry.slot, { added: entry.added, changes: entry.changes }, {}, "library");
    assert.ok(checked.ok, `${file}: ${checked.ok ? "" : checked.problems.join("; ")}`);
    for (const id of Object.keys(entry.changes)) assert.ok(SHIPPED[entry.slot]?.[id], `${file}: ${id} is not a shipped item of ${entry.slot}`);
  }
});

test("every language key a slot names is in the catalog source", () => {
  const catalog = readJson(path.join(v1, "platform/localization/catalog-source.json")) as Record<string, Record<string, string>>;
  const keys = new Set<string>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    const entry = value as Record<string, unknown>;
    if (typeof entry.key === "string" && typeof entry.fallback === "string") keys.add(entry.key);
    Object.values(entry).forEach(walk);
  };
  walk(SLOT_DECLARATIONS);
  for (const slot of SLOT_DECLARATIONS) walk(fixture(slot.id));
  const missing = [...keys].filter((key) => { const [namespace = "", ...rest] = key.split("."); return catalog[namespace]?.[rest.join(".")] === undefined && !/^[a-z-]+\.m_[0-9a-f]{14}$/.test(key); });
  assert.deepEqual(missing, [], "add them with `npx tsx scripts/slot-language-keys.ts --write`, then npm run localization:build");
});

test("Settings is last wherever a slot has it, and an added item lands before it", () => {
  for (const slot of declarationsForClient()) {
    const items = fixture(slot.id).items;
    const added = { id: "org:probe", kind: "button", label: "Probe", action: { type: "route", route: { url: "https://example.com" } } };
    const resolved = resolveSlot({ slot, defaults: items as never, overlay: { added: [added], changes: {} }, includeHidden: true,
      context: { project: { labor_line_count: 1 } } }).items.map((item) => item.id);
    if (items.some((item) => item.group === "settings")) assert.equal(resolved.at(-1), items.find((item) => item.group === "settings")!.id, `${slot.id}: Settings last`);
    assert.ok(resolved.includes("org:probe"), `${slot.id}: an added item is drawn`);
  }
});

// GP-386: Regenerate builds the lists from the job, so it wears the lists' own Regenerate icon (a list with a bolt,
// GENERATE_ICON in libraries/apps/materials/project.js; the bolt is materials CSS), never the agent's wand.
test("the Ops Regenerate item uses the lists' Regenerate icon, not the agent wand", () => {
  const regenerate = fixture("project.operations.header.end").items.find((item) => item.id === "regenerate");
  assert.equal(regenerate?.icon, "fa-list-ul");
});
