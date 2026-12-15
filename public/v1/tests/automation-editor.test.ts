import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// The automation editor (docs/architecture/automation-editor.md): its flow (flow_template/automation_edit), the person's
// own conversation about one automation, and the agent's one tool, which fills the form and saves nothing.
const dir = await mkdtemp(path.join(os.tmpdir(), "automation-editor-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_automation_editor";
const person = (userId: string, permissions: Record<string, boolean> = { "*": true }) => ({ orgId: ORG, userId, role: permissions["*"] ? "owner" : "member", permissions, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const ENTRY = JSON.parse(await readFile(new URL("./fixtures/automation-edit-flow.json", import.meta.url), "utf8"));

test("the editor's flow: an agentic flow about one automation, its form a host widget with presets as data", async () => {
  await import("../src/app.js").catch(() => null);
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const parsed = flowDefinitionSchema.safeParse(ENTRY.definition);
  assert.ok(parsed.success, JSON.stringify((parsed as any).error?.issues));
  const agent = (parsed as any).data.agent;
  assert.equal(agent.subject, "automation");
  const widget = agent.widgets.find((entry: any) => entry.id === "automation");
  assert.equal(widget.source, "host");
  assert.ok(widget.config.presets.automations.length >= 3, "preset automations are data");
  assert.ok(widget.config.presets.triggers.some((entry: any) => entry.id === "enter"));
  // Every preset is a draft the agent's own check accepts.
  const { normalizeAutomationDraft } = await import("../automations/editor.js");
  for (const preset of widget.config.presets.automations) assert.deepEqual(normalizeAutomationDraft(preset).errors, [], preset.id);
  assert.doesNotMatch(JSON.stringify(ENTRY), /[–—]/, "flow copy has no dashes");
});

test("a draft is checked: action kinds, waits, conditions in the one contract, new-lead limits", async () => {
  const { normalizeAutomationDraft } = await import("../automations/editor.js");
  const good = normalizeAutomationDraft({ title: "Follow up", description: "Texts, then emails.", trigger: "enter", stop_on_reply: true, steps: [
    { wait: { value: 5, unit: "days" }, actions: [{ type: "text", text: "Hi {{contact.first_name}} — thanks" }] },
    { wait: { value: 2, unit: "days" }, conditions: { match: "all", rules: [{ field: "project.contacts.0.email", operator: "is_present" }] }, actions: [{ type: "email", subject: "Still there?", text: "Checking in." }] }
  ] });
  assert.deepEqual(good.errors, []);
  assert.equal(good.draft.steps[0]!.wait.value, 0, "entering runs the first step at once");
  assert.equal(good.draft.steps[0]!.actions[0]!.text, "Hi {{contact.first_name}}, thanks", "no dashes in what it writes");
  assert.equal(good.draft.stop_on_reply, true);
  const bad = normalizeAutomationDraft({ title: "x", trigger: "wait", steps: [{ wait: { value: 0 }, conditions: { match: "all", rules: [{ field: "project.tags", operator: "sounds_like", value: "x" }] }, actions: [{ type: "move_stage" }, { type: "email", subject: "" }] }] });
  assert.ok(bad.errors.some((error) => /type must be one of/.test(error)));
  assert.ok(bad.errors.some((error) => /needs a subject and text/.test(error)));
  assert.ok(bad.errors.some((error) => /trigger wait needs/.test(error)));
  assert.ok(bad.errors.some((error) => /operator|sounds_like/.test(error)), bad.errors.join("; "));
  const lead = normalizeAutomationDraft({ title: "New", trigger: "new_lead", all_stages: true, steps: [{ actions: [{ type: "todo", title: "Call" }] }, { wait: { value: 1, unit: "days" }, actions: [{ type: "todo", title: "Again" }] }] });
  assert.ok(lead.errors.some((error) => /runs once when the lead arrives/.test(error)));
  assert.equal(lead.draft.all_stages, false);
});

test("the conversation is the person's own, about one automation, for those who may change automations or see leads", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Automation editor" });
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "automation_edit", definition: ENTRY.definition, publish: true });
  const agentic = await import("../flows/agentic.js");
  const { thread, flow } = await agentic.ensureAgenticFlowConversation(owner, "automation_edit", { automation_key: "A-7K3Q" });
  assert.equal(thread.subject_id, "agentic-flow:automation_edit:owner.A-7K3Q");
  assert.equal(flow.agent.subject, "automation");
  const again = await agentic.ensureAgenticFlowConversation(owner, "automation_edit", { automation_key: "A-7K3Q" });
  assert.equal(again.thread.id, thread.id, "opening it again is the same conversation");
  const other = await agentic.ensureAgenticFlowConversation(person("someone"), "automation_edit", { automation_key: "A-7K3Q" });
  assert.notEqual(other.thread.id, thread.id, "never shared with someone else");
  await assert.rejects(() => agentic.ensureAgenticFlowConversation(owner, "automation_edit", { automation_key: "bad key!" }), /not valid/);

  const prompt = await agentic.agenticFlowConversationContext(owner, String(thread.subject_id));
  assert.match(prompt, /automation_editor_fill/);
  assert.match(prompt, /about the automation A-7K3Q: read it with automations_get/);
  assert.match(prompt, /this person's own, about this one automation/);
  assert.doesNotMatch(prompt, /shared by everyone in the company/);
  await assert.rejects(() => agentic.agenticFlowConversationContext(person("someone"), String(thread.subject_id)), /someone else's/);
  // Someone who may see leads gets their own, to ask about it read only; someone who may not, none.
  const viewer = person("viewer", { view_projects: true });
  const theirs = await agentic.ensureAgenticFlowConversation(viewer, "automation_edit", { automation_key: "A-7K3Q" });
  assert.equal(theirs.thread.subject_id, "agentic-flow:automation_edit:viewer.A-7K3Q");
  assert.match(await agentic.agenticFlowConversationContext(viewer, String(theirs.thread.subject_id)), /may look at ONE automation but not change it/);
  // Their opening asks questions; it offers nothing to create. An owner's is the flow's own.
  const opening = await agentic.agenticOpeningLines(viewer, "automation_edit", {}, ENTRY.definition.agent.opening);
  assert.match(opening[0].content, /Ask me anything about it/);
  assert.deepEqual(opening[0].suggested_replies, ["When does this run?", "Who does it affect?", "What does it send?"]);
  assert.deepEqual(opening[0].widgets, ["automation"], "the form still beside it");
  assert.deepEqual(await agentic.agenticOpeningLines(owner, "automation_edit", {}, ENTRY.definition.agent.opening), ENTRY.definition.agent.opening);
  await assert.rejects(() => agentic.agenticFlowConversationContext(viewer, String(thread.subject_id)), /someone else's/);
  await assert.rejects(() => agentic.agenticFlowConversationContext(person("nobody", { view_contacts: true }), "agentic-flow:automation_edit:nobody.A-7K3Q"), /Project access is required/);
  // Starting it from the global assistant is refused: it opens from the automation.
  const start = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_start")!;
  const refused: any = await start.execute(run(owner, "main"), { flow: "automation_edit" });
  assert.match(JSON.stringify(refused), /opens from that automation/);
});

test("automation_editor_fill hands the form a checked draft and saves nothing", async () => {
  await import("../src/app.js").catch(() => null);
  const { automationEditorTools } = await import("../automations/editor.js");
  const fill = automationEditorTools.find((tool) => tool.name === "automation_editor_fill")!;
  assert.equal(fill.permission, "manage_company_settings");
  const owner = person("owner");
  assert.match(String(fill.gate!(run(owner, "main"))), /only for the automation editor/);
  const subject = "agentic-flow:automation_edit:owner.new.tpl.stage.abc";
  const inEditor = run(owner, subject);
  assert.equal(fill.gate!(inEditor), true);
  // A read-only editor (the person may only look) is never filled, in the flow either.
  assert.match(String(fill.gate!({ ...run(owner, subject), input: { ui_context: { surface: "agentic_flow", ae_mode: "read_only" } } } as any)), /only for the automation editor/);
  const result: any = await fill.execute(inEditor, { title: "Text right away", description: "Texts new appointments.", trigger: "enter", steps: [{ actions: [{ type: "text", text: "Hi!" }] }], note: "I assumed a text." });
  assert.equal(result.ok, true);
  const draft = inEditor.renders.find((render: any) => render.type === "automation_draft");
  assert.equal(draft.draft.title, "Text right away");
  assert.equal(draft.note, "I assumed a text.");
  assert.ok(inEditor.renders.some((render: any) => render.type === "agentic_widget" && render.widget === "automation" && render.inline), "the form comes down to the reply");
  assert.equal(inEditor.changeLog.length, 0, "nothing is saved");
  const wrong = run(owner, subject);
  const refused: any = await fill.execute(wrong, { title: "x", trigger: "enter", steps: [{ actions: [{ type: "move_stage" }] }] });
  assert.ok(refused.error || refused.ok === false, JSON.stringify(refused));
  assert.equal(wrong.renders.length, 0);
});

test("a compact editor open on the page: the page's assistant may fill it (no widget render), never in read only", async () => {
  await import("../src/app.js").catch(() => null);
  const { automationEditorTools } = await import("../automations/editor.js");
  const fill = automationEditorTools.find((tool) => tool.name === "automation_editor_fill")!;
  const owner = person("owner");
  const panel = (editor: any) => ({ ...run(owner, "main"), input: { ui_context: { automation_editor: editor } } });
  assert.equal(fill.gate!(panel({ ae_compact: true, ae_mode: "new" })), true);
  assert.equal(fill.gate!(panel({ ae_compact: true, ae_mode: "edit" })), true);
  assert.match(String(fill.gate!(panel({ ae_compact: true, ae_mode: "read_only" }))), /only for the automation editor/);
  assert.match(String(fill.gate!(panel({ ae_mode: "new" }))), /only for the automation editor/, "only a compact editor says so");
  const turn = panel({ ae_compact: true, ae_mode: "new" });
  const result: any = await fill.execute(turn, { title: "Text right away", description: "Texts new appointments.", trigger: "enter", steps: [{ actions: [{ type: "text", text: "Hi!" }] }] });
  assert.equal(result.ok, true);
  assert.ok(turn.renders.some((render: any) => render.type === "automation_draft"));
  assert.ok(!turn.renders.some((render: any) => render.type === "agentic_widget"), "no flow widget in the page's assistant");
});

test("the page's assistant keeps what a compact editor says (ui_context automation_editor, bounded scalars)", async () => {
  const { parseUiContext } = await import("../assistant/api.js");
  const parsed: any = parseUiContext({ app: "portal.crm", automation_editor: { ae_compact: true, ae_mode: "new", ae_draft: "x".repeat(250), nested: { no: 1 }, ae_where: "Sales › Proposal" } });
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data.automation_editor, { ae_compact: true, ae_mode: "new", ae_where: "Sales › Proposal" });
  const routing: any = parseUiContext({ source_routing: { sr_source_id: "src_free", sr_revision: 7, sr_branches: "1. new: roof age is over 20 -> Insurance claim" } });
  assert.deepEqual(routing.data.source_routing, { sr_source_id: "src_free", sr_revision: 7, sr_branches: "1. new: roof age is over 20 -> Insurance claim" });
});
