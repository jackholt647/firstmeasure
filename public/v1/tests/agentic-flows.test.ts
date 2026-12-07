import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Agentic flows (GP-317, docs/architecture/flows.md "Agentic flows") and the proposal builder's tools.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flows-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_agentic_flows";
const person = (userId: string) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.documents": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
// The library entry's definition (flow_template/proposal_generate), saved here as the organization's own copy.
const ENTRY = new URL("./fixtures/proposal-generate-flow.json", import.meta.url);

test("the agentic flow contract: an agent only on kind agentic, and only widgets it declares", async () => {
  await import("../src/app.js").catch(() => null);
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const entry = JSON.parse(await readFile(ENTRY, "utf8"));
  assert.ok(flowDefinitionSchema.safeParse(entry.definition).success);
  const broken = structuredClone(entry.definition);
  broken.agent.open = "nowhere";
  broken.steps[0].agent.widgets = ["missing"];
  broken.agent.widgets.push({ ...broken.agent.widgets[0] });
  const issues = (flowDefinitionSchema.safeParse(broken) as any).error.issues.map((issue: any) => issue.message);
  assert.ok(issues.includes('"nowhere" is not one of this flow\'s widgets.'));
  assert.ok(issues.includes('"missing" is not one of this flow\'s widgets.'));
  assert.ok(issues.includes('Widget "measurements" is declared twice.'));
  const workflow = { ...structuredClone(entry.definition), kind: "workflow" };
  assert.ok((flowDefinitionSchema.safeParse(workflow) as any).error.issues.some((issue: any) => issue.message === "Only an agentic flow has an agent."));
  const { agent: _agent, ...agentless } = structuredClone(entry.definition);
  assert.ok((flowDefinitionSchema.safeParse(agentless) as any).error.issues.some((issue: any) => /needs its agent/.test(issue.message)));
});

test("GP-327: the agentic appointments setup: guided step widgets name their setup and step, and the prompt says what each is", async () => {
  await import("../src/app.js").catch(() => null);
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  // The library entry's data (flow_template/appointments_setup), as saved on dev.
  const entry = JSON.parse(await readFile(new URL("./fixtures/appointments-setup-flow.json", import.meta.url), "utf8"));
  const parsed = flowDefinitionSchema.safeParse(entry.definition);
  assert.ok(parsed.success, JSON.stringify((parsed as any).error?.issues));
  assert.deepEqual((parsed as any).data.metadata.launch_points, ["appointments.setup"]);
  const guided = (parsed as any).data.agent.widgets.filter((widget: any) => widget.source === "guided_step");
  assert.deepEqual(guided.map((widget: any) => widget.config.step), ["types", "types_texting", "types_done"]);
  assert.equal(guided.at(-1).config.complete, true, "the finish completes the setup");
  const broken = structuredClone(entry.definition);
  delete broken.agent.widgets.find((widget: any) => widget.id === "appointment_types").config.step;
  const issues = (flowDefinitionSchema.safeParse(broken) as any).error.issues.map((issue: any) => issue.message);
  assert.ok(issues.includes('Widget "appointment_types" needs the guided setup and its step it shows (config.experience, config.step).'));

  const platform = await import("../platform/storage.js");
  const org = "org_agentic_appointments";
  await platform.createOrganization({ id: org, name: "Agentic appointments" });
  const owner = { ...person("owner"), orgId: org, capabilities: { effectiveByKey: { "apps.assistant": true, "platform.scheduling": true } } } as any;
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "appointments_setup", definition: entry.definition, publish: true });
  const agentic = await import("../flows/agentic.js");
  const { thread, flow, run: flowRun } = await agentic.ensureAgenticFlowConversation(owner, "appointments_setup", {});
  assert.equal(thread.subject_id, "agentic-flow:appointments_setup");
  assert.equal(flowRun, null, "no step widgets: no flow run");
  assert.ok(flow.agent.widgets.some((widget: any) => widget.id === "appointments_finish" && widget.source === "guided_step"));
  const prompt = await agentic.agenticFlowConversationContext(owner, String(thread.subject_id));
  assert.match(prompt, /- appointment_types: Each kind: .*\(a page of the setup appointments\.setup\)/);
  assert.match(prompt, /- appointments_finish: Finish: .*\(a page of the setup appointments\.setup; its Done finishes the setup\)/);
  assert.match(prompt, /Never save appointment types yourself/);
  // GP-371: the prompt has no em or en dash, tells the model not to write one, and one it writes anyway becomes a comma.
  assert.doesNotMatch(prompt, /[\u2013\u2014]/);
  assert.match(prompt, /Never use em dashes or en dashes/);
  const { requireAgentDefinition } = await import("../agents/registry.js");
  const finish = requireAgentDefinition("assistant").finishReply!;
  assert.equal(finish(run(owner, String(thread.subject_id)), "Thanks \u2014 I've got that you do re-roofs."), "Thanks, I've got that you do re-roofs.");
  assert.equal(finish(run(owner, "material-calculations"), "Thanks \u2014 noted."), "Thanks \u2014 noted.");
});

test("GP-334: the agentic leads setup asks the lead setup steps in order, and an answer that settles the rest leaves them answered", async () => {
  await import("../src/app.js").catch(() => null);
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  // The library entry's data (flow_template/leads_setup), as saved on dev; its setup steps as put on dev.
  const entry = JSON.parse(await readFile(new URL("./fixtures/leads-setup-flow.json", import.meta.url), "utf8"));
  const library = JSON.parse(await readFile(new URL("./fixtures/leads-setup-library.json", import.meta.url), "utf8"));
  const parsed = flowDefinitionSchema.safeParse(entry.definition);
  assert.ok(parsed.success, JSON.stringify((parsed as any).error?.issues));
  assert.deepEqual((parsed as any).data.metadata.launch_points, ["leads.setup"]);
  const order = ["leads.sources", "leads.contact", "leads.answering", "leads.no_answer", "leads.approach", "leads.questions", "leads.script", "leads.phone", "leads.new_menu"];
  const setupWidgets = (parsed as any).data.agent.widgets.filter((widget: any) => widget.source === "setup_step");
  assert.deepEqual(setupWidgets.map((widget: any) => widget.setup_step), order, "one setup step widget per lead question");
  // GP-337: the CRM's setup goes on past new leads: bringing leads in, its views, and its automations in a mini hub.
  assert.deepEqual((parsed as any).data.steps.map((step: any) => step.id), ["sources", "lead_import", "contact", "first_call", "phone", "new_menu", "views", "automations"]);
  assert.deepEqual((parsed as any).data.steps.find((step: any) => step.id === "automations").agent.widgets, ["automations"]);
  assert.equal((parsed as any).data.agent.widgets.find((widget: any) => widget.id === "automations").source, "automations");
  assert.equal(flowDefinitionSchema.safeParse({ ...entry.definition, agent: { ...entry.definition.agent, widgets: [{ id: "x", label: "X", source: "nowhere" }] } }).success, false);

  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  initializePublication();
  const { registerSetupStepForTests } = await import("../guided-experiences/setup-steps.js");
  for (const step of library.setup_step) registerSetupStepForTests(step);
  const platform = await import("../platform/storage.js");
  const org = "org_agentic_leads";
  await platform.createOrganization({ id: org, name: "Agentic leads" });
  const owner = { ...person("owner"), orgId: org, capabilities: { effectiveByKey: { "apps.assistant": true, "platform.crm": true } } } as any;
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "leads_setup", definition: entry.definition, publish: true });
  const agentic = await import("../flows/agentic.js");
  const { thread } = await agentic.ensureAgenticFlowConversation(owner, "leads_setup", {});
  const subject = String(thread.subject_id);
  // Nothing answered: every step is asked, in the setup's order, each by its own widget.
  let prompt = await agentic.agenticFlowConversationContext(owner, subject);
  const asked = [...prompt.matchAll(/\((leads\.[a-z_]+)\): NOT ANSWERED: ask it now with agentic_flow_show widget "([a-z_]+)"/g)];
  assert.deepEqual(asked.map((match) => match[1]), order);
  assert.equal(asked[1]![2], "lead_contact");
  assert.match(prompt, /never call leads\.setup\.save/);
  assert.match(prompt, /- automations: Automations: .*\(their automations as CRM settings › Automations shows them/);
  // Straight onto the board: no script, so who answers, the first call, the script and texts and calls are settled.
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const target = { scope: "organization", organizationId: org } as const;
  for (const [key, input] of [["sources", { part: "sources", sources: ["phone"] }], ["contact", { part: "contact", method: "none" }]] as const)
    await invokeAction(userPublicationContext(owner, { mode: "command" }), { action: "leads.setup.save", target }, input, { idempotencyKey: `leads-${key}` });
  prompt = await agentic.agenticFlowConversationContext(owner, subject);
  const open = [...prompt.matchAll(/\((leads\.[a-z_]+)\): NOT ANSWERED/g)].map((match) => match[1]);
  assert.deepEqual(open, ["leads.new_menu"]);
});

test("Generate Proposal: its conversation, its prompt, the shingle roof answered at once, send and present", async () => {
  await import("../assistant/capabilities.js");
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Agentic flows" });
  // The organization's price book over the market one, as every organization has (its roof replacement assembly).
  await (await import("../pricebook/storage.js")).getOrganizationPricebook(ORG);
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  const entry = JSON.parse(await readFile(ENTRY, "utf8"));
  await saveFlow(owner, { id: "proposal_generate", definition: entry.definition, publish: true });
  const { saveDocumentInstance } = await import("../documents/storage.js");
  const measurements = { roofSquares: 28.4, wastePercent: 10, eavesLf: 140, rakesLf: 96, ridgesLf: 44, hipsLf: 0, valleyLf: 22, pipeBootsEa: 3 };
  await saveDocumentInstance(ORG, "doc_proposal_1", { id: "doc_proposal_1", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1,
    params: { measurements, scope_pieces: [{ id: "piece_roof_replacement", template_id: "roof_replacement", name: "Roof Replacement" }], scope_items: [] } }, { createOnly: true });

  const agentic = await import("../flows/agentic.js");
  await assert.rejects(agentic.ensureAgenticFlowConversation(owner, "proposal_generate", {}), /works on a document/);
  const { thread, flow } = await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_proposal_1" });
  assert.equal(thread.subject_id, "agentic-flow:proposal_generate:doc_proposal_1");
  assert.equal(flow.agent?.title, "Generate Proposal");
  assert.deepEqual(flow.steps.map((step) => step.id), ["measurements", "generate", "deliver"]);
  const storage = await import("../agents/storage.js");
  const [pulled, opening] = (await storage.listAgentMessages("assistant", ORG, String(thread.id))).slice(-2) as any[];
  assert.equal(pulled.content, "I pulled in the measurements for your project.");
  assert.deepEqual(pulled.data.renders, [{ type: "agentic_widget", widget: "measurements", inline: true }]);
  assert.equal(opening.content, "What kind of roof are we installing?");
  assert.ok(opening.data.suggested_replies.includes("Shingles"));
  // Opened again: the same conversation, not a second opening.
  const again = await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_proposal_1" });
  assert.equal(again.thread.id, thread.id);
  assert.equal((await storage.listAgentMessages("assistant", ORG, String(thread.id))).length, 2);

  const subject = String(thread.subject_id);
  const prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /## Generate Proposal \(an agentic flow\)/);
  assert.match(prompt, /about the document doc_proposal_1/);
  assert.match(prompt, /1\. Confirm the measurements: .*\(widgets: measurements\)/);
  assert.match(prompt, /- send: Send: /);
  assert.equal(await agentic.agenticFlowConversationContext(owner, "material-calculations"), "");

  // agentic_flow_show refuses a widget the flow does not have.
  const show = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_show")!;
  const shown = run(owner, subject);
  assert.match(JSON.stringify(await show.execute(shown, { widget: "nope" }, "k1")), /not one of this flow's widgets/);
  await show.execute(shown, { widget: "preview", inline: true, rows: [{ label: "Total", value: "$1" }] }, "k2");
  assert.deepEqual(shown.renders, [{ type: "agentic_widget", widget: "preview", open: true, inline: true, rows: [{ label: "Total", value: "$1" }] }]);

  await import("../documents/proposal-assistant.js");
  // Not one of the offered replies: the model answers.
  assert.equal(await agentic.agenticFlowPresetReply(run(owner, subject), "Make it fancy", opening), null);
  const tapped = run(owner, subject);
  const answer = await agentic.agenticFlowPresetReply(tapped, "Shingles", opening);
  assert.ok(answer);
  const { readDocumentInstance } = await import("../documents/storage.js");
  const generated = await readDocumentInstance(ORG, "doc_proposal_1");
  const items = (generated.params as any).scope_items as any[];
  // The organization's price book priced it: the preview opens with the total, and the next replies are send / present.
  assert.match(answer.content, /^Here's your proposal: \d+ lines, \$[\d,.]+\. What do you think\?$/);
  assert.ok(items.length > 0);
  assert.equal(items[0].scope_template_id, "roof_replacement");
  assert.equal((generated.params as any).scope_generated_from, JSON.stringify(Object.keys(measurements).sort().map((key) => [key, (measurements as any)[key]])));
  assert.deepEqual(tapped.renders.map((render: any) => [render.type, render.widget || ""]), [["agentic_widget", "preview"], ["reply_options", ""]]);
  assert.ok(tapped.renders[1].suggested_replies.includes("Looks good, send it to the customer"));
  // A draft with no roof area says why and shows the measurements.
  await saveDocumentInstance(ORG, "doc_proposal_2", { id: "doc_proposal_2", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1, params: { measurements: {} } }, { createOnly: true });
  const empty = run(owner, "agentic-flow:proposal_generate:doc_proposal_2");
  const refused = await agentic.agenticFlowPresetReply(empty, "Shingles", opening);
  assert.match(refused!.content, /^I couldn't generate it yet: This proposal has no roof area yet/);
  assert.equal(empty.renders[0].widget, "measurements");
  const sending = run(owner, subject);
  const send = await agentic.agenticFlowPresetReply(sending, "Looks good, send it to the customer", { role: "assistant", data: { renders: [{ type: "reply_options", suggested_replies: ["Looks good, send it to the customer"] }] } });
  // The first send asks the company's usual payment schedule first (GP-393, tests/proposal-delivery.test.ts).
  assert.match(send!.content, /What's your usual payment schedule\?/);
  assert.ok(sending.renders.find((render: any) => render.type === "reply_options").suggested_replies.includes("50/50"));

  // The tools read and change the draft named by the conversation.
  const { proposalBuilderTools } = await import("../documents/proposal-assistant.js");
  const tool = (name: string) => proposalBuilderTools.find((entry) => entry.name === name)!;
  const read = await tool("proposal_builder_read").execute(run(owner, subject), {}, "r1") as any;
  assert.equal(read.measurements[0].label, "Roof area");
  assert.equal(read.measurements[0].value, 28.4);
  const changed = await tool("proposal_builder_measurements").execute(run(owner, subject), { values: { roofSquares: 31, bogus: 4 } }, "w1") as any;
  assert.equal(changed.measurements[0].value, 31);
  assert.equal(((await readDocumentInstance(ORG, "doc_proposal_1")).params as any).measurements.roofSquares, 31);
  const added = await tool("proposal_builder_lines").execute(run(owner, subject), { add: [{ name: "Skylight", quantity: 1, unit_price: 450 }] }, "w2") as any;
  assert.ok(added.ok);
  const lines = await tool("proposal_builder_read").execute(run(owner, subject), {}, "r2") as any;
  const skylight = lines.line_items.find((line: any) => line.name === "Skylight");
  assert.equal(skylight.unit_price, 450);
  const removed = await tool("proposal_builder_lines").execute(run(owner, subject), { changes: [{ line_id: skylight.id, remove: true }, { line_id: "nope" }] }, "w3") as any;
  assert.deepEqual(removed.not_found, ["nope"]);
  assert.ok(!(await tool("proposal_builder_read").execute(run(owner, subject), {}, "r3") as any).line_items.some((line: any) => line.name === "Skylight"));
  // Squares are bought whole: a line added in squares rounds up (GP-328).
  await tool("proposal_builder_lines").execute(run(owner, subject), { add: [{ name: "Low slope patch", quantity: 2.1, unit: "sq", unit_price: 100 }] }, "w4");
  assert.equal((await tool("proposal_builder_read").execute(run(owner, subject), {}, "r4") as any).line_items.find((line: any) => line.name === "Low slope patch").quantity, 3);

  // A flat section priced apart: the measured 3.17 squares plus 10% waste is 3.49, rounded up to 4 (GP-328).
  await saveDocumentInstance(ORG, "doc_proposal_3", { id: "doc_proposal_3", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1,
    params: { measurements: { ...measurements, roofSquares: 28.4, flatRoofSquares: 3.17 }, scope_items: [] } }, { createOnly: true });
  const flatSubject = "agentic-flow:proposal_generate:doc_proposal_3";
  const asking = run(owner, flatSubject);
  const asked = await agentic.agenticFlowPresetReply(asking, "Shingles", opening);
  assert.match(asked!.content, /flat section too \(3\.17 squares\)/);
  const tpo = await agentic.agenticFlowPresetReply(run(owner, flatSubject), "TPO", { role: "assistant", data: { renders: asking.renders } });
  assert.match(tpo!.content, /The flat section is TPO, 4 squares after 10% waste/);
  const flatLine = ((await readDocumentInstance(ORG, "doc_proposal_3")).params as any).scope_items.find((item: any) => item.name === "TPO flat roof");
  assert.equal(Number(flatLine.quantity), 4);
  assert.equal(flatLine.base_quantity, 3.17);
  assert.deepEqual(flatLine.quantity_adjustments.map((entry: any) => [entry.id, entry.value]), [["waste", 10]]);
  assert.match(flatLine.description, /3\.17 squares measured, 4 squares after 10% waste/);
});

test("GP-371: no agentic flow or setup copy has an em or en dash, and one the model writes becomes a comma", async () => {
  const dashed: string[] = [];
  for (const kind of ["flow_template", "setup_step", "guided_experience"]) {
    const folder = new URL(`../config-library/snapshot/${kind}/`, import.meta.url);
    for (const file of await readdir(folder)) if (/[\u2013\u2014]/.test(await readFile(new URL(file, folder), "utf8"))) dashed.push(`${kind}/${file}`);
  }
  const fixtures = new URL("./fixtures/", import.meta.url);
  for (const file of (await readdir(fixtures)).filter((name) => /flow.*\.json$/.test(name))) if (/[\u2013\u2014]/.test(await readFile(new URL(file, fixtures), "utf8"))) dashed.push(`fixtures/${file}`);
  assert.deepEqual(dashed, [], "rewrite the sentence: a comma, a colon or a new sentence");
  const { withoutDashes } = await import("../flows/agentic.js");
  assert.equal(withoutDashes("Roofing, gutters, siding\u2014or a combination."), "Roofing, gutters, siding, or a combination.");
  assert.equal(withoutDashes("We work 8\u20135 \u2013 Monday to Friday \u2014."), "We work 8-5, Monday to Friday.");
  assert.equal(withoutDashes("Pick one:\n\u2014 Shingles\n\u2014 Metal"), "Pick one:\nShingles\nMetal");
});

test("GP-359: tapping order or enter after the company's work is that answer, not the \"Got it\" again", async () => {
  await import("../assistant/capabilities.js");
  const org = "org_agentic_flows_gp359", base = person("owner"), owner = { ...base, orgId: org, capabilities: { effectiveByKey: { ...base.capabilities.effectiveByKey, "firstmeasure.report_orders": true, firstmeasure: true } } };
  await import("../platform/capability_defs.js");
  await (await import("../platform/storage.js")).createOrganization({ id: org, name: "Agentic flows GP-359" });
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "proposal_generate", definition: JSON.parse(await readFile(ENTRY, "utf8")).definition, publish: true });
  await (await import("../company-profile/profile.js")).saveCompanyProfile(org, { company_type: "other", company_type_other: "Roofer", services_other: ["Re-roofs and replacements"] }, "owner");
  await (await import("../documents/storage.js")).saveDocumentInstance(org, "doc_proposal_none", { id: "doc_proposal_none", organization_id: org, branch_id: "default", project_id: "project_none", document_type: "proposal", title: "Proposal", status: "draft", revision: 1, params: { measurements: {} } }, { createOnly: true });
  const agentic = await import("../flows/agentic.js");
  await import("../documents/proposal-assistant.js");
  const subject = "agentic-flow:proposal_generate:doc_proposal_none", turn = (): any => ({ ...run(owner, subject), orgId: org });
  // The company's work answered: "Got it", its widget closed, and with no measurements a question with chips (no widget).
  const services = turn();
  const got = await agentic.agenticFlowPresetReply(services, "Re-roofs and replacements", { role: "assistant", data: { renders: [{ type: "agentic_widget", widget: "company_services", open: true, inline: true }] } });
  assert.match(got!.content, /^Got it\.\n\nWe build proposals from the project's measurements.*order a measurement report, or enter them manually/);
  assert.ok(services.renders.some((render: any) => render.widget === "company_services" && render.close));
  // A chip tapped on that message is its answer, not the same "Got it" again.
  const manual = turn();
  const entered = await agentic.agenticFlowPresetReply(manual, "Enter them manually", { role: "assistant", data: { renders: services.renders } });
  assert.match(entered!.content, /^Enter them in the measurements/);
  assert.equal(manual.renders[0].widget, "measurements");
  // Entering them by hand offers a reply for when they are in, and ordering a report after all (GP-381).
  const offered = (renders: any[]) => renders.filter((render) => render.type === "reply_options").flatMap((render) => render.suggested_replies || []);
  assert.deepEqual(offered(manual.renders), ["I entered the measurements", "Let's just order a report"]);
  // Said with none in: asked again, the widget shown.
  const early = turn();
  const none = await agentic.agenticFlowPresetReply(early, "I entered the measurements", { role: "assistant", data: { renders: manual.renders } });
  assert.match(none!.content, /^I don't see a roof area yet/);
  assert.deepEqual(offered(early.renders), ["I entered the measurements", "Let's just order a report"]);
  // In: read again and on to the next question.
  const { proposalBuilderTools } = await import("../documents/proposal-assistant.js");
  await proposalBuilderTools.find((entry) => entry.name === "proposal_builder_measurements")!.execute(turn(), { values: { roofSquares: 20 } }, "w1");
  const done = turn();
  const next = await agentic.agenticFlowPresetReply(done, "I entered the measurements", { role: "assistant", data: { renders: early.renders } });
  assert.match(next!.content, /^Got them\.\n\n/);
  assert.ok(offered(done.renders).length > 0);
});

test("GP-388: a proposal by line items, asked for: no measurements needed, lines written by the agent or typed into its widget", async () => {
  await import("../assistant/capabilities.js");
  const org = "org_agentic_flows_gp388", owner = { ...person("owner"), orgId: org };
  await (await import("../platform/storage.js")).createOrganization({ id: org, name: "Agentic flows GP-388" });
  const pricebook = await import("../pricebook/storage.js");
  await pricebook.getOrganizationPricebook(org);
  await (await import("../flows/service.js")).saveFlow(owner, { id: "proposal_generate", definition: JSON.parse(await readFile(ENTRY, "utf8")).definition, publish: true });
  const { saveDocumentInstance, readDocumentInstance } = await import("../documents/storage.js");
  await saveDocumentInstance(org, "doc_by_lines", { id: "doc_by_lines", organization_id: org, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1, params: { measurements: {} } }, { createOnly: true });
  const agentic = await import("../flows/agentic.js");
  const subject = "agentic-flow:proposal_generate:doc_by_lines", turn = (): any => ({ ...run(owner, subject), orgId: org });
  // The agent knows the protocol and has the widget; it is never offered as a reply of the opening.
  const prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /- line_items: Line items: /);
  assert.match(prompt, /A proposal by line items: only when the person asks for it themselves/);
  const { proposalBuilderTools, proposalBuilderInstructions } = await import("../documents/proposal-assistant.js");
  assert.match(proposalBuilderInstructions, /A proposal by line items/);
  const { thread } = await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_by_lines" });
  const opening = await (await import("../agents/storage.js")).listAgentMessages("assistant", org, String(thread.id)) as any[];
  assert.ok(!JSON.stringify(opening.map((message) => message.data?.suggested_replies || [])).match(/line item|without measurements/i));
  const shown = turn();
  await agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_show")!.execute(shown, { widget: "line_items" }, "k1");
  assert.equal(shown.renders[0].widget, "line_items");
  // Lines written with no measurements: one priced as said, one from the price book by its name, one it cannot price.
  const catalog = ((await pricebook.readOrganizationPricebook(org)).catalog.items || []) as any[];
  const named = catalog.find((item) => Number(item.unit_price) > 0 && catalog.filter((other) => String(other.name).toLowerCase() === String(item.name).toLowerCase()).length === 1)!;
  assert.ok(named, "the price book has a priced item");
  const lines = proposalBuilderTools.find((entry) => entry.name === "proposal_builder_lines")!;
  const added = await lines.execute(turn(), { add: [{ name: "Tear off and haul away", quantity: 1, unit: "ea", unit_price: 1200 }, { name: named.name, quantity: 2 }, { name: "Gold plated flashing", quantity: 1 }] }, "w1") as any;
  assert.equal(added.ok, true);
  assert.deepEqual(added.no_price, ["Gold plated flashing"]);
  const items = ((await readDocumentInstance(org, "doc_by_lines")).params as any).scope_items as any[];
  assert.deepEqual(items.map((item) => item.name), ["Tear off and haul away", named.name, "Gold plated flashing"]);
  assert.equal(items[1].unit_price, Number(named.unit_price));
  assert.equal(items[1].pricebook_ref.item_id, named.id);
  // With lines, the flow's work is done: opened again it asks how to edit it.
  assert.deepEqual(await agentic.documentAgenticFlow(owner, await readDocumentInstance(org, "doc_by_lines")), { flow_id: "proposal_generate", done: true });
});

test("a document's conversation is the document's: shared, remembered on it, and reopened with one question (GP-331)", async () => {
  const owner = person("owner"), colleague = person("colleague");
  const { saveDocumentInstance, readDocumentInstance } = await import("../documents/storage.js");
  await saveDocumentInstance(ORG, "doc_reopen_1", { id: "doc_reopen_1", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1,
    params: { measurements: { roofSquares: 20 }, scope_pieces: [], scope_items: [] } }, { createOnly: true });
  const agentic = await import("../flows/agentic.js");
  const storage = await import("../agents/storage.js");
  const first = await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_1", reopen: true });
  const id = String(first.thread.id);
  // The document remembers the flow that works on it, so opening it again opens that flow.
  assert.equal((await readDocumentInstance(ORG, "doc_reopen_1")).metadata?.agentic_flow_id, "proposal_generate");
  // Nobody wrote in it yet: no question beside the opening.
  const opening = (await storage.listAgentMessages("assistant", ORG, id)).length;
  assert.equal((await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_1", reopen: true })).thread.id, id);
  assert.equal((await storage.listAgentMessages("assistant", ORG, id)).length, opening);

  // Someone wrote and the agent answered: opened again, by anyone who may see the document, it is the same conversation
  // and the agent asks how it can help.
  await storage.appendAgentMessage("assistant", ORG, id, { role: "user", content: "Make it metal" });
  await storage.appendAgentMessage("assistant", ORG, id, { role: "assistant", content: "Done: metal roof." });
  const theirs = await agentic.ensureAgenticFlowConversation(colleague, "proposal_generate", { document_id: "doc_reopen_1", reopen: true });
  assert.equal(theirs.thread.id, id);
  const sources = async () => (await storage.listAgentMessages("assistant", ORG, id)).map((message: any) => [message.role, message.data?.source || "", message.content]);
  let messages = await sources();
  assert.equal(messages.length, opening + 3);
  assert.deepEqual(messages.at(-1), ["assistant", "agentic_flow_reopen", "How can I help you edit this?"]);
  // Not answered: opened again, it is said again rather than stacked; a refresh (no reopen) says nothing.
  await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_1", reopen: true });
  await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_1" });
  messages = await sources();
  assert.equal(messages.length, opening + 3);
  assert.equal(messages.filter((message) => message[1] === "agentic_flow_reopen").length, 1);
  // Answered: the next opening asks again after the answer, and the answered question stays.
  await storage.appendAgentMessage("assistant", ORG, id, { role: "user", content: "Add gutters" });
  await storage.appendAgentMessage("assistant", ORG, id, { role: "assistant", content: "Added gutters." });
  await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_1", reopen: true });
  messages = await sources();
  assert.equal(messages.filter((message) => message[1] === "agentic_flow_reopen").length, 2);
  assert.equal(messages.at(-1)![1], "agentic_flow_reopen");
  // It is nobody's own, so it is in nobody's list of side chats; the flow's run stays each person's.
  assert.equal(first.thread.created_by_user_id ?? null, null);
  assert.equal((await storage.listAgentThreads("assistant", ORG, { created_by_user_id: "owner" })).some((thread: any) => thread.id === id), false);

  // A conversation one person had before GP-331 becomes the document's the first time they open it.
  await saveDocumentInstance(ORG, "doc_reopen_2", { id: "doc_reopen_2", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1, params: {} }, { createOnly: true });
  const old = await storage.createAgentThread({ agent_id: "assistant", organization_id: ORG, subject_id: "agentic-flow:proposal_generate:doc_reopen_2", title: "Generate Proposal", created_by_user_id: "owner" });
  await storage.appendAgentMessage("assistant", ORG, String(old.id), { role: "user", content: "Earlier" });
  assert.equal((await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_2" })).thread.id, old.id);
  assert.equal((await agentic.ensureAgenticFlowConversation(colleague, "proposal_generate", { document_id: "doc_reopen_2" })).thread.id, old.id);
});

test("GP-372: the documents list says which agentic flow is still at work on a document, until its work is done", async () => {
  await import("../src/app.js").catch(() => null);
  const owner = person("owner");
  const { saveDocumentInstance, readDocumentInstance } = await import("../documents/storage.js");
  const { patchDocumentInstance } = await import("../documents/service.js");
  const agentic = await import("../flows/agentic.js");
  await saveDocumentInstance(ORG, "doc_gp372", { id: "doc_gp372", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1,
    params: { measurements: { roofSquares: 20 }, scope_pieces: [], scope_items: [] } }, { createOnly: true });
  // No flow has opened it: nothing to say.
  assert.equal(await agentic.documentAgenticFlow(owner, await readDocumentInstance(ORG, "doc_gp372")), null);
  await agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_gp372" });
  // Opened and not generated yet: in progress.
  assert.deepEqual(await agentic.documentAgenticFlow(owner, await readDocumentInstance(ORG, "doc_gp372")), { flow_id: "proposal_generate", done: false });
  // Generated (it has lines): the flow's own rule says done.
  await patchDocumentInstance(ORG, "doc_gp372", { params: { scope_items: [{ id: "line_1", label: "Shingles", quantity: 20 }] } }, owner);
  assert.deepEqual(await agentic.documentAgenticFlow(owner, await readDocumentInstance(ORG, "doc_gp372")), { flow_id: "proposal_generate", done: true });
  // A flow without a rule of its own is done once the document leaves draft.
  const other = { id: "doc_gp372_other", status: "draft", metadata: { agentic_flow_id: "some_other_flow" } };
  assert.deepEqual(await agentic.documentAgenticFlow(owner, other), { flow_id: "some_other_flow", done: false });
  assert.deepEqual(await agentic.documentAgenticFlow(owner, { ...other, status: "sent" }), { flow_id: "some_other_flow", done: true });
});

test("GP-370: opened again mid-question it asks that question again with its widget; after the work is done, how it can help", async () => {
  await import("../src/app.js").catch(() => null);
  const org = "org_agentic_flows_gp370", owner = { ...person("owner"), orgId: org };
  await import("../platform/capability_defs.js");
  await (await import("../platform/storage.js")).createOrganization({ id: org, name: "Agentic flows GP-370" });
  await (await import("../flows/service.js")).saveFlow(owner, { id: "proposal_generate", definition: JSON.parse(await readFile(ENTRY, "utf8")).definition, publish: true });
  await import("../documents/proposal-assistant.js");
  const { saveDocumentInstance, readDocumentInstance } = await import("../documents/storage.js");
  const draft = { id: "doc_reopen_3", organization_id: org, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", params: { measurements: { roofSquares: 20 }, scope_pieces: [], scope_items: [] } };
  await saveDocumentInstance(org, "doc_reopen_3", draft, { createOnly: true });
  const agentic = await import("../flows/agentic.js");
  const storage = await import("../agents/storage.js");
  const reopen = () => agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_3", reopen: true });
  const id = String((await reopen()).thread.id);
  const messages = async () => (await storage.listAgentMessages("assistant", org, id)) as any[];
  // The company's type answered and its work asked with its widget (the type's widget closed): closed and opened again,
  // that question is asked again, with the widget still open and its placeholder, and nothing else of that reply.
  await storage.appendAgentMessage("assistant", org, id, { role: "user", content: "Roofer" });
  const asked = { renders: [{ type: "agentic_widget", widget: "company_type", close: true }, { type: "agentic_widget", widget: "company_services", open: true, inline: true },
    { type: "platform_navigate", id: "navigate_1", target: "documents" }, { type: "reply_options", composer_placeholder: "Or type the work you do..." }] };
  await storage.appendAgentMessage("assistant", org, id, { role: "assistant", content: "Got it. What kinds of work do you do?", data: asked });
  const count = (await messages()).length;
  await reopen();
  let last = (await messages()).at(-1);
  assert.equal((await messages()).length, count + 1);
  assert.equal(last.content, "Got it. What kinds of work do you do?");
  assert.equal(last.data.source, agentic.AGENTIC_REOPEN_SOURCE);
  assert.deepEqual(last.data.renders, [{ type: "agentic_widget", widget: "company_services", open: true, inline: true }, { type: "reply_options", composer_placeholder: "Or type the work you do..." }]);
  // Opened again and again: one repeat, still the original question with its widget.
  await reopen();
  await reopen();
  last = (await messages()).at(-1);
  assert.equal((await messages()).length, count + 1);
  assert.equal(last.content, "Got it. What kinds of work do you do?");
  assert.deepEqual(last.data.renders.map((render: any) => render.widget || render.type), ["company_services", "reply_options"]);
  // An opening line asked again is still the opening: its chips, and taps on them, are the opening's.
  await storage.appendAgentMessage("assistant", org, id, { role: "user", content: "Re-roofs" });
  await storage.appendAgentMessage("assistant", org, id, { role: "assistant", content: "Is it a shingle roof?", data: { source: "agentic_flow_opening", suggested_replies: ["Shingles", "Metal"], composer_placeholder: "Or tell me the roof..." } });
  await reopen();
  last = (await messages()).at(-1);
  assert.equal(last.content, "Is it a shingle roof?");
  assert.deepEqual([last.data.source, last.data.repeats, last.data.suggested_replies, last.data.composer_placeholder], [agentic.AGENTIC_REOPEN_SOURCE, "agentic_flow_opening", ["Shingles", "Metal"], "Or tell me the roof..."]);

  // The preview with what to do next, but nothing generated yet in the document: still asking.
  await storage.appendAgentMessage("assistant", org, id, { role: "user", content: "Shingles" });
  const preview = { renders: [{ type: "agentic_widget", widget: "preview", open: true, inline: true }, { type: "reply_options", suggested_replies: ["Download it", "Change something"], composer_placeholder: "Or tell me what to change..." }] };
  await storage.appendAgentMessage("assistant", org, id, { role: "assistant", content: "Here's your preview. What do you think?", data: preview });
  await reopen();
  assert.equal((await messages()).at(-1).content, "Here's your preview. What do you think?");
  // Generated (the proposal has lines): the work is done, so opened again it asks how it can help, in place of the repeat.
  const saved = await readDocumentInstance(org, "doc_reopen_3");
  await saveDocumentInstance(org, "doc_reopen_3", { ...saved, params: { ...draft.params, scope_items: [{ id: "line_1", name: "Shingles", quantity: 20, unit: "sq", unit_price: 300 }] } });
  await reopen();
  last = (await messages()).at(-1);
  assert.deepEqual([last.content, last.data.source, last.data.renders], ["How can I help you edit this?", agentic.AGENTIC_REOPEN_SOURCE, undefined]);
  assert.deepEqual((await messages()).slice(-2).map((message) => [message.content, message.data?.source]), [["Here's your preview. What do you think?", undefined], ["How can I help you edit this?", agentic.AGENTIC_REOPEN_SOURCE]]);
  // A handoff to the next flow is the work done too, whatever it offers.
  await storage.appendAgentMessage("assistant", org, id, { role: "user", content: "Order a report" });
  await storage.appendAgentMessage("assistant", org, id, { role: "assistant", content: "Let's order the report.", data: { renders: [{ type: "agentic_flow_next", flow: "measurement_order" }, { type: "reply_options", suggested_replies: ["Not now"] }] } });
  const { agenticFlowConversationContext } = agentic;
  await reopen();
  assert.equal((await messages()).at(-1).content, "How can I help you edit this?");
  // The prompt says either line means it was opened again.
  assert.match(await agenticFlowConversationContext(owner, "agentic-flow:proposal_generate:doc_reopen_3"), /"How can I help you \.\.\." line, or your last question said again right after itself, means it was opened again/);
});

test("a widget ref's layout (GP-383): padded or expanded, nothing else", async () => {
  await import("../src/app.js").catch(() => null);
  const { agentSchema } = await import("../flows/contracts.js");
  const agent = (layout: unknown) => agentSchema.safeParse({ instructions: "Help.", opening: [{ content: "Hi." }], widgets: [{ id: "preview", label: "Document", layout }] });
  const parsed = agent("expanded");
  assert.ok(parsed.success);
  assert.equal((parsed as any).data.widgets[0].layout, "expanded");
  assert.ok(agent("padded").success);
  assert.ok(!agent("full").success);
});

test("a widget's size pairs its desktop layout and phone place; payments_setup is a source (GP-394)", async () => {
  await import("../src/app.js").catch(() => null);
  const { agentSchema } = await import("../flows/contracts.js");
  const parsed = agentSchema.parse({ instructions: "Set up payments.", opening: [{ content: "Hi." }], widgets: [{ id: "payments_setup", label: "Payments", source: "payments_setup", size: "large" }, { id: "notes", label: "Notes", size: "normal", layout: "expanded" }] });
  assert.deepEqual(parsed.widgets.map((widget) => [widget.source, widget.size, widget.layout]), [["payments_setup", "large", undefined], ["host", "normal", "expanded"]]);
  assert.equal(agentSchema.safeParse({ instructions: "x", opening: [{ content: "Hi." }], widgets: [{ id: "a", label: "A", size: "huge" }] }).success, false);
});
