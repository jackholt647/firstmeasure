import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Every store points at a scratch folder before anything reads the environment.
const root = await mkdtemp(path.join(os.tmpdir(), "demo-reports-attach-"));
Object.assign(process.env, Object.fromEntries(["PLATFORM", "PRICEBOOK", "SIGNUP_SANDBOX", "MESSAGING", "CHANNELS", "CALLS"].map((key) => [key + "_STORAGE_ROOT", path.join(root, key.toLowerCase())])));
Object.assign(process.env, { FIRSTMATE_ENV: "test", NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", PLATFORM_SESSION_SECRET: "demo-reports-attach-test", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "fm") });

// docs: development/demo-reports. attachDemoReport names the order on the project before the order exists (so an open
// portal does not mirror it); when the order cannot be finished, the project must not be left naming an order that does
// not exist. On 2026-12-04 a host whose FirstMeasure folder was not writable left 324 demo projects with such stubs.

const ORG = "org_demo_attach";
const KEY = "cin-001";
const ctx = { orgId: ORG, userId: "user_rep", identity: { email: "rep@example.test" } } as any;
const reportIdFor = (projectId: string) => `${createHash("sha256").update(`demo-report:${ORG}:${projectId}:${KEY}`).digest("hex").slice(0, 24)}00000000`;

async function seed() {
  const storage = await import("../firstmeasure/storage.js");
  const { createOrganization, upsertDocument } = await import("../platform/storage.js");
  await createOrganization({ id: ORG, name: "Demo Attach Roofing" });
  const corpusId = "demo_corpus_attachtest0000000001";
  await storage.createProject({ id: corpusId, address: "1 Example St, Cincinnati, OH 45248, USA", lat: 39.1, lng: -84.6, components: { city: "Cincinnati", state_short: "OH", zip: "45248" }, status: "development_copying", organization_ref: {}, owner_ref: {}, issuer: {}, resident: {} });
  await storage.saveArtifact(corpusId, "model_data.xml", Buffer.from("<model/>"));
  await storage.saveArtifact(corpusId, "pdf_state.json", Buffer.from(JSON.stringify({ folderId: corpusId, report: { resident: { name: "", email: "", phone: "" } } })));
  await storage.saveArtifact(corpusId, "Report.pdf", Buffer.from("%PDF-1.4 report"));
  await storage.saveArtifact(corpusId, "Summary.pdf", Buffer.from("%PDF-1.4 summary"));
  const manifest = await storage.readManifest(corpusId);
  await storage.saveManifest(corpusId, { ...manifest, status: "completed", internal_only: true, hidden_from_queue: true, demo_report_corpus: { key: KEY, version: 1, city: "Cincinnati", squares: 20, pitch: "6/12", structures: 1 } });
  for (const id of ["p_blocked", "p_midway", "p_ok"]) await upsertDocument(ORG, "projects", { id, data: { name: id } });
}

/** Every project that names an order names one that exists and is complete, with its files. */
async function assertNoStubs() {
  const storage = await import("../firstmeasure/storage.js");
  const { listDocuments } = await import("../platform/storage.js");
  for (const project of await listDocuments(ORG, "projects")) {
    const data = (project.data || {}) as Record<string, any>;
    const orderId = String(data.measurement_project_id || data.measurement_project?.id || "");
    if (!orderId) continue;
    const manifest = await storage.readManifest(orderId).catch(() => null);
    assert.ok(manifest, `${project.id} names order ${orderId}, which does not exist`);
    assert.equal(manifest!.status, "completed", `${project.id} names an unfinished order`);
    assert.equal(data.measurement_project?.status, "completed", `${project.id} holds a stub link`);
    for (const url of [data.report_url, data.summary_url, data.xml_url]) assert.ok(String(url || "").includes(orderId), `${project.id} lacks a file link`);
    for (const name of ["Report.pdf", "Summary.pdf", "model_data.xml"]) assert.ok((await storage.readArtifact(orderId, name)).content.length > 0, `${orderId} lacks ${name}`);
  }
}

test("attachDemoReport never leaves a project naming an order that does not exist", async () => {
  await seed();
  const storage = await import("../firstmeasure/storage.js");
  const { readDocument } = await import("../platform/storage.js");
  const { attachDemoReport } = await import("../development/demo-reports/index.js");

  // The order's folder cannot be made (a file is in the way, as a root-owned folder refuses a service user): refused
  // before the project is touched.
  const blocked = storage.projectDir(reportIdFor("p_blocked"));
  await writeFile(blocked, "in the way");
  const refused = await attachDemoReport(ctx, "p_blocked", KEY, { render: false }).then(() => null, (error: Error) => error);
  assert.ok(refused, "the attach failed");
  assert.ok(!(await readDocument(ORG, "projects", "p_blocked")).data.measurement_project_id, "no stub link");
  assert.match(refused!.message, /not writable/);

  // The folder is fine but copying a file fails after the project was linked: the link is taken back.
  const midway = storage.projectDir(reportIdFor("p_midway"));
  await mkdir(path.join(midway, "model_data.xml"), { recursive: true });
  await assert.rejects(attachDemoReport(ctx, "p_midway", KEY, { render: false }));
  assert.ok(!(await readDocument(ORG, "projects", "p_midway")).data.measurement_project_id, "the stub link was removed");
  await assertNoStubs();

  // Once storage works, the same calls give real, openable orders.
  await rm(blocked, { force: true });
  await rm(path.join(midway, "model_data.xml"), { recursive: true, force: true });
  for (const id of ["p_blocked", "p_midway", "p_ok"]) {
    const result = await attachDemoReport(ctx, id, KEY, { render: false, completedAt: "2026-06-01T15:00:00Z" });
    assert.equal(result.reportId, reportIdFor(id));
  }
  await assertNoStubs();
  const linked = (await readDocument(ORG, "projects", "p_ok")).data as Record<string, any>;
  assert.equal(linked.measurement_project_id, reportIdFor("p_ok"));
  assert.equal(linked.has_report, true);
  // Run again: left as it is.
  assert.equal((await attachDemoReport(ctx, "p_ok", KEY, { render: false })).created, false);
});
