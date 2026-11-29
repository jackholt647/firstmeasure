import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// Agentic flows (docs/architecture/flows.md, "Agentic flows (GP-317)", "Steps as widgets", GP-321): a flow's own steps
// and setup steps shown as widgets beside the agent, the conversation's flow run, and ensure rules in the prompt.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flow-steps-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_agentic_flow_steps";
const flags = { "apps.assistant": true, "platform.materials": true };
const person = (userId: string, permissions: Record<string, boolean>, role = "owner") => ({ orgId: ORG, userId, role, permissions, branchId: "default", organization: { data: {} }, user: { first_name: "Sam" },
  capabilities: { effectiveByKey: flags }, accessProfile: { roles: [], app_restrictions: [] } }) as any;
const toolRun = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

/** The example: a regular two-step flow made agentic, with the company-type setup step as a widget and services ensured. */
export const companyIntakeFlow = () => ({
  name: "Get to know the company", kind: "agentic", start: "roof",
  steps: [
    { id: "roof", title: "Roof type", next: "notes", blocks: [{ id: "kind", kind: "choice", key: "roof_kind", label: "What do you mostly put on?", options: [{ id: "shingle", label: "Shingles" }, { id: "metal", label: "Metal" }] }] },
    { id: "notes", title: "Anything else", blocks: [{ id: "n", kind: "ask", key: "notes", label: "Anything else we should know?" }] }
  ],
  agent: {
    title: "Get to know the company", instructions: "Learn what kind of company this is and the roofs it does.",
    opening: [{ content: "Hi! A few questions so the setup fits your business." }],
    widgets: [
      { id: "roof_step", label: "Roof type", source: "step", step: "roof", show_title: false },
      { id: "company_type", label: "Kind of company", source: "setup_step", setup_step: "company.type", show_title: false }
    ],
    ensure: ["company.services"]
  }
});

async function setup() {
  const storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: ORG, name: "Agentic Roofing" }).catch(() => {});
  await import("../assistant/capabilities.js");
  await enableExpandedPlatformFixture(ORG, flags);
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  return { flows: await import("../flows/service.js"), agentic: await import("../flows/agentic.js") };
}
const saveProfile = async (auth: any, input: Record<string, unknown>, key: string) => {
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  return invokeAction(userPublicationContext(auth, { mode: "command" }), { action: "company-profile.save", target: { scope: "organization", organizationId: ORG } }, input, { idempotencyKey: key });
};

test("the contract: a step widget names a step of the flow, a setup step widget its setup step", async () => {
  const { flows } = await setup();
  const issues = (definition: unknown) => { try { flows.parseFlow(definition); return []; } catch (error) { return ((error as any).details?.issues || []).map((issue: any) => issue.message); } };
  assert.deepEqual(issues(companyIntakeFlow()), []);
  const broken = companyIntakeFlow();
  broken.agent.widgets = [{ id: "gone", label: "Gone", source: "step", step: "nowhere" } as any, { id: "blank", label: "Blank", source: "setup_step" } as any];
  assert.deepEqual(issues(broken), ['Widget "gone" shows a step this flow does not have.', 'Widget "blank" needs the setup step it asks.']);
});

test("one run per conversation, steps answered out of order, ensure rules and setup steps in the prompt", async () => {
  const { flows, agentic } = await setup();
  const owner = person("owner", { "*": true });
  await flows.saveFlow(owner, { id: "company_intake", definition: companyIntakeFlow() });

  // The conversation starts the flow's run; opening it again finds the same run.
  const first: any = await agentic.ensureAgenticFlowConversation(owner, "company_intake");
  assert.match(first.run.id, /^flowrun_[0-9a-f]{32}$/);
  assert.deepEqual([first.run.status, first.run.step_id, first.run.answered], ["open", "roof", {}]);
  const again: any = await agentic.ensureAgenticFlowConversation(owner, "company_intake");
  assert.equal(again.run.id, first.run.id, "one run per conversation");
  assert.equal(again.thread.id, first.thread.id);
  const stored = await (await import("../flows/storage.js")).readRun(ORG, first.run.id);
  assert.deepEqual([stored!.source.kind, stored!.subject.thread_id, stored!.subject.conversation], ["agentic", first.thread.id, "agentic-flow:company_intake"]);

  // Setup steps: the widget's (company.type) and what ensure needs (company.services, which needs company.type first),
  // each with what draws it and the action that saves it. services has no widget of its own: the workspace gets one.
  assert.deepEqual(first.setup_steps.map((step: any) => [step.id, step.widget, step.answered, step.ensured]),
    [["company.type", "company_type", false, true], ["company.services", "setup_step.company.services", false, true]]);
  const type = first.setup_steps[0];
  assert.match(type.ui.module, /^\/libraries\/setup-steps\/company-profile\.js/);
  assert.deepEqual([type.options, type.writes, type.title.key], [{ part: "type" }, { action: "company-profile.save", target: "organization" }, "gx_step_company_type_title"]);
  assert.deepEqual(first.flow.agent.widgets.map((widget: any) => [widget.id, widget.source, widget.step || widget.setup_step, widget.show_title]),
    [["roof_step", "step", "roof", false], ["company_type", "setup_step", "company.type", false], ["setup_step.company.services", "setup_step", "company.services", false]]);

  // The prompt: ensure first, by widget, and nothing answered yet.
  const subject = "agentic-flow:company_intake";
  let prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /What kind of company are you\? \(company\.type\): NOT ANSWERED: ask it now with agentic_flow_show widget "company_type"/);
  assert.match(prompt, /\(company\.services\): NOT ANSWERED: ask it now with agentic_flow_show widget "setup_step\.company\.services"/);
  assert.match(prompt, /never send the person to another setup/);
  assert.match(prompt, /- roof_step: Roof type \(asks the step "Roof type"\)/);
  assert.match(prompt, /No step of this flow is answered yet\./);

  // A step answered out of order: the agent showed "Anything else" first. The run goes there and stays open (it is the
  // last step and an agentic run ends only with an outcome).
  let view: any = await flows.advanceRun(owner, first.run.id, { step_id: "notes", answers: { notes: "Mostly steep roofs" } });
  assert.deepEqual([view.run.status, view.run.step_id, view.run.answers.notes], ["open", "notes", "Mostly steep roofs"]);
  // Showing the roof step jumps there (nothing in between runs) and gives its blocks to draw.
  view = await flows.jumpRun(owner, first.run.id, { step_id: "roof" });
  assert.equal(view.step.id, "roof");
  assert.deepEqual(view.step.blocks.map((block: any) => [block.kind, block.key]), [["choice", "roof_kind"]]);
  // Answers are checked on the server as in any flow: a choice that is not an option is not kept.
  await assert.rejects(() => flows.advanceRun(owner, first.run.id, { step_id: "roof", answers: { roof_kind: "thatch" } }), /pick one of the choices/);
  view = await flows.advanceRun(owner, first.run.id, { step_id: "roof", answers: { roof_kind: "metal" } });
  assert.deepEqual([view.run.status, view.run.answers.roof_kind, view.run.answers.notes], ["open", "metal", "Mostly steep roofs"]);
  // The way it went is in its events.
  const events = await flows.runEvents(owner, first.run.id);
  assert.ok(events.some((event: any) => event.type === "jump" && event.data.via === "agentic" && event.step_id === "notes"));

  // A step not in the flow is refused.
  await assert.rejects(() => flows.advanceRun(owner, first.run.id, { step_id: "elsewhere", answers: {} }), /no step "elsewhere"/);

  // The prompt lists what was answered; the conversation answer too.
  prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /Answered so far in this flow:\n- Roof type: roof_kind = "metal"\n- Anything else: notes = "Mostly steep roofs"/);
  assert.match(prompt, /- roof_step: Roof type \(asks the step "Roof type", answered\)/);
  assert.deepEqual((await agentic.ensureAgenticFlowConversation(owner, "company_intake") as any).run.answered, { roof: { roof_kind: "metal" }, notes: { notes: "Mostly steep roofs" } });

  // The company type answered through its published action (as the widget saves it): listed as answered; services still asked.
  await saveProfile(owner, { company_type: "roofing_contractor" }, "agentic-type-1");
  prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /\(company\.type\): answered/);
  assert.match(prompt, /\(company\.services\): NOT ANSWERED/);
  assert.match(prompt, /- company_type: Kind of company \(asks the setup step company\.type, answered\)/);

  // agentic_flow_show: a question widget is shown with what it asks; something that is not a widget is refused.
  const show = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_show")!;
  const turn = toolRun(owner, subject);
  assert.deepEqual(await show.execute(turn, { widget: "company_type" }), { ok: true, shown: "company_type", asks_setup_step: "company.type", answered: true });
  assert.deepEqual(await show.execute(turn, { widget: "setup_step.company.services" }), { ok: true, shown: "setup_step.company.services", asks_setup_step: "company.services", answered: false });
  assert.deepEqual(await show.execute(turn, { widget: "roof_step" }), { ok: true, shown: "roof_step", asks_step: "roof" });
  assert.match(JSON.stringify(await show.execute(turn, { widget: "nope" })), /not one of this flow's widgets/);
  assert.deepEqual(turn.renders.map((render: any) => [render.type, render.widget, render.open]),
    [["agentic_widget", "company_type", true], ["agentic_widget", "setup_step.company.services", true], ["agentic_widget", "roof_step", true]]);

  // Someone who may not answer the company steps is never asked them; they get their own run.
  const rep = person("rep", { manage_projects: true, view_projects: true }, "member");
  const theirs: any = await agentic.ensureAgenticFlowConversation(rep, "company_intake");
  assert.deepEqual(theirs.setup_steps, []);
  assert.notEqual(theirs.run.id, first.run.id);
  assert.doesNotMatch(await agentic.agenticFlowConversationContext(rep, subject), /company\.type/);
  assert.match(JSON.stringify(await show.execute(toolRun(rep, subject), { widget: "company_type" })), /does not answer/);
});

test("a regular flow still answers only the step it is on", async () => {
  const { flows } = await setup();
  const owner = person("owner2", { "*": true });
  const regular = companyIntakeFlow() as any;
  regular.kind = "workflow"; delete regular.agent;
  await flows.saveFlow(owner, { id: "company_intake_regular", definition: regular });
  const view: any = await flows.startRun(owner, { flow_id: "company_intake_regular" });
  await assert.rejects(() => flows.advanceRun(owner, view.run.id, { step_id: "notes", answers: { notes: "x" } }), /on another step/);
  const done: any = await flows.advanceRun(owner, (await flows.advanceRun(owner, view.run.id, { step_id: "roof", answers: { roof_kind: "metal" } })).run.id, { step_id: "notes", answers: { notes: "x" } });
  assert.equal(done.run.status, "done", "its last step ends it");
});
