// The Materials order window's documents and shopping lists (materials/ordering.ts): a purchase order is a
// `purchase_order` document with an organization PO number, the supplier email can carry it as a PDF, and a
// shopping list is a checklist its public link can show and, when allowed, check off.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores, operatorFixtureClient } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { putProjectContacts } from "./helpers/project-contacts.js";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => (app.inject as any)({
    method, url, payload,
    headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) }
  });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const sessionCookie = readCookie(response.headers["set-cookie"], "fm_platform_session");
    const csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-materials-ordering-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", PLATFORM_HEARTBEAT_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
    EMAIL_OUTBOUND_DISABLED: "1", COMMUNICATIONS_DELIVERY_MODE: "capture", EMAIL_DELIVERY_MODE: "capture",
    PUBLIC_BASE_URL: "https://firstmate.example.test", V1_LOG_LEVEL: "error"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

type Client = ReturnType<typeof createSessionClient>;

async function setup(client: Client) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Ridgeline Roofing", organization_id: `org_ordering_${suffix}`
  });
  const orgId = data.organization.id as string;
  await enableExpandedPlatformFixture(orgId);
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, documents: true, materials: true, pricebook: true } } } }, { replace: false });
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "platform.documents": true, "platform.materials": true, "materials.prices": true, "comms.email": true, "comms.sms": true }
  });
  const projectId = "project_ordering";
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    data: { id: projectId, address: "68 Northfield Rd", title: "Whitfield roof", project_type: "residential", photos: [] },
    metadata: { kind: "platform_project" }
  });
  await putProjectContacts(client, orgId, projectId, [{ name: "Dana Whitfield", email: "dana@example.test", primary: true }]);
  return { orgId, projectId, base: `/v1/materials/organizations/${orgId}/projects/${projectId}` };
}

const purchaseOrder = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  order_date: "2026-10-22",
  delivery_label: "Tue, Oct 27, 2026, Morning",
  supplier: { name: "ABC Supply · Springfield", details: "12 Mill St\norders@abc.example.test", email: "orders@abc.example.test" },
  ship_to: { name: "Whitfield roof", details: "68 Northfield Rd" },
  buyer: { name: "Ridgeline Roofing", details: "Owner User" },
  lines: [
    { name: "Architectural shingles", details: "Color: Charcoal", sku: "SH-30", quantity: 32, unit: "bundle", unit_price_cents: 3995 },
    { name: "Ridge cap", sku: "RC-1", quantity: 3, unit: "bundle", unit_price_cents: null }
  ],
  delivery_cents: 7500,
  list_ids: ["list_a"],
  ...extra
});

test("a purchase order is a numbered purchase_order document, kept per order and rendered to PDF", async () => {
  const client = createSessionClient();
  const { orgId, projectId, base } = await setup(client);
  const listed = async () => ((await client.request("GET", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`)).documents || []).filter((entry: any) => entry.document_type === "purchase_order");

  // GP-303: looking at it in the order window saves nothing and takes no number; it shows the number it would get.
  const first = await client.request("POST", `${base}/purchase-orders/preview`, purchaseOrder("supplier_abc:list_a"));
  assert.equal(first.po_number, "PO-1001");
  assert.equal(first.po_number_saved, false);
  assert.equal(first.saved, false);
  assert.equal(first.document_id, "", "an unsaved draft has no document");
  assert.equal(first.params.total_cents, 32 * 3995 + 7500, "known prices plus delivery");
  assert.equal(first.params.prices_complete, false, "one line has no price yet");
  assert.match(first.params.terms, /PO number/, "the template's default terms are used until edited");
  const text = JSON.stringify(first.preview.resolved_definition);
  assert.ok(text.includes("Purchase Order"), "the preview is the purchase order template");
  assert.ok(text.includes("PO-1001") || JSON.stringify(first.preview.params).includes("PO-1001"), "the preview shows the number it would get");
  const again = await client.request("POST", `${base}/purchase-orders/preview`, purchaseOrder("supplier_beacon:list_b"));
  assert.equal(again.po_number, "PO-1001", "previews take no number");
  assert.deepEqual(await listed(), [], "nothing is in Docs until it is used");

  // Saved (downloaded, emailed or marked ordered), it is a document with the number; the same order keeps both.
  const saved = await client.request("POST", `${base}/purchase-orders`, purchaseOrder("supplier_abc:list_a"));
  assert.equal(saved.po_number, "PO-1001");
  assert.match(saved.document_id, /^doc_po_/);
  const edited = await client.request("POST", `${base}/purchase-orders`, purchaseOrder("supplier_abc:list_a", { notes: "Call before unloading.", terms: "Net 30." }));
  assert.equal(edited.document_id, saved.document_id);
  assert.equal(edited.po_number, "PO-1001");
  assert.equal(edited.params.terms, "Net 30.");
  const stored = (await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${saved.document_id}`)).document;
  assert.equal(stored.document_type, "purchase_order");
  assert.equal(stored.params.notes, "Call before unloading.");
  const reviewed = await client.request("POST", `${base}/purchase-orders/preview`, purchaseOrder("supplier_abc:list_a", { notes: "Unsaved note." }));
  assert.equal(reviewed.document_id, saved.document_id);
  assert.equal(reviewed.po_number_saved, true);
  assert.deepEqual(first.preview.theme, reviewed.preview.theme, "the unsaved draft looks as the saved document does");
  assert.equal((await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${saved.document_id}`)).document.params.notes, "Call before unloading.", "a preview never rewrites the saved document");

  // Another supplier's order takes the next number; a number typed by hand is kept.
  assert.equal((await client.request("POST", `${base}/purchase-orders/preview`, purchaseOrder("supplier_beacon:list_b"))).po_number, "PO-1002");
  const typed = await client.request("POST", `${base}/purchase-orders`, purchaseOrder("supplier_beacon:list_b", { po_number: "JOB-77" }));
  assert.equal(typed.po_number, "JOB-77");
  // A typed number that is the next one takes it, so the sequence never gives it out again.
  assert.equal((await client.request("POST", `${base}/purchase-orders`, purchaseOrder("supplier_c:list_c", { po_number: "PO-1002" }))).po_number, "PO-1002");
  assert.equal((await client.request("POST", `${base}/purchase-orders`, purchaseOrder("supplier_d:list_d"))).po_number, "PO-1003");
  assert.equal((await listed()).length, 4);

  const pdf = await client.raw("POST", `${base}/purchase-orders/pdf`, purchaseOrder("supplier_abc:list_a"));
  assert.equal(pdf.statusCode, 200, pdf.body);
  assert.equal(pdf.headers["content-type"], "application/pdf");
  assert.equal(pdf.headers["x-purchase-order-number"], "PO-1001");
  assert.ok(pdf.rawPayload.subarray(0, 5).toString() === "%PDF-", "a PDF file");
  // Downloading one never drawn up saves it too.
  const downloaded = await client.raw("POST", `${base}/purchase-orders/pdf`, purchaseOrder("supplier_e:list_e"));
  assert.equal(downloaded.headers["x-purchase-order-number"], "PO-1004");
  assert.match(String(downloaded.headers["x-document-id"]), /^doc_po_/);

  const invalid = await client.raw("POST", `${base}/purchase-orders/preview`, { key: "x", lines: [] });
  assert.equal(invalid.statusCode, 400, "a purchase order needs lines");
});

test("with prices off the purchase order carries no prices, delivery fee or totals (GP-302)", async () => {
  const client = createSessionClient();
  const { orgId, base } = await setup(client);
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, { values: { "materials.prices": false } });

  const po = await client.request("POST", `${base}/purchase-orders/preview`, purchaseOrder("supplier_abc:list_a"));
  assert.ok(po.params.lines.every((line: { unit_price_cents: unknown; total_cents: unknown }) => line.unit_price_cents == null && line.total_cents == null), "no line price, whatever the window sent");
  assert.equal(po.params.total_cents, null);
  assert.equal(po.params.subtotal_cents, null);
  assert.equal(po.params.delivery_cents, null);
  assert.equal(po.params.prices_shown, false);
  const printed = JSON.stringify(po.preview.resolved_definition);
  assert.ok(!printed.includes("$39.95") && !printed.includes("$1,278.40") && !printed.includes("$75.00"), "no price, amount or delivery fee is printed");
  // The library template (revision 4 on dev; the checked-in snapshot lags) leaves out the price columns and totals on
  // prices_shown: false, since the document resolver reads a null currency param as 0.
});

test("the supplier email carries the purchase order PDF when asked", async () => {
  const client = createSessionClient();
  const { orgId, projectId, base } = await setup(client);
  const sent = await client.request("POST", `${base}/supplier-emails`, {
    to: "orders@abc.example.test", subject: "Material order - 68 Northfield Rd", text: "Please deliver the attached order.",
    idempotency_key: "order_email_1", purchase_order: purchaseOrder("supplier_abc:list_a")
  });
  assert.equal(sent.purchase_order.po_number, "PO-1001");
  assert.equal(sent.message.channel, "email");
  const feed = await client.request("GET", `/v1/comms/organizations/${orgId}/projects/${projectId}/email/threads/${sent.message.conversation_id}`);
  const message = feed.thread.messages.find((entry: any) => entry.id === sent.message.id) || feed.thread.messages[0];
  assert.deepEqual(message.metadata.email.attachments.map((entry: any) => entry.name), ["purchase-order-po-1001.pdf"]);

  const plain = await client.request("POST", `${base}/supplier-emails`, { to: "orders@abc.example.test", subject: "Order", text: "Table in the body only.", idempotency_key: "order_email_2" });
  assert.equal(plain.purchase_order, null);

  // GP-231: the project's Email lists supplier orders as the supplier's, for the who filter.
  const threads = await client.request("GET", `/v1/comms/organizations/${orgId}/projects/${projectId}/email/threads`);
  const supplierThreads = threads.threads.filter((thread: any) => [sent.message.conversation_id, plain.message.conversation_id].includes(thread.id));
  assert.equal(supplierThreads.length, 2);
  assert.ok(supplierThreads.every((thread: any) => thread.audience === "supplier"), JSON.stringify(supplierThreads.map((thread: any) => thread.audience)));
  const { emailThreadAudience } = await import("../comms/service.js");
  const contacts = [{ id: "contact_jane", email: "jane@example.test" }];
  assert.equal(emailThreadAudience([{ direction: "inbound", source: { type: "webhook" } }], [{ address: "Jane@Example.test", type: "to" }], contacts), "customer");
  assert.equal(emailThreadAudience([{ direction: "outbound" }], [{ address: "someone@else.test", type: "to", contact_id: "contact_2" }], []), "customer");
  assert.equal(emailThreadAudience([{ direction: "outbound" }], [{ address: "inspector@city.test", type: "to" }, { address: "jane@example.test", type: "bcc" }], contacts), "other");
  assert.equal(emailThreadAudience([{ direction: "inbound" }, { direction: "outbound", metadata: { audience: "supplier" } }], [{ address: "jane@example.test", type: "to" }], contacts), "supplier");
});

test("a shopping list is a checklist by supplier that its link shows and, when allowed, checks off", async () => {
  const client = createSessionClient();
  const { orgId, base } = await setup(client);
  const created = (await client.request("POST", `${base}/shopping-lists`, {
    title: "Pickup for Whitfield roof",
    list_ids: ["list_a", "list_b"],
    groups: [
      { supplier: "ABC Supply", address: "12 Mill St", items: [{ name: "Ridge cap", quantity: 3, unit: "bundle", image_url: "https://img.example.test/ridge.png", material_list_id: "list_a", material_item_id: "item_1" }] },
      { supplier: "Beacon", address: "", items: [{ name: "Drip edge", quantity: 12, unit: "piece", sku: "DE-10" }, { name: "Coil nails", quantity: 2, unit: "box" }] }
    ],
    assignees: [{ kind: "organization_user", id: "user_pickup", name: "Sam Driver" }]
  })).shopping_list;
  assert.equal(created.items.length, 3);
  assert.deepEqual(created.assigned_user_ids, ["user_pickup"]);
  assert.equal(created.metadata.source, "materials_shopping_list");
  assert.equal(created.items[0].metadata.supplier, "ABC Supply");

  const viewOnly = await client.request("POST", `${base}/shopping-lists/${created.id}/share`, { permission: "view" });
  assert.match(viewOnly.url, /^https:\/\/firstmate\.example\.test\/v1\/materials\/public\/shopping-lists\/[^/]+\/app$/, "the link is the page itself, under /v1");
  const viewToken = decodeURIComponent(viewOnly.url.split("/shopping-lists/")[1].replace(/\/app$/, ""));
  const anonymous = createSessionClient();
  const view = (await anonymous.request("GET", `/v1/materials/public/shopping-lists/${encodeURIComponent(viewToken)}`)).shopping_list;
  assert.equal(view.can_check, false);
  assert.deepEqual(view.groups.map((group: any) => [group.supplier, group.items.length]), [["ABC Supply", 1], ["Beacon", 2]]);
  assert.equal(view.groups[0].items[0].image_url, "https://img.example.test/ridge.png");
  const refused = await anonymous.raw("POST", `/v1/materials/public/shopping-lists/${encodeURIComponent(viewToken)}/items/${created.items[0].id}`, { completed: true });
  assert.equal(refused.statusCode, 403, "a view-only link cannot check items off");

  const shared = await client.request("POST", `${base}/shopping-lists/${created.id}/share`, { permission: "check", recipient: { name: "Sam", email: "sam@example.test" } });
  assert.equal(shared.sent.email.ok, true);
  const token = decodeURIComponent(shared.url.split("/shopping-lists/")[1].replace(/\/app$/, ""));
  const page = await anonymous.raw("GET", `/v1/materials/public/shopping-lists/${encodeURIComponent(token)}/app`);
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Shopping list/);
  const checked = await anonymous.request("POST", `/v1/materials/public/shopping-lists/${encodeURIComponent(token)}/items/${created.items[1].id}`, { completed: true });
  assert.equal(checked.item.checked, true);
  const after = (await client.request("GET", `${base}/shopping-lists/${created.id}`)).shopping_list;
  assert.equal(after.completed_items, 1);
  const foreign = await anonymous.raw("POST", `/v1/materials/public/shopping-lists/${encodeURIComponent(token)}/items/not_on_this_list`, { completed: true });
  assert.equal(foreign.statusCode, 404);

  const pdf = await client.raw("GET", `${base}/shopping-lists/${created.id}/pdf`);
  assert.equal(pdf.statusCode, 200, pdf.body);
  assert.ok(pdf.rawPayload.subarray(0, 5).toString() === "%PDF-");
  const doc = await client.request("GET", `/v1/documents/organizations/${orgId}/projects/project_ordering/documents`);
  assert.ok((doc.documents || []).some((entry: any) => entry.document_type === "shopping_list"), "the PDF is a shopping_list document");
});

test("a shopping list item that asks for a photo is ticked off behind its link by sending one (GP-578)", async () => {
  const client = createSessionClient();
  const { base } = await setup(client);
  const created = (await client.request("POST", `${base}/shopping-lists`, {
    title: "Pickup with photos",
    groups: [{ supplier: "ABC Supply", address: "", items: [{ name: "Ridge cap", quantity: 3, unit: "bundle", photo_required: true }, { name: "Coil nails", quantity: 2, unit: "box" }] }]
  })).shopping_list;
  assert.equal(created.metadata.photos_required, true);
  assert.deepEqual(created.items[0].metadata.required_attachments.map((entry: any) => entry.kind), ["photo"]);
  assert.equal(created.items[1].metadata.required_attachments, undefined, "photos are off unless asked for");
  const shared = await client.request("POST", `${base}/shopping-lists/${created.id}/share`, { permission: "check" });
  const token = encodeURIComponent(decodeURIComponent(shared.url.split("/shopping-lists/")[1].replace(/\/app$/, "")));
  const anonymous = createSessionClient();
  const view = (await anonymous.request("GET", `/v1/materials/public/shopping-lists/${token}`)).shopping_list;
  assert.deepEqual(view.groups[0].items.map((item: any) => [item.photo_required, item.photos]), [[true, 0], [false, 0]]);
  const refused = await anonymous.raw("POST", `/v1/materials/public/shopping-lists/${token}/items/${created.items[0].id}`, { completed: true });
  assert.equal(refused.statusCode, 400, "a tick without the photo is refused");
  assert.equal(JSON.parse(refused.body).error, "checklist_attachments_required");
  const upload = (url: string, contentType: string, bytes: Buffer) => {
    const boundary = "----gp578boundary";
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="ridge.png"\r\nContent-Type: ${contentType}\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    return app.inject({ method: "POST", url, payload, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } });
  };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const notImage = await upload(`/v1/materials/public/shopping-lists/${token}/items/${created.items[0].id}/photo`, "application/pdf", Buffer.from("%PDF-1.4"));
  assert.equal(notImage.statusCode, 400, "only photos are taken");
  const viewOnly = await client.request("POST", `${base}/shopping-lists/${created.id}/share`, { permission: "view" });
  const viewToken = encodeURIComponent(decodeURIComponent(viewOnly.url.split("/shopping-lists/")[1].replace(/\/app$/, "")));
  assert.equal((await upload(`/v1/materials/public/shopping-lists/${viewToken}/items/${created.items[0].id}/photo`, "image/png", png)).statusCode, 403, "a view-only link takes no photos");
  const sent = await upload(`/v1/materials/public/shopping-lists/${token}/items/${created.items[0].id}/photo`, "image/png", png);
  assert.equal(sent.statusCode, 200, sent.body);
  assert.deepEqual(JSON.parse(sent.body).item, { id: created.items[0].id, checked: true, photos: 1 });
  const after = (await client.request("GET", `${base}/shopping-lists/${created.id}`)).shopping_list;
  const attachment = after.items[0].metadata.attachments[0];
  assert.equal(after.items[0].completed, true);
  assert.equal(attachment.kind, "photo");
  assert.equal(attachment.requirement_id, "required_photo");
  const { readMediaMetadata } = await import("../platform/storage.js");
  const media: any = await readMediaMetadata(after.organization_id, attachment.media_id);
  assert.equal(media.owner?.id ?? media.owner_id, after.project_id, "the photo is the project's");
  assert.deepEqual(media.metadata.tags, ["material_confirmation", "shopping_list"]);
  assert.equal(media.metadata.checklist_item_id, created.items[0].id);
});

// ---------------------------------------------------------------------------
// GP-399: material list PDF, the work order email and PDF, and the crew's work order checklist
// ---------------------------------------------------------------------------

async function makeList(client: Client, base: string, input: Record<string, unknown>) {
  return (await client.request("POST", `${base}/material-lists`, input)).material_list;
}

test("a material list PDF prints the chosen lists, SKUs and prices only where the organization uses them, and saves nothing", async () => {
  const { materialListRows } = await import("../materials/ordering.js");
  const lists = [
    { title: "Shingles", current_items: [{ name: "Architectural shingles", quantity: 32, unit: "bundle", code: "SH-30", projected_unit_price: 39.95 }, { name: "Delivery", quantity: 1, unit: "ea", projected_total: 75, metadata: { delivery_fee: true } }] },
    { title: "", current_items: [{ name: "Ridge cap", product_selection: { item_type_name: "Ridge cap", variant_name: "Charcoal" }, quantity: 3.333, unit: "bundle" }] },
    { title: "Empty", current_items: [] }
  ];
  const plain = materialListRows(lists, { skus: false, prices: false });
  assert.deepEqual(plain.rows, [
    { kind: "group", supplier: "Shingles", address: "" },
    { kind: "line", name: "Architectural shingles", details: "", quantity: 32, unit: "bundle" },
    { kind: "group", supplier: "Materials", address: "" },
    { kind: "line", name: "Ridge cap", details: "Charcoal", quantity: 3.33, unit: "bundle" }
  ], "no delivery fee line, no SKU, no price, and an empty list is left out");
  assert.equal(plain.notes, "2 items");
  const full = materialListRows(lists, { skus: true, prices: true });
  assert.equal(full.rows[1]!.details, "SKU SH-30 · $39.95 / bundle · $1,278.40");
  assert.equal(full.notes, "2 items · Total $1,278.40");

  const client = createSessionClient();
  const { orgId, projectId, base } = await setup(client);
  const roof = await makeList(client, base, { title: "Roof", items: [{ id: "a", name: "Drip edge", quantity: 12, unit: "piece", code: "DE-10" }] });
  await makeList(client, base, { title: "Gutters", items: [{ id: "b", name: "Downspout", quantity: 4, unit: "piece" }] });
  const one = await client.raw("GET", `${base}/material-lists/pdf?list_ids=${roof.id}`);
  assert.equal(one.statusCode, 200, one.body);
  assert.equal(one.rawPayload.subarray(0, 5).toString(), "%PDF-");
  assert.match(String(one.headers["content-disposition"]), /filename="roof-whitfield-roof\.pdf"/);
  const all = await client.raw("GET", `${base}/material-lists/pdf`);
  assert.equal(all.statusCode, 200, all.body);
  assert.match(String(all.headers["content-disposition"]), /filename="materials-whitfield-roof\.pdf"/);
  assert.equal((await client.raw("GET", `${base}/material-lists/pdf?list_ids=not_a_list`)).statusCode, 404);
  const documents = (await client.request("GET", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`)).documents || [];
  assert.equal(documents.filter((entry: any) => entry.document_type === "shopping_list").length, 0, "printing a material list saves no document");

  // GP-399: the lists as Ops shows them (a measurement list is a ledger set the GET cannot read), sent by the browser.
  const shown = await client.raw("POST", `${base}/material-lists/pdf`, { lists: [{ title: "Materials from measurements", items: [{ name: "Ridge cap", quantity: 4, unit: "bundle" }] }] });
  assert.equal(shown.statusCode, 200, shown.body);
  assert.equal(shown.rawPayload.subarray(0, 5).toString(), "%PDF-");
  assert.match(String(shown.headers["content-disposition"]), /filename="materials-from-measurements-whitfield-roof\.pdf"/);
  assert.equal((await client.raw("POST", `${base}/material-lists/pdf`, { lists: [] })).statusCode, 400, "nothing to print");
  assert.equal((await client.raw("POST", `${base}/material-lists/pdf`, { lists: [{ title: "x", items: [{ name: "a", quantity: 1, unit: "ea", note: "no" }] }] })).statusCode, 400, "only the line fields it prints");
  assert.equal(((await client.request("GET", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`)).documents || []).filter((entry: any) => entry.document_type === "shopping_list").length, 0, "still nothing saved");
});

test("the work order is emailed to the crew as its PDF and downloads as the same document", async () => {
  const client = createSessionClient();
  const { orgId, projectId, base } = await setup(client);
  await makeList(client, base, { title: "Labor", resource_type: "labor", items: [{ id: "w1", name: "Tear off", quantity: 30, unit: "sq" }, { id: "w2", name: "Edge metal", quantity: 210, unit: "lf" }] });

  const pdf = await client.raw("GET", `${base}/work-order/pdf`);
  assert.equal(pdf.statusCode, 200, pdf.body);
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), "%PDF-");
  assert.match(String(pdf.headers["content-disposition"]), /filename="work-order-whitfield-roof\.pdf"/);
  const documentId = String(pdf.headers["x-document-id"]);
  assert.match(documentId, /work_order_project_project_ordering/);
  const first = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}`);
  const generatedAt = (first.document || first).metadata.generated_at;

  const sent = await client.request("POST", `${base}/work-order-emails`, { to: ["crew@example.test", "lead@example.test"], subject: "Work order - 68 Northfield Rd", text: "The work order is attached.", idempotency_key: "work_order_email_1" });
  assert.equal(sent.document_id, documentId);
  assert.equal(sent.file_name, "work-order-whitfield-roof.pdf");
  const again = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}`);
  assert.equal((again.document || again).metadata.generated_at, generatedAt, "an up-to-date work order is not written again");
  const feed = await client.request("GET", `/v1/comms/organizations/${orgId}/projects/${projectId}/email/threads/${sent.message.conversation_id}`);
  const message = feed.thread.messages.find((entry: any) => entry.id === sent.message.id) || feed.thread.messages[0];
  assert.deepEqual(message.metadata.email.attachments.map((entry: any) => entry.name), ["work-order-whitfield-roof.pdf"]);
  const threads = (await client.request("GET", `/v1/comms/organizations/${orgId}/projects/${projectId}/email/threads`)).threads;
  assert.equal(threads.find((thread: any) => thread.id === sent.message.conversation_id).audience, "other", "a crew's thread is not a customer's or a supplier's");

  const bare = await client.request("POST", `${base}/work-order-emails`, { to: ["crew@example.test"], subject: "Work order", text: "See the app.", attach_pdf: false, idempotency_key: "work_order_email_2" });
  assert.equal(bare.document_id, documentId);
  assert.equal(bare.file_name, "");
  const refused = await client.raw("POST", `${base}/work-order-emails`, { to: ["not an email"], subject: "x", text: "y" });
  assert.equal(refused.statusCode, 400);
});

test("a labor checklist holds the work order's tasks for the crew, kept as a shopping-list checklist", async () => {
  const client = createSessionClient();
  const { base } = await setup(client);
  const labor = await makeList(client, base, { title: "Labor", resource_type: "labor", items: [{ id: "w1", name: "Tear off", quantity: 30, unit: "sq" }, { id: "w2", name: "Edge metal", quantity: 210, unit: "lf" }] });
  const created = (await client.request("POST", `${base}/shopping-lists`, { kind: "labor", assignees: [{ kind: "resource_group", id: "crew_roof", name: "Roof Crew" }] })).shopping_list;
  assert.equal(created.title, "Work order for Whitfield roof");
  assert.equal(created.icon, "fa-helmet-safety");
  assert.equal(created.metadata.kind, "labor");
  assert.equal(created.metadata.source, "materials_shopping_list");
  assert.deepEqual(created.metadata.material_list_ids, [labor.id]);
  assert.deepEqual(created.assigned_resource_group_ids, ["crew_roof"]);
  assert.deepEqual(created.items.map((item: any) => [item.title, item.description]), [["Tear off", "30 sq"], ["Edge metal", "210 lf"]]);
  assert.equal((await client.request("GET", `${base}/shopping-lists/${created.id}`)).shopping_list.id, created.id);
  const pdf = await client.raw("GET", `${base}/shopping-lists/${created.id}/pdf`);
  assert.equal(pdf.statusCode, 200, pdf.body);
  const shared = await client.request("POST", `${base}/shopping-lists/${created.id}/share`, { permission: "check" });
  const token = decodeURIComponent(shared.url.split("/shopping-lists/")[1].replace(/\/app$/, ""));
  const view = (await createSessionClient().request("GET", `/v1/materials/public/shopping-lists/${encodeURIComponent(token)}`)).shopping_list;
  assert.equal(view.kind, "labor");
  assert.deepEqual(view.groups.map((group: any) => [group.supplier, group.items.length]), [["Labor", 2]]);

  // The material shopping list is unchanged: `kind` is optional there, and anything else is refused.
  const material = (await client.request("POST", `${base}/shopping-lists`, { kind: "material", title: "Pickup", groups: [{ supplier: "ABC", items: [{ name: "Ridge cap", quantity: 3, unit: "bundle" }] }] })).shopping_list;
  assert.equal(material.icon, "fa-basket-shopping");
  assert.equal(material.metadata.kind, undefined);
  assert.equal((await client.raw("POST", `${base}/shopping-lists`, { kind: "tools", title: "x", groups: [] })).statusCode, 400);
});
