import assert from "node:assert/strict";
import test from "node:test";
import { adoptPages, applyPageEdits, pageRoutes, readPages, workflowLine } from "../documents/workflows/page-edits.js";
import { workflowDefinitionSchema } from "../documents/workflows/schemas.js";
import { workflowLines } from "../documents/workflows/lines.js";

// The assistant's changes to a workflow's pages (GP-758): only what is named changes, and pages branch through the same
// graph the editor's map draws (libraries/doc-workflow/workflow-graph.js). A page is its lines (workflow-lines.js).
type Json = Record<string, any>;
const start = (): Json => ({
  schema_version: 1, name: "Intake", contract: { params: {}, outputs: {} },
  steps: [
    { id: "ask", title: "The roof", audience: ["internal"], sections: [{ id: "s1", items: [{ kind: "select", label: "Roof type", writes: "params.roof_type", required: true, options: [{ value: "shingle", label: "Shingle" }, { value: "metal", label: "Metal" }] }, { kind: "text", label: "Notes", writes: "params.notes" }] }] },
    { id: "sign", title: "Sign", audience: ["customer"], sections: [{ id: "s2", items: [{ kind: "signature", label: "Sign here", writes: "outputs.signature", required: true }] }] }
  ]
});
const edit = (definition: Json, changes: Json[], options = {}) => { const result = applyPageEdits(definition, changes, workflowLine(definition), options) as Json; assert.equal(workflowDefinitionSchema.safeParse(result.definition).success, true, JSON.stringify((workflowDefinitionSchema.safeParse(result.definition) as Json).error?.issues)); return result; };
const lines = (definition: Json, page: string) => readPages(definition).find((entry) => entry.id === page)!.sections.flatMap((section) => section.items) as Json[];
const labels = (definition: Json, page: string) => lines(definition, page).map((line) => workflowLines().words(line));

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
  const kept = lines(definition, "ask")[0]!;
  assert.equal(kept.writes, "params.roof_type"); assert.equal(kept.required, true); assert.equal(kept.options.length, 2);
  assert.equal(lines(definition, "ask")[2]!.writes, "params.notes", "a new label keeps the answer it writes");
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
  const options = lines(definition, "ask")[0]!.options;
  assert.deepEqual(options.map((option: Json) => option.to), ["shingle", "metal", "tile", "flat"]);
  assert.equal(options[1].value, "metal", "an answer that stays keeps its value");
  assert.deepEqual(definition.steps.map((step: Json) => [step.id, step.next]), [["ask", undefined], ["shingle", "sign"], ["metal", "sign"], ["tile", "sign"], ["flat", undefined], ["sign", undefined]], "the last branch is before the signature anyway");
  assert.deepEqual(pageRoutes(definition).get("ask")![1], { from: "Roof type", answer: "Metal", to: "page metal" });

  // Another word for an answer keeps where the others go; a page that goes takes its branch to what followed it.
  const again = edit(definition, [{ op: "set", id: type, values: { options: ["Shingle", "Metal", "Tile", "Flat", "Not sure"] } }, { op: "remove_page", page: "tile" }]).definition;
  assert.deepEqual(lines(again, "ask")[0]!.options.map((option: Json) => option.to), ["shingle", "metal", "sign", "flat", undefined]);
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
  assert.equal(lines(called, "ask")[0]!.options[1].outcome, called.outcomes[0].id);
  assert.match(pageRoutes(called).get("ask")![1]!.to, /ends as "Not a fit"/);
  const renamed = edit(called, [{ op: "outcome", outcome: "not a fit", label: "We do not do that" }], { outcomes: true }).definition;
  assert.equal(renamed.outcomes[0].label, "We do not do that");
  assert.equal(lines(edit(renamed, [{ op: "outcome", outcome: "We do not do that", remove: true }], { outcomes: true }).definition, "ask")[0]!.options[1].outcome, undefined);
});

test("one answer of a question is added, changed or removed by itself, as in the form editor, and may lead somewhere at once", () => {
  const before = start(), type = lines(before, "ask")[0]!.id;
  // As the assistant writes it: the new page first, its question named by its page, then the answer that leads there.
  const { definition } = edit(before, [
    { op: "add_page", page: "slate_page", title: "Slate", before: "sign", lines: [{ kind: "select", label: "Slate or synthetic?", options: ["Slate", "Synthetic"] }] },
    { op: "add_choice", id: type, label: "Slate", icon: "fa-house", choice: "Shingle", to: "slate_page" },
    { op: "route", id: "slate_page", option: "Synthetic", outcome: "Not a fit" },
    { op: "set_choice", id: type, choice: "Metal", label: "Standing seam" }
  ], { outcomes: true });
  assert.deepEqual(lines(definition, "ask")[0]!.options, [{ value: "shingle", label: "Shingle" }, { value: "slate", label: "Slate", icon: "fa-house", to: "slate_page" }, { value: "metal", label: "Standing seam" }]);
  assert.equal(lines(definition, "slate_page")[0]!.options[1].outcome, definition.outcomes[0].id);
  assert.deepEqual(lines(edit(definition, [{ op: "remove_choice", id: type, choice: "Slate" }]).definition, "ask")[0]!.options.map((option: Json) => option.label), ["Shingle", "Standing seam"]);
  assert.throws(() => edit(before, [{ op: "add_choice", id: type, label: "metal" }]), /already one of its answers/);
  assert.throws(() => edit(before, [{ op: "add_choice", id: "sign", label: "Later" }]), /asks none with answers/);
  assert.throws(() => edit(before, [{ op: "remove_choice", id: type, choice: "Tile" }]), /name one of its answers: Shingle, Metal/);
});

test("what is only shown is written, changed and moved like any line, side by side when asked", () => {
  const before = start(), [type] = lines(before, "ask");
  const { definition, created } = edit(before, [
    { op: "add", before: type!.id, lines: [{ say: "Tell us about the roof.", heading: "Your roof" }, { note: "Look for old layers." }, { picture: "https://example.com/roof.jpg", alt: "A roof", width: "half" }, { widget: "project.summary", config: { compact: true }, width: "half" }] },
    { op: "add", page: "ask", divider: true },
    { op: "set", id: type!.id, values: { width: "half", when: "params.notes" } }
  ]);
  const made = lines(definition, "ask");
  assert.deepEqual(made.map((line) => [line.kind, line.width]), [["say", undefined], ["note", undefined], ["image", "half"], ["widget", "half"], ["select", "half"], ["text", undefined], ["divider", undefined]]);
  assert.deepEqual([made[0]!.heading, made[2]!.url, made[3]!.widget, made[4]!.when, made[4]!.writes], ["Your roof", "https://example.com/roof.jpg", "project.summary", "params.notes", "params.roof_type"]);
  assert.equal(created.length, 5);
  const [say, note, image, widget] = made.map((line) => line.id);
  const next = edit(definition, [
    { op: "set", id: say, find: "the roof", replace: "your house" }, { op: "set", id: note, say: "Check the attic." }, { op: "set", id: image, values: { alt: "The house", width: "full" } },
    { op: "set", id: widget, values: { config: { compact: false } } }, { op: "set", id: made[4]!.id, values: { when: null } }, { op: "move", id: note, before: say }, { op: "remove", id: made[6]!.id }
  ]).definition;
  assert.deepEqual(labels(next, "ask").slice(0, 3), ["Check the attic.", "Your roof\nTell us about your house.", "The house"]);
  const after = lines(next, "ask");
  assert.deepEqual([after[2]!.width, after[2]!.url, after[3]!.config, "when" in after[4]!, after.length], [undefined, "https://example.com/roof.jpg", { compact: false }, false, 6]);
  assert.equal(edit(next, [{ op: "set_layout", layout: "long" }]).definition.layout, "long");
  assert.throws(() => edit(next, [{ op: "set_layout", layout: "sideways" }]), /cards, pages, long, focus/);
  assert.throws(() => edit(next, [{ op: "add", page: "ask", widget: "no.such" }]), /Change 1: There is no widget "no.such".*Nothing was saved/);
  assert.throws(() => edit(next, [{ op: "add", page: "ask", do: "work.createTodo.v1", input: { title: "Call" } }]), /Only a call script/);
  assert.throws(() => edit(next, [{ op: "add", page: "ask", picture: "roof.jpg" }]), /web address/);
  // The whole page goes to the customer: what is the team's own cannot be on it.
  const refused = workflowDefinitionSchema.safeParse(applyPageEdits(next, [{ op: "add", page: "sign", note: "Our margin is 40%." }], workflowLine(next)).definition);
  assert.match(JSON.stringify(refused.error?.issues), /for your team only/);
});

test("a page that was drawn is changed as its lines, and the pages nothing names stay as they are stored", () => {
  const field = (id: string, y: number, config: Json) => ({ id, type: "widget", name: config.label, frame: { x: 28, y, w: 300, h: 60 }, props: { widget: "doc.workflow_field@1", config } });
  const drawnPage = (id: string, nodes: Json[]) => ({ id, title: id, audience: ["internal"], design: { kind: "view", root: { type: "frame", children: [{ id: `sec_${id}`, type: "frame", frame: { y: 0, w: 450 }, children: nodes }] } } });
  const words = (id: string, y: number, said: string) => ({ id, type: "text", frame: { x: 28, y, w: 300, h: 20 }, props: { blocks: [{ type: "paragraph", runs: [{ text: said }] }] } });
  const kind = { kind: "select", label: "Kind", writes: "params.kind", options: [{ value: "a", label: "A", to: "third" }, { value: "b", label: "B" }] };
  const before = { schema_version: 1, name: "Drawn", steps: [drawnPage("first", [field("f1", 60, kind), words("t1", 10, "Hello")]), drawnPage("second", [words("t2", 10, "Second")]), { id: "third", title: "third", sections: [{ id: "s", items: [{ kind: "text", label: "Last", writes: "params.last" }] }] }] };
  assert.deepEqual(labels(before, "first"), ["Hello", "Kind"]);
  const { definition } = edit(before, [{ op: "set", id: "t1", say: "Hi there" }]);
  assert.equal("design" in definition.steps[0], false);
  assert.deepEqual(labels(definition, "first"), ["Hi there", "Kind"]);
  assert.deepEqual(definition.steps.slice(1), before.steps.slice(1));
  // Taking a page out reaches an answer on a page that is still drawn.
  const gone = edit(before, [{ op: "remove_page", page: "third" }]).definition;
  assert.equal(lines(gone, "first")[1]!.options[0].to, "$finish");
  assert.equal("design" in gone.steps[1], true);
});

test("a whole definition written over another keeps a line's id and look", () => {
  const before = edit(start(), [{ op: "add", page: "ask", say: "Words" }]).definition, old = lines(before, "ask");
  before.steps[0].sections[0].items[1].presentation = { multiline: true };
  const next = adoptPages({ ...before, steps: [{ id: "ask", title: "The roof", sections: [{ id: "s1", items: [{ kind: "say", text: "Words" }, { kind: "text", label: "Anything else?", writes: "params.notes" }, { kind: "number", label: "Layers", writes: "params.layers" }] }] }] }, before) as Json;
  const [say, notes, layers] = next.steps[0].sections[0].items;
  assert.deepEqual([say.id, notes.id, notes.presentation, notes.label, "id" in layers], [old[2]!.id, old[1]!.id, { multiline: true }, "Anything else?", false]);
  assert.equal(workflowDefinitionSchema.safeParse(next).success, true);
});
