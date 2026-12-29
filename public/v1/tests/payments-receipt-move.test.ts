import assert from "node:assert/strict";
import { test } from "node:test";
import { moneyFixture, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("payments-receipt-move");

test("a receipt on the wrong project moves, keeps the vendor it was corrected to, and stays accepted", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "receipt_wrong", { deposit: 100, final: 300 });
  await signedProject(client, orgId, "receipt_right", { deposit: 100, final: 300 });
  const upload = async () => (await client.request("POST", `${base}/projects/receipt_wrong/receipts`, { file_name: "fuel.txt", content_type: "text/plain", file_base64: Buffer.from("SHELL\nTotal $41.20").toString("base64") })).receipt;
  const receipt = await upload(), one = `${base}/receipts/${receipt.id}`;
  await client.request("PATCH", one, { vendor_name: "Shell", total_cents: 4_120 });
  await client.request("POST", `${one}/apply`, { target_keys: ["expense_category:other"] });
  const moved = (await client.request("POST", `${one}/project`, { project_id: "receipt_right" })).receipt;
  assert.deepEqual([moved.project_id, moved.status, moved.attributed_target_keys, moved.user_overrides.vendor_name], ["receipt_right", "applied", ["expense_category:other"], "Shell"]);
  const { readDocument } = await import("../platform/storage.js");
  const papers = async (project: string) => ((await readDocument(orgId, "projects", project) as any).data.documents || []).filter((row: any) => row.metadata?.receipt_id === receipt.id).length;
  assert.deepEqual([await papers("receipt_wrong"), await papers("receipt_right")], [0, 1], "its picture goes with it");
  await client.request("POST", `${one}/apply`, { target_keys: ["expense_category:other"], reimbursement: { payee_ref: { kind: "manual_payee", id: "luis", name: "Luis" } } });
  assert.equal(await client.refused("POST", `${one}/project`, { project_id: "receipt_wrong" }), "receipt_being_paid_back");

  const settings = await client.request("GET", `${base}/cost-settings`);
  assert.deepEqual(settings.categories.map((row: any) => row.id), ["material_order", "labor", "subcontractors", "equipment", "permits", "dump_fees", "fuel", "reimbursement", "other"]);
  assert.deepEqual(settings.receipts, { require_date: false, require_time: false });
  assert.equal((await sessionClient().raw("GET", `${base}/cost-settings`)).statusCode, 401);
});

test("a receipt for no project is the company's own cost, and can be given a project later", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "receipt_job", { deposit: 100, final: 300 });
  const { receipt } = await client.request("POST", `${base}/projects/receipt_job/receipts`, { file_name: "fuel.txt", content_type: "text/plain", file_base64: Buffer.from("SHELL\nTotal $41.20").toString("base64") });
  const one = `${base}/receipts/${receipt.id}`;
  await client.request("PATCH", one, { vendor_name: "Shell", total_cents: 4_120 });
  assert.equal((await client.request("POST", `${one}/project`, { project_id: "" })).receipt.project_id, "");
  const done = await client.request("POST", `${one}/apply`, { target_keys: ["expense_category:fuel"] });
  assert.deepEqual([done.receipt.status, done.receipt.attributed_target_keys], ["applied", ["expense_category:fuel"]]);
  const records = (await client.request("GET", `/v1/financials/organizations/${orgId}/records?types=receipt`)).records;
  assert.deepEqual([records[0].state, records[0].project, records[0].amount_cents], ["applied", null, 4_120]);
  const moved = (await client.request("POST", `${one}/project`, { project_id: "receipt_job" })).receipt;
  assert.deepEqual([moved.project_id, moved.status], ["receipt_job", "applied"], "still counted, now on the job");
});

test("a receipt is sorted into the category its reader found, and the same picture is known on any project", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "receipt_first", { deposit: 100, final: 300 });
  await signedProject(client, orgId, "receipt_second", { deposit: 100, final: 300 });
  const picture = { file_name: "fuel.txt", content_type: "text/plain", file_base64: Buffer.from("SHELL\nTotal $41.20").toString("base64") };
  const { receipt } = await client.request("POST", `${base}/projects/receipt_first/receipts`, picture), one = `${base}/receipts/${receipt.id}`;
  assert.deepEqual(receipt.suggested_target_keys, [], "read without a category");
  const { readReceipt, saveReceiptRecord } = await import("../payments/expenses.js"), stored = await readReceipt(orgId, receipt.id);
  await saveReceiptRecord(orgId, { ...stored, extraction: { ...(stored.extraction as object), category_id: "fuel" } });
  assert.deepEqual((await client.request("PATCH", one, { total_cents: 4_120 })).receipt.suggested_target_keys, ["expense_category:fuel"]);
  const again = (await client.request("POST", `${base}/projects/receipt_second/receipts`, picture)).receipt;
  assert.equal(again.duplicate_of_receipt_id, receipt.id);
});
