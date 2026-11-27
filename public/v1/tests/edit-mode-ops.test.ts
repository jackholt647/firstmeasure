import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as server from "../edit-mode/ops.js";

// Edit mode's draft operations (edit-mode/ops.ts) and the browser's copy (libraries/edit-mode/ops.js): paths by key
// and by id, pruning, conflicts only on the same property, reverts, and the two copies giving the same answers.
const browser = await import(pathToFileURL(path.resolve(import.meta.dirname, "../../libraries/edit-mode/ops.js")).href);

const slot = "slot:project.header.actions";
const published = { added: [{ id: "org_1", label: "Order materials", icon: "fa-box", action: { type: "flow", flow_id: "f1" } }], changes: { archive: { hidden: true } } };
const op = (id: string, path: string[], value?: unknown, target = slot) => ({ id, target, op: value === undefined ? "unset" : "set", path, ...(value === undefined ? {} : { value }) }) as server.EditOp;

for (const [name, ops] of [["server", server], ["browser", browser]] as const) {
  test(`${name}: set and unset by key and by id, pruning what is left empty`, () => {
    let value = ops.applyOps(published, [op("a", ["changes", "close", "label"], "Ops Closeout"), op("b", ["added", "@org_1", "label"], "Materials")]);
    assert.equal(value.changes.close.label, "Ops Closeout");
    assert.equal(value.added[0].label, "Materials");
    assert.equal(value.added[0].icon, "fa-box", "other properties of the item stay");
    value = ops.applyOps(value, [op("c", ["changes", "archive", "hidden"])]);
    assert.equal(value.changes.archive, undefined, "an item with no changes left is pruned");
    value = ops.applyOps(value, [op("d", ["added", "@org_2", "label"], "New button")]);
    assert.deepEqual(value.added.map((item: any) => item.id), ["org_1", "org_2"], "a new id'd entry is appended with its id");
    value = ops.applyOps(value, [op("e", ["added", "@org_2"])]);
    assert.deepEqual(value.added.map((item: any) => item.id), ["org_1"]);
    assert.deepEqual(published.changes, { archive: { hidden: true } }, "the input is never changed");
    assert.deepEqual(ops.applyOps(published, [op("x", ["presentation", "style"], "cards", "flow:f1")], slot), published, "operations for other targets are skipped");
  });

  test(`${name}: different properties rebase, the same property conflicts`, () => {
    const theirs = ops.applyOps(published, [op("t", ["changes", "archive", "label"], "Archive job")]);
    assert.deepEqual(ops.findConflicts(slot, published, theirs, [op("m", ["changes", "close", "label"], "Ops Closeout")]), [], "Ben renamed Archive, I renamed Close out: both stay");
    const sameProperty = ops.applyOps(published, [op("t", ["changes", "close", "label"], "Closeout")]);
    const conflicts = ops.findConflicts(slot, published, sameProperty, [op("m", ["changes", "close", "label"], "Ops Closeout")]);
    assert.deepEqual(conflicts, [{ target: slot, path: ["changes", "close", "label"], base: undefined, theirs: "Closeout", mine: "Ops Closeout" }]);
    assert.deepEqual(ops.findConflicts(slot, published, sameProperty, [op("m", ["changes", "close", "label"], "Closeout")]), [], "the same value is not a conflict");
    const deleted = ops.applyOps(published, [op("t", ["added", "@org_1"])]);
    assert.equal(ops.findConflicts(slot, published, deleted, [op("m", ["added", "@org_1", "label"], "Materials")]).length > 0, true, "renaming an item they removed conflicts");
  });

  test(`${name}: operations between two values reproduce the second`, () => {
    const after = ops.applyOps(published, [op("a", ["changes", "close", "label"], "Ops Closeout"), op("b", ["added", "@org_1"]), op("c", ["added", "@org_9", "label"], "Nine"), op("d", ["changes", "archive", "hidden"])]);
    assert.deepEqual(ops.applyOps(after, ops.opsBetween(slot, after, published)), published);
    assert.deepEqual(ops.applyOps(published, ops.opsBetween(slot, published, after)), after);
    assert.deepEqual(ops.applyOps({}, ops.opsBetween(slot, {}, { added: [] })), { added: [] });
  });

  test(`${name}: paths are checked`, () => {
    assert.equal(ops.validPath(["changes", "close", "label"]), true);
    for (const bad of [[], ["__proto__", "x"], ["a b"], Array(7).fill("a"), "changes"]) assert.equal(ops.validPath(bad), false, JSON.stringify(bad));
    assert.equal(ops.TARGET_PATTERN.test("slot:project.header.actions"), true);
    assert.equal(ops.TARGET_PATTERN.test("javascript:alert(1)"), false);
  });
}
