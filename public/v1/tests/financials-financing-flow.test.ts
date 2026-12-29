import assert from "node:assert/strict";
import test, { before } from "node:test";
import { financingFixture, financingOrg, homeownerProject, saveOffers } from "./helpers/financing-fixture.js";
import { payInvoice } from "./helpers/money-fixture.js";

// A customer's loan in Financials, through the routes the app calls (docs/architecture/financials-app.md, "A customer's
// loan"): from the lender's notices to the invoice paid. The dev console's simulator plays the lender.

financingFixture("financials-financing-flow");
before(saveOffers);

test("a loan from opened to paid: the row, what it offers, Needs attention, the project and the dev console agree", async () => {
  const { client, orgId } = await financingOrg({}, { merchant: true }), project = "loan_flow", base = `/v1/financials/organizations/${orgId}`;
  await homeownerProject(client, orgId, project);
  const { patchOrganization } = await import("../platform/storage.js");
  await patchOrganization(orgId, { metadata: { sandbox_test_org: true, sandbox_instance_id: "sb_flow" } });
  const rows = async () => (await client.request("GET", `${base}/records?types=financing&project_id=${project}`)).records;
  const waiting = async () => (await client.request("GET", `${base}/attention?project_id=${project}`)).items.filter((item: any) => item.record_id?.startsWith("financing:") || ["overdue", "ready_to_invoice"].includes(item.kind));
  const summary = async () => client.request("GET", `${base}/summary?project_id=${project}`);
  const play = (step: string) => client.request("POST", "/v1/financing/simulate", { project_id: project, offer_id: "lender_personal", step });
  const act = async (action: string, input: object) => (await client.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action, target: { scope: "organization", organizationId: orgId }, input, idempotencyKey: `flow-${turn += 1}` })).value;

  let turn = 0;

  assert.deepEqual(await rows(), []);
  const before = await summary();
  assert.equal(before.used.financing, false); assert.equal(before.financing, undefined);

  await play("opened"); await play("applied");
  let [loan] = await rows();
  assert.deepEqual([loan.state, loan.can, loan.next_id], ["submitted", ["funded", "close"], undefined]);
  assert.deepEqual((await client.request("GET", `/v1/signup-sandbox/development/console/financing?project_id=${project}`)).records.map((row: any) => row.state), ["applied"]);

  await play("funded"); [loan] = await rows();
  assert.equal(loan.state, "funded"); assert.ok(loan.next_id); assert.equal(loan.can[1], "close");
  let items = await waiting();
  const mine = items.filter((item: any) => item.kind === "financing_funded");
  assert.deepEqual([mine.length, mine[0].record_id, mine[0].act], [1, loan.id, loan.can[0]], JSON.stringify(items));
  assert.ok(!items.some((item: any) => item.record_id === loan.next_id), "one thing to do is one row");
  const after = await summary();
  assert.deepEqual(after.financing.map((row: any) => row.state), ["funded"]);
  assert.deepEqual(after.figures, before.figures, "a funded loan moves no figure");
  assert.deepEqual([loan.can[0], mine[0].amount_cents], ["invoice", 100000], "the amount due now, not invoiced yet");

  await play("reversed"); [loan] = await rows();
  assert.deepEqual([loan.state, loan.can], ["check", ["funded", "close"]]);
  assert.ok((await waiting()).some((item: any) => item.kind === "financing_check" && item.act === "funded"));
  const id = loan.id.replace("financing:", "");
  for (const [action, state] of [["financing.record.funded", "funded"], ["financing.record.close", "void"], ["financing.record.reopen", null]] as const) {
    const answer = await act(action, { financing_id: id });
    [loan] = await rows();
    if (state) assert.equal(loan.state, state, `${action} ${JSON.stringify(answer).slice(0, 300)}`);
    if (action === "financing.record.close") { assert.deepEqual(loan.can, ["reopen"]); assert.deepEqual((await waiting()).filter((item: any) => item.record_id === loan.id), []); }
  }
  assert.equal(loan.state, "funded", "reopened where it was");
  // Invoiced: the same loan now asks to send that invoice, and only that.
  const pay = `/v1/payments/organizations/${orgId}`;
  const { invoice } = await client.request("POST", `${pay}/projects/${project}/invoices`, { obligation_ids: [loan.next_id.replace("scheduled:", "")] });
  [loan] = await rows();
  assert.deepEqual([loan.next_id, loan.can], [`invoice:${invoice.id}`, ["send", "close"]]);
  await client.request("POST", `${pay}/invoices/${invoice.id}/mark-due`, {});
  assert.deepEqual(await waiting(), [], "asked for: nothing waits on the company");
  await payInvoice(client, orgId, invoice, 100000);
  [loan] = await rows();
  const [rest] = await waiting();
  assert.deepEqual([loan.state, loan.can[0], rest.kind, rest.amount_cents], ["funded", "invoice", "financing_funded", 400000], "then the amount that is left");
  const last = await client.request("POST", `${pay}/projects/${project}/invoices`, { obligation_ids: [loan.next_id.replace("scheduled:", "")] });
  await client.request("POST", `${pay}/invoices/${last.invoice.id}/mark-due`, {});
  await payInvoice(client, orgId, last.invoice, 400000);
  [loan] = await rows();
  assert.deepEqual([loan.state, loan.can], ["paid", []]);
  assert.deepEqual(await waiting(), []);
  const detail = await client.request("GET", `${base}/records/${encodeURIComponent(loan.id)}`);
  assert.deepEqual([detail.financing.owed_cents, detail.allocations.map((row: any) => row.amount_cents).sort()], [0, [100000, 400000]]);
  assert.deepEqual(detail.history.map((row: any) => row.kind).slice(0, 7), ["loan_opened", "loan_applied", "loan_funded", "loan_reversed", "loan_funded", "loan_closed", "reopened"]);

  const settings = await act("financing.settings.save", { portal: false });
  assert.deepEqual(settings.settings, { portal: false, documents: false, email: false });
});
