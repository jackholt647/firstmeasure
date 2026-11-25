// GP-231: a purchase order is a document workflow (the one its template names, wfl_purchase_order in the config
// library) that the Materials order window embeds, and it is private: it goes to the supplier as a PDF, never with a
// portal link, and never shows in the customer's portal.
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

const WORKFLOW = {
  name: "Purchase order", description: "Test copy of wfl_purchase_order.", status: "active", seeding: "with_template", metadata: {}, pricebook_defaults: [],
  definition: {
    schema_version: 1, name: "Purchase order",
    contract: { params: { po_number: { type: "string" }, intro: { type: "text" }, notes: { type: "text" }, terms: { type: "text" }, list_ids: { type: "list" } }, outputs: {} },
    steps: [{ id: "purchase_order", title: "Purchase order", audience: ["internal"], sections: [{ id: "purchase_order", items: [{ kind: "text", writes: "params.po_number" }, { kind: "text", writes: "params.terms", presentation: { multiline: true } }] }], preview: { template_ref: "tpl_purchase_order_default", live: true } }],
    audiences: { internal: {} }
  }
};

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-purchase-order-workflow-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", PLATFORM_HEARTBEAT_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
    EMAIL_OUTBOUND_DISABLED: "1", COMMUNICATIONS_DELIVERY_MODE: "capture", EMAIL_DELIVERY_MODE: "capture",
    PUBLIC_BASE_URL: "https://firstmate.example.test", V1_LOG_LEVEL: "error"
  });
  // The library as it is on dev: the purchase order template names its workflow (config library entries).
  const library = await import("../config-library/library.js");
  const { contentHash } = await import("../config-library/canonical.js");
  const template = library.libraryEntry<any>("document_template", "tpl_purchase_order_default")!;
  const templateData = { ...template.data, metadata: { ...template.data.metadata, system: false, default_workflow_id: "wfl_purchase_order" } };
  library.applyLibraryChange({ ...template, data: templateData, revision: template.revision + 1, sha256: contentHash(templateData) });
  library.applyLibraryChange({ kind: "document_workflow", id: "wfl_purchase_order", revision: 1, sha256: contentHash(WORKFLOW), title: WORKFLOW.name, data: WORKFLOW as any, updated_at: new Date().toISOString(), updated_by: "test" });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function setup(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Ridgeline Roofing", organization_id: `org_po_workflow_${suffix}`
  });
  const orgId = data.organization.id as string;
  await enableExpandedPlatformFixture(orgId);
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, documents: true, materials: true, pricebook: true } } } }, { replace: false });
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "platform.documents": true, "platform.materials": true, "comms.email": true }
  });
  const projectId = "project_po_workflow";
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    data: { id: projectId, address: "68 Northfield Rd", title: "Whitfield roof", project_type: "residential", photos: [] },
    metadata: { kind: "platform_project" }
  });
  await putProjectContacts(client, orgId, projectId, [{ name: "Dana Whitfield", email: "dana@example.test", primary: true }]);
  return { orgId, projectId };
}

test("purchase orders are the only private document type", async () => {
  const { documentTypeIsPrivate } = await import("../documents/types/registry.js");
  assert.equal(documentTypeIsPrivate("purchase_order"), true);
  for (const type of ["proposal", "invoice", "change_order", "shopping_list", "nope"]) assert.equal(documentTypeIsPrivate(type), false, type);
});

test("the order window's purchase order runs the template's workflow and goes only to the supplier, as a PDF", async () => {
  const client = createSessionClient();
  const { orgId, projectId } = await setup(client);

  const read = await client.request("GET", `/v1/materials/organizations/${orgId}/purchase-orders/workflow`);
  assert.equal(read.workflow.id, "wfl_purchase_order");
  assert.equal(read.workflow.definition.steps[0].id, "purchase_order");

  const prepared = await client.request("POST", `/v1/materials/organizations/${orgId}/projects/${projectId}/purchase-orders/preview`, {
    key: "supplier_abc:list_a", order_date: "2026-11-25",
    supplier: { name: "ABC Supply", details: "", email: "orders@abc.example.test" }, ship_to: { name: "Whitfield roof", details: "68 Northfield Rd" },
    lines: [{ name: "Architectural shingles", quantity: 32, unit: "bundle", unit_price_cents: 3995 }], list_ids: ["list_a"]
  });
  const documentPath = `/v1/documents/organizations/${orgId}/documents/${prepared.document_id}`;
  const stored = (await client.request("GET", documentPath)).document;
  assert.equal(stored.workflow_ref?.workflow_id, "wfl_purchase_order", "opened in Documents, it runs the same workflow");

  // Never the customer's: no one named, no send.
  const unnamed = await client.raw("POST", `${documentPath}/send`, { consent_contact: "support@example.test" });
  assert.equal(unnamed.statusCode, 400, unnamed.body);
  assert.equal(JSON.parse(unnamed.body).error, "document_recipient_required");

  // Sent to the supplier: a PDF, never a portal link, whatever was asked.
  const sent = await client.request("POST", `${documentPath}/send`, {
    consent_contact: "support@example.test", include_portal: true, include_pdf: false,
    recipients: [{ name: "ABC Supply", email: "orders@abc.example.test", role: "supplier" }]
  });
  assert.equal(sent.document.delivery.include_portal, false);
  assert.equal(sent.document.delivery.include_pdf, true);
  assert.deepEqual(sent.emailed.map((entry: any) => entry.email), ["orders@abc.example.test"]);
});
