import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

// Branches in the one workflow editor (docs/architecture/flows.md, "One editor"): what the Map changes, what the
// stepper then plays, what a call script compiles to, and what a customer is sent.
// node --experimental-sqlite --import tsx --test tests/workflow-branches.test.ts
type Json = Record<string, any>;
await import("../flows/service.js");
const { compileCallScript } = await import("../comms/calls/script-workflows.js");
const { workflowDefinitionSchema } = await import("../documents/workflows/schemas.js");
const { passingStops, workflowRule } = await import("../documents/workflows/routes.js");
const { flowDefinitionSchema } = await import("../flows/contracts.js");
const require = createRequire(import.meta.url);
const Graph = require("../../libraries/doc-workflow/workflow-graph.js"), plan = require("../../libraries/flows/document-plan.js"), model = require("../../libraries/doc-model/firstmate-doc-model.js");
plan.FMDocModel = model.FMDocModel || model;

const page = (id: string, items: Json[] = [], rest: Json = {}): Json => ({ id, title: id.toUpperCase(), audience: ["internal"], items, ...rest });
const pick = (writes: string, options: Json[]): Json => ({ kind: "select", label: "Roof or siding?", writes, options });
const three = (): Json => ({ schema_version: 1, name: "W", steps: [page("a"), page("b"), page("c")] });
const played = (definition: Json, params: Json = {}, audience = "internal") => plan.steps(plan.decode(definition), { audience, scope: { params, outputs: {} } }).map((step: Json) => step.id);
const valid = (definition: Json) => { const result = workflowDefinitionSchema.safeParse(definition); assert.ok(result.success, JSON.stringify(result.error?.issues)); return definition; };

test("a workflow that says nothing plays its pages in order, and the map shows them joined", () => {
  const definition = three(), graph = Graph.of(definition);
  assert.deepEqual(played(definition), ["a", "b", "c"]);
  assert.deepEqual(graph.steps().map((step: Json) => step.exits.map((exit: Json) => [exit.id, exit.target.step || "end"])), [[["next", "b"]], [["next", "c"]], [["next", "end"]]]);
  assert.deepEqual(definition, three(), "reading changes nothing");
});

test("a branch made on the map is a question on the page, and the run goes where its answer says", () => {
  const definition = three(), graph = Graph.of(definition);
  const exit = graph.addBranch("a");
  const made = graph.addStep("a", { exitId: exit, title: "Only siding" });
  const item = definition.steps[0].items[0];
  assert.equal(item.options[0].to, made);
  assert.match(item.writes, /^params\./, "its answer is kept");
  assert.deepEqual(definition.steps.map((step: Json) => step.id), ["a", made, "b", "c"]);
  valid(definition);
  const answer = item.writes.slice(7);
  assert.deepEqual(played(definition), ["a", "b", "c"], "unanswered, it goes on as before");
  assert.deepEqual(played(definition, { [answer]: "option_1" }), ["a", made, "b", "c"], "the new page joins where the page went on to");
  assert.deepEqual(played(definition, { [answer]: "option_2" }), ["a", "b", "c"]);
  graph.connect("a", exit, { step: "c" });
  assert.deepEqual(played(definition, { [answer]: "option_1" }), ["a", "c"]);
  graph.connect("a", exit, { end: true });
  assert.deepEqual(played(definition, { [answer]: "option_1" }), ["a"]);
  graph.connect("a", exit, {});
  assert.equal("to" in definition.steps[0].items[0].options[0], false);
  valid(definition);
});

test("rules, the start and going on elsewhere", () => {
  const definition = three(), graph = Graph.of(definition);
  definition.steps[0].items = [{ kind: "number", label: "Squares", writes: "params.squares" }];
  const rule = graph.addRule("a", { key: "params.squares", op: "greater_than", value: "30" });
  graph.connect("a", rule, { step: "c" });
  assert.equal(definition.steps[0].next.branches[0].when, "{{ params.squares > 30 }}");
  assert.deepEqual(played(definition, { squares: 40 }), ["a", "c"]);
  assert.deepEqual(played(definition, { squares: 20 }), ["a", "b", "c"]);
  valid(definition);
  graph.removeExit("a", rule);
  assert.equal("next" in definition.steps[0], false, "with its last rule gone the page is as it was");
  graph.connect("a", "next", { step: "c" });
  assert.deepEqual(played(definition), ["a", "c"]);
  graph.connect("a", "next", { step: "b" });
  assert.equal("next" in definition.steps[0], false, "the page after it is said by its place");
  graph.setStart("b");
  assert.deepEqual(played(definition), ["b", "c"]);
  graph.connect("c", "next", { step: "b" });
  assert.deepEqual(played(definition), ["b", "c"], "a way back never plays twice");
  assert.equal(graph.loops("c", "b"), true);
  valid(definition);
});

test("taking a page out joins what led to it to where it went", () => {
  const definition = three(), graph = Graph.of(definition);
  definition.steps[0].items = [pick("params.kind", [{ value: "x", label: "X", to: "b" }, { value: "y", label: "Y" }])];
  graph.connect("b", "next", { end: true });
  graph.removeStep("b");
  assert.equal(definition.steps[0].items[0].options[0].to, "$finish");
  assert.equal(definition.steps[0].next, null, "the page before it goes where it went");
  valid(definition);
  const other = three(), again = Graph.of(other);
  again.removeStep("b");
  assert.deepEqual(other.steps.map((step: Json) => [step.id, "next" in step]), [["a", false], ["c", false]]);
});

test("a branch made on a page that was drawn is kept in one place: the page becomes its lines", () => {
  const config: Json = { kind: "select", label: "Kind", writes: "params.kind", options: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] };
  const definition: Json = { schema_version: 1, name: "W", steps: [
    { id: "a", title: "A", sections: [{ id: "s", items: [{ ...pick("params.kind", config.options) }] }], design: { kind: "view", root: { type: "frame", children: [{ type: "frame", children: [{ type: "widget", name: "Kind", props: { widget: "doc.workflow_field@1", config } }] }] } } }, page("b"), page("c")] };
  const graph = Graph.of(definition), exit = graph.addBranch("a", "0");
  assert.equal(exit, "option:0:0", "a question that decided nothing starts with its first answer");
  graph.connect("a", exit, { step: "c" });
  assert.equal("design" in definition.steps[0], false);
  assert.equal(definition.steps[0].sections[0].items[0].options[0].to, "c");
  assert.deepEqual(played(definition, { kind: "x" }), ["a", "c"]);
});

test("the map lists what is on a page: words, notes, pictures, widgets and what a call script does", () => {
  const definition = three();
  definition.steps[0].items = [{ kind: "say", text: "Hi {{contact.first_name}}" }, { kind: "note", text: "Smile" }, { kind: "image", url: "/x.png" }, { kind: "divider" }, { kind: "widget", widget: "project.summary", label: "The job" }, { kind: "block", block: { kind: "action", automation: "work.createTodo.v1", label: "To-do" } }, { kind: "text", label: "Name", writes: "params.name" }];
  assert.deepEqual(Graph.of(definition).steps()[0].lines.map((line: Json) => [line.icon, line.text]), [["fa-comment", "Hi [first name]"], ["fa-note-sticky", "Smile"], ["fa-image", "Picture"], ["fa-puzzle-piece", "The job"], ["fa-circle-question", "To-do"], ["fa-circle-question", "Name"]]);
  valid(definition);
});

test("a staff workflow is changed by the same map", () => {
  const definition: Json = { schema_version: 2, name: "Visit", kind: "workflow", audience: "staff", start: "s1", steps: [{ id: "s1", title: "One", blocks: [{ id: "say", kind: "say", label: "", text: "Hi" }], next: "s2" }, { id: "s2", title: "Two", blocks: [], next: null }], outcomes: [], entry: {}, metadata: {} };
  const graph = Graph.of(definition), check = () => { const result = flowDefinitionSchema.safeParse(definition); assert.ok(result.success, JSON.stringify(result.error?.issues)); };
  const exit = graph.addBranch("s1"), made = graph.addStep("s1", { exitId: exit });
  assert.equal(definition.steps[1].id, made);
  assert.equal(definition.steps[1].next, "s2");
  const outcome = graph.addOutcome("Not home");
  graph.connect("s1", "option:choice_1:1", { outcome });
  assert.deepEqual(definition.steps[0].blocks[1].options.map((option: Json) => option.to || option.outcome), [made, outcome]);
  graph.addRule("s2", { key: "answers.choice_1", op: "equals", value: "option_1" });
  graph.move("s1", { x: 10.4, y: 20 });
  check();
  graph.removeOutcome(outcome); graph.removeStep(made);
  assert.equal(definition.steps[0].blocks[1].options[0].to, "s2");
  check();
});

test("a call script's branches and outcomes are what its call plays", () => {
  const definition: Json = valid({ schema_version: 1, name: "Call", outcomes: [{ id: "booked", label: "Booked", color: "#16a34a" }], steps: [
    page("hello", [pick("params.why", [{ value: "roof leak", label: "Leak", to: "leak" }, { value: "book", label: "Book it", outcome: "booked" }, { value: "stop", label: "Stop", to: "$finish" }, { value: "else", label: "Other" }])]),
    page("other", [{ kind: "number", label: "Age", writes: "params.age" }], { next: { branches: [{ when: "{{ params.age > 20 }}", to: "leak" }, { when: "{{ params.why == 'roof leak' }}", to: "leak" }], otherwise: null } }), page("leak")] });
  const flow = compileCallScript({ id: "scr", name: "Call" }, definition) as Json;
  const parsed = flowDefinitionSchema.safeParse(flow);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  const choice = flow.steps[0].blocks[0];
  assert.equal(choice.kind, "choice");
  assert.deepEqual(choice.options.map((option: Json) => [option.id, option.to, option.outcome]), [["roof_leak", "leak", undefined], ["book", undefined, "booked"], ["stop", undefined, "done"], ["else", undefined, undefined]]);
  assert.deepEqual(flow.steps[1].next, { branches: [{ when: { match: "all", rules: [{ field: "answers.age", operator: "greater_than", value: 20 }] }, to: "leak" }, { when: { match: "all", rules: [{ field: "answers.why", operator: "equals", value: "roof_leak" }] }, to: "leak" }], otherwise: null });
  assert.deepEqual(flow.outcomes.map((outcome: Json) => outcome.id), ["booked", "done"]);
});

test("a customer's path runs through the pages they are not sent", () => {
  const definition: Json = { schema_version: 1, name: "W", steps: [page("a", [], { audience: ["customer"] }), page("rep", [pick("params.kind", [{ value: "x", label: "X", to: "c" }])], { title: "Our margin" }), page("b", [], { audience: ["customer"] }), page("c", [], { audience: ["customer"] })] };
  const sent = { ...definition, steps: passingStops(definition, definition.steps.filter((step: Json) => step.audience.includes("customer"))) };
  assert.equal(JSON.stringify(sent).includes("margin"), false);
  assert.deepEqual(played(sent, { kind: "x" }, "customer"), ["a", "c"]);
  assert.deepEqual(played(sent, {}, "customer"), ["a", "b", "c"]);
  const plain = three();
  assert.equal(passingStops(plain, [plain.steps[0]]).length, 1, "nothing is added where nothing branches");
});

test("a target that is not there is refused, and both sides read a rule the same way", () => {
  for (const change of [{ next: "gone" }, { next: { branches: [{ when: "", to: "gone" }] } }, { items: [pick("params.k", [{ value: "x", label: "X", to: "gone" }])] }, { items: [pick("params.k", [{ value: "x", label: "X", outcome: "gone" }])] }]) {
    const definition = three();
    Object.assign(definition.steps[0], change);
    assert.equal(workflowDefinitionSchema.safeParse(definition).success, false);
  }
  for (const rule of [{ key: "params.a", op: "equals", value: "it's" }, { key: "params.a.b", op: "not_equals", value: "5" }, { key: "params.a", op: "is_missing", value: "" }, { key: "params.a", op: "is_present", value: "" }, { key: "params.a", op: "less_than", value: "3.5" }, { key: "params.a", op: "equals", value: "true" }]) {
    const expression = Graph.expressionOf(rule), server = workflowRule(expression)!;
    assert.deepEqual(Graph.ruleOfExpression(expression), rule);
    assert.deepEqual([server.path, server.operator, String(server.value ?? "")], [rule.key, rule.op, rule.value]);
    assert.deepEqual(Graph.ruleOfConditions(Graph.conditionsOf(rule)), rule);
  }
  assert.equal(workflowRule("{{ params.a == 1 and params.b }}"), null);
});
