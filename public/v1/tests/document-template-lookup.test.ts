import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// GP-616: asked for a document, the shared assistant looks for a template first: the organization's own and the
// library's, including ones its New document never shows (another trade's, insurance documents for a company that
// does no insurance work). A library one is copied when it is started; when none fits it builds the organization's
// own from the library's plain base. The entries are the ones put on dev (tests/fixtures/document-template-lookup-library.json).
type Line = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "doc-template-lookup-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", OPENAI_API_KEY: "" });
});
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

let fixture: Promise<Line> | null = null;
function setup() {
  fixture ||= (async () => {
    const library = JSON.parse(await readFile(new URL("./fixtures/document-template-lookup-library.json", import.meta.url), "utf8"));
    const { applyLibraryChange } = await import("../config-library/library.js");
    for (const kind of ["document_workflow", "document_template"]) for (const entry of library[kind]) applyLibraryChange({ kind, id: entry.id, revision: 1, sha256: `test-${entry.id}`, title: entry.data.name, data: entry.data, updated_at: "", updated_by: "test" });
    await import("../platform/capability_defs.js");
    const signup = await import("../signup-sandbox/service.js");
    await signup.ensureSeedData();
    (await import("../platform/publication/bootstrap.js")).initializePublication();
    const org = async (services: string[] | null) => {
      const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org");
      // Documents on, for the organization and in this person's resolved capabilities.
      await (await import("./helpers/platform-fixture.js")).enableExpandedPlatformFixture(ctx.orgId, { "platform.documents": true });
      Object.assign((ctx as Line).capabilities.effectiveByKey, { "platform.documents": true });
      if (services) await (await import("../company-profile/profile.js")).saveCompanyProfile(ctx.orgId, { services }, ctx.userId);
      const project = await (await import("./helpers/project-contacts.js")).upsertProjectWithContacts(ctx.orgId, { id: "project_lookup", data: { title: "Whitfield residence", branch_id: "default", address: "68 Northfield Rd", contacts: [{ name: "Dana Whitfield", email: "dana@example.test", primary: true }] } });
      return { ctx, projectId: String(project.id) };
    };
    const lookup = await import("../documents/template-lookup.js");
    const run = (ctx: Line, projectId = "") => ({ ctx, orgId: ctx.orgId, userId: ctx.userId, input: { ui_context: projectId ? { surface: "project", projectId } : {} }, scratch: {}, subjectId: "", changeLog: [] as string[], renders: [] as Line[], actions: [] as Line[], trace: [] as Line[] }) as any;
    const call = async (ctx: Line, name: string, args: Line, projectId = "") => (await lookup.documentTemplateTools.find((tool) => tool.name === name)!.execute(run(ctx, projectId), args, "")) as Line;
    return { lookup, org, call, store: await import("../documents/storage.js"), setup: await import("../documents/setup.js") };
  })();
  return fixture;
}

test("a library template for other companies is not given to this one, but the assistant finds and starts it", async () => {
  const { org, call, store } = await setup();
  // A roofer that said what it does, and insurance work is not among it.
  const { ctx, projectId } = await org(["roof_replacement"]);
  const found = await call(ctx, "document_templates_find", { query: "direction to pay" });
  assert.equal(found.matches[0].id, "tpl_insurance_direction_to_pay");
  assert.match(found.matches[0].where, /library only/);
  assert.equal(await store.readDocumentTemplate(ctx.orgId, "tpl_insurance_direction_to_pay").catch(() => null), null, "never copied without being asked for");
  // The plain base the assistant builds from is never offered.
  assert.ok(!found.all.some((choice: Line) => choice.id === "tpl_custom_document_base"));
  const started = await call(ctx, "document_start", { template_id: "tpl_insurance_direction_to_pay" }, projectId);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.ok(started.document_id);
  const copy = await store.readDocumentTemplate(ctx.orgId, "tpl_insurance_direction_to_pay");
  assert.equal(copy?.status, "active");
});

test("a company that does insurance work gets the insurance template under More once it says so", async () => {
  const { org, call } = await setup();
  const { ctx } = await org(null);
  const before = await call(ctx, "document_templates_find", { query: "direction to pay" });
  assert.match(before.matches[0].where, /library only/, "not before it says what it does (its documents are made at signup)");
  await (await import("../company-profile/profile.js")).saveCompanyProfile(ctx.orgId, { services: ["roof_replacement", "storm_insurance"] }, ctx.userId);
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(ctx.orgId, null, { refresh: true });
  const found = await call(ctx, "document_templates_find", { query: "direction to pay" });
  assert.equal(found.matches[0].id, "tpl_insurance_direction_to_pay");
  assert.match(found.matches[0].where, /under More/);
});

test("no template fits: the assistant builds the organization's own, found and started like any other", async () => {
  const { org, call, store, setup: documentSetup } = await setup();
  const { ctx, projectId } = await org(null);
  const none = await call(ctx, "document_templates_find", { query: "bill of lading" });
  assert.ok(!none.matches.some((match: Line) => /lading/i.test(match.name)));
  const built = await call(ctx, "document_template_build", {
    name: "Bill of lading", description: "What we moved, from where to where.", title: "Bill of lading", opening: "The goods listed below were received in good order.",
    sections: [{ heading: "Goods", text: "Furniture and boxes as listed on the inventory." }, { heading: "Delivery", text: "Delivered to the address named above, unloaded and placed." }]
  });
  assert.equal(built.ok, true, JSON.stringify(built));
  assert.equal(built.template_id, "tpl_own_bill_of_lading");
  assert.equal(built.document_type, "contract");
  const template = await store.readDocumentTemplate(ctx.orgId, built.template_id);
  const version = await store.readDocumentTemplateVersion(ctx.orgId, built.template_id, Number(template!.current_version));
  const copy = documentSetup.copyIndex(version!.definition as Line).fields.map((field: Line) => field.text);
  assert.deepEqual(copy, ["Bill of lading", "The goods listed below were received in good order.", "Goods", "Furniture and boxes as listed on the inventory.", "Delivery", "Delivered to the address named above, unloaded and placed."]);
  assert.ok(!JSON.stringify(version!.definition).includes("A part of the document"), "the base's sample part is gone");
  assert.equal((template!.metadata as Line).default_workflow_id, "wfl_own_bill_of_lading");
  const workflow = await store.readDocumentWorkflow(ctx.orgId, "wfl_own_bill_of_lading");
  assert.ok(workflow);
  const found = await call(ctx, "document_templates_find", { query: "bill of lading" });
  assert.equal(found.matches[0].id, "tpl_own_bill_of_lading");
  assert.match(found.matches[0].where, /under More/);
  const started = await call(ctx, "document_start", { template_id: built.template_id }, projectId);
  assert.equal(started.ok, true, JSON.stringify(started));
  // Blanks drawn with underscores are refused: what a job knows prints by itself, a signature is an item (GP-746).
  const drawn = await call(ctx, "document_template_build", { name: "Warranty", title: "Warranty", sections: [{ heading: "Customer", text: "Name: ______________" }] });
  assert.ok(drawn.ok !== true && /underscores/.test(JSON.stringify(drawn)), JSON.stringify(drawn));
  // A second one of the same name gets its own id.
  const again = await call(ctx, "document_template_build", { name: "Bill of lading", title: "Bill of lading", sections: [{ heading: "Goods", text: "Boxes." }], signed: false });
  assert.equal(again.template_id, "tpl_own_bill_of_lading_2");
  assert.equal(again.workflow_id, null);
});

test("an unsigned template has no signature", async () => {
  const { lookup } = await setup();
  const library = JSON.parse(await readFile(new URL("./fixtures/document-template-lookup-library.json", import.meta.url), "utf8"));
  const base = library.document_template.find((entry: Line) => entry.id === "tpl_custom_document_base").data.definition;
  const input = { name: "Notice", title: "Notice", sections: [{ heading: "Notice", text: "Work starts Monday." }] };
  assert.match(JSON.stringify(lookup.builtDefinition(base, input)), /doc\.signature/);
  const unsigned = lookup.builtDefinition(base, { ...input, signed: false });
  assert.doesNotMatch(JSON.stringify(unsigned), /doc\.signature/);
  assert.ok(!Object.values(unsigned.outputs as Line).some((output: any) => output.type === "signature"));
});

test("matching counts words of the request in the name twice", async () => {
  const { lookup } = await setup();
  const choice = { name: "Insurance · Contingency agreement", description: "The homeowner agrees that you do the work their insurance company approves.", document_type: "contract" };
  assert.ok(lookup.templateScore(choice, "Can I build out a contingency agreement?") >= 4);
  assert.equal(lookup.templateScore(choice, "bill of lading"), 0);
});

test("a library template the documents setup made the organization's own from is not offered beside it", async () => {
  const { org, call } = await setup();
  const { ctx } = await org(null);
  const { userPublicationContext } = await import("../platform/publication/context.js"), { invokeAction } = await import("../platform/publication/actions.js");
  const themes = (await import("../documents/setup.js")).documentSetupThemeIds();
  await invokeAction(userPublicationContext(ctx as any, { mode: "command" }), { action: "documents.setup.apply", target: { scope: "organization", organizationId: ctx.orgId } }, { document_kind: "invoice", theme_id: themes[0] }, { idempotencyKey: "gp616-setup-invoice" });
  const found = await call(ctx, "document_templates_find", { query: "invoice" });
  const ids = found.all.map((choice: Line) => choice.id);
  assert.ok(ids.includes("tpl_setup_invoice"));
  assert.ok(!ids.includes("tpl_invoice_default"), ids.join(", "));
});
