import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// GP-709: a document workflow opened in Templates › Workflows is an agentic workspace (the agentic flow workflow_edit,
// documents/workflows/workflow-flow.ts), as templates and call scripts are: one conversation per workflow, whose agent
// reads the workflow and writes it as the workflow's draft, which the open editor follows until it is published.

type Json = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "workflow-edit-flow-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", CONFIG_LIBRARY_SOURCE: "snapshot" });
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const page = (id: string, title: string, items: Json[]) => ({ id: `st_${id}`, title, audience: ["internal"], sections: [{ id: `sec_${id}`, items }] });

test("the workflow agent reads and writes the open workflow as its draft, only in the workflow's workspace", async () => {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session) as any, orgId = ctx.orgId;
  // Workflows are authored with documents.workflow_authoring (a sandbox's plan decides it; here it is on).
  const resolution = await (await import("../platform/capabilities.js")).effectiveCapabilities(orgId, ctx.userId);
  ctx.capabilities = { ...resolution, effectiveByKey: { ...resolution.effectiveByKey, "documents.workflow_authoring": true } };
  const store = await import("../documents/storage.js"), flow = await import("../documents/workflows/workflow-flow.js");
  const { agenticSubject, agenticAbout, agenticOpeningLines } = await import("../flows/agentic.js");
  const { agentSchema } = await import("../flows/contracts.js") as Json;

  const definition = { schema_version: 1, name: "Roof proposal", contract: { params: {}, outputs: {} }, steps: [page("work", "Work", [{ kind: "text", writes: "params.scope", label: "What does the job cover?" }])] };
  const created = await store.createDocumentWorkflow(orgId, { name: "Roof proposal", definition }, ctx) as Json;
  const id = String(created.id);

  // The conversation is one per workflow, about that workflow.
  assert.equal(agentSchema.shape.subject.safeParse("workflow").success, true);
  const about = { agent: { subject: "workflow", widgets: [], ensure: [], opening: [] } } as any;
  assert.equal(agenticSubject(about, "workflow_edit", { workflow_id: id } as any), `agentic-flow:workflow_edit:${id}`);
  assert.deepEqual(agenticAbout(about, id), { workflow_id: id });

  // It opens saying what the workflow is.
  const opening = await agenticOpeningLines(ctx, "workflow_edit", { workflow_id: id } as any, [{ content: "data" }] as any) as Json[];
  assert.match(String(opening[0]!.content), /This is Roof proposal\./);

  const run = (subject: string) => ({ ctx, orgId, subjectId: subject, scratch: { threadSubjectId: subject }, settings: {}, changeLog: [], renders: [], actions: [] }) as any;
  const inWorkspace = run(`${flow.WORKFLOW_EDIT_SUBJECT}${id}`), elsewhere = run("thread_dock");
  const tool = (name: string) => flow.workflowEditTools.find((entry) => entry.name === name)!;
  // Anywhere else it is told which workflow; with the person's actions off it changes nothing.
  assert.match(String((await tool("workflow_read").execute(elsewhere, {}) as Json).error || JSON.stringify(await tool("workflow_read").execute(elsewhere, {}))), /Say which workflow: .*Roof proposal/);
  assert.equal((await tool("workflow_read").execute(elsewhere, { workflow: "roof proposal" }) as Json).name, "Roof proposal");
  assert.notEqual(tool("workflow_write").gate!({ ...elsewhere, settings: { allow_actions: false } }), true);
  assert.equal(tool("workflow_write").gate!(inWorkspace), true);

  const read = await tool("workflow_read").execute(inWorkspace, {}) as Json;
  assert.deepEqual([read.name, read.unpublished_changes, read.pages.length], ["Roof proposal", false, 1]);
  assert.ok(read.item_kinds.some((kind: Json) => kind.id === "signature"), "it is told the item kinds");

  const refused = await tool("workflow_write").execute(inWorkspace, { definition: JSON.stringify({ ...definition, steps: "none" }) }) as Json;
  assert.equal(refused.ok, false, "an invalid definition is refused with what to fix");
  assert.ok(refused.errors.length);

  const next = { ...definition, steps: [...definition.steps, page("sign", "Sign", [{ kind: "signature", writes: "outputs.signature", label: "Sign here" }])] };
  const written = await tool("workflow_write").execute(inWorkspace, { definition: JSON.stringify(next), summary: "Added a signature page" }) as Json;
  assert.deepEqual([written.ok, written.pages], [true, 2]);
  const saved = await store.readDocumentWorkflow(orgId, id) as Json;
  assert.deepEqual([saved.draft.by, saved.draft.definition.steps.length], ["agent", 2], "kept as the draft the editor follows");
  assert.equal(Number(saved.current_version), 1, "nothing is published by the agent");
  assert.match(await flow.workflowContext(ctx, id), /"Roof proposal".*2 page\(s\).*with changes not published yet.*Sign here/s);

  assert.deepEqual(await tool("workflow_rename").execute(inWorkspace, { name: "Roof proposal with signing" }), { ok: true, name: "Roof proposal with signing" });
  assert.equal((await store.readDocumentWorkflow(orgId, id) as Json).name, "Roof proposal with signing");

  // Words, a picture and how it is shown are changed the same way (GP-746); what only a call can do is refused.
  const change = (changes: Json[]) => tool("workflow_change").execute(inWorkspace, { changes }) as Promise<Json>, page1 = (await tool("workflow_read").execute(inWorkspace, {}) as Json).pages[0];
  const added = await change([{ op: "add", before: page1.sections[0].lines[0].id, lines: [{ say: "Walk the roof first.", heading: "Before you start" }, { picture: "https://example.com/roof.png", width: "half" }] }, { op: "set_layout", layout: "long" }]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const now = await tool("workflow_read").execute(inWorkspace, { detail: "full" }) as Json;
  assert.deepEqual([now.layout, now.pages[0].sections[0].lines.map(({ id: _id, ...line }: Json) => line)], ["long", [{ say: "Walk the roof first.", heading: "Before you start" }, { picture: "https://example.com/roof.png", width: "half" }, { kind: "text", writes: "params.scope", label: "What does the job cover?" }]]);
  assert.equal(now.definition.steps[0].sections[0].items[0].kind, "say");
  assert.match(await flow.workflowContext(ctx, id), /as one long page.*heading "Before you start" over "Walk the roof first\."/s);
  assert.match(JSON.stringify(await change([{ op: "add", page: page1.id, do: "work.createTodo.v1", input: { title: "x" } }])), /Only a call script/);
  assert.match(JSON.stringify((await change([{ op: "add", page: "st_sign", note: "Ours" }, { op: "set_page", page: "st_sign", values: { audience: ["customer"] } }])).errors), /for your team only/);
  const doing = { ...now.definition, steps: [{ id: "a", title: "First", items: [{ kind: "block", block: { kind: "action", automation: "work.createTodo.v1" } }] }] };
  assert.match(JSON.stringify((await tool("workflow_write").execute(inWorkspace, { definition: JSON.stringify(doing) }) as Json).errors), /only a call script can/);
  await assert.rejects((await import("../documents/workflows/publish.js")).publishWorkflow(ctx, id, { definition: doing, expected_version: 1 }), /only a call script can/);

  // A call script is not a document workflow: it has its own workspace.
  const script = await store.createDocumentWorkflow(orgId, { purpose: "call_script", name: "First call", definition }, ctx) as Json;
  await assert.rejects(flow.readWorkflowForEditing(orgId, String(script.id)));
});
