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
