import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// A workflow's pages as lines (libraries/doc-workflow/workflow-lines.js, GP-746): one reading for the editor, the players
// and the server. A drawn page is read into lines, a call script goes to the flow it plays and back with nothing lost,
// and a stored definition with none of this decodes as it always has.
// node --experimental-sqlite --import tsx --test tests/workflow-lines.test.ts
type Json = Record<string, any>;
await import("../flows/service.js");
const { workflowLines, callOnlyProblem } = await import("../documents/workflows/lines.js");
const { workflowDefinitionSchema } = await import("../documents/workflows/schemas.js");
const { decodeDocumentWorkflow } = await import("../flows/decode/document-workflow-v1.js");
const { flowDefinitionSchema } = await import("../flows/contracts.js");
const { compileCallScript, assertCallScriptPlays } = await import("../comms/calls/script-workflows.js");
const require = createRequire(import.meta.url);
const Lines = require("../../libraries/doc-workflow/workflow-lines.js"), plan = require("../../libraries/flows/document-plan.js"), model = require("../../libraries/doc-model/firstmate-doc-model.js");
plan.FMDocModel = model.FMDocModel || model;
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const valid = (definition: Json) => { const result = workflowDefinitionSchema.safeParse(definition); assert.ok(result.success, JSON.stringify(result.error?.issues)); return definition; };
const plays = (flow: unknown) => { const result = flowDefinitionSchema.safeParse(flow); assert.ok(result.success, JSON.stringify(result.error?.issues)); return result.data as Json; };

const words = (id: string, frame: Json, said: string, size = 0): Json => ({ id, type: "text", frame, props: { blocks: [{ type: "paragraph", runs: [{ text: said, ...(size ? { marks: { size } } : {}) }] }] } });
const field = (id: string, frame: Json, config: Json): Json => ({ id, type: "widget", name: config.label, frame, props: { widget: "doc.workflow_field@1", config } });
const drawn = (id: string, sections: Json[], rest: Json = {}): Json => ({ id, title: id, audience: ["internal"], ...rest, design: { kind: "view", root: { type: "frame", children: sections.map((children, at) => ({ id: `sec_${at + 1}`, type: "frame", name: "Section", frame: { x: 0, y: at * 400, w: 600, h: 400 }, children })) } } });

const DRAWN = drawn("p", [[
  field("f_b", { x: 310, y: 100, w: 270, h: 60 }, { kind: "currency", label: "Budget", writes: "params.budget", required: true }),
  field("f_a", { x: 20, y: 100, w: 270, h: 60 }, { kind: "select", label: "When?", writes: "params.when", options: [{ value: "soon", label: "Soon" }, { value: "later", label: "Later" }] }),
  words("t_head", { x: 20, y: 10, w: 560, h: 30 }, "The job", 24), words("t_say", { x: 20, y: 50, w: 560, h: 30 }, "Hi {{contact.first_name}}."),
  { id: "img", type: "image", frame: { x: 20, y: 200, w: 560, h: 100 }, props: { src: "https://example.com/a.png", alt: "A roof" } }
], [words("t_last", { x: 20, y: 10, w: 560, h: 30 }, "Thank you.")]]);

test("a drawn page is read top to bottom, and what stood side by side shares a row", () => {
  const before = plain(DRAWN), lines = Lines.lines(DRAWN);
  assert.deepEqual(DRAWN, before, "reading changes nothing");
  assert.deepEqual(lines.map((line: Json) => [line.id, line.kind, line.width]), [["t_head", "heading", undefined], ["t_say", "say", undefined], ["f_a", "select", "half"], ["f_b", "currency", "half"], ["img", "image", undefined], ["t_last", "say", undefined]]);
  assert.deepEqual([lines[2].options.length, lines[3].required, lines[4].url], [2, true, "https://example.com/a.png"]);
  assert.deepEqual(Lines.sections(DRAWN).map((section: Json) => section.title), ["", ""], "the names the old editor gave say nothing");
  const page = Lines.page(DRAWN);
  assert.equal("design" in page, false);
  assert.deepEqual(Lines.lines(page), lines, "the page as lines reads the same");
  valid({ schema_version: 1, name: "W", steps: [page] });
  assert.deepEqual(plain(workflowLines().sections(DRAWN)), plain(Lines.sections(DRAWN)), "the server reads as the page does");
});

test("every form a page is stored in gives lines with the same ids each time", () => {
  for (const step of [{ id: "a", items: [{ kind: "text", writes: "params.x" }, { id: "own", kind: "text", writes: "params.y" }] }, { id: "a", kind: "review" }, { id: "a", sections: [{ id: "s", items: [{ kind: "text", writes: "params.x" }] }, { id: "s", items: [{ kind: "text", writes: "params.z" }] }] }]) {
    const ids = Lines.lines(step).map((line: Json) => line.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(Lines.lines(step).map((line: Json) => line.id), ids);
    assert.deepEqual(Lines.lines(Lines.page(step)).map((line: Json) => line.id), ids);
  }
  const kept = { schema_version: 1, name: "W", steps: [{ id: "a", items: [] }] };
  assert.equal(Lines.playable(kept), kept, "a definition nobody drew is played as it is");
});

const SCRIPT = (): Json => ({ schema_version: 1, name: "Call", layout: "long", contract: { params: { need: { type: "string" } }, outputs: {} }, outcomes: [{ id: "booked", label: "Booked", color: "#16a34a", effects: [{ automation: "scopes.activateTemplate.v1", input: { template_id: "t" } }] }], steps: [
  { id: "hello", title: "Hello", audience: ["internal"], sections: [{ id: "s1", title: "", items: [
    { id: "l_say", kind: "say", text: "Hi {{contact.first_name}}.", heading: "Greeting", width: "half" }, { id: "l_note", kind: "note", text: "Smile", width: "half" }, { id: "l_head", kind: "heading", text: "The job" }, { id: "l_pic", kind: "image", url: "/roof.png", alt: "A roof" },
    { id: "l_need", kind: "select", label: "What do you need?", writes: "params.need", required: true, presentation: { style: "tiles" }, options: [{ value: "repair", label: "Repair", icon: "fa-hammer", to: "details" }, { value: "book", label: "Book", outcome: "booked" }, { value: "other", label: "Other" }] },
    { id: "l_mail", kind: "text", label: "Email", writes: "params.email", input: "email", saves_to: "contact.email" }, { id: "l_long", kind: "text", label: "Tell me more", writes: "params.more", presentation: { multiline: true }, when: "{{ params.need == 'other' }}" }
  ] }] },
  { id: "details", title: "Details", audience: ["internal"], conditions: { match: "any", rules: [{ field: "answers.need", operator: "equals", value: "repair" }, { field: "contact.phone", operator: "is_present" }] }, sections: [{ id: "s2", title: "", items: [
    { id: "l_todo", kind: "block", block: { kind: "action", via: "automation", label: "Make a to-do", automation: "work.createTodo.v1", input: { title: "Call {{contact.first_name}}" } }, conditions: { match: "all", rules: [{ field: "answers.need", operator: "equals", value: "repair" }] } },
    { id: "l_widget", kind: "widget", widget: "project.photos.review", version: "1", config: {}, writes: "params.photos", label: "Photos" }
  ] }], next: { branches: [{ when: "{{ params.need == 'other' }}", to: "hello" }], otherwise: null } }
] });

test("a call script goes to the flow it plays and back with nothing lost", () => {
  const script = SCRIPT(), before = plain(script);
  const flow = Lines.toFlow({ id: "s", name: "Call" }, script);
  assert.deepEqual(script, before);
  const played = plays(flow);
  assert.deepEqual(played.steps[0].blocks.map((block: Json) => block.kind), ["say", "note", "say", "say", "choice", "ask", "ask"]);
  assert.deepEqual([played.steps[0].blocks[5].input, played.steps[0].blocks[5].saves_to, played.steps[1].blocks[0].automation, played.style.params.layout], ["email", "contact.email", "work.createTodo.v1", "long"]);
  assert.deepEqual(played.steps[0].blocks[6].when, { match: "all", rules: [{ field: "answers.need", operator: "equals", value: "other" }] });
  const back = valid(Lines.fromFlow(plain(flow), script));
  assert.deepEqual(plain(Lines.toFlow({ id: "s", name: "Call" }, back)), plain(flow), "it plays the same");
  const was = Object.fromEntries(script.steps.flatMap((step: Json) => Lines.lines(step)).map((line: Json) => [line.id, line]));
  const now = Object.fromEntries(back.steps.flatMap((step: Json) => Lines.lines(step)).map((line: Json) => [line.id, line]));
  assert.deepEqual(Object.keys(now), Object.keys(was));
  // A rule comes back as the conditions it is; everything else as it was written.
  const { conditions, ...long } = now.l_long, { when: _when, ...longWas } = was.l_long;
  assert.ok(conditions); assert.deepEqual(long, longWas);
  for (const id of Object.keys(was)) if (id !== "l_long") assert.deepEqual(now[id], was[id], id);
  assert.deepEqual([back.layout, back.outcomes, back.steps[1].conditions, back.steps[1].next], [script.layout, script.outcomes, script.steps[1].conditions, script.steps[1].next]);
  assert.deepEqual(Object.keys(back.contract.params), ["need", "email", "more", "photos"], "a script that lists its answers lists them all");
  // Saving again changes nothing more.
  assert.deepEqual(plain(Lines.fromFlow(plain(Lines.toFlow({ id: "s", name: "Call" }, back)), back)), plain(back));
});

test("a section's name and its rule are played with its lines", () => {
  const flow = plays(compileCallScript({ id: "s", name: "Call" }, { schema_version: 1, name: "Call", steps: [{ id: "a", title: "A", sections: [{ id: "s1", items: [{ kind: "text", label: "Need", writes: "params.need" }] }, { id: "s2", title: "Repairs", when: "{{ params.need == 'repair' }}", items: [{ kind: "say", text: "Where is it?" }, { kind: "say", text: "Is it old?", when: "{{ params.need }}" }] }] }] }));
  assert.deepEqual(flow.steps[0].blocks.map((block: Json) => block.heading || block.text || block.label), ["Need", "Repairs", "Where is it?", "Is it old?"]);
  const rule = { match: "all", rules: [{ field: "answers.need", operator: "equals", value: "repair" }] };
  assert.deepEqual(flow.steps[0].blocks.slice(1, 3).map((block: Json) => block.when), [rule, rule]);
  assert.equal(flow.steps[0].blocks[3].when.rules.length, 2, "its own rule and its section's");
});

test("a script no call could play is refused before it is published, naming the page and the line", async () => {
  await assertCallScriptPlays({ id: "s", name: "Call" }, SCRIPT());
  const broken = SCRIPT();
  broken.steps[1].sections[0].items[0].block.automation = "";
  await assert.rejects(assertCallScriptPlays({ id: "s", name: "Call" }, broken), /not ready to publish.*Page 2 "Details", "Make a to-do"/);
  const missing = SCRIPT();
  missing.steps[1].sections[0].items[1].widget = "no.such";
  await assert.rejects(assertCallScriptPlays({ id: "s", name: "Call" }, missing), /Page 2 "Details", "Photos": There is no widget "no\.such"/);
  const long = SCRIPT();
  long.steps[1].sections[0].items = Array.from({ length: 41 }, (_, at) => ({ kind: "say", text: `Line ${at}` }));
  await assert.rejects(assertCallScriptPlays({ id: "s", name: "Call" }, long), /Page 2 "Details" has 41 lines/);
  assert.match(callOnlyProblem(SCRIPT()), /"Details" does something only a call script can/);
  assert.equal(callOnlyProblem({ steps: [DRAWN] }), "");
});

test("a document plays what is only shown, the same in the page and on the server", () => {
  const definition = valid({ schema_version: 1, name: "W", layout: "pages", steps: [{ id: "a", title: "A", audience: ["internal"], sections: [{ id: "s", items: [{ id: "one", kind: "say", text: "Hi", heading: "Hello", image: "/a.png" }, { id: "two", kind: "heading", text: "Big" }, { id: "three", kind: "image", url: "/b.png", alt: "B" }, { id: "four", kind: "note", text: "Ours" }, { id: "five", kind: "divider" }, { id: "six", kind: "widget", widget: "project.summary", config: {} }, { id: "seven", kind: "text", label: "Q", writes: "params.q", width: "half" }] }] }] });
  const flow = decodeDocumentWorkflow(definition) as Json;
  assert.deepEqual(plain(plan.decode(definition)), plain(flow));
  plays(flow);
  assert.deepEqual(flow.steps[0].blocks[0].blocks.map((block: Json) => [block.id, block.kind, block.heading, block.image, block.text]), [["one", "say", "Hello", "/a.png", "Hi"], ["two", "say", "Big", undefined, ""], ["three", "say", undefined, "/b.png", ""], ["four", "note", undefined, undefined, "Ours"], ["five", "say", undefined, undefined, ""], ["six", "widget", undefined, undefined, undefined], ["seven", "ask", undefined, undefined, undefined]]);
  assert.deepEqual(plan.stored(flow), definition, "the stored definition is still rebuilt from it exactly");
  // The team's own lines are never on a page the customer is sent.
  for (const item of [{ kind: "note", text: "Margin" }, { kind: "widget", widget: "project.summary" }]) assert.match(JSON.stringify(workflowDefinitionSchema.safeParse({ ...definition, steps: [{ id: "a", audience: ["internal", "customer"], items: [item] }] }).error?.issues), /for your team only/);
});

test("words that were only drawn are played; a drawn page with fields decodes as it always has", () => {
  const only = { schema_version: 1, name: "W", steps: [{ ...DRAWN, design: { kind: "view", root: { children: [{ id: "sec", type: "frame", children: [words("t", { y: 0 }, "Read this.")] }] } }, sections: [{ id: "sec", items: [] }] }] };
  const flow = decodeDocumentWorkflow(only) as Json;
  assert.deepEqual(flow.steps[0].blocks[0].blocks.map((block: Json) => block.text), ["Read this."]);
  assert.deepEqual(plain(plan.decode(only)), plain(flow));
  const both = { schema_version: 1, name: "W", steps: [{ ...DRAWN, sections: [{ id: "sec", items: [{ kind: "text", label: "Q", writes: "params.q" }] }] }] };
  assert.equal((decodeDocumentWorkflow(both) as Json).steps[0].blocks[0].blocks.length, 1);
  assert.equal(Lines.lines(Lines.playable(both).steps[0]).length, 6, "a player reads it through playable()");
});

test("the library's own workflows are untouched: nothing in them is drawn or read another way", () => {
  const folder = new URL("../config-library/snapshot/document_workflow/", import.meta.url);
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".json"))) {
    const { definition } = JSON.parse(readFileSync(new URL(file, folder), "utf8")).data;
    assert.equal(Lines.playable(definition), definition, file);
    valid(definition);
    valid(Lines.pages(definition));
  }
});
