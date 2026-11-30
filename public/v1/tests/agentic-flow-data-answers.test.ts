import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// Answers from the data (GP-356, docs/architecture/flows.md "Answers from the data"): an agentic flow whose steps say
// what the agent says answers a tapped reply and a finished question widget with no model call; typed text, and a step
// with no `say`, go to the model.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flow-data-answers-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_agentic_data_answers";
const flags = { "apps.assistant": true, "platform.materials": true };
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", organization: { data: {} }, user: { first_name: "Sam" },
  capabilities: { effectiveByKey: flags }, accessProfile: { roles: [], app_restrictions: [] } } as any;
const SUBJECT = "agentic-flow:data_setup";
const turn = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: SUBJECT, input: {}, scratch: { threadSubjectId: SUBJECT }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const said = (renders: unknown[]) => ({ role: "assistant", data: { renders } });
const shape = (run: any) => run.renders.map((render: any) => [render.type, render.widget || (render.suggested_replies || []).join("|"), render.open ? "open" : render.close ? "close" : ""]);

const flow = () => ({
  name: "Data setup", kind: "agentic", start: "company",
  steps: [
    { id: "company", title: "The company", blocks: [], next: "gutters",
      agent: { say: ["First, what kind of company are you?"], widgets: ["company_type", "company_services"], done: ["Thanks, that's the company."] } },
    // Skipped for a roofer: its `when` reads the company profile.
    { id: "gutters", title: "Gutters", blocks: [], next: "roof",
      agent: { say: ["Do you install guards too?"], when: { read: "company-profile.profile", conditions: { company_type: "gutter_contractor" } } } },
    { id: "roof", title: "Roof", next: "tour", blocks: [{ id: "kind", kind: "choice", key: "roof_kind", label: "What do you mostly put on?", options: [{ id: "shingle", label: "Shingles" }, { id: "metal", label: "Metal" }] }],
      agent: { say: ["What do you mostly put on?"], widgets: ["roof_step"] } },
    { id: "tour", title: "Tour", blocks: [], next: "views",
      agent: { say: ["Want a quick tour?"], composer_placeholder: "Or ask me anything...", replies: [{ label: "Show me", say: ["Here it is."], open: "tour_card" }, { label: "Skip it", say: ["Sure."], next: true }, { label: "Tell me more" }] } },
    // No `say`: the model's.
    { id: "views", title: "Views", blocks: [], agent: { say: [], instructions: "Ask which views they want." } }
  ],
  agent: {
    title: "Data setup", instructions: "Set them up.",
    opening: [{ content: "Hi! Let's set you up." }, { content: "It takes a minute.", suggested_replies: ["Let's start"] }],
    widgets: [
      { id: "company_type", label: "Kind of company", source: "setup_step", setup_step: "company.type", show_title: false },
      { id: "company_services", label: "Your work", source: "setup_step", setup_step: "company.services", show_title: false, ask: "And what work do you do?" },
      { id: "roof_step", label: "Roof type", source: "step", step: "roof", show_title: false },
      { id: "tour_card", label: "Tour", source: "platform", widget: "tour" }
    ]
  }
});

async function setup() {
  const storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: ORG, name: "Data Roofing" }).catch(() => {});
  await import("../assistant/capabilities.js");
  await enableExpandedPlatformFixture(ORG, flags);
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  return { flows: await import("../flows/service.js"), agentic: await import("../flows/agentic.js") };
}
const saveProfile = async (input: Record<string, unknown>, key: string) => {
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  return invokeAction(userPublicationContext(owner, { mode: "command" }), { action: "company-profile.save", target: { scope: "organization", organizationId: ORG } }, input, { idempotencyKey: key });
};

test("the contract: a reply opens only a widget the flow declares", async () => {
  const { flows } = await setup();
  const broken = flow() as any;
  broken.steps[3].agent.replies[0].open = "nowhere";
  assert.throws(() => flows.parseFlow(broken), (error: any) => (error.details?.issues || []).some((issue: any) => issue.message === '"nowhere" is not one of this flow\'s widgets.'));
  assert.doesNotThrow(() => flows.parseFlow(flow()));
});

test("taps and finished widgets are answered from the flow's data; typed text and steps without say go to the model", async () => {
  const { flows, agentic } = await setup();
  await flows.saveFlow(owner, { id: "data_setup", definition: flow() });
  const conversation: any = await agentic.ensureAgenticFlowConversation(owner, "data_setup");
  const storage = await import("../agents/storage.js");
  const opening = (await storage.listAgentMessages("assistant", ORG, String(conversation.thread.id))).at(-1) as any;

  // Typed text, or a question, is the model's.
  assert.equal(await agentic.agenticFlowPresetReply(turn(), "We do roofs and gutters", opening), null);
  assert.equal(await agentic.agenticFlowPresetReply(turn(), "Let's start?", opening), null);

  // The opening's reply enters the first step: its say, its first question opened.
  let run = turn();
  let answer = await agentic.agenticFlowPresetReply(run, "Let's start", opening);
  assert.equal(answer?.content, "First, what kind of company are you?");
  assert.deepEqual(shape(run), [["agentic_widget", "company_type", "open"], ["reply_options", "", ""]]);

  // Its widget's Done says the answer before the answer is saved: not answered, so the model's.
  const asked = said(run.renders);
  assert.equal(await agentic.agenticFlowPresetReply(turn(), "Roofing contractor", asked), null);
  // Saved: the step's next question, asked with its `ask`, and the finished widget closes.
  await saveProfile({ company_type: "roofing_contractor" }, "data-type");
  // (Entering the step now, its say would ask what is answered: the open question is asked instead.)
  assert.equal((await agentic.agenticFlowPresetReply(turn(), "Let's start", opening))?.content, "And what work do you do?");
  run = turn();
  answer = await agentic.agenticFlowPresetReply(run, "Roofing contractor", asked);
  assert.equal(answer?.content, "Got it.\n\nAnd what work do you do?");
  assert.deepEqual(shape(run).slice(0, 2), [["agentic_widget", "company_type", "close"], ["agentic_widget", "company_services", "open"]]);

  // The step's last question: its `done`, then the next step that applies (gutters is not for a roofer).
  await saveProfile({ services: ["roof_replacement"] }, "data-services");
  const services = said(run.renders);
  run = turn();
  answer = await agentic.agenticFlowPresetReply(run, "Roof replacement", services);
  assert.equal(answer?.content, "Got it.\n\nThanks, that's the company.\n\nWhat do you mostly put on?");
  assert.deepEqual(shape(run).slice(0, 2), [["agentic_widget", "company_services", "close"], ["agentic_widget", "roof_step", "open"]]);

  // A step widget answered on the flow's run, then a step with replies.
  const roof = said(run.renders);
  await flows.advanceRun(owner, conversation.run.id, { step_id: "roof", answers: { roof_kind: "metal" } });
  run = turn();
  answer = await agentic.agenticFlowPresetReply(run, "Metal", roof);
  assert.equal(answer?.content, "Got it.\n\nWant a quick tour?");
  const tour = said(run.renders);
  assert.deepEqual(run.renders.at(-1), { type: "reply_options", composer_placeholder: "Or ask me anything...", suggested_replies: ["Show me", "Skip it", "Tell me more"] });

  // A reply that opens a widget; one with no answer of its own is the model's.
  run = turn();
  assert.equal((await agentic.agenticFlowPresetReply(run, "Show me", tour))?.content, "Here it is.");
  assert.deepEqual(shape(run), [["agentic_widget", "tour_card", "open"]]);
  assert.equal(await agentic.agenticFlowPresetReply(turn(), "Tell me more", tour), null);
  // `next` goes on to a step without `say`: the model answers the whole turn.
  run = turn();
  assert.equal(await agentic.agenticFlowPresetReply(run, "Skip it", tour), null);
  assert.deepEqual(run.renders, [], "renders of an answer it could not finish are dropped");

  // Opened again, the opening's reply skips everything answered.
  run = turn();
  assert.equal((await agentic.agenticFlowPresetReply(run, "Let's start", opening))?.content, "Want a quick tour?");
});

test("a flow whose steps say nothing is the model's (as before GP-356)", async () => {
  const { flows, agentic } = await setup();
  const silent = flow() as any;
  for (const step of silent.steps) { step.agent.say = []; delete step.agent.replies; }
  await flows.saveFlow(owner, { id: "silent_setup", definition: silent });
  const run = { ...turn(), subjectId: "agentic-flow:silent_setup", scratch: { threadSubjectId: "agentic-flow:silent_setup" } };
  assert.equal(await agentic.agenticFlowPresetReply(run, "Let's start", { role: "assistant", data: { source: "agentic_flow_opening", suggested_replies: ["Let's start"] } }), null);
});
