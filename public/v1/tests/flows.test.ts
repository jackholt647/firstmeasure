import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PlatformAuthContext } from "../platform/auth.js";

// Flows (docs/architecture/flows.md): one definition for call scripts and workflows, played on the server; phase 0 adds
// schema 2, the block registry, the flow@1 decoder, styles and runs v2 (keyed effects, forward, rollback, events, push).
test("a flow plays step by step: branches, records, saved answers, actions and outcomes", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flows-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), CRM_STORAGE_ROOT: path.join(dir, "crm"),
    PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    FIRSTMEASURE_DATABASE_MODE: process.env.TEST_POSTGRES_URL ? "postgres" : "local", DATABASE_URL: process.env.TEST_POSTGRES_URL || "", POSTGRES_POOL_MAX: "4", POSTGRES_AUTO_MIGRATE: "false" });
  const storage = await import("../platform/storage.js");
  const flows = await import("../flows/service.js");
  const { newLeadFlow, manualLeadFlow, SUGGESTED_QUESTIONS } = await import("../flows/new-lead.js");
  const { listEventRecords, listNodeRecords } = await import("../work/storage.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  const contacts = await import("../contacts/records.js");
  t.after(async () => { await (await import("../platform/sql_store.js")).closeSqlStoresForTests(); await (await import("../src/database/postgres.js")).closePostgresPools(); await rm(dir, { recursive: true, force: true }); });
  const ORG = "org_flows";
  await storage.createOrganization({ id: ORG, name: "Flow Roofing" });
  await (await import("./helpers/platform-fixture.js")).enableExpandedPlatformFixture(ORG);
  const person = (id: string, permissions: Record<string, boolean>) => ({ orgId: ORG, userId: id, role: "member", branchId: "default", permissions, user: { first_name: "Sam", name: "Sam Lee" },
    organization: { name: "Flow Roofing" }, appEntitlements: [] } as unknown as PlatformAuthContext);
  const owner = person("u_owner", { manage_company_settings: true, manage_projects: true, view_projects: true });
  const rep = person("u_rep", { manage_projects: true, view_projects: true });
  const viewer = person("u_viewer", { view_projects: true });

  // The contract refuses a flow that goes nowhere.
  assert.throws(() => flows.parseFlow({ name: "Broken", start: "a", steps: [{ id: "a", next: "missing" }] }), /not a step/);
  assert.throws(() => flows.parseFlow({ name: "Twice", start: "a", steps: [{ id: "a", blocks: [{ id: "x", kind: "ask", key: "k" }, { id: "y", kind: "ask", key: "k" }] }] }), /asked twice/);
  await assert.rejects(() => flows.saveFlow(rep, { definition: manualLeadFlow(SUGGESTED_QUESTIONS) }), /company settings or communications/, "only editors save flows");
  // Every issue names where it is, so the editor draws it next to the step, block or option it is about.
  const issuesOf = (definition: unknown) => { try { flows.parseFlow(definition); return []; } catch (error) { return ((error as { details?: { issues?: Array<{ path: string; message: string }> } }).details?.issues || []).map((issue) => [issue.path, issue.message]); } };
  assert.deepEqual(issuesOf({ name: "Paths", start: "nowhere", outcomes: [{ id: "o" }, { id: "o" }], steps: [
    { id: "a", next: "gone", blocks: [{ id: "c", kind: "choice", key: "k", options: [{ id: "x", to: "lost" }, { id: "y", outcome: "missing" }] }] },
    { id: "b", blocks: [{ id: "q", kind: "ask", key: "k" }, { id: "q", kind: "outcome", outcome: "nope" }] }] }), [
    ["outcomes.1.id", 'Outcome "o" is used twice.'],
    ["start", 'The flow starts at "nowhere", which is not a step.'],
    ["steps.0.next", 'Step "a" goes to "gone", which is not a step.'],
    ["steps.0.blocks.0.options.0.to", '"k" goes to "lost", which is not a step.'],
    ["steps.0.blocks.0.options.1.outcome", '"k" ends with "missing", which is not an outcome.'],
    ["steps.1.blocks.0.key", 'The answer "k" is asked twice.'],
    ["steps.1.blocks.1.id", 'Step "b" uses block id "q" twice.'],
    ["steps.1.blocks.1.outcome", 'Step "b" ends with "nope", which is not an outcome.']
  ]);
  // The editor's action picker: the catalog's actions with their input schemas, without internal machinery.
  const actions = flows.flowActions();
  const sms = actions.find((action) => action.id === "communications.sendSms.v1");
  assert.ok(sms?.title && (sms.input_schema as { properties?: Record<string, unknown> }).properties?.text, "texts are offered with their fields");
  assert.ok(actions.some((action) => action.id === "work.createTodo.v1") && actions.length > 5);

  // New › Lead: find or create the contact, make the lead through intake, ask, then open it.
  const manual = await flows.saveFlow(owner, { id: "new_lead", definition: manualLeadFlow(SUGGESTED_QUESTIONS) });
  assert.deepEqual((await flows.newMenuFlows(rep)).map((entry) => [entry.id, entry.label]), [["new_lead", "Lead"]], "a flow with entry.new_menu is a New menu item");
  let view = await flows.startRun(rep, { flow_id: "new_lead", source: { kind: "new_menu" } });
  assert.equal(view.step.id, "who");
  await assert.rejects(() => flows.advanceRun(rep, view.run.id, { step_id: "who", answers: {} }), /Name needs an answer/);
  await assert.rejects(() => flows.advanceRun(rep, view.run.id, { step_id: "who", answers: { name: "Ada", email: "nope" } }), /email address/);
  view = await flows.advanceRun(rep, view.run.id, { step_id: "who", answers: { name: "Ada Stone", phone: "555-010-2000", email: "ada@example.com", address: "4 Oak Ln" } });
  assert.ok(view.contact?.id && view.project?.id, "the contact and the lead were made");
  const lead = await storage.readDocument(ORG, "projects", String(view.project!.id));
  assert.deepEqual([(lead.data.lead_source as Record<string, unknown>).kind, (lead.data.lead_source as Record<string, unknown>).entered_by_user_id, lead.data.address], ["manual_lead", "u_rep", "4 Oak Ln"]);
  assert.equal((await listEventRecords(ORG, { project_id: lead.id, type: "lead.received" })).length, 1, "intake ran");
  await assert.rejects(() => flows.advanceRun(viewer, view.run.id, { step_id: "ask_need", answers: {} }), /belongs to someone else/, "a run is its player's");
  // One question per step.
  view = await flows.advanceRun(rep, view.run.id, { step_id: "ask_need", answers: { need: "repair" } });
  assert.equal(view.step.id, "ask_timeline");
  view = await flows.backRun(rep, view.run.id);
  assert.deepEqual([view.step.id, view.run.answers.need], ["ask_need", "repair"], "back keeps the answers");
  view = await flows.advanceRun(rep, view.run.id, { step_id: "ask_need", answers: { need: "repair" } });
  while (view.step.id !== "done") view = await flows.advanceRun(rep, view.run.id, { step_id: view.step.id, answers: {} });
  assert.equal((view.step.blocks as Array<{ kind: string; text?: string }>).find((block) => block.kind === "note")?.text, "Ada Stone is in your new leads.", "notes are filled from the run");
  view = await flows.advanceRun(rep, view.run.id, { step_id: "done", answers: {} });
  assert.equal(view.run.status, "done");

  // A second lead from the same phone attaches to the same contact.
  const again = await flows.startRun(rep, { flow_id: "new_lead" });
  const second = await flows.advanceRun(rep, again.run.id, { step_id: "who", answers: { name: "A. Stone", phone: "(555) 010-2000" } });
  assert.equal(second.contact?.id, view.contact?.id);
  assert.equal((await contacts.readContact(ORG, String(view.contact!.id))).name, "Ada Stone", "finding a contact never rewrites it");

  // The new-lead call: no answer sends the text it shows and ends as no answer; answered routes by the choice.
  const call = await flows.saveFlow(owner, { id: "new_lead_call", definition: newLeadFlow({ contact: "call", no_answer: ["text", "retry"], questions: SUGGESTED_QUESTIONS.filter((question) => ["need", "address"].includes(question.key)), board_id: "" }) });
  assert.equal(call.kind, "call");
  let run = await flows.startRun(rep, { flow_id: "new_lead_call", source: { kind: "crm", project_id: lead.id, contact_id: view.contact!.id } });
  assert.match(String((run.step.blocks[0] as { text?: string }).text), /Call Ada Stone at/);
  run = await flows.advanceRun(rep, run.run.id, { step_id: "dial", answers: { answered: "no" } });
  assert.equal(run.step.id, "no_answer");
  const text = run.step.blocks.find((block: { id: string }) => block.id === "no_answer_text") as unknown as { preview: string };
  assert.equal(text.preview, "", "FirstMate writes no text for the company: it starts empty and sends nothing until they write it");
  run = await flows.advanceRun(rep, run.run.id, { step_id: "no_answer", answers: { voicemail: "yes" } });
  assert.deepEqual([run.run.status, run.outcome?.id], ["done", "no_answer"]);
  await drainWorkEvents();
  assert.ok((await listEventRecords(ORG, { project_id: lead.id, type: "flow.step.completed" })).length === 1, "the step's actions went to the work engine");
  const todos = (await listNodeRecords(ORG, { project_id: lead.id, actionable: true } as never)).filter((node) => String(node.title) === "Try the lead again");
  assert.equal(todos.length, 1, "the call-back to-do was made by the engine");

  // Answered → questions saved to the project → not interested marks the lead lost.
  run = await flows.startRun(rep, { flow_id: "new_lead_call", source: { project_id: lead.id, contact_id: view.contact!.id } });
  run = await flows.advanceRun(rep, run.run.id, { step_id: "dial", answers: { answered: "yes" } });
  run = await flows.advanceRun(rep, run.run.id, { step_id: "greet", answers: {} });
  run = await flows.advanceRun(rep, run.run.id, { step_id: "ask_need", answers: { need: "replacement" } });
  run = await flows.advanceRun(rep, run.run.id, { step_id: "ask_address", answers: { address: "4 Oak Lane" } });
  assert.equal((await storage.readDocument(ORG, "projects", lead.id)).data.address, "4 Oak Lane", "saves_to wrote the project field");
  run = await flows.advanceRun(rep, run.run.id, { step_id: "next", answers: { result: "not_interested" } });
  assert.equal(run.outcome?.id, "not_interested");
  await drainWorkEvents();
  const { listPlanRecords } = await import("../work/storage.js");
  const sales = await listPlanRecords(ORG, { project_id: lead.id, sales: true });
  assert.ok((await storage.readDocument(ORG, "projects", lead.id)).data.lost_at || (sales.length && sales.every((plan) => plan.outcome === "lost")), "the outcome's effect marked the lead lost");

  // A preview plays a definition with nothing saved.
  const preview = flows.previewStep(newLeadFlow({ contact: "text", no_answer: [], questions: [] }), { step_id: "replied", answers: { replied: "not_yet" } });
  assert.deepEqual(preview.next, { to: "call_back", outcome: null });

  // A line that waits for an answer on its own step goes to the page with its rule, everything else already worked out (GP-746).
  const waits = flows.previewStep({ schema_version: 2, name: "Waits", kind: "call", start: "one", steps: [{ id: "one", title: "One", blocks: [
    { id: "leak", kind: "ask", key: "leak", label: "Is it leaking?", input: "yes_no" },
    { id: "sorry", kind: "say", text: "I am sorry.", width: "half", when: { match: "all", rules: [{ field: "answers.leak", operator: "equals", value: true }, { field: "contact.name", operator: "is_present" }] } },
    { id: "never", kind: "say", text: "Never.", when: { field: "answers.elsewhere", operator: "equals", value: "x" } }] }] }, {});
  assert.deepEqual(waits.step.blocks.map((block) => block.id), ["leak", "sorry"], "a rule over another step's answer is decided on the server");
  assert.deepEqual(waits.step.blocks[1]!.live_when, { match: "all", rules: [{ field: "answers.leak", operator: "equals", value: true }, { field: "-", operator: "is_missing" }] });
  assert.equal(waits.step.blocks[1]!.width, "half");

  // Past a question that decides the way, the steps its first answer leads to can be seen coming, and nothing more (GP-746).
  const forked = { schema_version: 2, name: "Forks", kind: "call", start: "one", outcomes: [{ id: "no", label: "No", color: "#667085" }], steps: [
    { id: "one", title: "One", blocks: [{ id: "talk", kind: "choice", key: "talk", label: "Time to talk?", options: [{ id: "never", label: "Never", outcome: "no" }, { id: "yes", label: "Yes", to: "two" }, { id: "later", label: "Later", to: "four" }] }] },
    { id: "two", title: "Two", blocks: [], next: "three" }, { id: "three", title: "Three", blocks: [], next: null }, { id: "four", title: "Four", blocks: [], next: null }] };
  const open = flows.previewStep(forked, {}), said = flows.previewStep(forked, { answers: { talk: "later" } });
  assert.deepEqual([open.ahead.map((step) => step.id), open.likely!.map((step) => step.id), open.likely_by, open.last], [[], ["two", "three"], { key: "talk", answer: "yes" }, false]);
  assert.deepEqual([said.ahead.map((step) => step.id), said.likely], [["four"], undefined], "an answer given is the way, with nothing guessed");

  // ── Phase 0: schema 2, the block registry, the flow@1 decoder, styles, runs v2 ──
  const { decodeFlow, storedFlowVersion } = await import("../flows/decode/index.js");
  const { describeBlockKinds } = await import("../flows/blocks/index.js");
  const { resolvePresentation, presentationIssues, flowStyles, concreteParams } = await import("../flows/styles.js");
  const { styleFitIssues } = await import("../flows/fit.js");
  const flowStorage = await import("../flows/storage.js");
  const { registerAction } = await import("../platform/publication/actions.js");
  const { registerDataProvider } = await import("../platform/publication/providers.js");

  // The flow@1 decoder: pure, deterministic, never changes what it reads; a call flow plays in the call_script style.
  const v1 = JSON.parse(JSON.stringify(newLeadFlow({ contact: "call", no_answer: ["text"], questions: [] })));
  const frozen = JSON.stringify(v1);
  assert.equal(storedFlowVersion(v1), 1);
  assert.deepEqual(decodeFlow(v1), decodeFlow(v1), "the same stored bytes decode to the same flow");
  assert.equal(JSON.stringify(v1), frozen, "decoding never writes back");
  const decoded = flows.parseFlow(v1);
  assert.deepEqual([decoded.schema_version, decoded.style?.id, decoded.metadata], [2, "call_script", v1.metadata], "metadata is untouched");
  assert.equal(flows.parseFlow(manualLeadFlow([])).style, undefined, "a v1 workflow names no style: each surface plays its own default");
  assert.deepEqual(flows.parseFlow(decoded), decoded, "schema 2 parses to itself");
  assert.throws(() => flows.parseFlow({ ...decoded, schema_version: 3 }), /Invalid literal value|2/, "an unknown schema version is refused");
  // A save is schema 2 and stops being "decoded"; a stored v1 version still plays, and its run pins schema 1.
  const saved = await flows.saveFlow(owner, { id: "decoded_call", definition: v1 });
  const storedRow = await flowStorage.readVersion(ORG, "decoded_call", saved.version);
  assert.equal(storedRow?.definition.schema_version, 2, "a save is schema 2");
  await flowStorage.writeVersion(ORG, "legacy_v1", { name: "Legacy", kind: "workflow", definition: { name: "Legacy", start: "only", steps: [{ id: "only", blocks: [{ id: "s", kind: "say", text: "Hi" }] }] }, publish: true, authorId: "u_owner" });
  const legacy = await flows.startRun(rep, { flow_id: "legacy_v1" });
  assert.deepEqual([legacy.run.schema_version, legacy.step.id, legacy.flow.style], [1, "only", null], "a stored v1 flow plays through the decoder");
  assert.deepEqual((await flows.runEvents(rep, legacy.run.id))[0]!.data.decoded_from, { key: "flow", version: 1, decoder: 1 }, "the run records the decoder it played through");

  // The registry: every v1 kind plus widget and check; audiences and cross-checks name where they are.
  assert.deepEqual(describeBlockKinds().map((kind) => kind.kind).sort(), ["action", "appointment", "ask", "buttons", "check", "choice", "consent", "contact", "contact_details", "content_blocks", "group", "line_item_editor", "line_items_review", "measurements", "media", "module", "note", "outcome", "payment", "payment_schedule", "piece_select", "project", "property_measurement", "review", "say", "signature", "widget"]);
  assert.deepEqual(describeBlockKinds({ audience: "public" }).map((kind) => kind.kind).sort(), ["appointment", "ask", "choice", "consent", "contact_details", "group", "property_measurement", "say"], "the public gets no data or action blocks");
  // Each kind carries its own fields as JSON Schema, for the editor's generated settings form; the envelope's identity,
  // `when`, `each` and `fills` are the editor's own, and a group's blocks are a plain list (not the whole registry).
  const fieldsOf = (kind: string) => describeBlockKinds().find((entry) => entry.kind === kind)!.fields as { properties: Record<string, Record<string, unknown>>; required?: string[] };
  assert.deepEqual(Object.keys(fieldsOf("widget").properties), ["label", "description", "width", "place", "widget", "version", "config", "key", "required", "partial"]);
  assert.deepEqual(fieldsOf("check").required, ["check"]);
  assert.equal(fieldsOf("check").properties.read!.default, "project-closeout.checks");
  assert.deepEqual(fieldsOf("ask").properties.input!.enum, ["text", "paragraph", "number", "money", "percent", "select", "multi", "yes_no", "date", "phone", "email", "address"]);
  assert.deepEqual(fieldsOf("group").properties.blocks, { type: "array", items: { type: "object", additionalProperties: {} }, default: [] });
  for (const kind of describeBlockKinds()) for (const key of ["id", "kind", "when", "each", "fills"]) assert.ok(!(key in (kind.fields as { properties: object }).properties), `${kind.kind} leaves ${key} to the editor`);
  const flow2 = (steps: unknown[], extra: Record<string, unknown> = {}) => ({ schema_version: 2, name: "T", start: "a", steps, ...extra });
  assert.deepEqual(issuesOf(flow2([{ id: "a", blocks: [{ id: "c", kind: "contact" }, { id: "n", kind: "note", text: "x" }] }], { audience: "public" })),
    [["steps.0.blocks.0.kind", '"Contact" cannot be shown to the public.'], ["steps.0.blocks.1.kind", '"Note" cannot be shown to the public.']]);
  assert.deepEqual(issuesOf(flow2([{ id: "a", audience: ["customer"], blocks: [{ id: "x", kind: "action", automation: "work.createTodo.v1" }] }])), [["steps.0.blocks.0.kind", '"Action" cannot be shown to a customer.']]);
  assert.deepEqual(issuesOf(flow2([{ id: "a", blocks: [{ id: "w", kind: "widget", widget: "no.such.widget" }, { id: "x", kind: "action", via: "action" }] }])),
    [["steps.0.blocks.0.widget", 'There is no widget "no.such.widget" (version 1).'], ["steps.0.blocks.1.action", "Pick the action this runs."]]);
  assert.deepEqual(issuesOf(flow2([{ id: "a", blocks: [{ id: "g", kind: "group", title: "Who", blocks: [{ id: "q", kind: "ask", key: "k" }, { id: "q2", kind: "ask", key: "k" }] }] }])),
    [["steps.0.blocks.0.blocks.1.key", 'The answer "k" is asked twice.']], "a group's blocks are checked where they are");
  assert.ok(issuesOf(flow2([{ id: "a", blocks: [{ id: "g", kind: "group", blocks: [{ id: "h", kind: "group", blocks: [] }] }] }])).length, "a group holds one level");
  assert.deepEqual(issuesOf(flow2([{ id: "a", blocks: [{ id: "w", kind: "widget", widget: "work.completion", key: "done", config: {} }, { id: "c", kind: "check", check: "a" }] }])), [], "work.completion and a closeout check are valid blocks");
  assert.deepEqual(issuesOf(flow2([{ id: "a", blocks: [{ id: "q", kind: "ask", key: "k", fills: "params.k" }] }])), [["steps.0.blocks.0.fills", "Only a document flow (one that produces a document) fills a document."]]);

  // The flow_style library entries the dev rollout writes (tests/fixtures/flow-styles-library.json) are valid; a style
  // without a frame, a parameter a frame lacks or a surface it cannot host are refused.
  const { flowStyleKind } = await import("../config-library/kinds/flow_style.js");
  const { readFile } = await import("node:fs/promises");
  const styleEntries = JSON.parse(await readFile(new URL("./fixtures/flow-styles-library.json", import.meta.url), "utf8")).flow_style as Array<Record<string, unknown> & { id: string }>;
  const styleProblems = (id: string, data: unknown) => flowStyleKind.validate!(flowStyleKind.schema.parse(data), { id, previous: null, registries: {} as never });
  for (const { id, ...data } of styleEntries) assert.deepEqual(styleProblems(id, data), [], `flow_style ${id}`);
  assert.equal(styleProblems("cards", { label: "Cards" }).length, 1, "organizations set parameters on our styles; they do not add styles");
  assert.deepEqual(styleProblems("modal", { label: "Window", params: { size: "xxl", glow: true }, offers: { surfaces: ["call"] } }),
    ['modal does not accept "xxl" for "size".', '"glow" is not a parameter of modal.', "The modal frame cannot be shown on the call surface."]);

  // Styles: the flow's style plays only on a surface it offers; overrides per surface; parameters checked.
  const styles = flowStyles();
  assert.deepEqual(styles.map((style) => style.id).sort(), ["agentic_workspace", "booking_dialog", "call_script", "document_stepper", "event_editor", "modal", "panel", "public_page", "rail", "setup_agentic", "setup_sheet", "stage"]);
  assert.equal(resolvePresentation("modal", [{ id: "rail", params: { preset: "closeout" } }]).style, "rail", "the rail plays in its own window");
  assert.equal(resolvePresentation("panel", [{ id: "rail" }]).style, "panel", "the rail does not play inline");
  assert.deepEqual(resolvePresentation("modal", [{ id: "rail" }]).params, { preset: "closeout", markers: "preset", step_list: "preset", status: "preset", frame: "preset", head: "preset", eyebrow: "preset", footer: "preset", foot_note: "preset", size: "preset", navigation: "preset" },
    "every rail part follows its preset unless set; the wizard preset is expressible");
  assert.deepEqual(resolvePresentation("modal", [{ id: "rail", params: { markers: "none", step_list: "hidden" } }]).params.markers, "none", "the markers can be turned off and the step list hidden");
  // Presets: each one's full value set is declared for edit mode, matches what the rail frame draws, and gives every
  // parameter a concrete value; an explicit value equal to the preset's is the same presentation.
  const rail = styles.find((style) => style.id === "rail")!;
  const railSource = (await import("node:fs")).readFileSync(new URL("../../libraries/flows/styles/rail.js", import.meta.url), "utf8");
  const presetsAt = railSource.indexOf("const PRESETS = ") + "const PRESETS = ".length;
  const framePresets = Function(`return ${railSource.slice(presetsAt, railSource.indexOf("};", presetsAt) + 1)}`)();
  assert.deepEqual(rail.presets, framePresets, "styles.ts and rail.js declare the same presets");
  for (const [name, values] of Object.entries(rail.presets!)) {
    assert.deepEqual(Object.keys(values).sort(), rail.params.filter((param) => param.key !== "preset").map((param) => param.key).sort(), `${name} sets every parameter`);
    for (const [key, value] of Object.entries(values)) assert.ok(rail.params.find((param) => param.key === key)!.options!.some((option) => option.value === value), `${name}.${key} is an option`);
    const unset = concreteParams(rail, resolvePresentation("modal", [{ id: "rail", params: { preset: name } }]).params);
    const explicit = concreteParams(rail, resolvePresentation("modal", [{ id: "rail", params: { preset: name, ...values } }]).params);
    assert.deepEqual(unset, { preset: name, ...values }, `${name}: every parameter concrete`);
    assert.deepEqual(explicit, unset, `${name}: explicit values equal to the preset are the same`);
  }
  assert.equal(concreteParams(rail, { preset: "wizard", markers: "none" }).markers, "none", "a value set apart from the preset stays");
  assert.deepEqual(rail.presets!.stepper, { markers: "numbers", step_list: "top", status: "icon", frame: "window", head: "title", eyebrow: "on", footer: "sheet", foot_note: "hidden", size: "wide_1080", navigation: "history" }, "a third preset for staff workflows");
  assert.deepEqual(rail.params[0]!.options!.map((option) => option.label[1]), ["Checklist", "Sheet", "Stepper"], "presets are named by how they look");
  const { presetGroups, NEW_FLOW_STYLE } = await import("../flows/styles.js");
  assert.deepEqual(presetGroups(rail).wizard, { steps: { step_list: "left", markers: "numbers", status: "line", eyebrow: "off", navigation: "history" }, window: { frame: "sheet", head: "badge", footer: "sheet", foot_note: "hidden", size: "wide_1180" } }, "each preset's values by group");
  assert.ok(rail.params.slice(1).every((param) => param.group === "steps" || param.group === "window"), "every rail parameter is in a group");
  // A new workflow plays the Sheet (decision 20): the editor's New flow starts with it, the assistant's saves add it;
  // setup code's flows and saved ones keep theirs.
  const editorSource = (await import("node:fs")).readFileSync(new URL("../../libraries/flows/flow-editor.js", import.meta.url), "utf8");
  assert.ok(editorSource.includes(`const NEW_FLOW_STYLE = { id: '${NEW_FLOW_STYLE.id}', params: { preset: '${NEW_FLOW_STYLE.params.preset}' } };`), "the editor's New flow uses NEW_FLOW_STYLE");
  const made = await flows.saveFlow(owner, { id: "made_by_person", newFlowStyle: true, definition: { schema_version: 2, name: "Made", start: "a", steps: [{ id: "a", title: "A", blocks: [{ id: "t", kind: "say", text: "Hi" }], next: null }] } });
  assert.deepEqual(made.definition.style, { id: "rail", params: { preset: "wizard" } });
  const kept = await flows.saveFlow(owner, { id: "made_by_person", newFlowStyle: true, definition: { ...made.definition, style: { id: "modal" } }, expected_version: made.version });
  assert.equal(kept.definition.style?.id, "modal", "a saved flow keeps the style it names");
  const bySetup = await flows.saveFlow(owner, { id: "made_by_setup", definition: { schema_version: 2, name: "Setup", start: "a", steps: [{ id: "a", title: "A", blocks: [{ id: "t", kind: "say", text: "Hi" }], next: null }] } });
  assert.equal(bySetup.definition.style, undefined, "setup code's own flows are unchanged");
  assert.deepEqual(resolvePresentation("call", [{ id: "call_script" }]), { style: "call_script", from: "presentation", params: { header: "title", say_label: true } });
  assert.equal(resolvePresentation("panel", [{ id: "call_script" }]).style, "panel", "a call script in the CRM panel plays in the panel, as v1");
  assert.deepEqual(resolvePresentation("modal", [null, { id: "modal", params: { size: "l" }, surfaces: { modal: { params: { header: "none" } } } }]).params, { size: "l", header: "none" });
  assert.deepEqual(resolvePresentation("modal", [{ id: "modal", params: { size: "huge" } }]).params.size, "m", "a value the style does not accept falls back to its default");
  assert.equal(resolvePresentation("modal", [], { style: "panel" }).style, "panel", "an instance's style wins");
  assert.deepEqual(presentationIssues({ id: "modal", params: { size: "xl", colour: "red" }, surfaces: { nowhere: {} } }).map((issue) => issue.path), ["params.size", "params.colour", "surfaces.nowhere"]);
  // GP-332: an override with no style id (edit mode's "This flow") is checked against any style with that parameter, so
  // the rail's sizes pass though the Window style's size is S/M/L/Full; the rail takes a custom size of px and %.
  assert.deepEqual(presentationIssues({ params: { size: "wide_1180" } }), [], "the rail's size passes with no style named");
  assert.deepEqual(presentationIssues({ params: { size: { width: "80%", height: "720px", min_width: "640px", max_height: "90%" } } }), [], "a custom size of px and % passes");
  assert.deepEqual(presentationIssues({ id: "rail", params: { size: { width: "80vw" } } }).map((issue) => issue.path), ["params.size"], "only px and % lengths");
  assert.deepEqual(presentationIssues({ id: "rail", params: { size: { width: "960px", depth: "2px" } } }).map((issue) => issue.path), ["params.size"], "only known size parts");
  assert.deepEqual(presentationIssues({ id: "rail", params: { size: { width: "150%" } } }).map((issue) => issue.path), ["params.size"], "a percentage is at most the window");
  assert.deepEqual(presentationIssues({ id: "modal", params: { size: { width: "960px" } } }).map((issue) => issue.path), ["params.size"], "the Window style takes no custom size");
  assert.deepEqual(resolvePresentation("modal", [{ id: "rail", params: { size: { width: "90%", max_width: "1400px" } } }]).params.size, { width: "90%", max_width: "1400px" }, "a custom size plays");
  assert.deepEqual(styleFitIssues(flows.parseFlow(flow2([{ id: "a", blocks: [{ id: "w", kind: "widget", widget: "work.completion" }] }])), { ...styles.find((style) => style.id === "call_script")!, offers: { ...styles.find((style) => style.id === "call_script")!.offers, width: [200, 300] } }).map((issue) => issue.path),
    ["steps.0.blocks.0.kind"], "a block that needs more width than a style offers is a warning beside it");

  // Runs v2: Back then Next with the same answers runs nothing again; a changed answer runs again on the same records.
  const counts = { marked: 0, unmarked: 0 };
  const policy = { scopes: ["organization"] as const, permissions: ["manage_projects"] };
  registerAction({ id: "flowtest.mark", version: "1", domain: "flows", implementation: "test", description: "test", inputSchema: { type: "object", properties: { who: { type: "string" } } }, outputSchema: {}, effect: "write", executionKinds: ["api"], idempotency: "required", policy,
    execute: async (_ctx, _target, input) => { counts.marked++; return { marked: String(input.who) }; } });
  registerAction({ id: "flowtest.unmark", version: "1", domain: "flows", implementation: "test", description: "test", inputSchema: { type: "object", properties: { reason: { type: "string" } } }, outputSchema: {}, effect: "write", executionKinds: ["api"], idempotency: "required", policy,
    execute: async () => { counts.unmarked++; return { unmarked: true }; } });
  await flows.saveFlow(owner, { id: "twice", definition: flow2([
    { id: "a", title: "Who", blocks: [{ id: "name", kind: "ask", key: "name", label: "Name", required: true }, { id: "who", kind: "contact", mode: "create", from: { name: "answers.name" } },
      { id: "lead", kind: "project", mode: "create_lead", from: { title: "answers.name" } },
      { id: "todo", kind: "action", automation: "work.createTodo.v1", input: { title: "Call {{answers.name}}" } },
      { id: "mark", kind: "action", via: "action", action: "flowtest.mark", target: "organization", input: { who: "{{answers.name}}" }, undo: { action: "flowtest.unmark", input: { reason: "{{rollback.reason}}" } } }],
      next: { branches: [{ when: { match: "all", rules: [{ field: "answers.name", operator: "equals", value: "Zed" }] }, to: "c" }], otherwise: "b" } },
    { id: "b", title: "Then", blocks: [{ id: "hidden", kind: "note", text: "never", when: { match: "all", rules: [{ field: "answers.name", operator: "equals", value: "nobody" }] } }, { id: "q", kind: "ask", key: "more" }], next: "c" },
    { id: "skip", title: "Skipped", when: { match: "all", rules: [{ field: "answers.name", operator: "equals", value: "nobody" }] }, blocks: [], next: null },
    { id: "c", title: "End", blocks: [{ id: "end", kind: "say", text: "Bye {{answers.name}}" }], next: null }]) });
  const stepEvents = async (runId: string) => (await listEventRecords(ORG, { type: "flow.step.completed" } as never)).filter((event) => (event.payload as { run_id?: string }).run_id === runId);
  let twice = await flows.startRun(rep, { flow_id: "twice" });
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "a", answers: { name: "Kim" } });
  assert.equal(twice.step.id, "b");
  assert.deepEqual(twice.step.blocks.map((block) => block.id), ["q"], "a block whose when is false is not shown");
  const contactId = twice.run.contact_id, projectId = twice.run.project_id;
  assert.ok(contactId && projectId);
  assert.deepEqual([(await stepEvents(twice.run.id)).length, counts.marked], [1, 1]);
  twice = await flows.backRun(rep, twice.run.id);
  assert.deepEqual([twice.step.id, twice.run.forward, twice.can_forward], ["a", ["b"], true], "back keeps the way gone back over as forward");
  twice = await flows.forwardRun(rep, twice.run.id);
  assert.deepEqual([twice.step.id, twice.run.forward], ["b", []], "forward retraces it");
  twice = await flows.backRun(rep, twice.run.id);
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "a", answers: { name: "Kim" } });
  assert.deepEqual([(await stepEvents(twice.run.id)).length, counts.marked, twice.run.contact_id, twice.run.project_id], [1, 1, contactId, projectId],
    "Back then Next with the same answers runs no action twice and makes no second contact or lead");
  twice = await flows.backRun(rep, twice.run.id);
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "a", answers: { name: "Kimberly" } });
  assert.deepEqual([(await stepEvents(twice.run.id)).length, counts.marked, twice.run.contact_id, twice.run.project_id], [2, 2, contactId, projectId],
    "a changed answer runs the actions again, on the same contact and lead");
  assert.equal((await contacts.readContact(ORG, contactId)).name, "Kimberly", "the contact this run made is updated");
  assert.equal((await storage.readDocument(ORG, "projects", projectId)).data.title, "Kimberly");
  const raw = await flowStorage.readRun(ORG, twice.run.id);
  assert.equal(raw!.effects.filter((effect) => effect.block_id === "mark").length, 2, "the run keeps both effects");
  assert.ok(raw!.effects.every((effect) => effect.key.startsWith(`flow:${twice.run.id}:a:`)), "keyed flow:<run>:<step>:<block>:<sha256>");
  // A different way drops forward; the dropped step's answers stay on the run.
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "b", answers: { more: "yes" } });
  assert.equal(twice.step.id, "c", "a step whose when is false is skipped");
  twice = await flows.backRun(rep, twice.run.id); twice = await flows.backRun(rep, twice.run.id);
  assert.deepEqual([twice.step.id, twice.run.forward], ["a", ["b", "c"]]);
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "a", answers: { name: "Zed" } });
  assert.deepEqual([twice.step.id, twice.run.forward, twice.run.answers.more], ["c", [], "yes"]);

  // Rollback: back to an earlier point; the published action with undo is undone, the rest are kept and listed.
  const history = await flows.runEvents(rep, twice.run.id);
  const types = new Set(history.map((event) => event.type));
  assert.ok((["started", "entered", "answered", "effect", "left", "back"] as const).every((type) => types.has(type)), [...types].join(","));
  assert.ok(history.every((event, index) => event.seq === index + 1), "events are numbered in order, append-only");
  const firstEntry = history.find((event) => event.type === "entered" && event.step_id === "a")!;
  const rolled = await flows.rollbackRun(rep, twice.run.id, { to_event: firstEntry.seq, reason: "Wrong lead" });
  assert.deepEqual([rolled.step.id, rolled.run.path, rolled.run.answers], ["a", [], {}], "position, path and answers as they were");
  assert.equal(counts.unmarked, 3, "each run of the action with undo was undone");
  assert.deepEqual([...new Set(rolled.rollback.kept.map((entry) => entry.block_id))].sort(), ["lead", "todo", "who"], "the rest stay done and are listed");
  assert.deepEqual([...new Set(rolled.rollback.undone.map((entry) => entry.block_id))], ["mark"]);
  assert.equal(rolled.run.contact_id, contactId, "records found or made stay on the run");
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "a", answers: { name: "Kim" } });
  assert.equal(counts.marked, 4, "an undone effect runs again when its step is left again");
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "b", answers: {} });
  twice = await flows.advanceRun(rep, twice.run.id, { step_id: "c", answers: {} });
  assert.equal(twice.run.status, "done");
  await assert.rejects(() => flows.rollbackRun(rep, twice.run.id, { to_event: 1 }), /has ended/, "never past an outcome");

  // A published action that fails keeps the person on the step and what already ran is not run again.
  registerAction({ id: "flowtest.fail", version: "1", domain: "flows", implementation: "test", description: "test", inputSchema: { type: "object" }, outputSchema: {}, effect: "write", executionKinds: ["api"], idempotency: "required", policy,
    execute: async () => { throw new Error("The supplier is closed."); } });
  await flows.saveFlow(owner, { id: "fails", definition: flow2([{ id: "a", blocks: [{ id: "who", kind: "contact", mode: "create", from: { name: "answers.n" } }, { id: "n", kind: "ask", key: "n" }, { id: "boom", kind: "action", via: "action", action: "flowtest.fail", target: "organization" }], next: null }]) });
  const failing = await flows.startRun(rep, { flow_id: "fails" });
  await assert.rejects(() => flows.advanceRun(rep, failing.run.id, { step_id: "a", answers: { n: "Lee" } }), /supplier is closed/);
  const afterFail = await flowStorage.readRun(ORG, failing.run.id);
  assert.deepEqual([afterFail!.step_id, afterFail!.effects.map((effect) => effect.block_id)], ["a", ["who"]], "the contact it made is recorded");
  // The same input again: the publication layer will not repeat a write whose outcome is unknown, and says so.
  await assert.rejects(() => flows.advanceRun(rep, failing.run.id, { step_id: "a", answers: { n: "Lee" } }), /supplier is closed|reconciliation/);
  assert.equal((await flowStorage.readRun(ORG, failing.run.id))!.contact_id, afterFail!.contact_id, "trying again makes no second contact");

  // check: a published checks read, as the person, each time the step is shown; it warns and never blocks.
  registerDataProvider({ id: "flowtest", version: "1", apps: [], exports: { checks: { description: "test", schemaVersion: "1", schema: { type: "object" }, access: { scopes: ["project"], permissions: ["view_projects"] },
    read: async () => ({ value: { steps: [{ id: "a", title: "Materials", status: "warning", summary: "2 lines not delivered", rows: [{ id: "r", label: "Shingles", detail: "10 sq", status: "warning" }], missing: ["delivery"] }] } }) } } });
  await flows.saveFlow(owner, { id: "checks", definition: flow2([{ id: "a", blocks: [{ id: "ck", kind: "check", read: "flowtest.checks", check: "a" }, { id: "gone", kind: "check", read: "flowtest.checks", check: "z" }], next: null }]) });
  let checked = await flows.startRun(rep, { flow_id: "checks", source: { project_id: lead.id } });
  const [ck, gone] = checked.step.blocks as unknown as Array<{ result: { status: string; summary: string; missing: string[] } }>;
  assert.deepEqual([ck!.result.status, ck!.result.summary, ck!.result.missing], ["warning", "2 lines not delivered", ["delivery"]]);
  assert.equal(gone!.result.status, "unavailable");
  checked = await flows.advanceRun(rep, checked.run.id, { step_id: "a", answers: {} });
  assert.equal(checked.run.status, "done", "a warning check never blocks");

  // Push: open runs move to the published version where their step and answers still exist.
  await flows.saveFlow(owner, { id: "pushme", definition: flow2([{ id: "a", blocks: [{ id: "q", kind: "ask", key: "q" }], next: "b" }, { id: "b", blocks: [], next: null }]) });
  const stays = await flows.startRun(rep, { flow_id: "pushme" });
  let moves = await flows.startRun(rep, { flow_id: "pushme" });
  moves = await flows.advanceRun(rep, moves.run.id, { step_id: "a", answers: { q: "x" } });
  const stayer = await flows.advanceRun(rep, stays.run.id, { step_id: "a", answers: { q: "y" } });
  await flows.saveFlow(owner, { id: "pushme", definition: flow2([{ id: "a", blocks: [{ id: "q", kind: "ask", key: "q" }], next: "b" }, { id: "b", title: "New", blocks: [], next: null }]) });
  await assert.rejects(() => flows.pushRuns(rep, "pushme", { open: true }), /company settings or communications/, "only people who may edit flows push");
  const pushed = await flows.pushRuns(owner, "pushme", { run_ids: [moves.run.id] });
  assert.deepEqual(pushed.moved.map((entry) => entry.run_id), [moves.run.id]);
  assert.equal((await flowStorage.readRun(ORG, stayer.run.id))!.flow_version, 1, "a run not named stays on its version");
  assert.equal((await flows.readRunView(rep, moves.run.id)).step.title, "New");
  await flows.saveFlow(owner, { id: "pushme", definition: flow2([{ id: "a2", blocks: [], next: null }], { start: "a2" }) });
  const refused = await flows.pushRuns(owner, "pushme", { open: true });
  assert.deepEqual([refused.moved.length, refused.stayed.length], [0, 2], "a run whose step is gone stays and is listed");
  assert.ok((await flows.runEvents(owner, moves.run.id)).some((event) => event.type === "push"), "every push is a run event");

  // Phase 1 (closeout): reads in the run context, `each`, the step outline, free navigation, button actions, start
  // branches, and a platform template that plays until the organization copies it.
  const rowsState = { closed: false, rows: [{ id: "r1", name: "Summit", skip: false }, { id: "r2", name: "Crew A", skip: false }, { id: "r3", name: "Hidden", skip: true }] };
  registerDataProvider({ id: "flowtest-rows", version: "1", apps: [], exports: { state: { description: "test", schemaVersion: "1", schema: { type: "object" }, access: { scopes: ["project"], permissions: ["view_projects"] },
    read: async () => ({ value: { closed: rowsState.closed, rows: rowsState.rows, steps: [{ id: "s", title: "State", status: rowsState.closed ? "closed" : "warning", summary: rowsState.closed ? "Closed." : "Open.", rows: [], missing: [] }] } }) } } });
  const marked: string[] = [];
  registerAction({ id: "flowtest.row", version: "1", domain: "flows", implementation: "test", description: "test", inputSchema: { type: "object", properties: { who: { type: "string" }, qty: { type: "string" }, why: { type: "string" } } }, outputSchema: {}, effect: "write", executionKinds: ["api"], idempotency: "required", policy,
    execute: async (_ctx, _target, input) => { if (input.who === "Crew A" && input.qty === "boom") throw new Error("Crew A is locked."); marked.push(`${String(input.who)}:${String(input.qty ?? "")}${input.why ? `:${String(input.why)}` : ""}`); return { ok: true }; } });
  const rowsFlow = flow2([
    { id: "a", title: "Look", icon: "fa-receipt", status: { text: "{{outline.warning}} of {{outline.total}} to look at" }, blocks: [{ id: "c", kind: "check", read: "flowtest-rows.state", check: "s", display: "banner", advice: "Only a check." }], next: "b" },
    { id: "b", title: "Rows", blocks: [
      { id: "qty", kind: "ask", key: "qty", label: "How many for {{row.name}}", each: { read: "flowtest-rows.state", path: "rows", row_key: "id" }, when: { match: "all", rules: [{ field: "row.skip", operator: "not_equals", value: true }] } },
      { id: "go", kind: "action", via: "action", action: "flowtest.row", target: "organization", run: "button", place: "footer", rows_from: "qty", button: { label: "Do none", label_some: "Do {n} row{s}" },
        input: { who: "{{row.name}}", qty: "{{row_answer}}" }, after: { to: "c", when: { match: "all", rules: [{ field: "answers.qty.r2", operator: "equals", value: "2" }] } } },
      { id: "why", kind: "action", via: "action", action: "flowtest.row", target: "organization", run: "button", each: { read: "flowtest-rows.state", path: "rows", row_key: "id" }, label: "{{row.name}}",
        button: { label: "Why", reason: { title: "Why?", body: "Say", confirm: "Go", placeholder: "", error: "Say why." } }, input: { who: "{{row.name}}", why: "{{button.reason}}" } },
      { id: "lead", kind: "contact", mode: "find", from: {} }], next: "c" },
    { id: "c", title: "End", hide_next: true, blocks: [{ id: "bye", kind: "say", text: "Done" }], next: null }],
    { reads: { state: { read: "flowtest-rows.state" } }, start_branches: [{ when: { match: "all", rules: [{ field: "reads.state.closed", operator: "equals", value: true }] }, to: "c" }], resume: false });
  await flows.saveFlow(owner, { id: "rows", definition: rowsFlow });
  let rows = await flows.startRun(rep, { flow_id: "rows", source: { project_id: lead.id } });
  assert.deepEqual(rows.outline.map((entry) => [entry.id, entry.status || ""]), [["a", "warning"], ["b", ""], ["c", ""]], "the steps the run knows, each with its first check's status");
  assert.equal((rows.step as unknown as { status: string }).status, "1 of 3 to look at", "a step's footer note is filled from the run");
  assert.equal(rows.flow.resume, false);
  rows = await flows.jumpRun(rep, rows.run.id, { step_id: "b" });
  assert.deepEqual([rows.step.id, rows.run.path], ["b", ["a"]], "free navigation: straight to a step, the steps before it behind it");
  const each = rows.step.blocks.find((block) => block.id === "qty") as unknown as { instances: Array<{ key: string; block: { label: string } }> };
  assert.deepEqual(each.instances.map((instance) => [instance.key, instance.block.label]), [["r1", "How many for Summit"], ["r2", "How many for Crew A"]], "each: one per row, filled from its row, `when` per row");
  const why = rows.step.blocks.find((block) => block.id === "why") as unknown as { instances: Array<{ key: string; block: { label: string; button: { label: string } } }> };
  assert.equal(why.instances.length, 3);
  await assert.rejects(() => flows.jumpRun(rep, rows.run.id, { step_id: "c" }), /leaving one of them does something|Continue through/, "a jump never skips a step that does something when left");
  // A button action: the step's answers go with it, it runs once per ready row, keyed by its input, and the step stays.
  let pressed = await flows.runButtonAction(rep, rows.run.id, { step_id: "b", block_id: "go", answers: { qty: { r1: "1", r2: "boom" } } });
  assert.deepEqual([pressed.step.id, pressed.ran.count, pressed.ran.failed], ["b", 2, ["Crew A: Crew A is locked."]], "a row that fails is named and the others still run");
  assert.deepEqual(marked, ["Summit:1"]);
  pressed = await flows.runButtonAction(rep, rows.run.id, { step_id: "b", block_id: "go", answers: { qty: { r1: "1", r2: "2" } } });
  assert.deepEqual(marked, ["Summit:1", "Crew A:2"], "pressing again runs only what is new");
  assert.equal(pressed.step.id, "c", "after.to moves the run when its condition holds");
  assert.deepEqual(pressed.run.answers.qty, { r1: "1", r2: "2" }, "an answer of a block with each is keyed by row");
  rows = await flows.jumpRun(rep, rows.run.id, { step_id: "b" });
  assert.equal(rows.step.id, "b", "jumping back is always allowed");
  await assert.rejects(() => flows.runButtonAction(rep, rows.run.id, { step_id: "b", block_id: "why", row: "r1", answers: {} }), /Say why/, "a button that asks for a reason refuses without one");
  await flows.runButtonAction(rep, rows.run.id, { step_id: "b", block_id: "why", row: "r1", reason: "Wet roof", answers: {} });
  assert.equal(marked.at(-1), "Summit::Wet roof", "a repeated button acts on its own row, with the reason");
  // A start branch: a closed state starts on the last step.
  rowsState.closed = true;
  const late = await flows.startRun(rep, { flow_id: "rows", source: { project_id: lead.id } });
  assert.deepEqual([late.step.id, late.run.path], ["c", ["a", "b"]]);
  rowsState.closed = false;

  // A platform template that plays (decision 1): the organization's own copy wins once it saves one; a run pins it.
  const { applyLibraryChange } = await import("../config-library/library.js");
  const entry = (id: string, plays: boolean, name: string) => ({ kind: "flow_template", id, revision: 1, sha256: `${id}-${name}`, title: name, updated_at: "", updated_by: "test",
    data: { name, plays, definition: flow2([{ id: "a", title: name, blocks: [{ id: "s", kind: "say", text: "Hi" }], next: null }], { name }) } }) as unknown as Parameters<typeof applyLibraryChange>[0];
  applyLibraryChange(entry("plays_tmpl", true, "Ours"));
  applyLibraryChange(entry("copy_only", false, "Copy"));
  await assert.rejects(() => flows.startRun(rep, { flow_id: "copy_only" }), /does not exist/, "a template that only starts flows does not play");
  const templated = await flows.startRun(rep, { flow_id: "plays_tmpl" });
  assert.deepEqual([templated.run.flow_version, templated.step.title], [0, "Ours"]);
  applyLibraryChange({ ...entry("plays_tmpl", true, "Ours, edited"), revision: 2 } as Parameters<typeof applyLibraryChange>[0]);
  await assert.rejects(() => flows.readRunView(rep, templated.run.id), /was updated since it was opened/, "a run is pinned to the definition it started on");
  await flows.saveFlow(owner, { id: "plays_tmpl", definition: flow2([{ id: "a", title: "Theirs", blocks: [], next: null }]) });
  assert.equal((await flows.startRun(rep, { flow_id: "plays_tmpl" })).step.title, "Theirs", "the organization's own copy wins");

  // The project_closeout template the dev rollout writes (tests/fixtures/flow-template-project-closeout.json) is valid.
  const { flowTemplateKind } = await import("../config-library/kinds/flow_template.js");
  const closeout = JSON.parse(await readFile(new URL("./fixtures/flow-template-project-closeout.json", import.meta.url), "utf8"));
  const parsedCloseout = flowTemplateKind.schema.parse(closeout);
  assert.deepEqual(flowTemplateKind.validate!(parsedCloseout, { id: "project_closeout", previous: null, registries: {} as never }), []);
  assert.deepEqual(parsedCloseout.definition.steps.map((step) => step.id), ["change_orders", "signatures", "payments", "requirements", "receipts", "work_orders", "expenses"]);
  assert.equal(parsedCloseout.plays, true);

  // GP-325: the New appointment pop-up is the library flow `appointment_new` (snapshot), drawn by the booking_dialog
  // style: it plays as it is, each piece is a module block over the booking's own blocks file (a part it draws), and
  // the style it names is one the catalog has.
  const booking = JSON.parse(await readFile(new URL("../config-library/snapshot/flow_template/appointment_new.json", import.meta.url), "utf8")).data;
  const parsedBooking = flowTemplateKind.schema.parse(booking);
  assert.deepEqual(flowTemplateKind.validate!(parsedBooking, { id: "appointment_new", previous: null, registries: {} as never }), []);
  assert.equal(parsedBooking.plays, true);
  assert.equal(parsedBooking.definition.style?.id, "booking_dialog");
  assert.ok(flowStyles().some((style) => style.id === "booking_dialog" && style.offers.surfaces.includes("modal")));
  const blocksSource = (await import("node:fs")).readFileSync(new URL("../../libraries/appointment-booking/booking-blocks.js", import.meta.url), "utf8");
  for (const step of parsedBooking.definition.steps) for (const block of step.blocks) {
    assert.equal(block.kind, "module", `${step.id}: a booking piece is a module block`);
    const module = block as unknown as { src: string; options: { part: string } };
    assert.match(module.src, /^\/libraries\/appointment-booking\/booking-blocks\.js(\?v=|$)/, `${step.id}: the booking's own blocks`);
    assert.match(blocksSource, new RegExp(`\\n    ${module.options.part}\\(el\\)\\{`), `${step.id}: booking-blocks.js draws "${module.options.part}"`);
  }
  assert.throws(() => flowTemplateKind.schema.parse({ ...booking, definition: { ...booking.definition, steps: [{ ...booking.definition.steps[0], blocks: [{ id: "x", kind: "module", src: "/libraries/apps/crm/app.js" }] }] } }), /one of our own files/, "a module is one of our own files");
});
