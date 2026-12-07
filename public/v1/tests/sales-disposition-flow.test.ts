import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// The sales appointment's disposition (config library flow_template/sales_disposition, docs/architecture/sales-app.md):
// a library flow played as it is (version 0). Where it goes is read from the project (sold, a proposal out, none yet);
// its outcomes' effects are existing automations, which the work engine runs from the pinned template.
const dir = await mkdtemp(path.join(os.tmpdir(), "sales-disposition-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_sales_disposition";
const rep = { orgId: ORG, userId: "rep_1", role: "member", permissions: { view_projects: true, manage_projects: true }, branchId: "default", user: { name: "Jasmine Ortiz" }, organization: { data: { name: "Rubberoid" } } } as any;

test("the disposition branches on the project and its outcome effects reach the work engine", async () => {
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Rubberoid" });
  const projects = {
    none: {},
    out: { signature_requirements: { required: true, document_count: 1, pending_count: 1, document_ids: ["doc_1"] } },
    sold: { lifecycle: { status: "open", sold_at: "2026-12-01T15:00:00.000Z" }, signature_requirements: { document_count: 1, pending_count: 0 } }
  } as Record<string, Record<string, unknown>>;
  for (const [id, data] of Object.entries(projects)) await platform.upsertDocument(ORG, "projects", { id: `project_${id}`, data: { id: `project_${id}`, title: id, ...data } });

  const { startRun, advanceRun, flowAutomationsForEvent } = await import("../flows/runs.js");
  const play = async (project: string, steps: Array<Record<string, unknown>>) => {
    let view: any = await startRun(rep, { flow_id: "sales_disposition", source: { kind: "manual", project_id: `project_${project}` } });
    assert.equal(view.run.flow_version, 0, "a library flow the organization has not copied");
    const visited = [view.run.step_id];
    for (const answers of steps) { view = await advanceRun(rep, view.run.id, { step_id: view.run.step_id, answers, revision: view.run.revision }); visited.push(view.run.step_id); }
    return { view, visited };
  };
  const how = { tactics: ["roof_photos"], selling_points: ["warranty"], objections: ["other_quotes"], notes: "Comparing quotes." };

  const none = await play("none", [how, { decision_no_proposal: "send" }, { send_by: "2026-12-09" }]);
  assert.deepEqual(none.visited.slice(0, 3), ["how_it_went", "no_proposal", "send"]);
  assert.equal(none.view.run.outcome_id, "send_proposal");
  assert.deepEqual(none.view.run.answers.tactics, ["roof_photos"], "the answers stay on the run");

  const out = await play("out", [how, { decision_proposal: "lost" }, { lost_reason: "price" }]);
  assert.deepEqual(out.visited.slice(0, 3), ["how_it_went", "proposal_out", "lost"]);
  assert.equal(out.view.run.outcome_id, "lost");

  const sold = await play("sold", [how]);
  assert.equal(sold.view.run.step_id, "sold");

  // The engine reads the effects from the pinned template, filled from the run's answers.
  const effects = async (view: any) => flowAutomationsForEvent({ type: "flow.run.completed", organization_id: ORG, payload: { run_id: view.run.id, flow_id: "sales_disposition" } });
  const sent = await effects(none.view);
  assert.deepEqual(sent.map((entry) => entry.automation), ["work.createTodo.v1"]);
  assert.match(String(sent[0]!.input.message), /2026-12-09/);
  assert.deepEqual(sent[0]!.input.assigned_user_ids, ["rep_1"]);
  const lost = await effects(out.view);
  assert.deepEqual(lost.map((entry) => [entry.automation, entry.input.reason]), [["sales.markLost.v1", "price"]]);
});
