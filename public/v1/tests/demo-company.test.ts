import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const root = await mkdtemp(path.join(os.tmpdir(), "demo-company-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"),
  SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"),
  CALLS_STORAGE_ROOT: path.join(root, "calls"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"),
  FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1",
  PLATFORM_SESSION_SECRET: "demo-company-test-secret", V1_LOG_LEVEL: "error"
});
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function launch(label: string) {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  // What the Signup Suite launches: the MVP platform configuration.
  return (await signup.createTestInstance("swf_mvp_platform", { label })).authContext;
}

/** Everything that decides which apps a person sees: every capability value (offered ones included), and the
 * organization's app offers, activations, placements, order and groups. */
async function appsAndCapabilities(orgId: string) {
  const { capabilityValuesForUser } = await import("../platform/capabilities.js");
  const { readGlobal } = await import("../platform/storage.js");
  const data = ((await readGlobal(orgId)).data || {}) as Record<string, unknown>;
  const apps = Object.fromEntries(Object.entries(data).filter(([key]) => /^app_|flag/.test(key)).map(([key, value]) => [key, key === "app_flags" ? undefined : value]));
  return { capabilities: await capabilityValuesForUser(orgId, undefined, undefined, true), apps };
}

test("a fully set up roofing company: two departments, a Sales board and a board per trade, three roofing groups, two gutter and two siding subcontractors, and its settings", async () => {
  const { demoCompany, DEMO_STAGES } = await import("../development/demo-company/index.js");
  // The development host's one verified test line, as on dev: even with it there, no phone setup is made up.
  const voice = await import("../comms/calls/storage.js");
  const host = (await launch("Development host")).orgId;
  for (const kind of ["application", "connection", "outbound_profile"]) await voice.saveResource(host, kind, "default", { status: "ready" }, `fixture-${kind}`);
  await voice.saveResource(host, "number", "+12065550199", { status: "active", phone_number: "+12065550199", branch_id: "default" }, "fixture-number");
  const ctx = await launch("Demo company");
  const org = ctx.orgId;
  const configured = await appsAndCapabilities(org);
  const company = await demoCompany(ctx, {});

  // ---- The configuration decides which apps and capabilities the company has; the demo adds data, never apps.
  assert.deepEqual(await appsAndCapabilities(org), configured);
  assert.equal(await voice.resource(org, "development_onboarding"), null, "no phone setup without texts and calls in the configuration");

  // ---- Departments: only Sales and Production are active.
  const { resolveOrganizationStructure } = await import("../workforce/organization-structure.js");
  const structure = await resolveOrganizationStructure(org);
  assert.deepEqual(structure.catalog.departments.filter((row: any) => row.status !== "archived").map((row: any) => row.label).sort(), ["Production", "Sales"]);
  for (const id of company.salesReps) assert.ok(structure.users.find((row) => row.id === id)!.department_ids.includes(company.departments.sales));
  assert.ok(structure.users.find((row) => row.id === company.productionManager)!.department_ids.includes(company.departments.production));

  // ---- People: sub-users with fictional addresses, three roofing groups of a foreman and two installers.
  assert.ok(Object.keys(company.people).length >= 12 && Object.keys(company.people).length <= 20);
  const storage = await import("../platform/storage.js");
  for (const id of Object.values(company.people)) assert.match(String(((await storage.readDocument(org, "users", id)).data as any).email), /@example\.test$/);
  // Sales people can be booked for sales appointments; nobody else gets a scheduling role.
  for (const [key, id] of Object.entries(company.people)) {
    const roles = ((await storage.readDocument(org, "users", id)).data as any).roles;
    assert.deepEqual(roles, ["derek", "sam", "jasmine"].includes(key) ? ["sales_appointments"] : [], key);
  }
  assert.equal(company.crews.length, 3);
  const workforce = await import("../workforce/storage.js");
  for (const crew of company.crews) {
    const group = await workforce.readResourceGroup(org, crew.id);
    assert.equal(group.kind_id, "crew");
    assert.equal(group.primary_member_user_id, crew.leadId);
    assert.equal(crew.memberIds.length, 3);
  }
  assert.equal(company.subs.gutters.length, 2);
  assert.equal(company.subs.siding.length, 2);
  const base = await import("../assignees/base.js");
  for (const { id } of company.subs.gutters) assert.deepEqual(await base.assigneeTypeIds(org, { type: "organization_connection", id }), ["gutter_subcontractor"]);
  for (const { id } of company.subs.siding) assert.deepEqual(await base.assigneeTypeIds(org, { type: "organization_connection", id }), ["siding_subcontractor"]);
  // Each sub carries its name, which every schedule ref to it repeats (GP-601: the calendar showed the id).
  assert.deepEqual([...company.subs.gutters, ...company.subs.siding].map((sub) => sub.name), ["Valley Seamless Gutters", "Keystone Gutter Co.", "Northeast Siding Pros", "Heritage Exteriors"]);

  // ---- Sales and a production board per trade on, nothing else; new leads start on Sales, and its Signed stage starts
  // each trade's board the job has (bindings with a condition on the project's tags: data the owner can rewire).
  const scopes = await import("../scopes/storage.js");
  const enabled = (await scopes.listScopeTemplates(org, "default")).map((row: any) => row.id);
  assert.deepEqual(company.productionBoards, { roofing: "demo_roofing", gutters: "demo_gutters", siding: "demo_siding" });
  assert.deepEqual([...enabled].sort(), [company.boardId, "demo_gutters", "demo_roofing", "demo_siding", "insurance_claim", "repair"].sort());
  const { templateCategoryIds } = await import("../scopes/categories.js");
  const sales = (await scopes.readScopeTemplate(org, "default", company.boardId)) as any;
  assert.deepEqual([sales.name, templateCategoryIds(sales.definition)], ["Sales", ["sales"]]);
  const signedStage = sales.definition.work_plan.root_nodes[0].children.at(-1);
  assert.deepEqual(signedStage.automation_bindings.onCompleted.map((b: any) => [b.automation, b.input.template_id, b.conditions.rules[0].value]),
    [["scopes.activateTemplate.v1", "demo_roofing", "Roofing"], ["scopes.activateTemplate.v1", "demo_gutters", "Gutters"], ["scopes.activateTemplate.v1", "demo_siding", "Siding"], ["scopes.activateTemplate.v1", "repair", "Repair"]]);
  // Leaving part-way (development/demo-company/exits.ts): the visit's or the proposal's result can send a lead to an
  // insurance claim (which ends on Roofing) or a repair; free inspection leads enter at Appointment.
  const [, appointmentStage, proposalStage] = sales.definition.work_plan.root_nodes[0].children;
  for (const node of [appointmentStage, proposalStage]) assert.deepEqual(node.automation_bindings.onCompleted.map((b: any) => b.input.template_id), ["insurance_claim", "repair"]);
  assert.deepEqual(signedStage.external_triggers.map((t: any) => [t.event, t.transition]), [["crm.disposition.recorded", "skipped"]]);
  // What moves a lead along Sales by itself, and where it may be lost or cancelled from.
  const [firstCallStage] = sales.definition.work_plan.root_nodes[0].children;
  assert.deepEqual([firstCallStage, appointmentStage, proposalStage].map((node: any) => node.external_triggers.map((t: any) => t.id)), [
    ["appointment_booked", "proposal_sent", "proposal_signed"],
    ["appointment_done", "proposal_sent", "proposal_signed", "result_insurance_claim", "result_small_repair", "exit_result_skips"],
    ["proposal_signed", "result_insurance_claim", "result_small_repair", "exit_result_skips"]]);
  assert.deepEqual(sales.definition.work_plan.metadata.movement_rules.map((r: any) => [r.to.kind, r.from.before || r.from.from_stage, r.enforce]), [["lost", "demo_signed", true], ["cancelled", "demo_signed", true]]);
  // The events themselves: booked, completed (or the proposal sent) and signed walk a lead to Signed; a lead lost there is refused.
  {
    const { createProject } = await import("../projects/create.js");
    const { emitWorkEvent, drainWorkEvents } = await import("../work/engine.js");
    const { listPlanRecords, listNodeRecords } = await import("../work/storage.js");
    const { currentStage, setOpportunityOutcome } = await import("../work/opportunities.js");
    const lead = await createProject(org, { data: { title: "Walks through Sales", scope_template_id: company.boardId } });
    const at = async () => { await drainWorkEvents(); await drainWorkEvents(); const [plan] = await listPlanRecords(org, { project_id: lead.id, sales: true }); return currentStage(plan!, await listNodeRecords(org, { plan_id: String(plan!.id) })); };
    const walked = [await at()];
    for (const [type, payload] of [["project.event_scheduled", { event_type_default_id: "project_work" }], ["project.event_scheduled", { event_type_default_id: "sales_appointment" }],
      ["project.event.completed", { event_type_default_id: "sales_appointment" }], ["document.sent", { document_type: "proposal" }], ["document.signed", { document_type: "proposal" }]] as const) {
      await emitWorkEvent({ organization_id: org, branch_id: "default", project_id: lead.id, type, payload });
      walked.push(await at());
    }
    assert.deepEqual(walked, ["demo_first_call", "demo_first_call", "demo_appointment", "demo_proposal", "demo_proposal", "demo_signed"]);
    // A copy of an older master: setup brings the board and the leads already on it to the current version, where they are.
    const older = structuredClone(sales.definition);
    for (const node of older.work_plan.root_nodes[0].children) delete node.external_triggers;
    delete older.work_plan.metadata.movement_rules;
    await scopes.saveScopeTemplate(org, "default", { ...older, expected_version: Number(sales.version) }, {});
    const early = await createProject(org, { data: { title: "On the older version", scope_template_id: company.boardId } });
    await (await import("../development/demo-company/board.js")).installDemoBoard(ctx);
    const [plan] = await listPlanRecords(org, { project_id: early.id, sales: true });
    const nodes = await listNodeRecords(org, { plan_id: String(plan!.id) });
    assert.equal(currentStage(plan!, nodes), "demo_first_call");
    assert.ok((nodes.find((n) => n.template_node_id === "demo_first_call")!.external_triggers as any[]).some((t) => t.id === "appointment_booked"));
    await assert.rejects(setOpportunityOutcome(org, { project_id: lead.id, outcome: "lost", reason: "price" }), (error: any) => error.code === "movement_refused");
  }
  const claim = (await scopes.readScopeTemplate(org, "default", "insurance_claim")) as any;
  assert.deepEqual([templateCategoryIds(claim.definition), claim.definition.work_plan.root_nodes[0].children.at(-1).automation_bindings.onCompleted[0].input.template_id], [["sales"], "demo_roofing"]);
  assert.deepEqual((await (await import("../scopes/router.js")).readIntakeRouting(org, "default")).rules.map((r: any) => [r.id, r.template_id, r.stage_id]), [["free_inspection_to_appointment", company.boardId, "demo_appointment"]]);
  const { readWorkConfiguration } = await import("../work/config.js");
  const resultOutcomes = ((await readWorkConfiguration(org, "default")) as any).follow_ups.outcomes.map((o: any) => [o.id, o.action]);
  assert.deepEqual(resultOutcomes.filter((o: string[]) => o[1] === "none"), [["insurance_claim", "none"], ["small_repair", "none"]]);
  for (const id of ["demo_roofing", "demo_gutters", "demo_siding"]) {
    const board = (await scopes.readScopeTemplate(org, "default", id)) as any;
    assert.deepEqual([templateCategoryIds(board.definition), board.definition.work_plan.root_nodes[0].children.map((s: any) => s.title)], [["production"], ["Pre-production", "Scheduled", "In production", "Completed", "Closed out"]]);
  }
  assert.deepEqual(Object.keys(company.stages), Object.keys(DEMO_STAGES));
  const { readIntakeRouting } = await import("../scopes/router.js");
  assert.equal((await readIntakeRouting(org, "default")).default_template_id, company.boardId);

  // ---- Equipment, price book, pay sheets.
  assert.ok(company.equipment.yardId && Object.keys(company.equipment.units).length >= 10);
  const book = await (await import("../pricebook/storage.js")).getOrganizationPricebook(org);
  const item = (id: string) => (book.catalog.items as any[]).find((row) => row.id === id);
  assert.equal(item("gaf_hd").unit_price, 398);
  assert.ok(item("gaf_hd").internal_cost > 0);
  assert.equal(item("siding_panel").unit_price, 495);
  assert.equal(item("demo_gutter_6in").unit_price, 17.5);
  assert.ok(Object.keys(company.pricebook.siding).includes("demo_siding_fiber_cement"));
  assert.ok((book.catalog.items as any[]).some((row) => String(row.id).startsWith("lib-shingle-gaf")), "the price book setup ran");
  const sheets = await (await import("../labor/pay-sheets.js")).listPaySheets(org);
  assert.equal(sheets.length, 7);
  for (const crew of company.crews) assert.ok(sheets.some((sheet) => sheet.subject.id === crew.id && sheet.schema_ids.includes("roofing")));

  // ---- Documents: the setup's templates are each type's default; proposals start at 40 / 30 / 30.
  const docs = await import("../documents/storage.js");
  const proposal = await docs.readDocumentTemplate(org, company.templates.proposal) as any;
  assert.equal(proposal.metadata.default_for_type, true);
  // One proposal, named plainly, pinned once: what a job's proposal covers is its scope pieces, not a second template.
  assert.equal(proposal.name, "Proposal");
  const { readPinnedTemplateIds } = await import("../documents/settings.js");
  const pinned = (await readPinnedTemplateIds(org))!;
  const kinds = await Promise.all(pinned.map(async (id) => String(((await docs.readDocumentTemplate(org, id).catch(() => ({}))) as any).document_type || "")));
  assert.deepEqual(pinned.filter((_, i) => kinds[i] === "proposal"), [company.templates.proposal], JSON.stringify(pinned));
  const { RETIRED_DEMO_TEMPLATES } = await import("../development/demo-company/documents.js");
  for (const id of RETIRED_DEMO_TEMPLATES) assert.equal(await docs.readDocumentTemplate(org, id).catch(() => null), null, `${id} is not made`);
  assert.equal(proposal.metadata.document_setup.theme_id, "thm_margin");
  for (const id of [company.templates.invoice, company.templates.change_order, company.templates.completion_certificate]) assert.ok(await docs.readDocumentTemplate(org, id));
  assert.deepEqual(company.paymentSchedule.map((row: any) => row.percent), [40, 30, 30]);
  const version = await docs.readDocumentTemplateVersion(org, company.templates.proposal) as any;
  assert.deepEqual(version.definition.params.payment_schedule.default.map((row: any) => row.percent), [40, 30, 30]);
  const { readProposalDelivery } = await import("../documents/proposal-delivery.js");
  assert.deepEqual((await readProposalDelivery(org)).payment_schedule!.map((row: any) => row.percent), [40, 30, 30]);

  // ---- Money: invoice and tax settings; no merchant account (the payments demo sets that up).
  const { getMerchantConfigForOps } = await import("../payments/merchant_config.js");
  assert.equal(await getMerchantConfigForOps(org), null, "demoCompany writes no merchant account");
  const { getInvoicePaymentSettings } = await import("../payments/invoices.js");
  assert.equal((await getInvoicePaymentSettings(org)).default_due_days, 10);

  // ---- Time zone: the organization's own, so scheduling does not fall back to the server's or a browser's.
  assert.equal(company.timeZone, "America/New_York");
  const { configuredOrganizationTimezone } = await import("../platform/timezone.js");
  assert.equal(await configuredOrganizationTimezone(org, "default"), "America/New_York");

  // ---- Checklists and dashboards.
  const { readDefaultChecklistSettings } = await import("../workforce/checklist-defaults.js");
  const checklistSettings = await readDefaultChecklistSettings(org);
  assert.deepEqual(checklistSettings.checklists.map((row: any) => row.use_case).sort(), ["crew_safety", "punchlist", "work_completion"]);
  // Safety on every stage of every board; work completion and the punch list on the production boards.
  assert.deepEqual(checklistSettings.pipelines[company.boardId]?.checklists, { crew_safety: "all" });
  assert.deepEqual(checklistSettings.pipelines.demo_gutters?.checklists, { crew_safety: "all", work_completion: ["demo_scheduled", "demo_in_production", "demo_completed"], punchlist: ["demo_completed"] });
  const { listStatsViews } = await import("../stats/service.js");
  assert.deepEqual((await listStatsViews(org)).map((view: any) => view.id).sort(), [...company.dashboards].sort());

  // ---- Appointments: the appointment setup is applied (Scheduling asks for it until it is), with a sales appointment
  // and a production appointment per trade, each going to who does that work.
  const { readAppointmentSetup } = await import("../appointments/setup.js");
  const appointments = await readAppointmentSetup(org);
  assert.ok(appointments.applied_at, "the appointment setup is finished");
  assert.deepEqual(appointments.answered, { kinds: true, types: true });
  assert.deepEqual(appointments.kinds.map((kind: any) => [kind.id, kind.category, kind.attendees]),
    [["sales", "sales", ["sales_team"]], ["roof_installation", "production", ["crews"]], ["roof_repair", "production", ["technician"]], ["gutter_installation", "production", ["subcontractors"]], ["siding_installation", "production", ["subcontractors"]]]);
  const { readAppointmentCatalog } = await import("../appointments/planning.js");
  const presets = (await readAppointmentCatalog(ctx)).catalog.presets.map((preset: any) => preset.id);
  for (const id of ["sales", "roof_installation", "roof_repair", "gutter_installation", "siding_installation"]) assert.ok(presets.includes(id), `${id} is an appointment type`);
  assert.deepEqual((await resolveOrganizationStructure(org)).catalog.departments.filter((row: any) => row.status !== "archived").map((row: any) => row.label).sort(), ["Production", "Sales"], "the setup adds no department");

  // ---- App setups: every required one that keeps its own record is finished, so no app shows a Setup pill to anyone
  // (the crew's Today, Receipts and Schedule are under the Crew field app's). The list is the browser inventory's.
  const { DEMO_APP_SETUPS } = await import("../development/demo-company/index.js");
  const { readFile } = await import("node:fs/promises");
  const inventory = await readFile(new URL("../../libraries/app-setup-workflows/app-setup-workflows.js", import.meta.url), "utf8");
  const required = [...inventory.matchAll(/workflow\('([a-z._]+)', '[^']+', 'required'/g)].map((match) => match[1]!);
  const external = [...inventory.matchAll(/setup\.declare\('([a-z._]+)', \{ mode:'required', external:true/g)].map((match) => match[1]!);
  assert.deepEqual([...DEMO_APP_SETUPS].sort(), required.filter((key) => !external.includes(key)).sort(), "every required app setup with its own record");
  const { readBranchModule } = await import("../platform/storage.js");
  const workflows = (await readBranchModule(org, "default", "app_setup_workflows")).data.workflows as Record<string, { status: string }>;
  for (const key of DEMO_APP_SETUPS) assert.equal(workflows[key]?.status, "complete", `${key} is set up`);

  // ---- Running again changes nothing and returns the same ids.
  const again = await demoCompany(ctx, {});
  assert.deepEqual(again, company);
  assert.deepEqual(await appsAndCapabilities(org), configured);
  assert.equal((await (await import("../labor/pay-sheets.js")).listPaySheets(org)).length, 7);

  // ---- A copy of an older master: the proposal is made again from today's library template, with its own name and
  // payments kept; one that is current, or that someone edited, is left alone.
  const { refreshDemoProposal } = await import("../development/demo-company/setup.js");
  const demoCtx = ctx;
  assert.equal(await refreshDemoProposal(demoCtx), false, "current already");
  const was = await docs.readDocumentTemplate(org, company.templates.proposal) as any;
  const setupRecord = was.metadata.document_setup;
  await docs.patchDocumentTemplate(org, company.templates.proposal, { metadata: { document_setup: { ...setupRecord, base_sha256: "older", edited: true } } }, demoCtx);
  assert.equal(await refreshDemoProposal(demoCtx), false, "someone edited it");
  await docs.patchDocumentTemplate(org, company.templates.proposal, { metadata: { document_setup: { ...setupRecord, base_sha256: "older", edited: false } } }, demoCtx);
  assert.equal(await refreshDemoProposal(demoCtx), true);
  const fresh = await docs.readDocumentTemplate(org, company.templates.proposal) as any;
  assert.ok(fresh.current_version > was.current_version); assert.equal(fresh.name, "Proposal");
  assert.equal(fresh.metadata.document_setup.base_sha256, setupRecord.base_sha256);
  const freshVersion = await docs.readDocumentTemplateVersion(org, company.templates.proposal) as any;
  assert.deepEqual(freshVersion.definition.params.payment_schedule.default.map((row: any) => row.percent), [40, 30, 30]);
  assert.equal(await refreshDemoProposal(demoCtx), false, "once");

  // ---- A company built before there was one proposal: its gutter and siding proposals are archived and unpinned.
  const current = await docs.readDocumentTemplateVersion(org, company.templates.proposal) as any;
  for (const id of RETIRED_DEMO_TEMPLATES) await docs.createDocumentTemplate(org, { id, name: id, document_type: "proposal", status: "active", definition: current.definition, metadata: { demo_company: true } }, ctx);
  const settings = await import("../documents/settings.js");
  await settings.savePinnedTemplateIds(org, [pinned[0]!, ...RETIRED_DEMO_TEMPLATES, ...pinned.slice(1)]);
  await demoCompany(ctx, {});
  assert.deepEqual(await settings.readPinnedTemplateIds(org), pinned, "the extra proposals are unpinned");
  for (const id of RETIRED_DEMO_TEMPLATES) assert.equal(((await docs.readDocumentTemplate(org, id)) as any).status, "archived", id);
});

test("trades turned off leave out their subcontractors, price book items and proposals", async () => {
  const { demoCompany } = await import("../development/demo-company/index.js");
  const ctx = await launch("Demo company, roofing only");
  const company = await demoCompany(ctx, { trades: { gutters: false, siding: false } });
  assert.deepEqual(company.subs, { gutters: [], siding: [] });
  assert.deepEqual(company.productionBoards, { roofing: "demo_roofing" });
  assert.deepEqual((await (await import("../appointments/setup.js")).readAppointmentSetup(ctx.orgId)).kinds.map((kind: any) => kind.id), ["sales", "roof_installation", "roof_repair"], "only the roofing appointments");
  assert.deepEqual(company.pricebook.gutters, {});
  assert.equal(company.templates.proposal, "tpl_setup_proposal");
  assert.equal(company.crews.length, 3);

  const ctx2 = await launch("Demo company, siding only");
  const siding = await demoCompany(ctx2, { trades: { roofing: false, gutters: false } });
  assert.equal(siding.crews.length, 0);
  assert.equal(siding.subs.siding.length, 2);
  assert.equal(siding.templates.proposal, "tpl_setup_proposal", "a siding company has the same one proposal");
});
