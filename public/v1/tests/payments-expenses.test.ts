import assert from "node:assert/strict";
import { test } from "node:test";
import { moneyFixture, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("payments-expenses");

test("an expense is entered with or without a project, corrected, moved and voided", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "expense_project", { deposit: 100, final: 300 });
  await signedProject(client, orgId, "expense_other", { deposit: 100, final: 300 });
  assert.equal(await client.refused("POST", `${base}/expenses`, { vendor: {}, amount_cents: 1_000 }), "vendor_required");
  assert.equal(await client.refused("POST", `${base}/expenses`, { vendor: { name: "City" }, amount_cents: 1_000, category: "nope" }), "bill_category_unknown");
  assert.equal(await client.refused("POST", `${base}/expenses`, { vendor: { name: "City" }, amount_cents: 1_000, project_id: "gone" }), "project_not_found");

  const entry = { vendor: { name: "City of Columbus" }, amount_cents: 12_500, category: "other", expense_date: "2026-01-05", method: "card", memo: "Permit", project_id: "", request_id: "expense-1" };
  const { expense } = await client.request("POST", `${base}/expenses`, entry);
  assert.equal((await client.request("POST", `${base}/expenses`, entry)).expense.id, expense.id, "the same request makes one expense");
  assert.deepEqual([expense.vendor, expense.amount_cents, expense.expense_date, expense.category, expense.method, expense.memo, expense.project_id, expense.state],
    [{ id: "", name: "City of Columbus" }, 12_500, "2026-01-05", "other", "card", "Permit", "", "paid"]);

  const one = `${base}/expenses/${expense.id}`, spent = async (project: string) => (await client.request("GET", `${base}/projects/${project}/expense-summary`)).expense_summary.targets.filter((row: any) => row.source_id === expense.id).map((row: any) => [row.title, row.actual_override_cents]);
  const moved = (await client.request("PATCH", one, { project_id: "expense_project", amount_cents: 13_000, category: "material_order" })).expense;
  assert.deepEqual([moved.project_id, moved.amount_cents, moved.category, moved.memo], ["expense_project", 13_000, "material_order", "Permit"]);
  assert.deepEqual(await spent("expense_project"), [["City of Columbus", 13_000]], "it is one of the project's costs");
  await client.request("PATCH", one, { project_id: "expense_other" });
  assert.deepEqual([await spent("expense_project"), (await spent("expense_other")).length], [[], 1]);
  assert.equal((await client.request("PATCH", one, { project_id: "" })).expense.project_id, "");
  await client.request("PATCH", one, { project_id: "expense_other" });
  assert.equal((await client.request("POST", `${one}/void`)).expense.state, "void");
  assert.equal((await client.request("POST", `${one}/void`)).expense.state, "void", "voiding twice changes nothing");
  assert.deepEqual(await spent("expense_other"), [], "a void expense costs nothing");
  assert.equal(await client.refused("PATCH", one, { memo: "Late" }), "expense_void");
});

test("an expense keeps its files, and the categories are what the company set", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  const { expense } = await client.request("POST", `${base}/expenses`, { vendor: { name: "Shell" }, amount_cents: 6_420 }), one = `${base}/expenses/${expense.id}`;
  assert.equal(expense.category, "other");
  assert.equal(await client.refused("POST", `${one}/attachments`, { file_name: "x.html", content_type: "text/html", data_base64: "PGI+" }), "bill_attachment_type");
  const { file } = await client.request("POST", `${one}/attachments`, { file_name: "fuel.pdf", content_type: "application/pdf", data_base64: Buffer.from("%PDF-1.4 fuel").toString("base64") });
  assert.equal((await client.raw("GET", file.url)).rawPayload.toString(), "%PDF-1.4 fuel");
  assert.equal((await client.request("DELETE", `${one}/attachments/${file.media_id}`)).expense.attachments.length, 0);
  assert.equal(await client.refused("GET", file.url), "expense_attachment_not_found");
  const settings = await client.request("GET", `${base}/cost-settings`);
  assert.deepEqual(settings.categories.map((row: any) => row.id), ["labor", "material_order", "reimbursement", "other"]);
  assert.deepEqual(settings.receipts, { require_date: false, require_time: false });
  assert.equal((await sessionClient().raw("GET", `${base}/cost-settings`)).statusCode, 401);
});

test("a receipt on the wrong project moves, keeps the vendor it was corrected to, and waits to be accepted again", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "receipt_wrong", { deposit: 100, final: 300 });
  await signedProject(client, orgId, "receipt_right", { deposit: 100, final: 300 });
  const upload = async () => (await client.request("POST", `${base}/projects/receipt_wrong/receipts`, { file_name: "fuel.txt", content_type: "text/plain", file_base64: Buffer.from("SHELL\nTotal $41.20").toString("base64") })).receipt;
  const receipt = await upload(), one = `${base}/receipts/${receipt.id}`;
  await client.request("PATCH", one, { vendor_name: "Shell", total_cents: 4_120 });
  await client.request("POST", `${one}/apply`, { target_keys: ["expense_category:other"] });
  const moved = (await client.request("POST", `${one}/project`, { project_id: "receipt_right" })).receipt;
  assert.deepEqual([moved.project_id, moved.status, moved.attributed_target_keys, moved.user_overrides.vendor_name], ["receipt_right", "ready", [], "Shell"]);
  const { readDocument } = await import("../platform/storage.js");
  const papers = async (project: string) => ((await readDocument(orgId, "projects", project) as any).data.documents || []).filter((row: any) => row.metadata?.receipt_id === receipt.id).length;
  assert.deepEqual([await papers("receipt_wrong"), await papers("receipt_right")], [0, 1], "its picture goes with it");
  await client.request("POST", `${one}/apply`, { target_keys: ["expense_category:other"], reimbursement: { payee_ref: { kind: "manual_payee", id: "luis", name: "Luis" } } });
  assert.equal(await client.refused("POST", `${one}/project`, { project_id: "receipt_wrong" }), "receipt_being_paid_back");
});
