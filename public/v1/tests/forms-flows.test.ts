// Forms are public flows (docs/architecture/flows.md, "Forms are public flows"; flows-build-plan.md, phase 3): the
// `form@1` decoder, the public block kinds, the condition mapping and the replay at submission. Pure: no app, no
// storage. `tests/forms-api-flows.test.ts` runs the whole forms API suite with the flag on.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { FormDefinition, FormItem } from "../forms/contracts.js";

// The flow modules load in the order the app loads them (service first), as the other flow suites do.
await import("../flows/service.js");
const { flowDefinitionSchema, flowSchemaV2 } = await import("../flows/contracts.js");
const { blockKind, listBlockKinds } = await import("../flows/blocks/index.js");
const { decodeForm, decodeFormCondition, publicFlowView } = await import("../flows/decode/form-v1.js");
const { DECODERS } = await import("../flows/decode/index.js");
const { replayPath } = await import("../flows/runs.js");
const { STYLE_FRAMES } = await import("../flows/styles.js");
const { evaluateConditions } = await import("../work/conditions.js");
const { collectAnswers, normalizeFormAnswer } = await import("../forms/answers.js");
const { conditionMatches, formDraftSchema, formItems } = await import("../forms/contracts.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const templateDir = path.join(here, "..", "config-library", "snapshot", "form_template");
const templates = readdirSync(templateDir).filter((file) => file.endsWith(".json"))
  .map((file) => { const entry = JSON.parse(readFileSync(path.join(templateDir, file), "utf8")); return { id: entry.id as string, definition: formDraftSchema.parse(entry.data.definition) }; });

/** Every condition kind a form can write, in one form: within a step, across steps, a step condition and a step whose blocks can all hide. */
const conditional: FormDefinition = formDraftSchema.parse({
  steps: [
    { id: "first", title: "First", items: [
      { id: "kind", kind: "select", param: "kind", label: "Kind", options: [{ value: "Roof repair", label: "Repair" }, { value: "replace", label: "Replace" }, { value: "other", label: "Other" }] },
      { id: "other", kind: "text", param: "other_text", label: "Other", visible_when: [{ param: "kind", op: "eq", value: "other" }] },
      { id: "count", kind: "number", param: "count", label: "Count", min: 0, max: 100 },
      { id: "urgent", kind: "boolean", param: "urgent", label: "Urgent?" }
    ] },
    { id: "repair", title: "Repair", visible_when: [{ param: "kind", op: "eq", value: "Roof repair" }], items: [
      { id: "leak", kind: "multi_select", param: "leak", label: "Where", options: [{ value: "attic", label: "Attic" }, { value: "ceiling", label: "Ceiling" }] },
      { id: "photos", kind: "paragraph", param: "notes", label: "Notes", visible_when: [{ param: "leak", op: "in", value: ["ceiling"] }] }
    ] },
    { id: "hidden_all", title: "Sometimes empty", items: [
      { id: "big", kind: "text", param: "big", label: "Big", visible_when: [{ param: "count", op: "gt", value: 50 }] },
      { id: "small", kind: "text", param: "small", label: "Small", visible_when: [{ param: "count", op: "lte", value: 5 }, { param: "urgent", op: "answered" }] }
    ] },
    { id: "last", title: "Last", items: [
      { id: "calm", kind: "text", param: "calm", label: "Calm", visible_when: [{ param: "urgent", op: "empty" }] },
      { id: "not_replace", kind: "date", param: "when_date", label: "When", visible_when: [{ param: "kind", op: "neq", value: "replace" }] },
      { id: "contact", kind: "contact", param: "contact" },
      { id: "consent", kind: "consent", param: "consent", label: "OK to text me", sms_opt_in: true }
    ] }
  ]
});

test("form@1 decodes every form template and a form with every condition into a valid public flow", () => {
  assert.equal(DECODERS["form@1"]?.version, 1);
  for (const { id, definition } of [...templates, { id: "conditional", definition: conditional }]) {
    const decoded = decodeForm(definition, { name: id, module: { id: "mod_1", version: "abc" } });
    const parsed = flowSchemaV2.safeParse(decoded);
    assert.ok(parsed.success, `${id}: ${JSON.stringify(parsed.success ? "" : parsed.error.issues.slice(0, 3))}`);
    const flow = parsed.data!;
    assert.equal(flow.audience, "public");
    assert.equal(flow.style?.id, "public_page");
    assert.deepEqual(flow.steps.map((step) => step.id), definition.steps.map((step) => step.id), `${id}: steps keep their ids and order`);
    assert.deepEqual(flow.steps.flatMap((step) => step.blocks.map((block) => block.id)), formItems(definition).map((item) => item.id), `${id}: blocks keep their ids`);
    // Pure: the same stored definition gives the same flow, and the stored definition is not touched.
    const before = JSON.stringify(definition);
    assert.deepEqual(decodeForm(definition, { name: id, module: { id: "mod_1", version: "abc" } }), decoded);
    assert.equal(JSON.stringify(definition), before);
    if (definition.calculation) assert.equal(flow.produces?.module.id, "mod_1", `${id}: an estimate form produces its module`);
    // Every block on a public step allows the public (no data or action blocks).
    for (const step of flow.steps) for (const block of step.blocks) assert.ok(blockKind(block.kind)?.audiences.includes("public"), `${id}: ${block.kind} is public`);
  }
});

test("Presentation is the public_page style's params, and the public view keeps server-only fields out", () => {
  const appointment = templates.find((entry) => entry.id === "appointment")!.definition;
  const flow = decodeForm(appointment, { name: "Book", module: { id: "mod_9", version: "v9" } });
  const params = (flow.style as { params: Record<string, unknown> }).params;
  assert.equal(params.layout, appointment.presentation.layout);
  assert.equal(params.progress, appointment.presentation.progress);
  assert.equal(params.header, appointment.presentation.style.header);
  assert.equal(params.primary_color, appointment.presentation.style.primary_color);
  assert.deepEqual(params.success, appointment.presentation.success);
  assert.ok(STYLE_FRAMES.public_page, "public_page is a style frame");
  const block = (flow.steps as Array<{ blocks: Array<Record<string, unknown>> }>).flatMap((step) => step.blocks).find((entry) => entry.kind === "appointment")!;
  assert.ok("preset_id" in block, "the server's flow knows the appointment type");
  const shown = JSON.stringify(publicFlowView(flow));
  for (const hidden of ["preset_id", "min_notice_hours", "saves_to", "mod_9"]) assert.equal(shown.includes(hidden), false, `${hidden} stays on the server`);
});

test("The public block kinds are declared effects, allowed for the public, and refuse what a public flow may not hold", () => {
  for (const kind of ["contact_details", "consent", "appointment", "property_measurement"]) {
    const definition = blockKind(kind);
    assert.ok(definition, kind);
    assert.equal(definition!.effects, "declared");
    assert.ok(definition!.audiences.includes("public"));
    assert.equal(definition!.family, "public");
  }
  assert.equal(blockKind("appointment")!.capability, "lead_forms.appointment_form");
  assert.equal(blockKind("property_measurement")!.capability, "lead_forms.instant_estimate");
  const publicKinds = new Set(listBlockKinds({ audience: "public" }).map((entry) => entry.kind));
  for (const kind of ["contact", "project", "action", "module", "widget", "outcome", "note"]) assert.equal(publicKinds.has(kind), false, `${kind} is not public`);
  // A public flow with a records block does not validate.
  const refused = flowDefinitionSchema.safeParse({ schema_version: 2, name: "Bad", audience: "public", start: "a",
    steps: [{ id: "a", title: "A", blocks: [{ id: "c", kind: "contact", key: "c", mode: "find_or_create" }] }] });
  assert.equal(refused.success, false);
  // Answers follow the form's own rules.
  assert.throws(() => blockKind("contact_details")!.answer!({ id: "c", kind: "contact_details", key: "c", fields: { name: { enabled: true, required: true }, email: { enabled: true, required: false }, phone: { enabled: false, required: false } } }, { name: "" }), /Enter your name/);
  assert.throws(() => blockKind("consent")!.answer!({ id: "k", kind: "consent", key: "k" }, false), /check this box/);
  assert.equal(blockKind("consent")!.answer!({ id: "k", kind: "consent", key: "k" }, "yes"), true);
});

test("Decoded conditions mean exactly what the forms matcher means, for every answer a form can give", () => {
  const actuals: unknown[] = [undefined, "", "a", "b", "Roof repair", true, false, 0, 5, 10, 5.5, "2026-01-02", ["a"], ["a", "b"], ["c"], { start_at: "x" }];
  const expecteds: unknown[] = ["a", "b", "Roof repair", true, false, 0, 5, 10, ["a", "c"], ["b"], undefined, ""];
  const ops = ["eq", "neq", "in", "gt", "gte", "lt", "lte", "answered", "empty"] as const;
  const mismatches: string[] = [];
  for (const op of ops) for (const value of expecteds) for (const actual of actuals) {
    // Numeric comparisons are only written against numbers; `in` only against lists (forms' editor).
    if (["gt", "gte", "lt", "lte"].includes(op) && typeof value !== "number") continue;
    if (op === "in" && !Array.isArray(value)) continue;
    // An empty text is never an answer (the form drops it as it is typed and when it is submitted), so numbers never meet it.
    if (["gt", "gte", "lt", "lte"].includes(op) && actual === "") continue;
    const condition = { param: "q", op, value };
    const forms = conditionMatches(condition as never, actual === undefined ? {} : { q: actual });
    const flows = evaluateConditions(decodeFormCondition(condition), { answers: actual === undefined ? {} : { q: actual } });
    if (forms !== flows) mismatches.push(`${op} ${JSON.stringify(value)} vs ${JSON.stringify(actual)}: forms ${forms}, flows ${flows}`);
  }
  assert.deepEqual(mismatches, []);
});

/** A small deterministic generator, so a failure names a case that can be run again. */
function random(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}
function answerFor(item: FormItem, next: () => number): unknown {
  const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)]!;
  switch (item.kind) {
    case "select": return pick([undefined, ...item.options.map((option) => option.value), "not-an-option"]);
    case "multi_select": return pick([undefined, [], item.options.slice(0, 1).map((option) => option.value), item.options.map((option) => option.value)]);
    case "boolean": return pick([undefined, true, false]);
    case "number": return pick([undefined, 0, 3, 5, 51, 120, "7"]);
    case "consent": return pick([undefined, true, false]);
    case "contact": return pick([undefined, { name: "Jo Visitor", phone: "555 555 1234", email: "jo@example.test" }, { name: "" }]);
    case "appointment": return pick([undefined, { start_at: "2030-01-02T15:00:00.000Z" }]);
    case "date": return pick([undefined, "2030-02-03", "nope"]);
    case "property_measurement": return undefined;
    default: return pick([undefined, "", "Some words", "441 Pine Ave, Tacoma, WA"]);
  }
}
/** What the forms embed shows: steps with at least one shown block, an answer counting only while its block shows. */
function embedPath(definition: FormDefinition, raw: Record<string, unknown>, provided: Record<string, unknown>) {
  const answers: Record<string, unknown> = { ...provided };
  const path: string[] = [];
  const matches = (list: FormItem["visible_when"]) => list.every((condition) => conditionMatches(condition, answers));
  for (const step of definition.steps) {
    if (!matches(step.visible_when)) continue;
    let shown = 0;
    for (const item of step.items) {
      if (!matches(item.visible_when)) continue;
      shown++;
      if (!item.param || item.kind === "property_measurement" || raw[item.param] === undefined) continue;
      const value = normalizeFormAnswer(item, raw[item.param]).value;
      if (value !== undefined) answers[item.param] = value;
    }
    if (shown) path.push(step.id);
  }
  return path;
}

test("Replaying the path keeps exactly what the form would collect, and walks the steps the visitor saw", () => {
  let cases = 0;
  for (const { id, definition } of [...templates, { id: "conditional", definition: conditional }]) {
    const flow = decodeForm(definition, { name: id });
    const items = formItems(definition);
    const byId = new Map(items.map((item) => [item.id, item]));
    const next = random(id.length * 7919 + 17);
    for (let round = 0; round < 250; round++) {
      const raw: Record<string, unknown> = { stray_key: "dropped" };
      for (const item of items) if (item.param) { const value = answerFor(item, next); if (value !== undefined) raw[item.param] = value; }
      const provided: Record<string, unknown> = {};
      for (const item of items) if (item.kind === "property_measurement" && item.param) provided[item.param] = next() < 0.5 ? { status: "unavailable" } : { roof_area_sqft: Math.round(next() * 4000), pitch_category: next() < 0.5 ? "steep" : "low" };
      const replay = replayPath(flow as never, { answers: raw, provided, coerce: (block, value) => { const item = byId.get(block.id); return item ? normalizeFormAnswer(item, value).value : undefined; } });
      assert.deepEqual(collectAnswers(definition, replay.answers, provided), collectAnswers(definition, raw, provided), `${id} round ${round}`);
      assert.deepEqual(replay.path, embedPath(definition, raw, provided), `${id} round ${round}: the path`);
      assert.ok(replay.dropped.includes("stray_key"));
      const again = replayPath(flow as never, { path: replay.path, answers: raw, provided, coerce: (block, value) => normalizeFormAnswer(byId.get(block.id)!, value).value });
      assert.equal(again.path_matches, true);
      cases++;
    }
  }
  assert.ok(cases >= 1000);
  // A path the browser got wrong does not change what the server keeps; it is only noted.
  const flow = decodeForm(conditional, { name: "c" });
  const wrong = replayPath(flow as never, { path: ["first", "repair"], answers: { kind: "replace", leak: ["ceiling"] } });
  assert.equal(wrong.path_matches, false);
  assert.equal(Object.hasOwn(wrong.answers, "leak"), false, "an answer on a step the visitor could not reach is dropped");
});
