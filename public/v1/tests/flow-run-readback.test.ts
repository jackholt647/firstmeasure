import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PlatformAuthContext } from "../platform/auth.js";

// Reading a run back (docs/architecture/flows.md "Reading a run back"): a finished run is stored with its flow and
// version, subject (project, visit, contact), who, when, answers and outcome; it is read back step by step; and who may
// read it comes from the run's own subject, never from ids the caller sends.
test("a finished run is stored and read back, only for people who may see what it is about", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flow-readback-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), CRM_STORAGE_ROOT: path.join(dir, "crm"),
    PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    FIRSTMEASURE_DATABASE_MODE: process.env.TEST_POSTGRES_URL ? "postgres" : "local", DATABASE_URL: process.env.TEST_POSTGRES_URL || "", POSTGRES_POOL_MAX: "4", POSTGRES_AUTO_MIGRATE: "false" });
  const storage = await import("../platform/storage.js");
  const flows = await import("../flows/service.js");
  const readback = await import("../flows/readback.js");
  const runs = await import("../flows/storage.js");
  t.after(async () => { await (await import("../platform/sql_store.js")).closeSqlStoresForTests(); await (await import("../src/database/postgres.js")).closePostgresPools(); await rm(dir, { recursive: true, force: true }); });
  const ORG = "org_readback";
  await storage.createOrganization({ id: ORG, name: "Readback Roofing" });
  await (await import("./helpers/platform-fixture.js")).enableExpandedPlatformFixture(ORG);
  const person = (id: string, permissions: Record<string, boolean>, name = "Sam Lee") => ({ orgId: ORG, userId: id, role: "member", branchId: "default", permissions, user: { first_name: name.split(" ")[0], name },
    organization: { name: "Readback Roofing" }, appEntitlements: [] } as unknown as PlatformAuthContext);
  const owner = person("u_owner", { manage_company_settings: true, manage_projects: true, view_projects: true, view_contacts: true }, "Olive Owner");
  const rep = person("u_rep", { view_projects: true }, "Sam Lee");
  const manager = person("u_manager", { view_projects: true, view_contacts: true }, "Max Manager");
  await storage.upsertDocument(ORG, "users", { id: "u_rep", data: { name: "Sam Lee", email: "sam@example.com" } });
  await storage.upsertDocument(ORG, "projects", { id: "project_a", data: { title: "Stone roof", address: "4 Oak Ln", events: [{ id: "visit_1", title: "Sales visit", start: "2026-12-07T15:00:00.000Z" }] } });
  await storage.upsertDocument(ORG, "projects", { id: "project_b", data: { title: "Other roof", address: "9 Elm St" } });

  // A disposition flow: did we propose, at what amount, which tactics, and the outcome.
  await flows.saveFlow(owner, { id: "sales_dispo", definition: { name: "Sales disposition", icon: "fa-handshake", start: "proposed",
    outcomes: [{ id: "sold", label: "Sold", color: "#12b76a" }, { id: "not_sold", label: "Not sold", color: "#f04438" }],
    steps: [
      { id: "proposed", title: "The proposal", blocks: [{ id: "p", kind: "choice", key: "proposed", label: "Did you present a proposal?", options: [{ id: "yes", label: "Yes", to: "amount" }, { id: "no", label: "No", outcome: "not_sold" }] }] },
      { id: "amount", title: "The price", next: "tactics", blocks: [{ id: "a", kind: "ask", key: "amount", label: "Proposal amount", input: "money" }, { id: "d", kind: "ask", key: "deposit", label: "Deposit taken?", input: "yes_no" }] },
      { id: "tactics", title: "How it went", blocks: [{ id: "t", kind: "ask", key: "tactics", label: "Tactics used", input: "multi", options: [{ id: "urgency", label: "Urgency" }, { id: "financing", label: "Financing" }] },
        { id: "n", kind: "ask", key: "notes", label: "Notes", input: "paragraph" },
        { id: "c", kind: "choice", key: "closed", label: "Did they sign?", options: [{ id: "signed", label: "Signed", outcome: "sold" }, { id: "later", label: "Thinking about it", outcome: "not_sold" }] }] }
    ] } });

  // A visit must be one of the run's project's events.
  await assert.rejects(() => flows.startRun(rep, { flow_id: "sales_dispo", source: { kind: "slot", project_id: "project_a", event_id: "visit_nope" } }), /not one of the project's events/);
  let view = await flows.startRun(rep, { flow_id: "sales_dispo", source: { kind: "slot", project_id: "project_a", event_id: "visit_1", contact_id: "contact_1" } });
  const runId = view.run.id;
  // Nothing finished yet: the latest read-back is null, while the open run reads back as in progress to its player.
  assert.equal(await readback.latestRunReadback(manager, { flow_id: "sales_dispo", project_id: "project_a", event_id: "visit_1" }), null);
  assert.equal((await readback.readRunReadback(rep, runId)).run.status, "open");
  view = await flows.advanceRun(rep, runId, { step_id: "proposed", answers: { proposed: "yes" } });
  view = await flows.advanceRun(rep, runId, { step_id: "amount", answers: { amount: 18250, deposit: true } });
  view = await flows.advanceRun(rep, runId, { step_id: "tactics", answers: { tactics: ["urgency", "financing"], notes: "Wants it before winter.\nCall Tuesday.", closed: "signed" } });
  assert.equal(view.run.status, "done");

  // Stored durably with everything the read-back needs.
  const stored = await runs.readRun(ORG, runId);
  assert.ok(stored);
  assert.deepEqual([stored.flow_id, stored.flow_version, stored.project_id, stored.event_id, stored.contact_id, stored.started_by, stored.outcome_id, stored.status],
    ["sales_dispo", 1, "project_a", "visit_1", "contact_1", "u_rep", "sold", "done"]);
  assert.ok(stored.started_at && stored.finished_at >= stored.started_at);
  assert.deepEqual(stored.subject, { project_id: "project_a", contact_id: "contact_1", event_id: "visit_1" });
  // The indexes a manager's list would use: by flow, subject, person and date.
  assert.deepEqual((await runs.listFinishedRuns(ORG, { flowId: "sales_dispo", startedBy: "u_rep", from: "2000-01-01" })).map((run) => run.id), [runId]);
  assert.deepEqual((await runs.listFinishedRuns(ORG, { eventId: "visit_1" })).map((run) => run.id), [runId]);
  assert.deepEqual(await runs.listFinishedRuns(ORG, { flowId: "sales_dispo", to: "2000-01-01" }), []);

  // Read back: the steps in order, each question with its answer and the options' words, who, when, the visit, the outcome.
  const back = await readback.readRunReadback(manager, runId);
  assert.deepEqual(back.steps.map((step) => [step.title, step.answers.map((answer) => [answer.label, answer.input, answer.value])]), [
    ["The proposal", [["Did you present a proposal?", "select", "yes"]]],
    ["The price", [["Proposal amount", "money", 18250], ["Deposit taken?", "yes_no", true]]],
    ["How it went", [["Tactics used", "multi", ["urgency", "financing"]], ["Notes", "paragraph", "Wants it before winter.\nCall Tuesday."], ["Did they sign?", "select", "signed"]]]
  ]);
  assert.deepEqual(back.steps[2]!.answers[0]!.options, [{ id: "urgency", label: "Urgency" }, { id: "financing", label: "Financing" }]);
  assert.deepEqual([back.flow.name, back.flow.icon, back.by.name, back.outcome?.label, back.outcome?.color], ["Sales disposition", "fa-handshake", "Sam Lee", "Sold", "#12b76a"]);
  assert.deepEqual(back.subject.event, { id: "visit_1", title: "Sales visit", start: "2026-12-07T15:00:00.000Z" });
  assert.deepEqual((back.subject.project as { title?: string }).title, "Stone roof");
  // The latest finished run about the visit (or the project) is the same one.
  assert.equal((await readback.latestRunReadback(manager, { flow_id: "sales_dispo", project_id: "project_a", event_id: "visit_1" }))?.run.id, runId);
  assert.equal((await readback.latestRunReadback(manager, { flow_id: "sales_dispo", project_id: "project_a" }))?.run.id, runId);
  assert.equal(await readback.latestRunReadback(manager, { flow_id: "sales_dispo", project_id: "project_b" }), null, "another project has none");

  // The job view's visit stage starts its run with the visit shape; the stage's step and action are kept, and the
  // latest read-back about the visit finds it and names them.
  await assert.rejects(() => flows.startRun(rep, { flow_id: "sales_dispo", source: { kind: "visit", project_id: "project_a" } }), /names its project and the visit/);
  const stage = await flows.startRun(rep, { flow_id: "sales_dispo", source: { kind: "visit", project_id: "project_a", event_id: "visit_1", step_id: "stage_dispo", action_id: "stage_dispo.run" } });
  assert.equal((await flows.advanceRun(rep, stage.run.id, { step_id: "proposed", answers: { proposed: "no" } })).run.status, "done");
  const latest = await readback.latestRunReadback(manager, { flow_id: "sales_dispo", project_id: "project_a", event_id: "visit_1" });
  assert.equal(latest?.run.id, stage.run.id);
  assert.deepEqual(latest?.run.source, { kind: "visit", step_id: "stage_dispo", action_id: "stage_dispo.run" });
  assert.equal(latest?.outcome?.label, "Not sold");
  assert.deepEqual((await runs.listFinishedRuns(ORG, { eventId: "visit_1" })).map((run) => run.id), [stage.run.id, runId]);

  // A later version renames a question: an old run still reads back with the version it played.
  await flows.saveFlow(owner, { id: "sales_dispo", definition: { name: "Sales disposition v2", start: "x", steps: [{ id: "x", title: "Only", blocks: [{ id: "q", kind: "ask", key: "other", label: "Other" }] }] } });
  assert.equal((await readback.readRunReadback(manager, runId)).flow.name, "Sales disposition");
});
