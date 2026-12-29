import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Call scripts are workflows (comms/calls/script-workflows.ts): the same records and editor as Templates › Workflows,
// listed apart, and compiled into the `call` flow calls play when one is published.

type Json = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "call-script-workflows-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", CONFIG_LIBRARY_SOURCE: "snapshot" });
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const text = (id: string, words: string, y: number) => ({ id, type: "text", frame: { x: 28, y }, props: { blocks: [{ type: "paragraph", runs: [{ text: words }] }] } });
const field = (id: string, y: number, config: Json) => ({ id, type: "widget", name: config.label, frame: { x: 28, y }, props: { widget: "doc.workflow_field@1", config } });
const designed = (id: string, title: string, children: Json[]) => ({ id, title, audience: ["internal"], design: { kind: "view", root: { type: "frame", children: [{ id: `sec_${id}`, type: "frame", frame: { y: 0 }, children }] } } });

const SCRIPT = {
  schema_version: 1, name: "First call", contract: { params: {}, outputs: {} },
  steps: [
    // Placed out of order on purpose: a page reads top to bottom.
    designed("opening", "Opening", [
      field("f_need", 120, { kind: "text", label: "What do you need?", writes: "params.need", required: true }),
      text("t_hello", "Hi {{contact.first_name}}, this is {{user.first_name}}.", 20)
    ]),
    designed("details", "Details", [
      field("f_when", 20, { kind: "select", label: "When?", writes: "params.when", options: [{ value: "soon", label: "This week" }, { value: "later", label: "Later" }] }),
      field("f_sig", 140, { kind: "signature", label: "Sign", writes: "outputs.signature" }),
      field("f_budget", 260, { kind: "currency", label: "Budget", writes: "params.budget" })
    ])
  ]
};

test("a call script compiles into the call flow it plays as, page by page, top to bottom", async () => {
  const { compileCallScript } = await import("../comms/calls/script-workflows.js");
  const { parseFlow } = await import("../flows/service.js");
  const flow = compileCallScript({ id: "docwfl_first", name: "First call", version: 2 }, SCRIPT) as Json;
  assert.deepEqual(compileCallScript({ id: "docwfl_first", name: "First call", version: 2 }, SCRIPT), flow, "pure");
  const parsed = parseFlow(flow) as Json;
  assert.equal(parsed.kind, "call");
  assert.equal(parsed.start, "opening");
  assert.deepEqual(parsed.steps.map((step: Json) => [step.id, step.next]), [["opening", "details"], ["details", null]], "pages in order, the last ends the call");
  assert.deepEqual(parsed.steps[0].blocks.map((block: Json) => [block.kind, block.text || block.label]), [["say", "Hi {{contact.first_name}}, this is {{user.first_name}}."], ["ask", "What do you need?"]]);
  const [when, budget] = parsed.steps[1].blocks;
  assert.deepEqual([when.key, when.input, when.options.map((option: Json) => option.label)], ["when", "select", ["This week", "Later"]]);
  assert.deepEqual([budget.key, budget.input], ["budget", "money"]);
  assert.equal(parsed.steps[1].blocks.length, 2, "what a call cannot ask (a signature) is left out");
  assert.deepEqual(parsed.metadata.call_script_workflow, { id: "docwfl_first", version: 2 });
});

test("call scripts are listed apart from Templates' workflows and publishing one updates the flow calls play", async () => {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session), orgId = ctx.orgId;
  const store = await import("../documents/storage.js"), scripts = await import("../comms/calls/script-workflows.js"), flows = await import("../flows/service.js");
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(orgId);

  const created = await store.createDocumentWorkflow(orgId, { purpose: "call_script", name: "First call", definition: SCRIPT }, ctx) as Json;
  assert.equal(created.purpose, "call_script");
  await scripts.publishCallScriptFlow(ctx, created);
  const plain = await store.createDocumentWorkflow(orgId, { purpose: "anything else", name: "Intake", definition: { ...SCRIPT, name: "Intake" } }, ctx) as Json;
  assert.equal("purpose" in plain, false, "only a call script says what it is for");

  const documents = (await store.listDocumentWorkflows(orgId)).map((row: Json) => row.id);
  const calls = (await store.listDocumentWorkflows(orgId, { purpose: "call_script" })).map((row: Json) => row.id);
  assert.ok(documents.includes(plain.id) && !documents.includes(created.id), "Templates never lists a call script");
  assert.deepEqual(calls, [created.id], "Call scripts lists only call scripts");

  const played = await flows.readFlow(orgId, created.id) as Json;
  assert.deepEqual([played.kind, played.version, played.definition.steps.length], ["call", 1, 2]);
  assert.ok((await flows.listFlows(ctx)).some((flow: Json) => flow.id === created.id && flow.kind === "call" && flow.published_version === 1), "offered in calls");

  const next = { ...SCRIPT, steps: [SCRIPT.steps[0]] };
  const published = await store.publishDocumentWorkflow(orgId, created.id, { definition: next, expected_version: 1 }, ctx) as Json;
  await scripts.publishCallScriptFlow(ctx, published);
  const again = await flows.readFlow(orgId, created.id) as Json;
  assert.deepEqual([again.version, again.definition.steps.length, again.definition.metadata.call_script_workflow.version], [2, 1, 2], "a new version plays the new pages");

  assert.equal(await scripts.publishCallScriptFlow(ctx, plain), null, "a document workflow compiles nothing");
  await scripts.archiveCallScriptFlow(ctx, published, true);
  assert.equal((await flows.listFlows(ctx)).some((flow: Json) => flow.id === created.id), false, "an archived script is no longer offered");
});

test("the library's call scripts are copied into an organization as call scripts that calls play (GP-705)", async () => {
  const library = await import("../config-library/library.js"), { contentHash } = await import("../config-library/canonical.js");
  const { documentWorkflowKind } = await import("../config-library/kinds/document-workflow.js");
  const data = { name: "Library call", description: "A default call script.", status: "active", seeding: "on_request", purpose: "call_script", definition: SCRIPT, metadata: {}, pricebook_defaults: [] };
  const parsed = documentWorkflowKind.schema.parse(data) as Json;
  assert.equal(parsed.purpose, "call_script");
  const ctxFor = { registries: { action: () => true }, entry: () => null } as any;
  assert.deepEqual(documentWorkflowKind.validate?.(parsed as any, ctxFor) ?? [], []);
  assert.match(String(documentWorkflowKind.validate?.({ ...parsed, seeding: "every_organization" } as any, ctxFor)), /on_request/, "a call script is never made for every organization");
  assert.match(String(documentWorkflowKind.validate?.({ ...parsed, purpose: undefined } as any, ctxFor)), /on_request is for call scripts/);
  library.applyLibraryChange({ kind: "document_workflow", id: "wfl_test_library_call", revision: 1, sha256: contentHash(data), title: data.name, data, updated_at: new Date().toISOString(), updated_by: "test" } as any);

  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session), orgId = ctx.orgId;
  const store = await import("../documents/storage.js"), flows = await import("../flows/service.js"), copies = await import("../documents/library-copies.js");
  await copies.ensureDefaultDocumentAssets(orgId, ctx, { refresh: true });
  assert.equal((await store.listDocumentWorkflows(orgId, { purpose: "call_script" })).some((row: Json) => row.id === "wfl_test_library_call"), false, "made only when asked for");

  const [installed] = await copies.ensureLibraryCallScripts(ctx, ["wfl_test_library_call"]);
  assert.deepEqual([installed!.id, installed!.was], ["wfl_test_library_call", "missing"]);
  const copy = await store.readDocumentWorkflow(orgId, "wfl_test_library_call") as Json;
  assert.deepEqual([copy.purpose, copy.metadata.preset, copy.current_version], ["call_script", true, 1]);
  assert.deepEqual((await store.listDocumentWorkflows(orgId, { purpose: "call_script" })).map((row: Json) => row.id).filter((id: string) => id === "wfl_test_library_call"), ["wfl_test_library_call"], "listed in Call scripts");
  assert.equal((await store.listDocumentWorkflows(orgId)).some((row: Json) => row.id === "wfl_test_library_call"), false, "never with Templates' workflows");
  const played = await flows.readFlow(orgId, "wfl_test_library_call") as Json;
  assert.deepEqual([played.kind, played.definition.steps.length, played.definition.metadata.call_script_workflow.id], ["call", 2, "wfl_test_library_call"], "published into the call flow");

  const [again] = await copies.ensureLibraryCallScripts(ctx);
  assert.equal(again!.was, "library", "asking again keeps the copy");
  assert.equal(Number((await store.readDocumentWorkflow(orgId, "wfl_test_library_call") as Json).current_version), 1);
  await assert.rejects(copies.ensureLibraryCallScripts(ctx, ["wfl_nope"]), /no call script wfl_nope/);
  const { SANDBOX_SETUP_ACTION_IDS } = await import("../signup-sandbox/setup-actions.js");
  assert.ok(SANDBOX_SETUP_ACTION_IDS.includes("sandbox.communications.seedCallScripts"), "a sandbox configuration can ask for them");
  // A newer revision reaches the copy nobody touched, and leaves one with changes waiting alone (GP-746).
  const entry = library.libraryEntry<Json>("document_workflow", "wfl_test_library_call")!;
  const revised = (revision: number, title: string) => { const data = structuredClone(entry.data) as Json; data.definition.steps[0].title = title; library.applyLibraryChange({ ...entry, revision, data, sha256: contentHash(data) } as Json as never); };
  const first = async () => { const flow = await flows.readFlow(orgId, "wfl_test_library_call") as Json; return flow.definition.steps[0].title; };
  revised(2, "Say hello again"); await copies.followLibraryCallScripts(ctx, { refresh: true });
  assert.equal(await first(), "Say hello again");
  await store.patchDocumentWorkflow(orgId, "wfl_test_library_call", { draft: { definition: entry.data.definition } }, ctx);
  revised(3, "Another hello"); await copies.followLibraryCallScripts(ctx, { refresh: true });
  assert.equal(await first(), "Say hello again");
  library.applyLibraryChange({ kind: "document_workflow", id: "wfl_test_library_call", revision: 4, deleted: true });
});

// GP-706: New script opens a blank, untitled script beside its agent (the agentic flow call_script_edit), which asks
// what to call it and what it should do, and names and writes it with its tools; the editor keeps what it writes as the
// script's draft until it is published.
test("the call script agent names a new script and writes its pages as a draft, only in the script's workspace", async () => {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session), orgId = ctx.orgId;
  const store = await import("../documents/storage.js"), agent = await import("../comms/calls/script-agent.js");
  const { agenticSubject } = await import("../flows/agentic.js");
  const { agentSchema } = await import("../flows/contracts.js") as Json;

  const blank = { schema_version: 1, name: "Untitled script", contract: { params: {}, outputs: {} }, steps: [{ id: "st_page_1", title: "Page 1", audience: ["internal"], sections: [{ id: "sec_page_1", items: [] }] }] };
  const created = await store.createDocumentWorkflow(orgId, { purpose: "call_script", name: "Untitled script", metadata: { untitled: true }, definition: blank }, ctx) as Json;
  const id = String(created.id);

  // The conversation is one per call script.
  if (agentSchema) assert.equal(agentSchema.shape.subject.safeParse("call_script").success, true);
  assert.equal(agenticSubject({ agent: { subject: "call_script", widgets: [], ensure: [], opening: [] } } as any, "call_script_edit", { call_script_id: id } as any), `agentic-flow:call_script_edit:${id}`);

  // A new script keeps the flow's own opening (data: it asks for the name); a named one says what it is.
  const { agenticOpeningLines } = await import("../flows/agentic.js");
  const asked = [{ content: "What do you want to call it?" }] as any;
  assert.deepEqual(await agenticOpeningLines(ctx, "call_script_edit", { call_script_id: id } as any, asked), asked);

  const run = (subject: string) => ({ ctx, orgId, subjectId: subject, scratch: { threadSubjectId: subject }, settings: {}, changeLog: [], renders: [], actions: [] }) as any;
  const inWorkspace = run(`${agent.CALL_SCRIPT_EDIT_SUBJECT}${id}`), elsewhere = run("thread_dock");
  const tool = (name: string) => agent.callScriptTools.find((entry) => entry.name === name)!;
  assert.match(JSON.stringify(await tool("call_script_read").execute(elsewhere, {})), /Say which call script/, "anywhere else it is told which script");
  assert.notEqual(tool("call_script_write").gate!({ ...elsewhere, settings: { allow_actions: false } }), true);
  assert.equal(tool("call_script_write").gate!(inWorkspace), true);
  // A call written wrong is told what is taken there, so the next one can be right.
  const { inputProblem } = await import("../agents/runtime.js");
  assert.match(inputProblem(tool("call_script_change"), { changes: [{ op: "add_answer", id: "x" }] }), /changes\.0\.op must be equal to one of the allowed values: add_page, .*add_choice/);
  assert.equal(inputProblem(tool("call_script_change"), { changes: [{ op: "add_choice", id: "x", label: "Later" }] }), "");

  assert.deepEqual(await tool("call_script_rename").execute(inWorkspace, { name: "New lead first call" }), { ok: true, name: "New lead first call" });
  const named = await store.readDocumentWorkflow(orgId, id) as Json;
  assert.deepEqual([named.name, named.metadata.untitled], ["New lead first call", false]);
  const opening = await agenticOpeningLines(ctx, "call_script_edit", { call_script_id: id } as any, asked) as Json[];
  assert.match(String(opening[0]!.content), /New lead first call/, "a named one says which it is");

  const refused = await tool("call_script_write").execute(inWorkspace, { pages: JSON.stringify([{ title: "Hi", lines: [{ ask: "When?", answer: "select", options: ["Now"] }] }]) }) as Json;
  assert.equal(refused.ok, false, "a choice needs two options");
  const written = await tool("call_script_write").execute(inWorkspace, { pages: JSON.stringify([{ title: "Greeting", lines: [
    { say: "Hi, this is Sam from Acme Roofing." }, { ask: "What can we help you with?", answer: "paragraph", required: true },
    { ask: "Best time for a visit?", answer: "select", options: ["Morning", "Afternoon"] }] }]), summary: "Wrote the first call" }) as Json;
  assert.deepEqual([written.ok, written.pages, written.lines], [true, 1, 3]);

  const draft = (await store.readDocumentWorkflow(orgId, id) as Json).draft;
  // Kept as the page's lines: the words and the questions, one list.
  assert.equal("design" in draft.definition.steps[0], false);
  const [said, ...items] = draft.definition.steps[0].sections[0].items;
  assert.deepEqual([said.kind, said.text], ["say", "Hi, this is Sam from Acme Roofing."]);
  assert.deepEqual([items[0].kind, items[0].presentation?.multiline, items[0].writes, items[0].required], ["text", true, "params.what_can_we_help_you_with", true]);
  assert.deepEqual(items[1].options.map(({ value, label }: Json) => ({ value, label })), [{ value: "morning", label: "Morning" }, { value: "afternoon", label: "Afternoon" }]);
  assert.equal(Number((await store.readDocumentWorkflow(orgId, id) as Json).current_version), 1, "nothing is published by the agent");

  const read = await tool("call_script_read").execute(inWorkspace, {}) as Json;
  const { id: lineId, ...second } = read.pages[0].lines[1];
  assert.equal(read.pages[0].lines[0].say, "Hi, this is Sam from Acme Roofing.");
  assert.deepEqual([read.name, read.unpublished_changes, second], ["New lead first call", true, { ask: "What can we help you with?", answer: "paragraph", required: true }]);
  assert.match(await agent.callScriptContext(ctx, id), /"New lead first call".*with changes not published yet/s);

  // One answer changes and ends the call its own way; nothing else is touched (GP-758).
  const changed = await tool("call_script_change").execute(inWorkspace, { changes: [{ op: "set", id: lineId, values: { ask: "What happened to the roof?" } }, { op: "route", id: read.pages[0].lines[2].id, option: "Afternoon", outcome: "Booked" }], summary: "Asks what happened to the roof" }) as Json;
  assert.equal(changed.ok, true, JSON.stringify(changed));
  const after = await tool("call_script_read").execute(inWorkspace, {}) as Json;
  assert.deepEqual(after.pages[0].lines.map((line: Json) => line.say || line.ask), ["Hi, this is Sam from Acme Roofing.", "What happened to the roof?", "Best time for a visit?"]);
  assert.deepEqual([after.outcomes, after.pages[0].goes[1].to], [["Booked"], 'ends as "Booked"']);

  // What else a script holds (GP-746): notes, pictures, widgets and things it does by itself, each on a rule of its own.
  const [hello, what, best] = after.pages[0].lines.map((line: Json) => line.id), change = (changes: Json[]) => tool("call_script_change").execute(inWorkspace, { changes }) as Promise<Json>;
  const more = await change([
    { op: "add", after: hello, lines: [{ note: "Sound friendly." }, { picture: "https://example.com/roof.png", alt: "Roof parts", width: "half" }, { ask: "Best email?", answer: "email", saves_to: "contact.email", width: "half" }] },
    { op: "add", after: best, do: "work.createTodo.v1", input: { title: "Call {{contact.first_name}} back" }, label: "To-do: call back", when: "params.best_time_for_a_visit == 'morning'" },
    { op: "set_layout", layout: "focus" }
  ]);
  assert.equal(more.ok, true, JSON.stringify(more));
  const full = await tool("call_script_read").execute(inWorkspace, { actions: true }) as Json, now = full.pages[0].lines as Json[];
  assert.deepEqual(now.map((line) => line.say ?? line.note ?? line.picture ?? line.ask ?? line.do), ["Hi, this is Sam from Acme Roofing.", "Sound friendly.", "https://example.com/roof.png", "Best email?", "What happened to the roof?", "Best time for a visit?", "work.createTodo.v1"]);
  assert.deepEqual([full.layout, now[3]!.answer, now[3]!.saves_to, now[3]!.width, now[6]!.when, now[6]!.input], ["focus", "email", "contact.email", "half", "params.best_time_for_a_visit == 'morning'", { title: "Call {{contact.first_name}} back" }]);
  assert.ok(full.actions.some((action: Json) => action.do === "communications.sendSms.v1" && action.input_schema));
  assert.match(await agent.callScriptContext(ctx, id), /one question at a time.*note "Sound friendly\.".*does work\.createTodo\.v1/s);
  assert.match(JSON.stringify(await change([{ op: "add", page: full.pages[0].id, do: "nope.v1" }])), /is not something a script can do.*work\.createTodo\.v1/s);
  assert.match(JSON.stringify(await change([{ op: "add", page: full.pages[0].id, do: "communications.sendSms.v1", input: {} }])), /needs input\.text/);
  assert.match(JSON.stringify(await change([{ op: "set", id: what, values: { when: "params.a and params.b" } }])), /not a rule a call can follow/);
  // How its answers look: cards, each with an icon and a sentence.
  const cards = await change([{ op: "set", id: best, values: { display: "cards", options: [{ label: "Morning", icon: "fa-sun", description: "8 to 12" }, "Afternoon"] } }]);
  assert.equal(cards.ok, true, JSON.stringify(cards));
  const looked = (await tool("call_script_read").execute(inWorkspace, {}) as Json).pages[0].lines.find((line: Json) => line.id === best);
  assert.deepEqual([looked.display, looked.options], ["cards", [{ label: "Morning", icon: "fa-sun", description: "8 to 12" }, "Afternoon"]]);
  const reset = await change([{ op: "set", id: now[3]!.id, values: { answer: "text" } }, { op: "set", id: now[6]!.id, values: { input: { title: "Ring back" } } }]);
  assert.equal(reset.ok, true, JSON.stringify(reset));
  const items2 = (await store.readDocumentWorkflow(orgId, id) as Json).draft.definition.steps[0].sections[0].items as Json[];
  assert.deepEqual(["input" in items2[3]!, items2[3]!.width, items2[6]!.block.input], [false, "half", { title: "Ring back" }]);

  // Published, calls play every line; a script no call could play is refused before anything is published.
  const published = await tool("call_script_publish").execute(inWorkspace, {}) as Json;
  assert.deepEqual([published.ok, published.version], [true, 2], JSON.stringify(published));
  const flows = await import("../flows/service.js"), played = await flows.readFlow(orgId, id) as Json;
  assert.deepEqual(played.definition.steps[0].blocks.map((block: Json) => block.kind), ["say", "note", "say", "ask", "ask", "choice", "action"]);
  assert.deepEqual([played.definition.style.id, played.definition.style.params.layout, played.definition.steps[0].blocks[6].when.rules[0]], ["stage", "focus", { field: "answers.best_time_for_a_visit", operator: "equals", value: "morning" }]);
  const { publishWorkflow } = await import("../documents/workflows/publish.js"), good = (await store.readDocumentWorkflowVersion(orgId, id, 2) as Json).definition, bad = JSON.parse(JSON.stringify(good));
  bad.steps[0].sections[0].items[6].block.automation = "";
  await assert.rejects(publishWorkflow(ctx, id, { definition: bad, expected_version: 2 }), /not ready to publish\. Page 1 "Greeting", "To-do: call back"/);
  assert.equal(Number((await store.readDocumentWorkflow(orgId, id) as Json).current_version), 2, "nothing was published");
});

test("the documents gate knows a call script list or catalog request by its full route url (GP-705)", async () => {
  const { isCallScriptListRequest } = await import("../comms/calls/script-workflows.js");
  const q = { purpose: "call_script" };
  assert.equal(isCallScriptListRequest("/v1/documents/organizations/:orgId/workflows", q, undefined), true, "Fastify's route url carries the plugin prefix");
  assert.equal(isCallScriptListRequest("/v1/documents/organizations/:orgId/workflows", {}, q), true, "a new call script says so in its body");
  assert.equal(isCallScriptListRequest("/v1/documents/organizations/:orgId/catalog", q, undefined), true);
  assert.equal(isCallScriptListRequest("/organizations/:orgId/workflows", q, undefined), true);
  assert.equal(isCallScriptListRequest("/v1/documents/organizations/:orgId/workflows", {}, undefined), false, "Templates' workflows stay the Documents app's");
  assert.equal(isCallScriptListRequest("/v1/documents/organizations/:orgId/templates", q, undefined), false);
});
