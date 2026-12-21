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
