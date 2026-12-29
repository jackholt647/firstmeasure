import assert from "node:assert/strict";
import test from "node:test";
import { applyPageEdits, pageRoutes, readPages, workflowLine } from "../documents/workflows/page-edits.js";
import { workflowDefinitionSchema } from "../documents/workflows/schemas.js";

// The assistant's changes to a workflow's pages (GP-758): only what is named changes, and pages branch through the same
// graph the editor's map draws (libraries/doc-workflow/workflow-graph.js).
type Json = Record<string, any>;
const start = (): Json => ({
  schema_version: 1, name: "Intake", contract: { params: {}, outputs: {} },
  steps: [
    { id: "ask", title: "The roof", audience: ["internal"], sections: [{ id: "s1", items: [{ kind: "select", label: "Roof type", writes: "params.roof_type", required: true, options: [{ value: "shingle", label: "Shingle" }, { value: "metal", label: "Metal" }] }, { kind: "text", label: "Notes", writes: "params.notes" }] }] },
    { id: "sign", title: "Sign", audience: ["customer"], sections: [{ id: "s2", items: [{ kind: "signature", label: "Sign here", writes: "outputs.signature", required: true }] }] }
  ]
});
const edit = (definition: Json, changes: Json[], options = {}) => { const result = applyPageEdits(definition, changes, workflowLine(definition), options) as Json; assert.equal(workflowDefinitionSchema.safeParse(result.definition).success, true, JSON.stringify((workflowDefinitionSchema.safeParse(result.definition) as Json).error?.issues)); return result; };
const lines = (definition: Json, page: string) => readPages(definition).find((entry) => entry.id === page)!.sections.flatMap((section) => section.lines) as Json[];
const labels = (definition: Json, page: string) => lines(definition, page).map((line) => line.say ?? line.item.label);

test("one line is added, changed, moved and removed; every other keeps its settings", () => {
  const before = start(), [type, notes] = lines(before, "ask");
  const { definition, created } = edit(before, [
    { op: "add", after: type!.id, field: { kind: "number", label: "Layers to tear off" } },
    { op: "set", id: notes!.id, values: { label: "Anything else?" } },
    { op: "add", page: "sign", say: "Please read the terms first." }
  ]);
  assert.deepEqual(labels(definition, "ask"), ["Roof type", "Layers to tear off", "Anything else?"]);
  assert.deepEqual(labels(definition, "sign"), ["Sign here", "Please read the terms first."]);
  assert.equal(created.length, 2);
  const kept = lines(definition, "ask")[0]!.item;
  assert.equal(kept.writes, "params.roof_type"); assert.equal(kept.required, true); assert.equal(kept.options.length, 2);
  assert.equal(lines(definition, "ask")[2]!.item.writes, "params.notes", "a new label keeps the answer it writes");
  const moved = edit(definition, [{ op: "move", id: lines(definition, "ask")[2]!.id, before: lines(definition, "ask")[0]!.id }, { op: "remove", id: lines(definition, "ask")[1]!.id }]).definition;
  assert.deepEqual(labels(moved, "ask"), ["Anything else?", "Roof type"]);
  assert.deepEqual(labels(before, "ask"), ["Roof type", "Notes"], "the definition it was given is not touched");
});

test("a question branches four ways and the branches come together again", () => {
  const before = start(), type = lines(before, "ask")[0]!.id;
  const kinds = ["Shingle", "Metal", "Tile", "Flat"];
  const { definition } = edit(before, [
    { op: "set", id: type, values: { options: kinds } },
    ...kinds.map((kind) => ({ op: "add_page", page: kind.toLowerCase(), title: kind, before: "sign", lines: [{ kind: "text", label: `${kind} color` }] })),
    ...kinds.map((kind) => ({ op: "route", id: type, option: kind, to: kind.toLowerCase() })),
    ...kinds.map((kind) => ({ op: "route", page: kind.toLowerCase(), to: "sign" }))
  ]);
  const options = lines(definition, "ask")[0]!.item.options;
  assert.deepEqual(options.map((option: Json) => option.to), ["shingle", "metal", "tile", "flat"]);
  assert.equal(options[1].value, "metal", "an answer that stays keeps its value");
  assert.deepEqual(definition.steps.map((step: Json) => [step.id, step.next]), [["ask", undefined], ["shingle", "sign"], ["metal", "sign"], ["tile", "sign"], ["flat", undefined], ["sign", undefined]], "the last branch is before the signature anyway");
  assert.deepEqual(pageRoutes(definition).get("ask")![1], { from: "Roof type", answer: "Metal", to: "page metal" });

  // Another word for an answer keeps where the others go; a page that goes takes its branch to what followed it.
  const again = edit(definition, [{ op: "set", id: type, values: { options: ["Shingle", "Metal", "Tile", "Flat", "Not sure"] } }, { op: "remove_page", page: "tile" }]).definition;
  assert.deepEqual(lines(again, "ask")[0]!.item.options.map((option: Json) => option.to), ["shingle", "metal", "sign", "flat", undefined]);
  assert.throws(() => edit(definition, [{ op: "route", page: "metal", to: "ask" }]), /comes earlier/);
  assert.throws(() => edit(definition, [{ op: "route", id: type, option: "Slate", to: "metal" }]), /name one of its answers.*Shingle, Metal/);
  assert.throws(() => edit(definition, [{ op: "route", id: type, option: "Metal", outcome: "Booked" }]), /only a call script/);
});

test("a page is skipped by a rule, and an answer ends a call", () => {
  const before = start(), type = lines(before, "ask")[0]!.id;
  const ruled = edit(before, [{ op: "add_page", page: "extra", title: "Extra", before: "sign", lines: [{ kind: "text", label: "More" }] }, { op: "route", page: "ask", when: "params.roof_type == 'metal'", to: "sign" }]).definition;
  assert.deepEqual(ruled.steps[0].next, { branches: [{ when: "{{ params.roof_type == 'metal' }}", to: "sign" }] });
  assert.equal(edit(ruled, [{ op: "route", page: "ask", when: "params.roof_type == 'metal'", to: "next" }]).definition.steps[0].next, undefined);

  const called = edit(before, [{ op: "route", id: type, option: "Metal", outcome: "Not a fit" }], { outcomes: true }).definition;
  assert.equal(called.outcomes[0].label, "Not a fit");
  assert.equal(lines(called, "ask")[0]!.item.options[1].outcome, called.outcomes[0].id);
  assert.match(pageRoutes(called).get("ask")![1]!.to, /ends as "Not a fit"/);
  const renamed = edit(called, [{ op: "outcome", outcome: "not a fit", label: "We do not do that" }], { outcomes: true }).definition;
  assert.equal(renamed.outcomes[0].label, "We do not do that");
  assert.equal(lines(edit(renamed, [{ op: "outcome", outcome: "We do not do that", remove: true }], { outcomes: true }).definition, "ask")[0]!.item.options[1].outcome, undefined);
});

test("a field is as tall as what it holds, and what is under it moves with it", () => {
  const before = edit(start(), [{ op: "add", page: "ask", field: { kind: "text", label: "Last" } }]).definition;
  const section = (definition: Json) => (definition.steps[0].design.root.children as Json[]).find((entry) => entry.children?.some((child: Json) => child.type === "widget"))!;
  const fields = (definition: Json) => (section(definition).children as Json[]).map((child) => child.frame as { y: number; h: number });
  const [type, , last] = lines(before, "ask");
  assert.ok(fields(before)[2]!.h < fields(before)[0]!.h, "a line to type on is shorter than tiles to choose from");
  const more = edit(before, [{ op: "set", id: type!.id, values: { options: Array.from({ length: 14 }, (_, at) => `Kind number ${at + 1}`) } }]).definition;
  const was = fields(before), now = fields(more), grown = now[0]!.h - was[0]!.h;
  assert.ok(grown > 20, `it grows with its answers (${grown})`);
  assert.ok(Math.abs(now[1]!.y - was[1]!.y - grown) < 0.01 && Math.abs(now[2]!.y - was[2]!.y - grown) < 0.01, "and the lines under it move by as much");
  assert.ok(Math.abs(section(more).frame.h - section(before).frame.h - grown) < 0.01, "with their section");
  const back = edit(more, [{ op: "set", id: type!.id, values: { options: ["Shingle", "Metal"] } }]).definition;
  assert.deepEqual(fields(back).map((entry) => entry.h), was.map((entry) => entry.h));
  assert.equal(lines(back, "ask")[2]!.id, last!.id);
});
