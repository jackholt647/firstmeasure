import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Document workflows are flows (docs/architecture/flows.md, "The old-definition decoder"; build plan phase 4): every
// stored document workflow decodes with `document_workflow@1` into a valid schema-2 flow, purely (same bytes, same
// flow, same hash; nothing written back), and what the decoded flow shows (FirstMateDocumentPlan, the document
// stepper's choice of steps, sections and items) is exactly what the stepper shows today for the stored definition,
// for every audience and data state. "Today" is the stepper's own code, read from firstmate-doc-workflow.js at test
// time, so the comparison can never go stale.
//
// The corpus: every config-library snapshot entry, and every revision of every document_workflow library entry on dev
// (tests/fixtures/document-workflows/, exported read-only: definitions only, no customer values).
await import("../flows/service.js");
const decoder = await import("../flows/decode/document-workflow-v1.js");
const { DOCUMENT_WORKFLOW_V1_DECODER } = decoder;
// The decoded flow as plain JSON, for reading in the assertions.
const decodeDocumentWorkflow = (stored: unknown, options?: Parameters<typeof decoder.decodeDocumentWorkflow>[1]): any => decoder.decodeDocumentWorkflow(stored, options);
const { flowHash } = await import("../flows/decode/guided-steps-v1.js");
const { flowSchemaV2 } = await import("../flows/contracts.js");
const { DECODERS } = await import("../flows/decode/index.js");
const { validateDocumentWrite, DOCUMENT_ITEM_WRITES } = await import("../flows/blocks/documents.js");
const { workflowItemKind, listWorkflowItemKinds } = await import("../documents/workflows/kinds.js");
const { workflowDefinitionSchema } = await import("../documents/workflows/schemas.js");

const require = createRequire(import.meta.url);
const FMDocModel = require("../../libraries/doc-model/firstmate-doc-model.js");
const plan = require("../../libraries/flows/document-plan.js");
plan.FMDocModel = FMDocModel;

type Json = any;
const fixtures = new URL("./fixtures/document-workflows/", import.meta.url);
const snapshot = new URL("../config-library/snapshot/document_workflow/", import.meta.url);
const corpus: Array<{ name: string; definition: Json }> = [
  ...readdirSync(fixtures).filter((file) => file.endsWith(".json")).sort().map((file) => ({ name: `dev:${file}`, definition: JSON.parse(readFileSync(new URL(file, fixtures), "utf8")).definition })),
  ...readdirSync(snapshot).filter((file) => file.endsWith(".json")).sort().map((file) => ({ name: `snapshot:${file}`, definition: JSON.parse(readFileSync(new URL(file, snapshot), "utf8")).data.definition }))
];

// The stepper's own selection code, verbatim from the library: its expression rules and audiences, and the
// visibleSteps / stepItems / stepSections closures of its mount, given the workflow, audience and scope they close over.
const source = readFileSync(new URL("../../libraries/doc-workflow/firstmate-doc-workflow.js", import.meta.url), "utf8");
const slice = (from: string, to: string) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start > 0 && end > start, `stepper source moved: ${from}`); return source.slice(start, end); };
const helpers = ["  function cleanText(", "  function obj(", "  function arr("].map((head) => source.slice(source.indexOf(head), source.indexOf("\n", source.indexOf(head)))).join("\n");
const rules = slice("  function evalExpr(raw, scope){", "  // ------------------------------------------------------- options helpers");
// From the decoded-flow hook (which, with the switch off, plays nothing) to the end of stepSections.
const selection = slice("    // The decoded flow this stepper plays", "    // Step-level ");
const switchOff = "function flowsDocumentsOn(){ return false; } function documentPlan(){ return null; } const opts = { flows: false };";
const stepper = vm.runInNewContext(`(function(root){ ${helpers}\n${rules}\n${switchOff}\n return function(workflow, audience, scope){ ${selection}\n return { visibleSteps, stepItems, stepSections }; }; })`)({ FMDocModel });
// The same mount code with the switch on: it plays the decoded flow (the shim's own path).
const switchOn = "function flowsDocumentsOn(){ return true; } function documentPlan(){ return root.FirstMateDocumentPlan; } const opts = {};";
const stepperOn = vm.runInNewContext(`(function(root){ ${helpers}\n${rules}\n${switchOn}\n return function(workflow, audience, scope){ ${selection}\n return { visibleSteps, stepItems, stepSections }; }; })`)({ FMDocModel, FirstMateDocumentPlan: plan });

test("with the switch on, the stepper's own code plays the decoded flow and shows the same", () => {
  let compared = 0;
  for (const { name, definition } of corpus) for (const audience of AUDIENCES) for (const state of STATES) {
    const scope = { params: state.params, outputs: state.outputs, contract: definition.contract || {} };
    const off = stepper(definition, audience, () => scope), on = stepperOn(definition, audience, () => scope);
    const was = off.visibleSteps(), now = on.visibleSteps();
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
    assert.deepEqual(plain(now), plain(was.map((step: Json) => Array.isArray(step.sections) ? { ...step, sections: step.sections.map((section: Json) => ({ ...section, items: section.items || [] })) } : step)), `${name} ${audience}: steps`);
    now.forEach((step: Json, s: number) => {
      assert.deepEqual(plain(on.stepSections(step)), plain(off.stepSections(was[s])), `${name} ${audience} ${step.id}: sections`);
      assert.deepEqual(plain(on.stepItems(step)), plain(off.stepItems(was[s])), `${name} ${audience} ${step.id}: items`);
      assert.equal(on.visibleSteps()[s], step, "the same step object each time (the stepper compares steps by identity)");
      compared += 1;
    });
  }
  assert.ok(compared > 200, `compared ${compared}`);
});

const AUDIENCES = ["internal", "field", "customer"];
// Empty, and a state that turns every condition in the corpus the other way.
const STATES: Json[] = [
  { params: {}, outputs: {} },
  { params: { customer_choice_count: 2, account: { bill_options: [{ id: "deposit" }] }, sales_tax_available: true, tax_enabled: false, list_ids: ["l1"] }, outputs: {} }
];

test("the corpus is the library: every snapshot entry and every dev revision", () => {
  assert.ok(corpus.length >= 30, `corpus has ${corpus.length}`);
  assert.ok(corpus.some((entry) => entry.definition.steps.some((step: Json) => Array.isArray(step.sections))), "sections are covered");
  assert.ok(corpus.some((entry) => entry.definition.steps.some((step: Json) => step.when)), "step conditions are covered");
  assert.ok(corpus.some((entry) => entry.definition.audiences?.customer?.hide_steps?.length), "hidden customer steps are covered");
});

test("every stored workflow decodes into a valid flow, purely", () => {
  assert.equal(DECODERS["document_workflow@1"]!.decoder, DOCUMENT_WORKFLOW_V1_DECODER);
  for (const { name, definition } of corpus) {
    const before = JSON.stringify(definition);
    const flow = decodeDocumentWorkflow(definition);
    const parsed = flowSchemaV2.safeParse(flow);
    assert.ok(parsed.success, `${name}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3))}`);
    assert.equal(JSON.stringify(definition), before, `${name}: the stored definition is not modified`);
    assert.equal(flowHash(decodeDocumentWorkflow(JSON.parse(before))), flowHash(flow), `${name}: same bytes, same flow`);
    assert.equal(flow.style.id, "document_stepper");
    assert.deepEqual(flow.metadata.decoded_from, { key: "document_workflow", version: 1, decoder: DOCUMENT_WORKFLOW_V1_DECODER });
    // The decoded flow holds every stored item verbatim, once.
    const stored = definition.steps.flatMap((step: Json) => [...(step.sections || []).flatMap((section: Json) => section.items || []), ...(step.items || [])]);
    const decoded = flow.steps.flatMap((step: Json) => step.blocks.flatMap((block: Json) => block.kind === "group" ? block.blocks : [block])).map((block: Json) => block.doc);
    assert.deepEqual(decoded.filter((item: Json) => !definition.steps.some((step: Json) => step.kind && !step.items?.length && item.kind === step.kind && !stored.includes(item))), stored, `${name}: items verbatim`);
  }
});

test("what the decoded flow shows is what the stepper shows: steps, sections and items, per audience and state", () => {
  let compared = 0;
  for (const { name, definition } of corpus) {
    const flow = decodeDocumentWorkflow(definition);
    for (const audience of AUDIENCES) for (const state of STATES) {
      const scope = { params: state.params, outputs: state.outputs, contract: definition.contract || {} };
      const old = stepper(definition, audience, () => scope);
      const was = old.visibleSteps(), now = plan.steps(flow, { audience, scope });
      const where = `${name} ${audience} ${STATES.indexOf(state) ? "filled" : "empty"}`;
      assert.deepEqual(now.map((step: Json) => [step.id, step.title]), was.map((step: Json) => [step.id, step.title || step.id]), `${where}: steps`);
      was.forEach((step: Json, s: number) => {
        assert.deepEqual(JSON.parse(JSON.stringify(plan.sections(flow, now[s], { audience, scope }))), JSON.parse(JSON.stringify(old.stepSections(step))), `${where} ${step.id}: sections`);
        assert.deepEqual(JSON.parse(JSON.stringify(plan.items(flow, now[s], { audience, scope }))), JSON.parse(JSON.stringify(old.stepItems(step))), `${where} ${step.id}: items`);
        compared += 1;
      });
    }
  }
  assert.ok(compared > 200, `compared ${compared} steps`);
  // The conditions are really evaluated: the invoice's items and the instant roofing's customer step change with the data.
  const shown = (name: string, audience: string, state: Json) => {
    const entry = corpus.find((candidate) => candidate.name === name)!, flow = decodeDocumentWorkflow(entry.definition);
    const scope = { params: state.params, outputs: state.outputs, contract: entry.definition.contract || {} };
    return plan.steps(flow, { audience, scope }).map((step: Json) => [step.id, plan.items(flow, step, { audience, scope }).map((item: Json) => item.writes || item.kind)]);
  };
  assert.notDeepEqual(shown("dev:wfl_invoice@r4.json", "internal", STATES[0]), shown("dev:wfl_invoice@r4.json", "internal", STATES[1]));
  assert.notDeepEqual(shown("dev:wfl_instant_roofing_options@r1.json", "customer", STATES[0]), shown("dev:wfl_instant_roofing_options@r1.json", "customer", STATES[1]));
});

test("the decoded flow is lossless: the stored definition is rebuilt from it exactly", () => {
  // Sections always carry an items list when the stepper reads them; nothing else is filled in.
  const normal = (definition: Json) => ({ ...definition, steps: definition.steps.map((step: Json) => Array.isArray(step.sections) ? { ...step, sections: step.sections.map((section: Json) => ({ ...section, items: section.items || [] })) } : step) });
  for (const { name, definition } of corpus) assert.deepEqual(plan.stored(decodeDocumentWorkflow(definition)), normal(JSON.parse(JSON.stringify(definition))), name);
});

test("the page decodes exactly as the server: same flow for every stored definition", () => {
  for (const { name, definition } of corpus) {
    assert.equal(flowHash(plan.decode(definition)), flowHash(decodeDocumentWorkflow(definition)), name);
    assert.equal(flowHash(plan.decode(definition, { produces: { module: { id: "m", version: 2 } }, id: "w" })), flowHash(decodeDocumentWorkflow(definition, { produces: { module: { id: "m", version: 2 } }, id: "w" })), name);
  }
});

test("a decoder change never goes unnoticed: the decoded corpus is pinned by hash", () => {
  const pinFile = new URL("./fixtures/document-workflows.decoded.sha256.json", import.meta.url);
  const hashes = Object.fromEntries(corpus.map(({ name, definition }) => [name, flowHash(decodeDocumentWorkflow(definition))]));
  if (process.env.UPDATE_GOLDENS === "1" || !existsSync(pinFile)) writeFileSync(pinFile, `${JSON.stringify(hashes, null, 1)}\n`);
  // A changed hash means the decoder reads a stored definition differently: that is a new decoder version, not an edit.
  assert.deepEqual(hashes, JSON.parse(readFileSync(pinFile, "utf8")));
});

test("the write rule lives with the block kinds; the workflow kinds delegate to it", () => {
  // `block` is a call script's own; no document offers it (GP-746).
  assert.deepEqual([...listWorkflowItemKinds(), ...listWorkflowItemKinds("call_script")].map((kind) => kind.id).sort(), Object.keys(DOCUMENT_ITEM_WRITES).sort());
  assert.deepEqual(listWorkflowItemKinds("call_script").map((kind) => kind.id), ["block"]);
  for (const [kind, target] of Object.entries(DOCUMENT_ITEM_WRITES)) {
    assert.equal(workflowItemKind(kind)!.writes, target, kind);
    for (const path of ["params.a", "outputs.b", "", "nope"]) assert.deepEqual(workflowItemKind(kind)!.validate_write(path), validateDocumentWrite(kind, path), `${kind} ${path}`);
  }
  assert.equal(validateDocumentWrite("signature", "params.x").ok, false);
  assert.equal(validateDocumentWrite("review", "").ok, true);
  assert.equal(validateDocumentWrite("measurements", "outputs.x").ok, false);
  // Publishing still validates exactly as before: every corpus definition passes.
  for (const { name, definition } of corpus) assert.ok(workflowDefinitionSchema.safeParse(definition).success, name);
});

test("a decoded block that fills the wrong side of the contract is refused", () => {
  const flow = decodeDocumentWorkflow({ schema_version: 1, name: "Bad", steps: [{ id: "a", items: [{ kind: "signature", writes: "outputs.sig" }] }] });
  (flow.steps[0].blocks[0] as Json).fills = "params.sig";
  const parsed = flowSchemaV2.safeParse(flow);
  assert.equal(parsed.success, false);
  assert.match(JSON.stringify(parsed.success ? [] : parsed.error.issues), /may only write outputs/);
});

test("decoding maps kinds, audiences, conditions and customer settings as the mapping table says", () => {
  const flow = decodeDocumentWorkflow({
    schema_version: 1, name: "Map", contract: { params: { a: {} }, outputs: { pick: {} } },
    audiences: { customer: { theme: "portal", hide_steps: ["prep"] } },
    steps: [
      { id: "prep", title: "Prepare", audience: ["internal", "field"], description: "Before", items: [{ kind: "currency", writes: "params.a", label: "Amount", when: "params.b > 1" }, { kind: "piece_picker", writes: "params.pieces" }] },
      { id: "pick", audience: ["customer"], when: "{{params.n > 0}}", sections: [{ id: "s1", title: "Packages", when: "count(params.x) > 0", items: [{ kind: "choice_group", writes: "outputs.pick", options_from: "params.options" }] }] },
      { id: "done", kind: "review" }
    ]
  }, { produces: { module: { id: "mod_x", version: 3 } } });
  const [prep, pick, done] = flow.steps as Json[];
  assert.deepEqual(prep.audience, ["staff"]);
  assert.deepEqual(prep.presentation, { step: { id: "prep", title: "Prepare", audience: ["internal", "field"], description: "Before" }, lists: ["items"] });
  assert.deepEqual(done.presentation, { step: { id: "done", kind: "review" }, lists: [], sugar: true });
  assert.deepEqual(prep.blocks.map((block: Json) => [block.kind, block.input, block.key, block.fills, block.when_expr]), [["ask", "money", "a", "params.a", "params.b > 1"], ["piece_select", undefined, "pieces", "params.pieces", undefined]]);
  assert.deepEqual(pick.audience, ["customer"]);
  assert.equal(pick.when_expr, "{{params.n > 0}}");
  assert.deepEqual([pick.blocks[0].kind, pick.blocks[0].title, pick.blocks[0].when_expr, pick.blocks[0].blocks[0].kind, pick.blocks[0].blocks[0].display, pick.blocks[0].blocks[0].options_from], ["group", "Packages", "count(params.x) > 0", "choice", "cards", "params.options"]);
  assert.deepEqual([done.title, done.blocks[0].kind, done.audience], ["done", "review", ["staff"]]);
  assert.deepEqual(flow.style, { id: "document_stepper", params: { audiences: { customer: { theme: "portal", hide_steps: ["prep"] } } } });
  assert.deepEqual(flow.produces, { module: { id: "mod_x", version: 3 } });
  assert.deepEqual(flow.contract, { inputs: { a: {} }, outputs: { pick: {} } });
  assert.deepEqual(flow.steps.map((step: Json) => step.next), ["pick", "done", null]);
});
