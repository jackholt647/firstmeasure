import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Setups are flows (docs/architecture/flows.md, "Setups are flows"; build plan phase 2): a resolved modal or agentic
// guided experience decodes with `guided_steps@1` into a schema-2 flow played in the setup styles. The decoder is
// pure (same input, same flow, same hash; nothing written back), its output is a valid flow, and the browser's copy in
// guided-setup.js decodes exactly as the server's does.
// The flows service first, as the app loads it (contracts and the calls service import each other).
await import("../flows/service.js");
const { decodeGuidedSteps, flowHash, GUIDED_STEPS_V1_DECODER } = await import("../flows/decode/guided-steps-v1.js");
const { flowDefinitionSchema } = await import("../flows/contracts.js");
const { DECODERS } = await import("../flows/decode/index.js");
const { moduleBlock, FLOW_MODULE_IDS } = await import("../flows/blocks/module.js");
const { blockKind } = await import("../flows/blocks/index.js");
const { flowStyles, resolvePresentation, SURFACE_DEFAULT_STYLE } = await import("../flows/styles.js");

const t = (key: string, text: string) => ({ key, text });
const snapshot = new URL("../config-library/snapshot/guided_experience/", import.meta.url);
/** Every modal and agentic experience in the snapshot, as the runtime resolves it (options as stored, nothing injected). */
const library = readdirSync(snapshot).filter((file) => file.endsWith(".json")).map((file) => JSON.parse(readFileSync(new URL(file, snapshot), "utf8")).data)
  .filter((entry: any) => entry.kind === "modal" || entry.kind === "agentic")
  .map((entry: any) => ({ ...entry, steps: entry.steps.map((step: any) => ({ ...step, options: step.options || {}, next: step.next ?? null })) }));
/** A setup with an injected setup step (its own save), a branch, a `$finish` and a target the variant left out. */
const injected = {
  id: "test.injected", kind: "modal", title: t("gx_t_title", "Set up"), description: null, intro: t("gx_t_intro", "Why"),
  completion: { action: { id: "test.complete", target: "organization", input: {} }, screen: "none", say: [], then: [] },
  steps: [
    { id: "company.type", title: t("gx_step_company_type_title", "What kind of company are you?"), subtitle: t("gx_s", "Because"), widget: "module", module: "/libraries/setup-steps/company-profile.js?v=20261123-places",
      options: { part: "type" }, say: [], selects: [], required: true, next: null,
      setup_step: { id: "company.type", version: 1, writes: { action: "company-profile.save" }, injected_for: "pick" } },
    { id: "pick", title: t("gx_pick", "Pick"), widget: "comms-setup", options: { a: 1 }, say: [t("gx_say", "Hello"), "plain line"], selects: ["picked", "other"], required: true,
      next: { branches: [{ when: { field: "selections.picked", operator: "equals", value: "x" }, to: "$finish" }, { when: { field: "selections.picked", operator: "equals", value: "y" }, to: "gone" }], otherwise: "last" } },
    { id: "middle", title: t("gx_mid", "Middle"), widget: "roof-types", options: {}, say: [], selects: [], required: false, skip_label: t("gx_skip", "Not now"), next: "$finish",
      when: { field: "selections.picked", operator: "equals", value: "y" }, each: { read: "appointment-setup.status", args: {}, path: "kinds", row_key: "id" } },
    { id: "last", title: "Plain title", widget: "labor-assignees", options: { skip_sets: { labor: [] } }, say: [], selects: ["labor"], required: false, next: "gone" }
  ]
};
const inputs = [...library, injected];

test("guided_steps@1 decodes every setup into a valid schema-2 flow in the setup styles", () => {
  assert.ok(library.length >= 4, "the snapshot has modal and agentic setups");
  assert.equal(DECODERS["guided_steps@1"]?.decoder, GUIDED_STEPS_V1_DECODER);
  for (const resolved of inputs) {
    const flow = decodeGuidedSteps(resolved);
    const parsed = flowDefinitionSchema.safeParse(flow);
    assert.equal(parsed.success, true, `${resolved.id}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3))}`);
    assert.equal((flow.style as any).id, resolved.kind === "agentic" ? "setup_agentic" : "setup_sheet");
    assert.deepEqual((flow.steps as any[]).map((step) => step.id), resolved.steps.map((step: any) => step.id), `${resolved.id}: the same steps in the same order`);
    for (const step of flow.steps as any[]) assert.equal(step.blocks[0].kind, "module");
  }
});

test("a setup step is a module block that collects its answer and an action that saves it; branches, $finish and order are kept", () => {
  const flow = decodeGuidedSteps(injected) as any;
  const [type, pick, middle, last] = flow.steps;
  assert.deepEqual(type.blocks, [
    { id: "module", kind: "module", src: "/libraries/setup-steps/company-profile.js?v=20261123-places", key: "company.type", selects: [], options: { part: "type" }, required: true, setup_step: { id: "company.type", version: 1, injected_for: "pick" } },
    { id: "save", kind: "action", via: "action", action: "company-profile.save", target: "organization", input: {}, input_from: "company.type" }
  ]);
  assert.equal(type.subtitle, "Because");
  assert.equal(type.next, "pick", "the next step in order is written out");
  assert.deepEqual(pick.blocks[0], { id: "module", kind: "module", legacy_widget: "comms-setup", selects: ["picked", "other"], options: { a: 1 }, required: true });
  assert.deepEqual(pick.agent, { say: ["Hello", "plain line"] });
  assert.deepEqual(pick.next, { branches: [{ when: { field: "selections.picked", operator: "equals", value: "x" }, to: "$finish" }], otherwise: "last" }, "a branch to a step the variant left out is dropped");
  assert.deepEqual(middle.next, { branches: [], otherwise: "$finish" });
  assert.deepEqual(middle.blocks[0].skip_label, { key: "gx_skip", text: "Not now" });
  assert.deepEqual(middle.when, { field: "selections.picked", operator: "equals", value: "y" }, "a step's condition is the flow step's `when`");
  assert.deepEqual(middle.blocks[0].each, { read: "appointment-setup.status", args: {}, path: "kinds", row_key: "id" }, "a repeated step's rows are its block's `each`");
  assert.equal(middle.blocks[0].required, false);
  assert.equal(last.title, "Plain title");
  assert.equal(last.next, null, "a fixed next the variant left out goes on in order: here, the end");
  assert.deepEqual(flow.metadata, { decoded_from: { key: "guided_steps", version: 1, decoder: 1 }, experience: "test.injected", completion: { action: "test.complete", screen: "none" } });
});

test("decoding is pure and deterministic: nothing written back, the same flow and hash every time", () => {
  for (const resolved of inputs) {
    const before = JSON.stringify(resolved);
    const a = decodeGuidedSteps(resolved), b = decodeGuidedSteps(structuredClone(resolved));
    assert.equal(JSON.stringify(resolved), before, `${resolved.id} is not changed`);
    assert.deepEqual(a, b);
    assert.equal(flowHash(a), flowHash(b));
    assert.match(flowHash(a), /^[0-9a-f]{64}$/);
  }
  assert.notEqual(flowHash(decodeGuidedSteps(injected)), flowHash(decodeGuidedSteps({ ...injected, steps: injected.steps.slice(1) })), "an answered setup step changes the hash");
});

test("the browser's decoder (guided-setup.js) decodes exactly as the server's", () => {
  const source = readFileSync(new URL("../../libraries/guided-experiences/guided-setup.js", import.meta.url), "utf8");
  const window: any = { document: { currentScript: { src: "https://fm.test/libraries/guided-experiences/guided-setup.js" }, head: { appendChild() {} } }, addEventListener() {} };
  vm.runInNewContext(source, { window, URL, location: { href: "https://fm.test/" }, console });
  for (const resolved of inputs) {
    const browser = JSON.parse(JSON.stringify(window.FirstMateGuidedSetup.decode(structuredClone(resolved))));
    assert.deepEqual(browser, JSON.parse(JSON.stringify(decodeGuidedSteps(resolved))), resolved.id);
  }
});

test("the module block: our setups' code only, staff only, one of src or a FLOW_MODULES id", () => {
  const kind = blockKind("module")!;
  assert.deepEqual([...kind.audiences], ["staff"]);
  assert.equal(kind.effects, "authored");
  const ok = (block: Record<string, unknown>) => moduleBlock.safeParse({ id: "m", kind: "module", ...block }).success;
  assert.equal(ok({ src: "/libraries/setup-steps/company-profile.js?v=20261123-places" }), true);
  assert.equal(ok({ src: "/libraries/guided-experiences/documents-setup.js" }), true);
  for (const src of ["https://evil.test/x.js", "/libraries/apps/crm/app.js", "/libraries/setup-steps/../x.js", "/libraries/setup-steps/x.js?v=<b>", "javascript:alert(1)"]) assert.equal(ok({ src }), false, src);
  const issues = (block: Record<string, unknown>) => kind.validate!({ id: "m", kind: "module", selects: [], options: {}, ...block } as any, { steps: [], outcomes: [] }).map((issue) => issue.path.join("."));
  assert.deepEqual(issues({ legacy_widget: "comms-setup" }), []);
  assert.deepEqual(issues({ legacy_widget: "nope" }), ["legacy_widget"]);
  assert.deepEqual(issues({}), ["src"]);
  assert.deepEqual(issues({ src: "/libraries/setup-steps/a.js", legacy_widget: "comms-setup" }), ["src"]);
  assert.ok(FLOW_MODULE_IDS.length >= 19);
  // Public flows never get it: a step for the public refuses a module block.
  const flow = { schema_version: 2, name: "x", start: "a", audience: "public", steps: [{ id: "a", title: "A", blocks: [{ id: "m", kind: "module", src: "/libraries/setup-steps/a.js" }] }] };
  const parsed = flowDefinitionSchema.safeParse(flow);
  assert.equal(parsed.success, false);
  assert.ok(!parsed.success && parsed.error.issues.some((issue) => issue.path.join(".") === "steps.0.blocks.0.kind"));
});

test("choice tiles and the setup styles", () => {
  const choice = { id: "c", kind: "choice", key: "kind", display: "tiles", options: [{ id: "a", label: "A", icon: "fa-house", description: "One line" }, { id: "b", label: "B" }] };
  const flow = { schema_version: 2, name: "x", start: "a", steps: [{ id: "a", title: "A", blocks: [choice] }] };
  assert.equal(flowDefinitionSchema.safeParse(flow).success, true);
  assert.equal(flowDefinitionSchema.safeParse({ ...flow, steps: [{ id: "a", title: "A", blocks: [{ ...choice, display: "carousel" }] }] }).success, false);
  const styles = flowStyles();
  for (const id of ["setup_sheet", "setup_agentic"]) assert.deepEqual(styles.find((style) => style.id === id)?.offers.surfaces, ["setup"], id);
  assert.equal(styles.find((style) => style.id === "setup_agentic")?.offers.agent, true);
  assert.equal(SURFACE_DEFAULT_STYLE.setup, "setup_sheet");
  assert.equal(resolvePresentation("setup", [{ id: "setup_agentic" }]).style, "setup_agentic");
  assert.equal(resolvePresentation("setup", [{ id: "modal" }]).style, "setup_sheet", "a style that does not offer the setup surface is passed over");
  assert.equal(resolvePresentation("modal", [{ id: "setup_sheet" }]).style, "modal", "the setup styles play only setups");
});

test("nextStep passes a step whose condition does not hold (the one condition contract over the selections)", async () => {
  const { nextStep } = await import("../guided-experiences/service.js");
  const step = (id: string, extra: Record<string, unknown> = {}) => ({ id, widget: "module", title: t("gx_" + id, id), say: [], options: {}, selects: [], required: true, requires: [], ...extra });
  const definition = { steps: [step("a"), step("b", { when: { field: "selections.picked", operator: "equals", value: "yes" } }), step("c", { when: { field: "selections.picked", operator: "equals", value: "never" } }), step("d")] } as any;
  const variant = { id: "default", steps: [] } as any;
  assert.equal(nextStep(definition, variant, "a", { picked: "yes" }), "b");
  assert.equal(nextStep(definition, variant, "a", { picked: "no" }), "d", "b and c do not hold: both passed");
  assert.equal(nextStep(definition, variant, "b", { picked: "yes" }), "d");
  assert.equal(nextStep({ steps: [step("a"), step("b", { when: { field: "selections.picked", operator: "equals", value: "yes" } })] } as any, variant, "a", {}), null, "nothing after that holds: the setup finishes");
});
