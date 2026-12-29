import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { moneyFixture, payInvoice, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("payments-statements");

const DAY = 86_400_000, dayFrom = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

test("a statement lists what was charged, paid and credited, and sales tax is counted by rate", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "statement_project", { deposit: 0, final: 1_000 });
  await signedProject(client, orgId, "statement_quiet", { deposit: 0, final: 500 });
  const bill = async (cents: number, taxPercent: number, due: string) => {
    const { invoice } = await client.request("POST", `${base}/projects/statement_project/invoices`, {
      line_items: [{ type: "manual", description: "Work", amount_cents: cents }], tax_enabled: taxPercent > 0, tax_percent: taxPercent, due_date: due
    });
    await client.request("POST", `${base}/invoices/${invoice.id}/mark-due`, { due_at: `${due}T00:00:00.000Z` });
    return invoice;
  };
  const taxed = await bill(10_000, 8, dayFrom(-40)), plain = await bill(5_000, 0, dayFrom(20));
  assert.equal(taxed.total_cents, 10_800);
  await payInvoice(client, orgId, taxed, 5_400);
  await client.request("POST", `${base}/credits`, { kind: "credit", invoice_id: taxed.id, amount_cents: 1_080, reason: "Late start" });
  await client.request("POST", `${base}/credits`, { kind: "credit", project_id: "statement_project", amount_cents: 300, reason: "Goodwill" });

  const { statement } = await client.request("GET", `${base}/statements?project_id=statement_project`);
  assert.equal(statement.opening_balance_cents, 0);
  assert.deepEqual(statement.totals, { charged_cents: 15_800, paid_cents: 5_400, refunded_cents: 0, credited_cents: 1_380 });
  assert.equal(statement.closing_balance_cents, 15_800 - 5_400 - 1_380);
  assert.equal(statement.lines.at(-1).balance_cents, statement.closing_balance_cents);
  assert.deepEqual(statement.aging, { current: 5_000, days_1_30: 0, days_31_60: 4_320, days_61_90: 0, days_over_90: 0 });
  assert.equal(statement.unapplied_cents, 300, "a credit not used yet counts, and is told apart");
  assert.deepEqual(statement.open_items.map((row: any) => [row.id, row.open_cents]).sort(), [[plain.id, 5_000], [taxed.id, 4_320]].sort());

  const later = (await client.request("GET", `${base}/statements?project_id=statement_project&from=${dayFrom(2)}&through=${dayFrom(3)}`)).statement;
  assert.deepEqual([later.opening_balance_cents, later.lines.length, later.closing_balance_cents], [9_020, 0, 9_020], "what came before the period is its opening balance");
  const contact = (await client.request("GET", `${base}/statements?contact_id=contact_statement_project`)).statement;
  assert.deepEqual([contact.closing_balance_cents, contact.customer.name], [9_020, "Pat Customer"]);
  assert.equal(await client.refused("GET", `${base}/statements`), "statement_target_required");
  assert.equal(await client.refused("GET", `${base}/statements?project_id=statement_project&from=2026-05-02&through=2026-05-01`), "statement_period_invalid");

  const tax = (await client.request("GET", `${base}/sales-tax?from=${dayFrom(-2)}&through=${dayFrom(2)}`)).report;
  assert.deepEqual(tax.rates.map((row: any) => [row.tax_percent, row.sales_cents, row.taxable_cents, row.tax_cents, row.credited_tax_cents, row.net_tax_cents, row.received_cents, row.received_tax_cents]), [
    [8, 10_000, 10_000, 800, 80, 720, 5_400, 400],
    [0, 5_000, 0, 0, 0, 0, 0, 0]
  ]);
  assert.equal((await client.request("GET", `${base}/sales-tax?from=2020-01-01&through=2020-12-31`)).report.totals.tax_cents, 0);

  await client.request("POST", `${base}/invoices/${plain.id}/void`, {});
  const after = (await client.request("GET", `${base}/statements?project_id=statement_project`)).statement;
  assert.equal(after.closing_balance_cents, 4_020, "a void invoice is not on the statement");
});

test("a statement prints and is emailed through the shared document path", { skip: process.env.CHROME_PATH ? false : "CHROME_PATH is not set" }, async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "printed_project", { deposit: 250, final: 1_000 });
  await client.request("POST", `${base}/payments`, { project_id: "printed_project", amount_cents: 10_000, method: { type: "check" } });
  const pdf = await client.raw("GET", `${base}/statements/pdf?project_id=printed_project`);
  assert.equal(pdf.statusCode, 200, String(pdf.body).slice(0, 400));
  assert.equal(pdf.headers["content-type"], "application/pdf");
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), "%PDF-");
  if (process.env.STATEMENT_PDF_OUT) writeFileSync(process.env.STATEMENT_PDF_OUT, pdf.rawPayload);
  const emailed = await client.request("POST", `${base}/statements/email`, { project_id: "printed_project", request_id: "statement-1" });
  assert.equal(emailed.recipient, "printed_project@example.test");
});
