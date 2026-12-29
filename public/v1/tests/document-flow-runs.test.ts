// Flows phase 4, decision 19: with platform.flows_documents on, a document's workflow has a flow run that mirrors the
// stepper. It is started and kept in step inside the same save as the workflow state (one "workflow" revision, as
// before), named in workflow_state.run_id; fills keep their write path; with the switch off nothing changes; and no
// customer-portal token route can start one.
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores, operatorFixtureClient } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => (app.inject as any)({ method, url, payload,
    headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) } });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const sessionCookie = readCookie(response.headers["set-cookie"], "fm_platform_session"), csrfCookie = readCookie(response.headers["set-cookie"], "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

// Three steps, so a run has somewhere to go: the order (which mints a copy, generate_document), its terms, a signature.
const WORKFLOW = {
  name: "Purchase order", description: "Three-step test copy of wfl_purchase_order.", status: "active", seeding: "with_template", metadata: {}, pricebook_defaults: [],
  definition: {
    schema_version: 1, name: "Purchase order",
    contract: { params: { po_number: { type: "string" }, intro: { type: "text" }, notes: { type: "text" }, terms: { type: "text" }, list_ids: { type: "list" } },
      outputs: { copy: { type: "object" }, sig_customer: { type: "signature" } } },
    steps: [
      { id: "order", title: "Order", audience: ["internal"], items: [{ kind: "text", writes: "params.po_number", label: "PO number" },
        { kind: "generate_document", writes: "outputs.copy", label: "Office copy", config: { document_type: "purchase_order", template_id: "tpl_purchase_order_default", title: "Office copy", copy_params: false, workflow_id: "" } }] },
      { id: "terms", title: "Terms", audience: ["internal"], sections: [{ id: "terms", items: [{ kind: "say", text: "{{org.name}} will meet you at {{project.address}}." }, { kind: "note", text: "Called {{project.title}}." }, { kind: "text", writes: "params.terms", presentation: { multiline: true } }] }] },
      { id: "sign", title: "Sign", audience: ["internal"], items: [{ kind: "signature", writes: "outputs.sig_customer", required: true }] }
    ],
    audiences: { internal: {} }
  }
};

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-document-flow-runs-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", PLATFORM_HEARTBEAT_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
    EMAIL_OUTBOUND_DISABLED: "1", COMMUNICATIONS_DELIVERY_MODE: "capture", EMAIL_DELIVERY_MODE: "capture",
    PUBLIC_BASE_URL: "https://firstmate.example.test", V1_LOG_LEVEL: "error"
  });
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

async function documentWithWorkflow(flowsDocuments: boolean) {
  const client = createSessionClient();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Ridgeline Roofing", organization_id: `org_doc_runs_${suffix}` });
  const orgId = data.organization.id as string;
  await enableExpandedPlatformFixture(orgId);
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, documents: true, materials: true, pricebook: true } } } }, { replace: false });
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "platform.documents": true, "platform.materials": true, "comms.email": true, "platform.flows_documents": flowsDocuments } });
  const projectId = "project_doc_runs";
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, address: "68 Northfield Rd", title: "Whitfield roof", project_type: "residential", photos: [] }, metadata: { kind: "platform_project" } });
  const prepared = await client.request("POST", `/v1/materials/organizations/${orgId}/projects/${projectId}/purchase-orders`, {
    key: "supplier_abc:list_a", order_date: "2026-11-25", supplier: { name: "ABC Supply", details: "", email: "orders@abc.example.test" }, ship_to: { name: "Whitfield roof", details: "68 Northfield Rd" },
    lines: [{ name: "Architectural shingles", quantity: 32, unit: "bundle", unit_price_cents: 3995 }], list_ids: ["list_a"] });
  return { client, orgId, projectId, documentPath: `/v1/documents/organizations/${orgId}/documents/${prepared.document_id}`, documentId: prepared.document_id as string };
}
// What the switch-off run of the same workflow did, for the switch-on test to match.
let offCopy: any = null;
const revisions = async (client: any, documentPath: string) => (await client.request("GET", `${documentPath}/revisions`)).revisions.map((revision: any) => revision.cut);

test("with the switch off, nothing changes: no run, and the state is saved as before", async () => {
  const { client, orgId, projectId, documentPath } = await documentWithWorkflow(false);
  const before = await revisions(client, documentPath);
  const saved = await client.request("POST", `${documentPath}/workflow/state`, { complete_step: "order" });
  assert.deepEqual(saved.state, { current_step: "terms", completed_steps: ["order"] });
  offCopy = saved.document.outputs.copy;
  const { listRuns } = await import("../flows/storage.js");
  assert.deepEqual(await listRuns(orgId, { projectId }), []);
  const after = await revisions(client, documentPath);
  assert.equal(after.length, before.length + 1, "one workflow revision");
  assert.equal(after[0], "workflow");
});

test("with the switch on, the document's run mirrors its workflow state in the same save", async () => {
  const { client, orgId, projectId, documentPath, documentId } = await documentWithWorkflow(true);
  const before = await revisions(client, documentPath);
  const first = await client.request("POST", `${documentPath}/workflow/state`, { complete_step: "order" });
  const runId = first.state.run_id as string;
  assert.match(runId, /^flowrun_/);
  assert.deepEqual({ ...first.state, run_id: undefined }, { current_step: "terms", completed_steps: ["order"], run_id: undefined });
  const after1 = await revisions(client, documentPath);
  assert.equal(after1.length, before.length + 1, "the run is named in the same save: one revision, as with the switch off");
  assert.equal(after1[0], "workflow");
  const { readRun, listRunEvents, listRuns } = await import("../flows/storage.js");
  const run = (await readRun(orgId, runId))!;
  assert.deepEqual([run.flow_id, run.flow_version, run.status, run.step_id, run.path, run.answers, run.project_id, run.source.kind, run.style.id],
    ["document_workflow:wfl_purchase_order", 1, "open", "terms", ["order"], {}, projectId, "document", "document_stepper"]);
  assert.equal(run.deliverable.document_id, documentId);
  assert.equal(run.deliverable.workflow_id, "wfl_purchase_order");
  assert.deepEqual((await listRunEvents(orgId, runId)).map((event) => [event.type, event.step_id]), [["started", ""], ["left", "order"], ["entered", "terms"]]);
  // The document reads its run back with its state; the same run moves on and finishes with the last step.
  const opened = await client.request("GET", `${documentPath}/workflow`);
  assert.equal(opened.state.run_id, runId);
  // What its words name comes with it, and nothing else; the customer's page never gets what only a note names (GP-746).
  assert.deepEqual(opened.workflow.said_with, { org: { name: "Ridgeline Roofing" }, project: { address: "68 Northfield Rd", title: "Whitfield roof" } });
  const { workflowSaidWith } = await import("../documents/service.js");
  const { said_with: _own, ...plain } = opened.workflow;
  assert.deepEqual((await workflowSaidWith(orgId, { project_id: projectId }, plain, "customer")).said_with, { org: { name: "Ridgeline Roofing" }, project: { address: "68 Northfield Rd" } });
  // generate_document made the same document as with the switch off: the same kind of record at the same output.
  const copy = first.document.outputs.copy;
  assert.ok(offCopy?.document_id && copy?.document_id, "a copy is made either way");
  assert.deepEqual(Object.keys(copy).sort(), Object.keys(offCopy).sort());
  assert.deepEqual([copy.document_type, copy.title], [offCopy.document_type, offCopy.title]);
  const last = await client.request("POST", `${documentPath}/workflow/state`, { complete_step: "terms" });
  assert.equal(last.state.run_id, runId);
  assert.deepEqual([(await readRun(orgId, runId))!.status, (await readRun(orgId, runId))!.step_id], ["open", "sign"]);
  // The signature gate refuses as before, and the run does not move: it is kept in step only by a save that happens.
  const refused = await client.raw("POST", `${documentPath}/workflow/state`, { complete_step: "sign" });
  assert.equal(refused.statusCode, 409);
  assert.equal(JSON.parse(refused.body).error, "signature_step_incomplete");
  assert.deepEqual([(await readRun(orgId, runId))!.status, (await readRun(orgId, runId))!.path], ["open", ["order", "terms"]]);
  assert.deepEqual((await listRunEvents(orgId, runId)).map((event) => event.type), ["started", "left", "entered", "left", "entered"]);
  // Saving the same state again moves nothing and logs nothing.
  await client.request("POST", `${documentPath}/workflow/state`, { current_step: "sign" });
  assert.equal((await listRunEvents(orgId, runId)).length, 5);
  // Every step done: the run is done (the same mirror, called as the state save calls it once a signature is accepted).
  const { syncDocumentRun } = await import("../documents/flow-runs.js");
  const { readDocumentInstance } = await import("../documents/service.js");
  const stored = await readDocumentInstance(orgId, documentId);
  assert.equal(await syncDocumentRun(orgId, stored, WORKFLOW.definition, { current_step: "sign", completed_steps: ["order", "terms", "sign"] }, "user_test"), runId);
  const finished = (await readRun(orgId, runId))!;
  assert.deepEqual([finished.status, finished.path], ["done", ["order", "terms", "sign"]]);
  assert.ok(finished.finished_at);
  assert.equal((await listRuns(orgId, { projectId })).length, 1, "one run per document");
  // A fill keeps its write path: the params change on the document, and the run holds no answers.
  await client.request("PATCH", documentPath, { params: { po_number: "PO-42" } });
  assert.equal((await client.request("GET", documentPath)).document.params.po_number, "PO-42");
  assert.deepEqual((await readRun(orgId, runId))!.answers, {});
});

test("no customer-portal token route can start a run: only the workflow state save does", () => {
  const api = readFileSync(new URL("../documents/api.ts", import.meta.url), "utf8");
  const service = readFileSync(new URL("../documents/service.ts", import.meta.url), "utf8");
  // The one caller of the run is the state save, and its one route is the staff route.
  assert.equal(service.split("syncDocumentRun(").length - 1, 1);
  const saver = service.slice(service.indexOf("async function updateDocumentWorkflowStateLocked"), service.indexOf("export async function publicDocumentWorkflowDefinition"));
  assert.ok(saver.includes("syncDocumentRun("), "the state save keeps the run");
  const callers = [...api.matchAll(/app\.(get|post|put|patch|delete)\("([^"]+)"[\s\S]*?\n {2}\}\);/g)].filter((match) => match[0].includes("updateDocumentWorkflowState("));
  assert.deepEqual(callers.map((match) => match[2]), ["/organizations/:orgId/documents/:documentId/workflow/state"]);
  // The customer's workflow payload carries the navigation state only, never the run's id, and the switch for the stepper.
  const publicView = service.slice(service.indexOf("export async function publicDocumentWorkflowDefinition"), service.indexOf("export async function publicDocumentPaymentIntake") > 0 ? service.indexOf("export async function publicDocumentPaymentIntake") : undefined);
  assert.match(publicView, /const \{ run_id: _runId, \.\.\.publicState \} = normalizedWorkflowState\(document\)/);
  assert.match(publicView, /state: publicState,/);
  assert.match(publicView, /flows_documents: await isAppFlagEnabled\(found\.orgId, "platform", "flows_documents"\)/);
});
