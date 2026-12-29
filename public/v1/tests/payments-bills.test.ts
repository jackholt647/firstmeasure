import assert from "node:assert/strict";
import { test } from "node:test";
import { moneyFixture, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("payments-bills");

test("a vendor bill is entered, corrected, paid in parts, taken back and voided", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "bill_project", { deposit: 100, final: 300 });
  await signedProject(client, orgId, "bill_other", { deposit: 100, final: 300 });

  const { vendor, created } = await client.request("POST", `${base}/vendors`, { name: "Summit Supply", email: "bills@summit.example" });
  assert.equal(created, true);
  assert.equal((await client.request("POST", `${base}/vendors`, { name: "summit  supply" })).vendor.id, vendor.id, "a vendor already in the directory is not added twice");
  assert.deepEqual((await client.request("GET", `${base}/vendors?q=summ`)).vendors.map((row: any) => row.name), ["Summit Supply"]);
  assert.equal((await client.request("GET", `${base}/vendors?q=nobody`)).count, 0);

  const entry = { vendor: { id: vendor.id }, amount_cents: 50_000, bill_number: "SS-104", bill_date: "2026-01-05", due_date: "2026-02-04", memo: "Shingles", project_id: "bill_project", request_id: "bill-1" };
  const first = await client.request("POST", `${base}/bills`, entry), id = first.bill.id;
  assert.equal((await client.request("POST", `${base}/bills`, entry)).bill.id, id, "the same request makes one bill");
  assert.deepEqual([first.bill.vendor, first.bill.bill_number, first.bill.bill_date, first.bill.due_date, first.bill.memo, first.bill.open_cents, first.bill.state],
    [{ id: vendor.id, name: "Summit Supply" }, "SS-104", "2026-01-05", "2026-02-04", "Shingles", 50_000, "overdue"]);

  const edited = (await client.request("PATCH", `${base}/bills/${id}`, { amount_cents: 60_000, due_date: "2099-02-04", memo: "Shingles and vents" })).bill;
  assert.deepEqual([edited.amount_cents, edited.due_date, edited.memo, edited.state], [60_000, "2099-02-04", "Shingles and vents", "open"]);

  assert.equal(await client.refused("POST", `${base}/bills/${id}/payments`, { amount_cents: 60_001 }), "bill_payment_exceeds_open");
  const payment = { amount_cents: 20_000, method: "check", reference: "1042", paid_date: "2026-01-20", request_id: "pay-1" };
  const partly = await client.request("POST", `${base}/bills/${id}/payments`, payment);
  await client.request("POST", `${base}/bills/${id}/payments`, payment);
  const after = (await client.request("GET", `${base}/bills/${id}`)).bill;
  assert.deepEqual([after.paid_cents, after.open_cents, after.state, after.payments.length], [20_000, 40_000, "partial", 1], "the same payment is recorded once");
  assert.deepEqual([after.payments[0].paid_date, after.payments[0].method, after.payments[0].reference], ["2026-01-20", "check", "1042"]);

  assert.equal(await client.refused("PATCH", `${base}/bills/${id}`, { amount_cents: 70_000 }), "bill_amount_locked");
  assert.equal(await client.refused("PATCH", `${base}/bills/${id}`, { vendor: { name: "Someone Else" } }), "bill_vendor_locked");
  assert.equal(await client.refused("POST", `${base}/bills/${id}/void`), "bill_has_payment");
  const moved = (await client.request("PATCH", `${base}/bills/${id}`, { bill_number: "SS-104-A", due_date: "2099-03-01", project_id: "bill_other", vendor: { id: vendor.id }, amount_cents: 60_000 })).bill;
  assert.deepEqual([moved.bill_number, moved.due_date, moved.project_id, moved.open_cents], ["SS-104-A", "2099-03-01", "bill_other", 40_000], "the rest stays editable");

  await client.request("POST", `${base}/bills/${id}/payments`, {});
  assert.equal((await client.request("GET", `${base}/bills/${id}`)).bill.state, "paid");
  assert.equal(await client.refused("POST", `${base}/bills/${id}/payments`, {}), "bill_paid");
  const reopened = (await client.request("POST", `${base}/bills/${id}/payments/${partly.payment_id}/void`, { reason: "Bounced" })).bill;
  assert.deepEqual([reopened.paid_cents, reopened.open_cents, reopened.state], [40_000, 20_000, "partial"]);
  const again = (await client.request("POST", `${base}/bills/${id}/payments/${partly.payment_id}/void`, { reason: "Bounced" })).bill;
  assert.equal(again.open_cents, 20_000, "taking the same payment back twice changes nothing");
  await client.request("POST", `${base}/bills/${id}/payments/${reopened.payments.find((row: any) => !row.voided).id}/void`, {});
  assert.equal((await client.request("POST", `${base}/bills/${id}/void`)).bill.state, "void");
  assert.equal(await client.refused("PATCH", `${base}/bills/${id}`, { memo: "Late" }), "bill_void");
  assert.equal((await client.request("GET", `${base}/bills`)).count, 0, "void bills are listed only when asked for");
  assert.equal((await client.request("GET", `${base}/bills?state=void`)).count, 1);
});

test("a bill needs no project, keeps its files, and takes a vendor by name", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  assert.equal(await client.refused("POST", `${base}/bills`, { vendor: {}, amount_cents: 1_000 }), "vendor_required");
  assert.equal(await client.refused("POST", `${base}/bills`, { vendor: { id: "nobody" }, amount_cents: 1_000 }), "vendor_unknown");
  assert.equal(await client.refused("POST", `${base}/bills`, { vendor: { name: "Office Rent" }, amount_cents: 1_000, category: "not_a_category" }), "bill_category_unknown");
  const { bill } = await client.request("POST", `${base}/bills`, { vendor: { name: "Office Rent" }, amount_cents: 1_000 });
  assert.deepEqual([bill.vendor, bill.project_id, bill.category], [{ id: "", name: "Office Rent" }, "", "other"]);

  // Typed once: offered from then on, the one used last first, by itself or beside the directory.
  await client.request("POST", `${base}/vendors`, { name: "Acorn Supply" });
  await client.request("POST", `${base}/expenses`, { vendor: { name: "Shell" }, amount_cents: 4_000 });
  assert.deepEqual((await client.request("GET", `${base}/vendors`)).vendors.map((row: any) => [row.name, !!row.id]), [["Shell", false], ["Office Rent", false], ["Acorn Supply", true]]);
  await client.request("POST", `${base}/bills`, { vendor: { name: "acorn supply" }, amount_cents: 2_000 });
  assert.deepEqual((await client.request("GET", `${base}/vendors?q=o`)).vendors.map((row: any) => row.name), ["Acorn Supply", "Office Rent"], "one in the directory is not offered twice");

  const pdf = Buffer.from("%PDF-1.4 bill");
  assert.equal(await client.refused("POST", `${base}/bills/${bill.id}/attachments`, { file_name: "x.html", content_type: "text/html", data_base64: "PGI+" }), "bill_attachment_type");
  const { file } = await client.request("POST", `${base}/bills/${bill.id}/attachments`, { file_name: "rent.pdf", content_type: "application/pdf", data_base64: pdf.toString("base64") });
  const read = await client.raw("GET", `${base}/bills/${bill.id}/attachments/${file.media_id}`);
  assert.equal(read.rawPayload.toString(), pdf.toString());
  assert.equal(read.headers["content-type"], "application/pdf");
  assert.equal((await client.request("DELETE", `${base}/bills/${bill.id}/attachments/${file.media_id}`)).bill.attachments.length, 0);
  assert.equal(await client.refused("GET", `${base}/bills/${bill.id}/attachments/${file.media_id}`), "bill_attachment_not_found");

  const stranger = sessionClient();
  await registerOwner(stranger);
  assert.equal((await stranger.raw("GET", `${base}/bills`)).statusCode, 403, "another organization sees none of it");
});
