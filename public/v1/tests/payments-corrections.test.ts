// Recording and correcting (payments/corrections.ts) and expenses (payments/expense_records.ts), docs/architecture/payments.md.
import assert from "node:assert/strict";
import test from "node:test";
import { boardMockMerchant, moneyFixture, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("corrections");
const base = (orgId: string) => `/v1/payments/organizations/${orgId}`;
const owed = async (client: any, orgId: string, projectId: string, label: string) =>
  ((await client.request("GET", `${base(orgId)}/projects/${projectId}/obligations`)).obligations as any[]).find((row) => row.label === label);

test("a draft invoice can be rewritten, an issued one only in its due date and note", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_edit", { deposit: 1000, final: 4000 });
  const deposit = await owed(client, orgId, "p_edit", "Deposit");
  const { invoice } = await client.request("POST", `${base(orgId)}/projects/p_edit/invoices`, { line_items: [{ type: "payment", obligation_id: deposit.id }, { type: "manual", description: "Vent", amount_cents: 5_000 }], notes: "First", retainage_percent: 10 });
  assert.deepEqual([invoice.total_cents, invoice.retained_cents], [105_000, 10_500]);

  const noted = (await client.request("PATCH", `${base(orgId)}/invoices/${invoice.id}`, { notes: "Second", due_date: "2031-02-03" })).invoice;
  assert.deepEqual([noted.id, noted.invoice_number, noted.total_cents, noted.retained_cents, noted.notes, noted.due_date, noted.created_at], [invoice.id, invoice.invoice_number, 105_000, 10_500, "Second", "2031-02-03", invoice.created_at]);
  const lines = (await client.request("PATCH", `${base(orgId)}/invoices/${invoice.id}`, { line_items: [{ type: "manual", description: "Skylight", amount_cents: 20_000 }], retainage_percent: 0 })).invoice;
  assert.deepEqual([lines.total_cents, lines.obligation_ids, lines.line_items.length, lines.notes], [20_000, [], 1, "Second"]);

  await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/mark-due`, { due_at: "2031-02-03" });
  assert.equal(await client.refused("PATCH", `${base(orgId)}/invoices/${invoice.id}`, { line_items: [{ type: "manual", description: "More", amount_cents: 1 }] }), "invoice_issued");
  const later = (await client.request("PATCH", `${base(orgId)}/invoices/${invoice.id}`, { due_date: "2031-03-04", notes: "Third" })).invoice;
  assert.deepEqual([later.due_date, later.notes, later.balance_due_cents], ["2031-03-04", "Third", 20_000]);
  const charge = ((await client.request("GET", `${base(orgId)}/projects/p_edit/obligations`)).obligations as any[]).find((row) => row.id === later.obligation_ids[0]);
  assert.equal(charge.due_at.slice(0, 10), "2031-03-04", "what is owed is due the same day");
  await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/void`, {});
  assert.equal(await client.refused("PATCH", `${base(orgId)}/invoices/${invoice.id}`, { notes: "x" }), "invoice_void");
});

test("sending keeps the due date an invoice was given, else counts its terms from that day, else is due today", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  const { saveBranchModule } = await import("../platform/storage.js"), { organizationCalendar } = await import("../payments/receivable_lines.js");
  const { today } = await organizationCalendar(orgId), inDays = (days: number) => new Date(Date.parse(`${today}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const terms = (days: number) => saveBranchModule(orgId, "default", "payment_settings", { data: { default_due_days: days } });
  const drafted = inDays(-20), chosen = inDays(45);
  const ways: Record<string, (projectId: string, invoiceId: string) => Promise<any>> = {
    email: (_projectId, invoiceId) => client.request("POST", `${base(orgId)}/invoices/${invoiceId}/email`, { recipient: "customer@example.test", include_portal_link: true }),
    issue: (_projectId, invoiceId) => client.request("POST", `${base(orgId)}/invoices/${invoiceId}/mark-due`, {})
  };
  for (const [way, send] of Object.entries(ways)) {
    for (const [name, days, dueDate, expected] of [["own", 14, chosen, chosen], ["terms", 14, "", inDays(14)], ["neither", 0, "", today]] as const) {
      const projectId = `p_${way}_${name}`;
      await terms(days);
      await signedProject(client, orgId, projectId, { deposit: 1000, final: 4000 });
      const deposit = await owed(client, orgId, projectId, "Deposit");
      const { invoice } = await client.request("POST", `${base(orgId)}/projects/${projectId}/invoices`, { obligation_ids: [deposit.id], issue_date: drafted, ...(dueDate ? { due_date: dueDate } : {}) });
      // A change that says nothing about the date does not make it one somebody chose.
      await client.request("PATCH", `${base(orgId)}/invoices/${invoice.id}`, { notes: "Thank you" });
      await send(projectId, invoice.id);
      const sent = (await client.request("GET", `${base(orgId)}/invoices/${invoice.id}`)).invoice;
      assert.equal(sent.due_date, expected, `${way}, ${name}`);
      assert.equal((await owed(client, orgId, projectId, "Deposit")).due_at.slice(0, 10), expected, `${way}, ${name}: what is owed is due the same day`);
      await terms(60);
      await send(projectId, invoice.id);
      assert.equal((await client.request("GET", `${base(orgId)}/invoices/${invoice.id}`)).invoice.due_date, expected, `${way}, ${name}: sending again changes nothing`);
    }
  }
  await terms(14);
  await signedProject(client, orgId, "p_batch", { deposit: 1000, final: 4000 });
  const { item } = await client.request("POST", `${base(orgId)}/invoice-batches/b_due_dates/items`, { project_id: "p_batch", send: true, recipient: "customer@example.test" });
  assert.equal((await client.request("GET", `${base(orgId)}/invoices/${item.invoice_id}`)).invoice.due_date, inDays(14), "a batch uses the same terms");
});

test("a scheduled payment is renamed and dated until an invoice bills it, never its amount", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_sched", { deposit: 1000, final: 4000 });
  const final = await owed(client, orgId, "p_sched", "Final Payment"), at = `${base(orgId)}/obligations/${final.id}`;
  const changed = (await client.request("PATCH", at, { label: "Last payment", due_date: "2031-05-06" })).obligation;
  assert.deepEqual([changed.label, changed.due_at.slice(0, 10), changed.amount_cents, changed.status], ["Last payment", "2031-05-06", 400_000, "scheduled"]);
  await assert.rejects(client.request("PATCH", at, { amount_cents: 1 }));
  await client.request("POST", `${base(orgId)}/projects/p_sched/invoices`, { obligation_ids: [final.id] });
  assert.equal(await client.refused("PATCH", at, { label: "Again" }), "payment_obligation_invoiced");
});

test("a recorded payment pays what is named, can be moved, and is voided only when nobody charged it", async () => {
  const client = sessionClient(), { orgId, userId } = await registerOwner(client) as any;
  await boardMockMerchant(client, orgId);
  await signedProject(client, orgId, "p_pay", { deposit: 1000, final: 4000 });
  const issue = async (label: string) => {
    const { invoice } = await client.request("POST", `${base(orgId)}/projects/p_pay/invoices`, { obligation_ids: [(await owed(client, orgId, "p_pay", label)).id] });
    return (await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/mark-due`, {})).invoice;
  };
  const deposit = await issue("Deposit"), final = await issue("Final Payment");
  const balance = async (invoice: any) => (await client.request("GET", `${base(orgId)}/invoices/${invoice.id}`)).invoice.balance_due_cents;
  const invoke = async (action: string, input: Record<string, unknown>, key: string) => (await client.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action, target: { scope: "organization", organizationId: orgId }, input, idempotencyKey: key })).value;

  const made = await invoke("payments.payment.record", { project_id: "p_pay", amount_cents: 60_000, method: "check", reference: "1042", received_date: "2026-03-04", invoice_ids: [final.id] }, "pay-1");
  assert.deepEqual([await balance(deposit), await balance(final), made.unapplied_cents, made.payment.received_at.slice(0, 10), made.payment.method.reference], [100_000, 340_000, 0, "2026-03-04", "1042"]);
  await assert.rejects(invoke("payments.payment.record", { project_id: "p_pay", amount_cents: 1, method: "card" }, "pay-card"));

  const at = `${base(orgId)}/payments/${made.payment.id}`;
  assert.equal(await client.refused("POST", `${at}/reallocate`, { allocations: [{ invoice_id: deposit.id, amount_cents: 60_001 }] }), "allocation_exceeds_payment");
  assert.equal(await client.refused("POST", `${at}/reallocate`, { allocations: [{ invoice_id: "nope", amount_cents: 1 }] }), "invoice_not_found");
  assert.equal(await balance(final), 340_000, "a refused change leaves the payment where it was");
  const moved = await client.request("POST", `${at}/reallocate`, { allocations: [{ invoice_id: deposit.id, amount_cents: 50_000 }] });
  assert.deepEqual([await balance(deposit), await balance(final), moved.unapplied_cents], [50_000, 400_000, 10_000]);

  const voided = await client.request("POST", `${at}/void`, { reason: "Wrong customer" });
  assert.deepEqual([voided.payment.status, voided.invoices.length, await balance(deposit)], ["voided", 1, 100_000]);
  assert.equal((await client.request("POST", `${at}/void`, {})).payment.status, "voided", "a second press changes nothing");
  const { projectMoneySummary, createPayment } = await import("../payments/storage.js");
  assert.equal((await projectMoneySummary(orgId, "p_pay")).total_collected_cents, 0);

  const charged = await createPayment(orgId, { project_id: "p_pay", amount_cents: 1_000, provider: "mock", processor: { provider: "mock", provider_intent_id: "pi_x" }, allocate: false }, { orgId, userId: userId || "u", branchId: "default" } as any);
  assert.equal(await client.refused("POST", `${base(orgId)}/payments/${charged.payment.id}/void`, {}), "payment_processor_charge");
});

test("what was typed about a recorded payment is put right, on a day that has come", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_edit", { deposit: 1000, final: 4000 });
  const check = { project_id: "p_edit", amount_cents: 100_000, method: { type: "check", label: "Check #14", check_number: "14" } };
  assert.equal(await client.refused("POST", `${base(orgId)}/payments`, { ...check, received_at: "2999-01-01" }), "date_in_future");
  const { payment } = await client.request("POST", `${base(orgId)}/payments`, { ...check, received_at: "2026-03-04" }), at = `${base(orgId)}/payments/${payment.id}`;
  const changed = (await client.request("PATCH", at, { received_date: "2026-03-02", check_number: "#41", payer: "Pat Customer", notes: "Mailed" })).payment;
  assert.deepEqual([changed.received_at.slice(0, 10), changed.method.check_number, changed.method.label, changed.metadata.payer, changed.notes, changed.amount_cents], ["2026-03-02", "41", "Check #41", "Pat Customer", "Mailed", 100_000]);
  assert.equal(await client.refused("PATCH", at, { received_date: "2999-01-01" }), "date_in_future");
  assert.equal(await client.refused("PATCH", at, { amount_cents: 1 }), "validation_error");
  const { record, history } = await client.request("GET", `/v1/financials/organizations/${orgId}/records/${encodeURIComponent(`payment:${payment.id}`)}`);
  assert.deepEqual([record.date, record.payer, record.can.includes("edit"), history.some((entry: any) => entry.kind === "edited")], ["2026-03-02", "Pat Customer", true, true]);
  await client.request("POST", `${at}/void`, {});
  assert.equal(await client.refused("PATCH", at, { notes: "x" }), "payment_not_editable");
});

test("voiding an invoice gives its scheduled payment back the day it had", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_day", { deposit: 1000, final: 4000 });
  const before = await owed(client, orgId, "p_day", "Final Payment"), { invoice } = await client.request("POST", `${base(orgId)}/projects/p_day/invoices`, { obligation_ids: [before.id] });
  await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/mark-due`, { due_at: "2027-02-01" });
  assert.equal(String((await owed(client, orgId, "p_day", "Final Payment")).due_at).slice(0, 10), "2027-02-01");
  await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/void`, {});
  assert.equal(String((await owed(client, orgId, "p_day", "Final Payment")).due_at || ""), String(before.due_at || ""));
});

test("a payment moves to the project it was for, and a returned check is owed again and says so", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client) as any;
  await signedProject(client, orgId, "p_wrong", { deposit: 1000, final: 4000 });
  await signedProject(client, orgId, "p_right", { deposit: 1000, final: 4000 });
  const invoke = async (action: string, input: Record<string, unknown>, key: string) => (await client.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action, target: { scope: "organization", organizationId: orgId }, input, idempotencyKey: key })).value;
  const deposit = await owed(client, orgId, "p_wrong", "Deposit");
  const { payment } = await invoke("payments.payment.record", { project_id: "p_wrong", amount_cents: 120_000, method: "check", reference: "1042", obligation_ids: [deposit.id] }, "wrong");
  const left = async (projectId: string, label: string) => { const row = await owed(client, orgId, projectId, label); return row.amount_cents - row.allocated_cents; };
  assert.equal(await left("p_wrong", "Deposit"), 0);

  const move = `/v1/financials/organizations/${orgId}/payments/${payment.id}/move`;
  assert.equal(await client.refused("POST", move, { project_id: "p_nowhere" }), "project_not_found");
  const moved = await client.request("POST", move, { project_id: "p_right" });
  assert.deepEqual([moved.moved, moved.payment.project_id], [true, "p_right"]);
  assert.deepEqual([await left("p_wrong", "Deposit"), await left("p_right", "Deposit"), await left("p_right", "Final Payment")], [100_000, 0, 380_000], "what is due first there, then the next");
  const { projectMoneySummary } = await import("../payments/storage.js");
  assert.deepEqual([(await projectMoneySummary(orgId, "p_wrong")).total_collected_cents, (await projectMoneySummary(orgId, "p_right")).total_collected_cents], [0, 120_000]);
  assert.equal((await client.request("POST", move, { project_id: "p_right" })).moved, false, "a second press changes nothing");
  const detail = async () => await client.request("GET", `/v1/financials/organizations/${orgId}/records/payment:${payment.id}`);
  const story = (await detail()).history.find((entry: any) => entry.kind === "moved");
  assert.ok(story?.note, "it says where it came from");

  // Marked cleared by mistake, then the bank sent it back.
  const at = `${base(orgId)}/payments/${payment.id}`;
  await client.request("POST", `${at}/clear`, {});
  assert.deepEqual((await detail()).record.can.filter((act: string) => ["clear", "unclear"].includes(act)), ["unclear"]);
  await invoke("payments.payment.unclear", { payment_id: payment.id }, "unclear");
  assert.equal((await detail()).record.state, "received");
  await client.request("POST", `${at}/void`, { reason: "returned" });
  const after = await detail();
  assert.deepEqual([after.record.state, after.record.can, await left("p_right", "Deposit")], ["failed", ["record_payment", "charge"], 100_000]);
  assert.deepEqual(after.history.map((entry: any) => entry.kind).filter((kind: string) => ["bounced", "voided", "failed"].includes(kind)), ["bounced"], "said once");
  assert.equal(await client.refused("POST", move, { project_id: "p_wrong" }), "payment_not_movable");
});

test("an expense keeps who, when and how, needs no project, moves between projects and counts once", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  for (const id of ["p_cost", "p_other"]) await signedProject(client, orgId, id, { deposit: 1000, final: 4000 });
  const { upsertDocument } = await import("../platform/storage.js"), { projectMoneySummary } = await import("../payments/storage.js");
  const cost = async (projectId: string) => (await projectMoneySummary(orgId, projectId)).expenses_to_date_cents;
  await upsertDocument(orgId, "material_lists", { id: "list_1", data: { id: "list_1", organization_id: orgId, project_id: "p_cost", resource_type: "material", title: "Shingles", status: "active", current_items: [], totals: { projected_total: 900 } }, metadata: {} }, { replace: true });

  const body = { amount_cents: 12_500, vendor: { name: "Corner Hardware" }, expense_date: "2026-04-05", method: "card", memo: "Nails", request_id: "e1" };
  const made = await client.request("POST", `${base(orgId)}/expenses`, body), again = await client.request("POST", `${base(orgId)}/expenses`, body);
  assert.equal(again.expense.id, made.expense.id);
  assert.deepEqual([made.expense.state, made.expense.project_id, made.expense.vendor.name, made.expense.expense_date, made.expense.method, made.expense.memo, made.expense.category], ["paid", "", "Corner Hardware", "2026-04-05", "card", "Nails", "other"]);
  const at = `${base(orgId)}/expenses/${made.expense.id}`;
  assert.equal(await client.refused("PATCH", at, { expense_target_keys: ["scope_resource_list:list_1"] }), "expense_targets_need_project");

  await client.request("PATCH", at, { project_id: "p_cost" });
  assert.equal(await cost("p_cost"), 12_500);
  const linked = (await client.request("PATCH", at, { expense_target_keys: ["scope_resource_list:list_1"], amount_cents: 80_000 })).expense;
  assert.deepEqual(linked.expense_target_keys, ["scope_resource_list:list_1"]);
  const once = await projectMoneySummary(orgId, "p_cost");
  assert.deepEqual([once.expenses_to_date_cents, once.projected_expenses_cents], [80_000, 90_000], "it is what the material order came to, not a cost beside it");

  const moved = (await client.request("PATCH", at, { project_id: "p_other" })).expense;
  assert.deepEqual([moved.project_id, moved.expense_target_keys], ["p_other", []]);
  assert.deepEqual([await cost("p_cost"), await cost("p_other")], [null, 80_000]);

  const file = await client.request("POST", `${at}/attachments`, { file_name: "slip.png", content_type: "image/png", data_base64: Buffer.from("png").toString("base64") });
  assert.equal(file.expense.attachments.length, 1);
  assert.equal((await client.request("DELETE", `${at}/attachments/${file.file.media_id}`, {})).expense.attachments.length, 0);
  assert.equal((await client.request("POST", `${at}/void`, {})).expense.state, "void");
  assert.equal(await cost("p_other"), null, "a cost nobody recorded is not known, never zero");
  assert.equal(await client.refused("PATCH", at, { memo: "x" }), "expense_void");

  // A bill can name the material order it pays for after it was entered.
  const { bill } = await client.request("POST", `${base(orgId)}/bills`, { vendor: { name: "Supply Co" }, amount_cents: 70_000, project_id: "p_cost" });
  assert.deepEqual((await client.request("PATCH", `${base(orgId)}/bills/${bill.id}`, { expense_target_keys: ["scope_resource_list:list_1"] })).bill.expense_target_keys, ["scope_resource_list:list_1"]);
});

test("a new project holds back what the company does, until it has its own percent", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_company", { deposit: 1000, final: 4000 });
  const { saveBranchModule } = await import("../platform/storage.js");
  await saveBranchModule(orgId, "default", "payment_settings", { data: { default_retainage_percent: 5 } });
  const percent = async () => { const row = await client.request("GET", `${base(orgId)}/projects/p_company/retainage`); return [row.retainage_percent, row.company_retainage_percent]; };
  assert.deepEqual(await percent(), [5, 5]);
  const { invoice } = await client.request("POST", `${base(orgId)}/projects/p_company/invoices`, { obligation_ids: [(await owed(client, orgId, "p_company", "Deposit")).id] });
  assert.equal(invoice.retained_cents, 5_000);
  await client.request("PUT", `${base(orgId)}/projects/p_company/retainage`, { retainage_percent: 0 });
  assert.deepEqual(await percent(), [0, 5]);
});
