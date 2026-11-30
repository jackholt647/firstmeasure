import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// GP-317: the agentic documents setup (flow_template/documents_setup) and its tool. Harness from document-setup.test.ts.
// FM-582: the document setup. The first New document asks which kind of document; a proposal asks the company steps
// still unanswered (type, work, who sells), how proposals are presented, whether the customer may change them, how much
// detail and whether a written scope goes with them, then prices (optional) and one of the styles, previewed. The
// finish makes the kind's own template (tpl_setup_<kind>), its default and its pin. The library entry is the one put on
// dev (tests/fixtures/document-setup-library.json).
const dir = await mkdtemp(path.join(os.tmpdir(), "documents-setup-agentic-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), WORKFORCE_STORAGE_ROOT: path.join(dir, "workforce"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_documents_setup_agentic";
const flags = { "platform.documents": true, "platform.materials": true };
const person = (userId: string, extra: Record<string, unknown> = {}) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", organization: { data: {} }, capabilities: { effectiveByKey: flags }, ...extra }) as any;
const owner = person("owner");
const library = JSON.parse(await readFile(new URL("./fixtures/document-setup-library.json", import.meta.url), "utf8"));

let ready: Promise<any> | null = null;
function setup() {
  return ready ||= (async () => {
    const storage = await import("../platform/storage.js");
    await storage.createOrganization({ id: ORG, name: "Agentic documents setup" }).catch(() => {});
    await enableExpandedPlatformFixture(ORG, flags);
    const { initializePublication } = await import("../platform/publication/bootstrap.js");
    initializePublication();
    const { registerSetupStepForTests } = await import("../guided-experiences/setup-steps.js");
    for (const step of library.setup_step) registerSetupStepForTests(step);
    // GP-55: the insurance contingency agreement and its workflow, as put on dev (not in the snapshot).
    const { applyLibraryChange } = await import("../config-library/library.js");
    for (const kind of ["document_workflow", "document_template"]) for (const entry of library[kind]) applyLibraryChange({ kind, id: entry.id, revision: 1, sha256: `test-${entry.id}`, title: entry.data.name, data: entry.data, updated_at: "", updated_by: "test" });
    const { registerExperienceForTests } = await import("../guided-experiences/registry.js");
    for (const experience of library.guided_experience) registerExperienceForTests(experience);
    const service = await import("../guided-experiences/service.js");
    service.ensureGuidedDefinitions();
    return service;
  })();
}
const target = { scope: "organization", organizationId: ORG } as const;
const invoke = async (auth: any, action: string, input: Record<string, unknown>, key: string) => {
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  return ((await invokeAction(userPublicationContext(auth, { mode: "command" }), { action, target }, input, { idempotencyKey: key })) as any).value;
};
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

test("the agentic documents setup: company first, then the opening's answer sets up proposals and goes on to the first proposal", async () => {
  await setup();
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const entry = JSON.parse(await readFile(new URL("./fixtures/documents-setup-flow.json", import.meta.url), "utf8"));
  assert.ok(flowDefinitionSchema.safeParse(entry.definition).success, JSON.stringify((flowDefinitionSchema.safeParse(entry.definition) as any).error?.issues));
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "documents_setup", definition: entry.definition, publish: true });
  // The flow it goes on to (agent.next): on dev the library's proposal_generate plays as it is.
  const next = JSON.parse(await readFile(new URL("./fixtures/proposal-generate-flow.json", import.meta.url), "utf8"));
  await saveFlow(owner, { id: "proposal_generate", definition: next.definition, publish: true });
  const agentic = await import("../flows/agentic.js");
  await import("../documents/setup-assistant.js");
  const subject = "agentic-flow:documents_setup";
  const question = { role: "assistant", data: { source: "agentic_flow_opening", flow_id: "documents_setup", suggested_replies: ["One estimate, line by line", "Good, better, best options", "A broad estimate"] } };
  // The company's type is not known yet: the model asks it with its widget.
  assert.equal(await agentic.agenticFlowPresetReply(run(owner, subject), "One estimate, line by line", question), null);
  await invoke(owner, "company-profile.save", { company_type: "roofing_contractor", services: ["roof_replacement"], sales_team: "just_me" }, "profile-agentic");
  const tapped = run(owner, subject);
  const answer = await agentic.agenticFlowPresetReply(tapped, "One estimate, line by line", question);
  assert.match(answer!.content, /your proposals are set up/);
  assert.deepEqual(tapped.renders.at(-1), { type: "agentic_flow_next", flow: "proposal_generate", label: "your first proposal" });
  const { documentSetupApplied } = await import("../documents/setup.js");
  assert.equal(await documentSetupApplied(ORG, "proposal"), true);
  // The tool does the same for the model, with its answers.
  const { documentsSetupTools } = await import("../documents/setup-assistant.js");
  const result = await documentsSetupTools[0]!.execute(run(owner, subject), { presentation: "options", detail: "itemized" }, "t1") as any;
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("GP-385: the first proposal goes over its wording after its style, once per organization, and a change is every proposal's", async () => {
  await setup();
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "proposal_generate", definition: JSON.parse(await readFile(new URL("./fixtures/proposal-generate-flow.json", import.meta.url), "utf8")).definition, publish: true });
  await invoke(owner, "company-profile.save", { company_type: "roofing_contractor", services: ["roof_replacement"], sales_team: "just_me" }, "profile-gp385");
  const { documentsSetupTools } = await import("../documents/setup-assistant.js");
  await documentsSetupTools[0]!.execute(run(owner, "agentic-flow:documents_setup"), { presentation: "single", detail: "itemized" }, "gp385-setup");
  const setupModule = await import("../documents/setup.js");
  assert.equal(await setupModule.proposalWordingReviewed(ORG), false);
  const { saveDocumentInstance, readDocumentInstance } = await import("../documents/storage.js"), { patchDocumentInstance } = await import("../documents/service.js");
  await saveDocumentInstance(ORG, "doc_gp385", { id: "doc_gp385", organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1, params: { measurements: { roofSquares: 20 } } }, { createOnly: true });
  await patchDocumentInstance(ORG, "doc_gp385", { template_ref: { template_id: "tpl_setup_proposal" } }, owner);
  const agentic = await import("../flows/agentic.js");
  await import("../documents/proposal-assistant.js");
  const subject = "agentic-flow:proposal_generate:doc_gp385";
  const styleAsked = { role: "assistant", data: { renders: [{ type: "reply_options", suggested_replies: ["I like it", "Show me other styles"] }] } };
  const offered = (renders: any[]) => renders.filter((render) => render.type === "reply_options").flatMap((render) => render.suggested_replies || []);
  // The style liked: then the wording, with the sections every proposal has and an upload for their own.
  const liked = run(owner, subject);
  const answer = await agentic.agenticFlowPresetReply(liked, "I like it", styleAsked);
  assert.match(answer!.content, /^Great, that's your style from now on\.\n\nNext, the wording\./);
  assert.match(answer!.content, /upload a proposal you already use and I'll match it\.$/);
  assert.deepEqual(offered(liked.renders), ["The wording's good"]);
  assert.equal(liked.renders.find((render: any) => render.type === "upload_offer")?.label, "Upload a proposal or contract");
  assert.equal(await setupModule.proposalWordingReviewed(ORG), true);
  // Once per organization: someone else liking a style is not asked again.
  const other = run(person("second"), subject);
  const again = await agentic.agenticFlowPresetReply(other, "I like it", styleAsked);
  // Then, once the preview is up, the company's usual payment schedule, asked once (GP-393).
  assert.equal(again!.content, "Great, that's your style from now on.\n\nWhat's your usual payment schedule? Do you take a deposit, a percentage up front, or something else?");
  assert.ok(offered(other.renders).includes("50/50"));
  assert.ok(!other.renders.some((render: any) => render.type === "upload_offer"));
  const good = run(owner, subject);
  assert.match((await agentic.agenticFlowPresetReply(good, "The wording's good", { role: "assistant", data: { renders: liked.renders } }))!.content, /^Good\./);
  assert.ok(offered(good.renders).includes("Looks good, send it to the customer"));

  // The tool reads the sections and rewrites one: the template is published again and this draft follows it.
  const { proposalBuilderTools } = await import("../documents/proposal-assistant.js");
  const wording = proposalBuilderTools.find((entry) => entry.name === "proposal_builder_wording")!;
  const read = await wording.execute(run(owner, subject), {}, "gp385-r1") as any;
  assert.equal(read.template_id, "tpl_setup_proposal");
  const section = read.sections.find((entry: any) => entry.heading && !entry.title && entry.text.length);
  assert.ok(section, JSON.stringify(read.sections));
  const { readDocumentTemplate } = await import("../documents/storage.js");
  const before = Number((await readDocumentTemplate(ORG, "tpl_setup_proposal")).current_version);
  const changed = await wording.execute(run(owner, subject), { changes: { [section.text[0].node_id]: "We replace the roof with the products listed, as our contract says." }, add: [{ after: section.section_id, heading: "Permits", text: "We pull every permit the city requires before work starts." }] }, "gp385-w1") as any;
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.equal(changed.sections.find((entry: any) => entry.section_id === section.section_id).text[0].text, "We replace the roof with the products listed, as our contract says.");
  assert.ok(changed.sections.some((entry: any) => entry.heading?.text === "Permits" && entry.text[0]?.text === "We pull every permit the city requires before work starts."));
  const after = Number((await readDocumentTemplate(ORG, "tpl_setup_proposal")).current_version);
  assert.ok(after > before);
  assert.equal(Number(((await readDocumentInstance(ORG, "doc_gp385")).template_ref as any).version), after);
  // Its setup answers and the wording marker are kept.
  const status = await setupModule.readDocumentSetup(ORG);
  assert.equal((status.kinds.proposal as any).presentation, "single");
  assert.equal(await setupModule.proposalWordingReviewed(ORG), true);
  // Someone who cannot manage company settings changes only this proposal's text.
  const crew = person("crew", { role: "member", permissions: { view_projects: true } });
  assert.match(JSON.stringify(await wording.execute(run(crew, subject), { changes: { [section.text[0].node_id]: "No" } }, "gp385-w2")), /manage company settings/);
});
