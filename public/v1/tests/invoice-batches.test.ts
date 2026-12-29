// Batch invoicing (docs/architecture/batch-invoicing.md): the candidate rows, one idempotent row per project,
// finding a batch again, branch scope and permissions, and the assistant's published actions.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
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
  const raw = async (method: string, url: string, payload?: unknown, options: { csrf?: boolean } = {}) => (app.inject as any)({
    method, url, payload,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(csrf && options.csrf !== false && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
    }
  });
  const request = async (method: string, url: string, payload?: unknown): Promise<any> => {
    const legacySign = method.toUpperCase() === "POST" ? /^\/v1\/proposals\/public\/([^/]+)\/sign$/.exec(url) : null;
    if (legacySign) {
      const { signLegacyProposalForTest } = await import("./helpers/signed-proposal.js");
      return signLegacyProposalForTest(decodeURIComponent(legacySign[1] || ""), String((payload as any)?.signer_name || "Customer"));
    }
    if (method.toUpperCase() === "PUT" && /^\/v1\/platform\/organizations\/[^/]+\/projects\/[^/?]+$/.test(url) && Array.isArray((payload as any)?.data?.contacts)) {
      const { contacts, ...data } = (payload as any).data;
      const written: any = await request(method, url, { ...(payload as any), data });
      await request("PUT", `${url}/contacts`, { contacts });
      return written;
    }
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [
        sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""
      ].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-invoice-batches-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.V1_LOG_LEVEL = "error";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkforceDatabase } = await import("../workforce/storage.js");
  await closeWorkforceDatabase();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function register(client: ReturnType<typeof createSessionClient>, invoices = true) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `batch-owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Batch Owner",
    company: "Batch Invoice Org",
    organization_id: `org_batch_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  const orgId = data.organization.id as string;
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, proposals: true, money: true }, money: { invoices } } } }, { replace: false });
  return { orgId, userId: String(data.user.id) };
}

/** A project with a signed proposal: a deposit due now and a final payment scheduled for later. */
async function signedProject(client: ReturnType<typeof createSessionClient>, orgId: string, projectId: string, customer: { name: string; email?: string }, extra: Record<string, unknown> = {}) {
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    data: {
      id: projectId,
      address: `${projectId} Batch Street`,
      title: `Roof ${projectId}`,
      ...extra,
      contacts: [{ id: `contact_${projectId}`, role: "customer", name: customer.name, ...(customer.email ? { email: customer.email } : {}), primary: true }]
    },
    metadata: { kind: "platform_project" }
  });
  const created = await client.request("POST", `/v1/proposals/organizations/${orgId}/projects/${projectId}/proposals`, {
    title: "Batch Proposal",
    contacts: [{ role: "customer", name: customer.name, email: customer.email || "signer@example.test" }],
    editable: {
      title: "Batch Proposal",
      pricing: { total: 5000 },
      pages: [
        { id: "pricing", kind: "pricing", lineItems: [{ label: "Roof", amount: 5000 }] },
        { id: "signature", kind: "signature", depositAmount: 1000, completionAmount: 4000 }
      ]
    }
  });
  const sent = await client.request("POST", `/v1/proposals/organizations/${orgId}/proposals/${created.proposal.id}/send`, {
    expected_revision: created.proposal.revision,
    recipients: [{ role: "customer", name: customer.name, email: customer.email || "signer@example.test" }],
    include_pdf: false,
    include_portal: true
  });
  await client.request("POST", `/v1/proposals/public/${sent.snapshot.delivery.public_token}/sign`, {
    signer_name: customer.name,
    signature: { type: "adopt", text: customer.name }
  });
}

test("a batch bills each project once, emails once, and can be found again", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  await signedProject(client, orgId, "p_alpha", { name: "Ada Alpha", email: "ada@example.test" }, { stage_label: "Install" });
  await signedProject(client, orgId, "p_bravo", { name: "Ben Bravo" });
  await signedProject(client, orgId, "p_charlie", { name: "Cy Charlie", email: "cy@example.test" });
  const base = `/v1/payments/organizations/${orgId}`;

  const candidates = await client.request("GET", `${base}/invoice-batch/candidates`);
  assert.equal(candidates.count, 3);
  const alpha = candidates.projects.find((row: any) => row.project_id === "p_alpha");
  const bravo = candidates.projects.find((row: any) => row.project_id === "p_bravo");
  assert.equal(alpha.has_email, true);
  assert.equal(alpha.stage, "Install");
  assert.equal(alpha.branch_id, "default");
  assert.equal(alpha.default_obligation_ids.length, 1, "only the due deposit is billed by default");
  assert.equal(alpha.obligations.length, 2, "the scheduled final payment is offered too");
  assert.equal(alpha.invoiced_today, null);
  assert.equal(bravo.has_email, false);
  assert.equal(candidates.online_payments, false);
  const deposit = alpha.obligations.find((item: any) => item.status === "due");

  const batchId = "b_test_batch_one";
  // A row that cannot be emailed is refused before anything is made.
  const noEmail = await client.raw("POST", `${base}/invoice-batches/${batchId}/items`, { project_id: "p_bravo", send: true });
  assert.equal(noEmail.statusCode, 400);
  assert.equal(JSON.parse(noEmail.body).error, "invoice_email_required");
  assert.equal((await client.request("GET", `${base}/invoices?project_id=p_bravo`)).count, 0);

  // CSRF is required.
  const noCsrf = await client.raw("POST", `${base}/invoice-batches/${batchId}/items`, { project_id: "p_alpha" }, { csrf: false });
  assert.equal(noCsrf.statusCode, 403);

  const first = await client.raw("POST", `${base}/invoice-batches/${batchId}/items`, { project_id: "p_alpha", send: true, message: "Thanks for your business." });
  assert.equal(first.statusCode, 201);
  const sent = JSON.parse(first.body).item;
  assert.equal(sent.created, true);
  assert.equal(sent.sent, true);
  assert.equal(sent.recipient, "ada@example.test");
  assert.equal(sent.total_cents, 100_000);

  // The retry (a lost response, a double click) reuses the invoice and does not email again.
  const retry = await client.request("POST", `${base}/invoice-batches/${batchId}/items`, { project_id: "p_alpha", send: true });
  assert.equal(retry.item.created, false);
  assert.equal(retry.item.invoice_id, sent.invoice_id);
  assert.equal(retry.item.already_sent, true);
  const alphaInvoices = (await client.request("GET", `${base}/invoices?project_id=p_alpha`)).invoices;
  assert.equal(alphaInvoices.length, 1, "never billed twice");
  assert.equal(alphaInvoices[0].email_deliveries.length, 1, "never emailed twice");
  assert.deepEqual(alphaInvoices[0].obligation_ids, [deposit.id]);
  assert.equal(alphaInvoices[0].batch.id, batchId);

  // Two tabs sending the same row at once make one invoice.
  const racing = await Promise.all([1, 2].map(() => client.request("POST", `${base}/invoice-batches/${batchId}/items`, { project_id: "p_charlie", send: false })));
  assert.equal(racing.filter((result) => result.item.created).length, 1);
  assert.equal(racing[0].item.invoice_id, racing[1].item.invoice_id);
  assert.equal((await client.request("GET", `${base}/invoices?project_id=p_charlie`)).count, 1);

  // The without-email row goes through when the person turns email off for it.
  const bravoCreated = await client.request("POST", `${base}/invoice-batches/${batchId}/items`, { project_id: "p_bravo", send: false });
  assert.equal(bravoCreated.item.sent, false);

  // Another batch cannot bill the same payment again.
  const again = await client.raw("POST", `${base}/invoice-batches/b_test_batch_two/items`, { project_id: "p_alpha", obligation_ids: [deposit.id], send: false });
  assert.equal(again.statusCode, 400);
  assert.equal(JSON.parse(again.body).error, "invoice_obligations_invalid");

  // Found again: by batch, by who made it and when.
  const byBatch = await client.request("GET", `${base}/invoices?batch_id=${batchId}`);
  assert.equal(byBatch.count, 3);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await client.request("GET", `${base}/invoices?created_by=${userId}&created_from=${today}&created_to=${today}`)).count, 3);
  assert.equal((await client.request("GET", `${base}/invoices?created_by=someone_else`)).count, 0);
  const batches = await client.request("GET", `${base}/invoice-batches`);
  assert.equal(batches.batches.length, 1);
  assert.equal(batches.batches[0].id, batchId);
  assert.equal(batches.batches[0].invoice_count, 3);
  assert.equal(batches.batches[0].emailed_count, 1);
  assert.equal(batches.batches[0].total_cents, 300_000);
  assert.equal(batches.batches[0].created_by_user_id, userId);
  assert.equal(batches.batches[0].created_by_name, "Batch Owner");

  // What was billed today shows on the rows that are left.
  const later = await client.request("GET", `${base}/invoice-batch/candidates`);
  const alphaLater = later.projects.find((row: any) => row.project_id === "p_alpha");
  assert.equal(alphaLater.default_obligation_ids.length, 0, "the deposit is invoiced; the final payment is not due yet");
  assert.equal(alphaLater.invoiced_today.id, sent.invoice_id);

  // A bad batch id is refused.
  const badId = await client.raw("POST", `${base}/invoice-batches/x/items`, { project_id: "p_alpha" });
  assert.equal(badId.statusCode, 400);
});

test("batch routes follow the invoicing switch, manage_project_billing and branch scope", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client, false);
  await signedProject(client, orgId, "p_south", { name: "Sam South", email: "sam@example.test" }, { branch_id: "south" });
  const off = await client.raw("GET", `/v1/payments/organizations/${orgId}/invoice-batch/candidates`);
  assert.equal(off.statusCode, 403);
  assert.equal(JSON.parse(off.body).error, "app_flag_disabled");
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, proposals: true, money: true }, money: { invoices: true } } } }, { replace: false });

  const { sendBatchItem, invoiceBatchCandidates } = await import("../payments/invoice-batches.js");
  const person = (permissions: Record<string, boolean>, extra: Record<string, unknown> = {}) => ({
    orgId, userId, role: "member", permissions, accessProfile: { roles: [] }, branchId: "north", user: { id: userId, branch_id: "north" }, ...extra
  }) as any;
  // Without manage_project_billing nothing is made.
  await assert.rejects(sendBatchItem(orgId, person({ view_projects: true }), "b_perm_check", { project_id: "p_south" }), (error: any) => error.code === "permission_denied");
  // In an organization with several branches, a person of the north branch neither sees nor bills the south one.
  const branched = person({ view_financials: true, manage_project_billing: true }, {
    capabilities: { effectiveByKey: { "platform.multiple_branches": true } },
    organizationStructure: { branches: [{ id: "default", name: "Main" }, { id: "north", name: "North" }, { id: "south", name: "South" }] }
  });
  const seen = await invoiceBatchCandidates(orgId, branched);
  assert.equal(seen.projects.some((row: any) => row.project_id === "p_south"), false);
  await assert.rejects(sendBatchItem(orgId, branched, "b_branch_check", { project_id: "p_south", send: false }), (error: any) => error.code === "project_not_found");
  assert.equal((await client.request("GET", `/v1/payments/organizations/${orgId}/invoices?project_id=p_south`)).count, 0);
  // Someone who manages every branch can.
  const everywhere = person({ view_financials: true, manage_project_billing: true, manage_all_branches: true }, { capabilities: branched.capabilities, organizationStructure: branched.organizationStructure });
  const all = await invoiceBatchCandidates(orgId, everywhere);
  assert.equal(all.projects.find((row: any) => row.project_id === "p_south")?.branch_name, "South");
});

test("the assistant lists what is billable and sends a batch through the published actions, idempotently", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await signedProject(client, orgId, "p_one", { name: "Olive One", email: "olive@example.test" });
  await signedProject(client, orgId, "p_two", { name: "Tom Two" });
  const invoke = (action: string, input: Record<string, unknown>, idempotencyKey?: string) => client.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, {
    action, target: { scope: "organization", organizationId: orgId }, input, ...(idempotencyKey ? { idempotencyKey } : {})
  });

  const billable = await invoke("payments.invoices.billable", { payment_label: "deposit" });
  const rows = billable.value?.rows;
  assert.ok(Array.isArray(rows), JSON.stringify(billable).slice(0, 400));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find((row: any) => row.project_id === "p_two").problems, ["no_email"]);
  const finals = await invoke("payments.invoices.billable", { payment_label: "final" });
  assert.equal(finals.value.rows.length, 0, "final payments are not due yet");
  assert.equal((await invoke("payments.invoices.billable", { payment_label: "final", due: "all" })).value.rows.length, 2);

  const input = { items: [{ project_id: "p_one" }, { project_id: "p_two" }] };
  const sent = await invoke("payments.invoices.batch.send", input, "assistant-batch-1");
  const result = sent.value;
  assert.equal(result.invoices, 1);
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1, "the row without an email fails on its own");
  assert.equal(result.results.find((row: any) => row.project_id === "p_two").error.code, "invoice_email_required");

  // The same call again is answered from its receipt; a new call naming the batch retries only what is left.
  const replay = await invoke("payments.invoices.batch.send", input, "assistant-batch-1");
  assert.equal(replay.value.batch_id, result.batch_id);
  const fixed = await invoke("payments.invoices.batch.send", { batch_id: result.batch_id, items: [{ project_id: "p_one" }, { project_id: "p_two", send: false }] }, "assistant-batch-2");
  const fixedResult = fixed.value;
  assert.equal(fixedResult.failed, 0);
  assert.equal(fixedResult.results.find((row: any) => row.project_id === "p_one").item.already_sent, true);
  const invoices = (await client.request("GET", `/v1/payments/organizations/${orgId}/invoices?batch_id=${result.batch_id}`)).invoices;
  assert.equal(invoices.length, 2);
  assert.equal(invoices.find((invoice: any) => invoice.project_id === "p_one").email_deliveries.length, 1);
});
