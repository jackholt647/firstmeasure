import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// One conversation for every document (GP-390, docs/architecture/flows.md "Switching between document flows"): the
// document flows are one family; agentic_flow_switch hands the conversation to another kind in place, the thread takes
// the new flow's title, and a flow whose draft its host makes is offered only where the host says it can make it.
// Generate Invoice's draft changes and the Finances invoice it describes are checked here too.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flow-switch-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_agentic_switch";
const person = (userId: string) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject: string, ui: Record<string, unknown> = {}): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: { ui_context: ui }, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const flow = (name: string, agent: Record<string, unknown> = {}): any => ({ schema_version: 2, name, kind: "agentic", start: "work", steps: [{ id: "work", title: "Do the work", blocks: [] }],
  agent: { title: name, instructions: `Work on ${name}.`, opening: [{ content: `Here is ${name}.` }], widgets: [{ id: "panel", label: "Panel" }], ...agent } });

test("switching document flows: the prompt lists the others, the tool hands over in place, the thread is renamed", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Agentic switch" });
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "quote_it", definition: flow("Quote it", { subject: "document" }), publish: true });
  await saveFlow(owner, { id: "bill_it", definition: flow("Bill it", { subject: "project" }), publish: true });
  await saveFlow(owner, { id: "alone", definition: flow("Alone", { subject: "project" }), publish: true });
  const agentic = await import("../flows/agentic.js");
  agentic.registerAgenticSwitch({ flow: "quote_it", label: "quote", about: "new work", document_type: "proposal", host: true });
  agentic.registerAgenticSwitch({ flow: "bill_it", label: "bill", about: "work done" });
  agentic.registerAgenticSwitch({ flow: "not_here", label: "ghost", about: "a flow this organization does not have" });

  const billing = await agentic.ensureAgenticFlowConversation(owner, "bill_it", { project_id: "proj_switch_1" });
  const subject = String(billing.thread.subject_id);
  const prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /Other documents/);
  assert.match(prompt, /- quote_it: quote: new work/);
  assert.doesNotMatch(prompt, /bill_it: bill/);
  assert.doesNotMatch(prompt, /not_here/, "a flow the organization does not have is not offered");
  // A flow outside the family says nothing of switching.
  const lone = await agentic.ensureAgenticFlowConversation(owner, "alone", { project_id: "proj_switch_1" });
  assert.doesNotMatch(await agentic.agenticFlowConversationContext(owner, String(lone.thread.subject_id)), /Other documents/);

  const tool = agentic.agenticFlowTools.find((entry) => entry.name === "agentic_flow_switch")!;
  assert.notEqual(tool.gate!(run(owner, "material-calculations")), true);
  // A draft its host makes: only where the workspace says it can make it.
  const nowhere = run(owner, subject);
  assert.match(JSON.stringify(await tool.execute(nowhere, { flow: "quote_it" }, "s1")), /cannot be started from this screen/);
  assert.deepEqual(nowhere.renders, []);
  assert.match(JSON.stringify(await tool.execute(run(owner, subject), { flow: "alone" }, "s2")), /Switch to one of/);
  const here = run(owner, subject, { switch_to: "quote_it,bill_it" });
  assert.equal((await tool.execute(here, { flow: "quote_it" }, "s3") as any).ok, true);
  assert.deepEqual(here.renders, [{ type: "agentic_flow_next", flow: "quote_it", switch: true, document_type: "proposal", project_id: "proj_switch_1" }]);
  assert.match(JSON.stringify(await tool.execute(run(owner, String(lone.thread.subject_id)), { flow: "quote_it" }, "s4")), /does not switch/);

  // The workspace opens the other flow on the same conversation: its subject and title are the new flow's.
  const quoted = await agentic.ensureAgenticFlowConversation(owner, "quote_it", { document_id: "doc_switch_1", continue_thread: String(billing.thread.id), switch: true });
  assert.equal(quoted.thread.id, billing.thread.id);
  assert.equal(quoted.thread.subject_id, "agentic-flow:quote_it:doc_switch_1");
  assert.equal(quoted.thread.title, "Quote it");
  // A chain (no switch) keeps the title it had (GP-366).
  const back = await agentic.ensureAgenticFlowConversation(owner, "bill_it", { project_id: "proj_switch_2", continue_thread: String(billing.thread.id) });
  assert.equal(back.thread.title, "Quote it");
});

test("Generate Invoice: the agent's changes to the draft, and the Finances invoice it describes", async () => {
  const { applyInvoiceChanges, invoiceInputFromDraft } = await import("../documents/invoice-assistant.js");
  const resolved = { account: { bill_options: [{ value: "obl_1", label: "Deposit", price_cents: 50000 }, { value: "balance", label: "Remaining balance", price_cents: 90000 }] } };
  const { params, skipped } = applyInvoiceChanges({ bill: "", line_items: [], tax_enabled: false }, resolved, {
    bill: "deposit", add_charges: [{ name: "Dump fee", unit_price: 250 }], due_date: "2026-12-15", issue_date: "next week", tax_percent: 8.25, notes: "Thanks!"
  });
  assert.equal(params.bill, "obl_1");
  assert.equal((params.line_items as any[])[0].name, "Dump fee");
  assert.equal((params.line_items as any[])[0].unit_price, 250);
  assert.equal(params.due_date, "2026-12-15");
  assert.equal(params.tax_percent, 8.25);
  assert.equal(params.tax_enabled, true, "a tax percent turns sales tax on");
  assert.equal(params.notes, "Thanks!");
  assert.deepEqual(skipped, ['issue_date "next week" (a date is YYYY-MM-DD)']);
  assert.match(applyInvoiceChanges({}, resolved, { bill: "the roof" }).skipped[0], /bill one of: Deposit, Remaining balance/);
  assert.equal(applyInvoiceChanges({ bill: "obl_1" }, resolved, { bill: "none" }).params.bill, "");

  const input = invoiceInputFromDraft({
    account: { schedule: [{ id: "obl_1", label: "Deposit", amount_cents: 50000 }] },
    billing: { obligation_ids: ["obl_1"] },
    line_items: [{ name: "Dump fee", quantity: 1, unit_price: 250 }, { name: "Free", unit_price: 0 }],
    tax_enabled: true, tax_percent: 8.25, issue_date: "2026-12-01", due_date: "2026-12-15", notes: "Thanks!"
  });
  assert.deepEqual(input.line_items, [
    { type: "payment", obligation_id: "obl_1", description: "Deposit", amount_cents: 50000 },
    { type: "manual", description: "Dump fee", amount_cents: 25000 }
  ]);
  assert.equal(input.tax_enabled, true);
  assert.equal(input.tax_base, "charges");
  assert.equal(input.due_date, "2026-12-15");
});

test("Generate Invoice opening (GP-531): the project's account, and the payments it could bill as replies", async () => {
  const { projectLine, billChoices, accountSummary } = await import("../documents/invoice-assistant.js");
  const account = {
    has_contract: true, total_cents: 1200000, paid_cents: 300000, balance_cents: 900000,
    schedule: [
      { id: "obl_1", label: "Deposit", amount_cents: 300000, paid_cents: 300000, balance_cents: 0, due_text: "Paid" },
      { id: "obl_2", label: "Progress payment", amount_cents: 400000, paid_cents: 0, balance_cents: 400000, due_text: "Due on completion" },
      { id: "obl_3", label: "Final payment", amount_cents: 500000, paid_cents: 0, balance_cents: 500000, due_text: "Not yet scheduled" }
    ],
    bill_options: [
      { value: "obl_2", label: "Progress payment", description: "Due on completion", price_cents: 400000 },
      { value: "obl_3", label: "Final payment", description: "Not yet scheduled", price_cents: 500000 },
      { value: "balance", label: "Remaining balance", description: "All 2 open payments", price_cents: 900000 },
      { value: "obl_1", label: "Deposit", description: "Paid", price_cents: 300000 }
    ]
  };
  const resolved = { scope: { project: { title: "12 Oak St" }, customer: { name: "Jane Doe" }, params: { account } } };
  assert.equal(projectLine(resolved), "Let's generate an invoice for 12 Oak St (Jane Doe). The agreement is $12,000.00: $3,000.00 paid so far and $9,000.00 still owed. Next up is the progress payment, $4,000.00 (due on completion).");
  // A paid payment is not offered; the replies say what each would bill.
  assert.deepEqual(billChoices({ account }).map((choice) => choice.reply), ["Progress payment ($4,000.00)", "Final payment ($5,000.00)", "Remaining balance ($9,000.00)"]);
  assert.equal(accountSummary(resolved).owed, "$9,000.00");
  assert.match(projectLine({ scope: { project: { title: "New job" }, params: { account: { has_contract: false } } } }), /no signed agreement or payment schedule/);
});

test("Generate Change Order and Completion Certificate (GP-395): switches, the opening on the draft, a step at a time, the agent's changes", async () => {
  await import("../src/app.js").catch(() => null);
  const agentic = await import("../flows/agentic.js");
  const flows = await import("../documents/document-flows.js");
  // Both are document flows its host makes a draft for, offered to every other flow of the family.
  const offered = agentic.switchesFrom("invoice_generate");
  for (const [flow, type] of [["change_order_generate", "change_order"], ["completion_certificate_generate", "completion_certificate"]]) {
    const entry = offered.find((switched) => switched.flow === flow);
    assert.equal(entry?.document_type, type);
    assert.equal(entry?.host, true);
  }
  assert.deepEqual(agentic.agenticAbout({ agent: { subject: "document" } } as any, "doc_1"), { document_id: "doc_1" });

  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  const stepWidget = (id: string, step: string) => ({ id, label: id, source: "document", config: { step } });
  await saveFlow(owner, { id: flows.CHANGE_ORDER_FLOW_ID, definition: flow("Generate Change Order", { subject: "document", widgets: [stepWidget("change_details", "change"), stepWidget("change_payment", "payment"), { id: "preview", label: "Document" }, { id: "send", label: "Send" }] }), publish: true });
  const service = await import("../documents/service.js");
  const { document } = await service.createDocumentInstance(ORG, "proj_change_1", { document_type: "change_order", template_id: "tpl_change_order_default", params: {} }, owner) as any;
  const id = String(document.id);

  // The opening asks the first step with its form in the conversation, and the date starts as today.
  const opened = await agentic.ensureAgenticFlowConversation(owner, flows.CHANGE_ORDER_FLOW_ID, { document_id: id });
  const subject = String(opened.thread.subject_id);
  const store = await import("../documents/storage.js");
  assert.equal((await store.readDocumentInstance(ORG, id) as any).params.change_date, new Date().toISOString().slice(0, 10));
  const lines = await agentic.agenticOpeningLines(owner, flows.CHANGE_ORDER_FLOW_ID, { document_id: id }, []);
  assert.match(String(lines[0]!.content), /Let's make the change order/);
  assert.deepEqual(lines[1]!.widgets, ["change_details"]);
  assert.deepEqual(lines[1]!.suggested_replies, [flows.STEP_DONE]);
  // The prompt carries the draft every turn.
  assert.match(await agentic.agenticFlowConversationContext(owner, subject), /The change order being made now/);

  const asked = (widget: string) => ({ data: { renders: [{ type: "agentic_widget", widget, inline: true }, { type: "reply_options", suggested_replies: [flows.STEP_DONE] }] } });
  // Through the first step with nothing on it: it says what is missing.
  let turn = run(owner, subject);
  let reply = await agentic.agenticFlowPresetReply(turn, flows.STEP_DONE, asked("change_details")) as any;
  assert.match(reply.content, /I still need what is changing and why/);

  // The agent writes it from what the person said; the form and the document are drawn again.
  const tools = Object.fromEntries(flows.documentFlowTools.map((entry) => [entry.name, entry])) as Record<string, (typeof flows.documentFlowTools)[number]>;
  assert.notEqual(tools.document_flow_set!.gate!(run(owner, "material-calculations")), true);
  turn = run(owner, subject);
  const set = await tools.document_flow_set!.execute(turn, { reason: "Rotted decking along the back eave.", add_lines: [{ name: "Replace decking", quantity: 3, unit_price: 85 }], payment: "half", date: "soon" }, "k1") as any;
  assert.equal(set.ok, true);
  assert.equal(set.change_total, "$255.00");
  assert.deepEqual(set.not_changed, ['change_date "soon" (a date is YYYY-MM-DD)']);
  assert.ok(turn.renders.some((render: any) => render.widget === "change_payment" && render.set?.changed === true), "the step it changed redraws");
  assert.ok(turn.renders.some((render: any) => render.widget === "preview" && render.open === true));
  const saved = await store.readDocumentInstance(ORG, id) as any;
  assert.equal(saved.params.reason, "Rotted decking along the back eave.");
  assert.deepEqual(saved.params.payment_schedule.map((row: any) => [row.percent, row.due_rule, row.payment_kind]), [[50, "on_signature", "change_order"], [50, "project_completion", "change_order"]]);
  assert.match(JSON.stringify(await tools.document_flow_read!.execute(run(owner, subject), {}, "k2")), /Replace decking/);

  // The next question, then the document once every step is answered.
  turn = run(owner, subject);
  reply = await agentic.agenticFlowPresetReply(turn, flows.STEP_DONE, asked("change_details")) as any;
  assert.match(reply.content, /When does the customer pay/);
  assert.ok(turn.renders.some((render: any) => render.widget === "change_payment"));
  turn = run(owner, subject);
  reply = await agentic.agenticFlowPresetReply(turn, flows.STEP_DONE, asked("change_payment")) as any;
  assert.match(reply.content, /here's the change order: \$255\.00/);
  assert.ok(turn.renders.some((render: any) => render.widget === "preview" && render.open === true));
  turn = run(owner, subject);
  const offered2 = { data: { renders: [{ type: "reply_options", suggested_replies: ["Send it to the customer", "Download it", "Change something"] }] } };
  reply = await agentic.agenticFlowPresetReply(turn, "Download it", offered2) as any;
  assert.match(reply.content, /Download and Print/);
});

test("Completion certificate changes: dates checked, only what was said", async () => {
  const { DOCUMENT_FLOW_KINDS, changePaymentSchedule } = await import("../documents/document-flows.js");
  const certificate = DOCUMENT_FLOW_KINDS.find((kind) => kind.type === "completion_certificate")!;
  const { patch, skipped } = certificate.apply({}, { completed_at: "2026-11-28", warranty_start: "next week", punch_list: "Touch up the fascia", collect_final_payment: false });
  assert.deepEqual(patch, { completed_at: "2026-11-28", punch_list: "Touch up the fascia", collect_final_payment: false });
  assert.deepEqual(skipped, ['warranty_start "next week" (a date is YYYY-MM-DD)']);
  assert.equal(certificate.steps[0]!.missing({ completed_at: "2026-11-28" }), "the work completed");
  assert.equal(certificate.steps[1]!.missing({ warranty_start: "2026-11-28" }), "");
  assert.equal(changePaymentSchedule("someday"), null);
  assert.equal(changePaymentSchedule("with_final")![0]!.due_rule, "project_completion");
});
