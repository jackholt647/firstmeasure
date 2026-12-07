import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Flow access without project access (docs/architecture/sales-app.md, "Flow access"): an assignee plays a staff flow
// about a project they are assigned to, read from the stored project; never one that is not theirs, and never a flow
// that finds or makes contacts, leads or projects.
const dir = await mkdtemp(path.join(os.tmpdir(), "flow-field-access-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_flow_field_access";
const person = (userId: string, permissions: Record<string, boolean>) => ({ orgId: ORG, userId, role: "member", permissions, branchId: "default", user: { name: userId }, organization: { data: { name: "Field" } } }) as any;
// A field role: crew permissions only, no view_projects or manage_projects.
const rep = person("rep_1", { "crew.projects.view": true });
const admin = person("admin_1", { manage_projects: true, view_projects: true, manage_company_settings: true });
const appointment = (id: string, userId: string) => ({ id, kind: "appointment", event_type_default_id: "sales_appointment", status: "scheduled", assigned_user_ids: [userId], start_at: "2026-12-08T15:00:00.000Z", end_at: "2026-12-08T16:30:00.000Z" });

test("an assignee plays a staff flow on their own project, and nothing else", async () => {
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Field" });
  await platform.upsertDocument(ORG, "projects", { id: "project_mine", data: { id: "project_mine", title: "Mine", events: [appointment("appt_mine", "rep_1"), appointment("appt_other", "someone_else")] } });
  await platform.upsertDocument(ORG, "projects", { id: "project_theirs", data: { id: "project_theirs", title: "Theirs", events: [appointment("appt_theirs", "someone_else")] } });
  const { startRun, advanceRun, runsFor } = await import("../flows/runs.js");
  const denied = async (work: Promise<unknown>) => assert.equal((await work.then(() => null, (error) => error))?.code, "flows_play_denied");

  // Assigned: plays and answers.
  const mine = await startRun(rep, { flow_id: "sales_disposition", source: { kind: "visit", project_id: "project_mine", event_id: "appt_mine" } });
  assert.ok(mine.run.id, "the assignee started the run");
  const next = await advanceRun(rep, mine.run.id, { step_id: mine.run.step_id, answers: { tactics: ["roof_photos"] }, revision: mine.run.revision });
  assert.notEqual(next.run.step_id, mine.run.step_id);
  assert.ok((await runsFor(rep, { project_id: "project_mine" })).some((run: any) => run.id === mine.run.id));

  // Not assigned: another project, another person's visit on their project, no project at all.
  await denied(startRun(rep, { flow_id: "sales_disposition", source: { kind: "project", project_id: "project_theirs" } }));
  await denied(startRun(rep, { flow_id: "sales_disposition", source: { kind: "visit", project_id: "project_mine", event_id: "appt_other" } }));
  await denied(startRun(rep, { flow_id: "sales_disposition", source: { kind: "manual" } }));
  await denied(runsFor(rep, { project_id: "project_theirs" }));
  await denied(runsFor(rep, {}));

  // A flow that finds or makes a contact is refused, even on their own project; project access still plays it.
  const definition = JSON.parse(await readFile(path.join(import.meta.dirname, "../config-library/snapshot/flow_template/sales_disposition.json"), "utf8")).data.definition;
  definition.steps[0].blocks.unshift({ id: "who", kind: "contact", mode: "find_or_create", from: { name: "answers.notes" } });
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(admin, { id: "field_contact_flow", definition });
  await denied(startRun(rep, { flow_id: "field_contact_flow", source: { kind: "project", project_id: "project_mine" } }));
  assert.ok((await startRun(admin, { flow_id: "field_contact_flow", source: { kind: "project", project_id: "project_mine" } })).run.id);
});
