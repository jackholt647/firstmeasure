import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PlatformAuthContext } from "../platform/auth.js";

// Reading a run back (docs/architecture/flows.md "Reading a run back"): the authorization side. Its own file, since a
// file's SQL stores are closed when its test ends.
test("who may read a run back comes from the run's subject, never from the ids asked for", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flow-readback-auth-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), CRM_STORAGE_ROOT: path.join(dir, "crm"),
    PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    FIRSTMEASURE_DATABASE_MODE: process.env.TEST_POSTGRES_URL ? "postgres" : "local", DATABASE_URL: process.env.TEST_POSTGRES_URL || "", POSTGRES_POOL_MAX: "4", POSTGRES_AUTO_MIGRATE: "false" });
  const storage = await import("../platform/storage.js");
  const flows = await import("../flows/service.js");
  const readback = await import("../flows/readback.js");
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  const { readPublishedData } = await import("../platform/publication/providers.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  t.after(async () => { await (await import("../platform/sql_store.js")).closeSqlStoresForTests(); await (await import("../src/database/postgres.js")).closePostgresPools(); await rm(dir, { recursive: true, force: true }); });
  initializePublication();
  const ORG = "org_readback_auth";
  await storage.createOrganization({ id: ORG, name: "Auth Roofing" });
  await (await import("./helpers/platform-fixture.js")).enableExpandedPlatformFixture(ORG);
  const person = (id: string, permissions: Record<string, boolean>, org = ORG) => ({ orgId: org, userId: id, role: "member", branchId: "default", permissions, user: { name: id },
    organization: { name: "Auth Roofing" }, appEntitlements: [] } as unknown as PlatformAuthContext);
  const owner = person("u_owner", { manage_company_settings: true, manage_projects: true, view_projects: true, view_contacts: true });
  const rep = person("u_rep", { view_projects: true });
  const colleague = person("u_colleague", { view_projects: true });
  const outsider = person("u_outsider", { view_projects: false, view_contacts: false });
  const contactsOnly = person("u_contacts", { view_projects: false, view_contacts: true });
  await storage.upsertDocument(ORG, "projects", { id: "project_a", data: { title: "A roof", events: [{ id: "visit_1", title: "Sales visit" }] } });
  await storage.upsertDocument(ORG, "projects", { id: "project_b", data: { title: "B roof" } });
  await storage.upsertDocument(ORG, "projects", { id: "project_gone", data: { title: "Trashed", deleted_at: "2026-12-01T00:00:00Z" } });
  await flows.saveFlow(owner, { id: "dispo", definition: { name: "Dispo", start: "s", outcomes: [{ id: "done", label: "Done" }],
    steps: [{ id: "s", title: "Result", blocks: [{ id: "q", kind: "ask", key: "result", label: "Result" }, { id: "o", kind: "outcome", outcome: "done" }] }] } });
  const finish = async (who: PlatformAuthContext, source: Record<string, unknown>) => {
    const view = await flows.startRun(who, { flow_id: "dispo", source: { kind: "manual", ...source } });
    await flows.advanceRun(who, view.run.id, { step_id: "s", answers: { result: "ok" } });
    return view.run.id;
  };
  const aboutProject = await finish(rep, { project_id: "project_a", event_id: "visit_1" });
  const aboutNothing = await finish(rep, {});
  const aboutContact = await finish(rep, { contact_id: "contact_9" });
  const notFound = /does not exist|not available/;

  // A project's run: anyone who may see the project; not someone who may not.
  assert.equal((await readback.readRunReadback(colleague, aboutProject)).run.id, aboutProject);
  await assert.rejects(() => readback.readRunReadback(outsider, aboutProject), notFound, "no project access, no run");
  await assert.rejects(() => readback.readRunReadback(contactsOnly, aboutProject), notFound, "a contact on the run does not open its project's run");
  // A run about nothing: its player and flow editors only.
  assert.equal((await readback.readRunReadback(rep, aboutNothing)).run.id, aboutNothing);
  assert.equal((await readback.readRunReadback(owner, aboutNothing)).run.id, aboutNothing);
  await assert.rejects(() => readback.readRunReadback(colleague, aboutNothing), notFound);
  // A run about a contact only: people who may see contacts.
  assert.equal((await readback.readRunReadback(contactsOnly, aboutContact)).run.id, aboutContact);
  await assert.rejects(() => readback.readRunReadback(colleague, aboutContact), notFound);
  // Another organization never reads it, whatever it sends.
  await assert.rejects(() => readback.readRunReadback(person("u_rep", { view_projects: true, manage_company_settings: true }, "org_other"), aboutProject), notFound);
  // Asking for the latest about a project the person may not see is refused before anything is looked up.
  await assert.rejects(() => readback.latestRunReadback(outsider, { flow_id: "dispo", project_id: "project_a" }), notFound);
  await assert.rejects(() => readback.latestRunReadback(rep, { flow_id: "dispo", project_id: "project_gone" }), notFound, "a trashed project is not there");
  await assert.rejects(() => readback.latestRunReadback(rep, { flow_id: "dispo", event_id: "visit_1" }), /with its project/);
  // With no subject: your own latest run only (a colleague with no runs of their own gets none).
  assert.equal((await readback.latestRunReadback(rep, { flow_id: "dispo" }))?.run.id, aboutContact);
  assert.equal(await readback.latestRunReadback(colleague, { flow_id: "dispo" }), null);

  // Published: a project target only reads that project's runs, whatever run_id is asked for.
  const read = (who: PlatformAuthContext, projectId: string | null, args: Record<string, unknown>) => readPublishedData(userPublicationContext(who),
    { provider: "flows", export: "run_readback", target: projectId ? { scope: "project", organizationId: ORG, projectId } : { scope: "organization", organizationId: ORG }, args });
  const onA = await read(colleague, "project_a", { run_id: aboutProject });
  assert.equal(onA.status, "ready");
  assert.equal((onA as { value: { run: { id: string } } }).value.run.id, aboutProject);
  assert.equal((await read(colleague, "project_b", { run_id: aboutProject })).status, "missing", "a run asked for under another project is not there");
  assert.equal((await read(outsider, "project_a", { run_id: aboutProject })).status, "missing");
  assert.equal((await read(owner, null, { run_id: aboutProject })).status, "ready");
  const latest = await read(colleague, "project_a", { flow_id: "dispo", event_id: "visit_1" });
  assert.equal((latest as { value: { run: { id: string } } }).value.run.id, aboutProject);
  assert.equal(((await read(colleague, "project_b", { flow_id: "dispo" })) as { value: unknown }).value, null, "none yet on B");
  assert.equal(((await read(colleague, "project_a", {})) as { value: unknown }).value, null, "nothing named, nothing read");
  assert.equal((await read(colleague, "project_a", { run_id: "<script>" })).status, "error", "ids are checked against their schema");

  // A test run is its player's and editors' only, even on a project others may see.
  const testView = await flows.startRun(owner, { flow_id: "dispo", source: { kind: "slot", project_id: "project_a", test: true } });
  await assert.rejects(() => readback.readRunReadback(colleague, testView.run.id), notFound);
  assert.equal((await readback.readRunReadback(owner, testView.run.id)).run.test, true);
});
