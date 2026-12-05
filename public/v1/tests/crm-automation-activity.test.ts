import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// What automation did and will do on a lead (crm/automation-activity.ts): a cadence part-way,
// stopped by a reply, ended by its stage, finished; a step its conditions held back; the totals.
// node --experimental-sqlite --import tsx --test --test-force-exit tests/crm-automation-activity.test.ts

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.find((value) => value.startsWith(`${name}=`))?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "", csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => await (app.inject as any)({
    method, url, payload, headers: { ...(cookie ? { cookie } : {}), ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {}) }
  });
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session"), csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) { cookie = [sessionCookie || "", csrfCookie || ""].filter(Boolean).join("; "); csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf); }
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.body ? JSON.parse(response.body) : null;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-crm-automation-activity-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Owner User", company: "Automation Activity Test Co", organization_id: `org_autoact_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string, userId: data.user?.id as string };
}

async function createProject(client: ReturnType<typeof createSessionClient>, orgId: string, projectId: string, extra: Record<string, unknown> = {}) {
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    scope_template_id: "sales_pipeline",
    data: { id: projectId, title: "Activity Project", address: "1 Cadence Way", events: [], ...extra },
    metadata: { kind: "platform_project" }
  });
}

const email = (id: string, subject: string, extra: Record<string, unknown> = {}) => ({ id, automation: "communications.sendEmail.v1", input: { to: "lead@example.test", subject, text: `${subject} for {{project.title}}` }, ...extra });

/** A stage with a to-do and a cadence beside it: the shape CRM settings › Automations writes. */
function cadencePlan(planId: string, steps: Record<string, unknown>[], cadence: Record<string, unknown> = {}) {
  return {
    id: planId, title: "Sales", source_key: `test:${planId}`, template_id: "activity_pipeline", metadata: { hide_from_boards: true },
    root_nodes: [{
      id: "phase", title: "Sales", terminology_key: "work.phase", completion_mode: "all_children",
      children: [{
        id: "quote_stage", title: "Quote sent", terminology_key: "work.stage", completion_mode: "all_children",
        children: [
          { id: "call", title: "Call the customer", terminology_key: "work.task", actionable: true },
          { id: "auto_quote_follow_up", title: "Quote follow-up", terminology_key: "work.task", actionable: false, show_in_todo_list: false,
            metadata: { background: true, crm_automation: { id: "quote_follow_up", stage: "quote_stage" } },
            external_triggers: [{ id: "stop_on_reply", event: "communication.received", transition: "completed" }],
            sequence: { steps }, ...cadence }
        ]
      }, {
        id: "won_stage", title: "Won", terminology_key: "work.stage", depends_on: ["quote_stage"],
        children: [{ id: "celebrate", title: "Celebrate", terminology_key: "work.task", actionable: true }]
      }]
    }]
  };
}

const FOUR_STEPS = [
  { id: "now", actions: [email("e1", "Thanks for your time")] },
  { id: "soon", wait: { minutes: 0.0001 }, actions: [email("e2", "Any questions?")] },
  { id: "held", wait: { minutes: 0.0001 }, conditions: { "project.never_set": "yes" }, actions: [email("e3", "Never sent")] },
  { id: "later", wait: { days: 3 }, actions: [{ id: "t1", automation: "work.createTodo.v1", input: { title: "Call about the quote" } }, email("e4", "Still interested?")] }
];

async function tick() {
  const { runWorkSchedulerTick } = await import("../work/scheduler.js");
  const { drainWorkEvents } = await import("../work/engine.js");
  await new Promise((resolve) => setTimeout(resolve, 30));
  await runWorkSchedulerTick();
  await drainWorkEvents();
}

const nodeOf = async (orgId: string, planId: string, templateNodeId: string) => {
  const { listNodeRecords } = await import("../work/storage.js");
  return (await listNodeRecords(orgId, { plan_id: planId })).find((node) => node.template_node_id === templateNodeId)!;
};

test("a lead's cadence: part-way, a step held by its conditions, what is next, then ended by its stage", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await register(client);
  const projectId = "activity_part_way";
  await createProject(client, orgId, projectId);
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`, cadencePlan("plan_part_way", FOUR_STEPS));
  await tick();

  const read = async () => (await client.request("GET", `/v1/crm/organizations/${orgId}/projects/${projectId}/automation`)).automation;
  let activity = await read();
  assert.equal(activity.cadences.length, 1);
  let cadence = activity.cadences[0];
  assert.equal(cadence.title, "Quote follow-up");
  assert.equal(cadence.stage_id, "quote_stage");
  assert.equal(cadence.stage_title, "Quote sent");
  assert.equal(cadence.state, "running");
  assert.equal(cadence.steps_total, 4);
  assert.equal(cadence.steps_done, 2, "two messages are out");
  assert.equal(cadence.stops_on_reply, true);
  assert.deepEqual(cadence.steps.map((step: any) => step.status), ["done", "done", "held", "scheduled"]);
  assert.equal(cadence.steps[0].actions[0].kind, "email");
  assert.equal(cadence.steps[0].actions[0].subject, "Thanks for your time");
  assert.match(cadence.steps[0].actions[0].text, /Activity Project/, "the text is what was sent, not the template");
  assert.ok(cadence.steps[0].actions[0].message_id, "the sent step names its message");
  assert.equal(cadence.steps[2].actions[0].status, "", "the held step sent nothing");
  assert.equal(cadence.next.index, 4);
  assert.deepEqual(cadence.next.kinds, ["todo", "email"]);
  const due = Date.parse(cadence.next.due_at) - Date.parse(cadence.started_at);
  assert.ok(Math.abs(due - 3 * 86_400_000) < 60_000, "the next step is three days after the cadence started");
  assert.equal(activity.counts.email, 2);
  assert.equal(activity.history.filter((entry: any) => entry.kind === "email" && entry.source.type === "cadence").length, 2);
  assert.equal(activity.history[0].stage_title, "Quote sent");

  // The message itself points back at the work item and the event that sent it.
  const { listMessageRecords } = await import("../messaging/communications_storage.js");
  const message = (await listMessageRecords(orgId, { channel: "email", project_id: projectId })).find((item) => item.id === cadence.steps[0].actions[0].message_id)!;
  assert.equal(message.work_node_id, cadence.node_id);
  assert.equal((message.source as any).type, "automation");

  // A cadence runs beside its stage: it does not hold the stage open, and the stage finishing ends it.
  const stage = await nodeOf(orgId, "plan_part_way", "quote_stage");
  assert.equal(stage.status, "active");
  const { transitionWorkNode } = await import("../work/service.js");
  await transitionWorkNode(orgId, String((await nodeOf(orgId, "plan_part_way", "call")).id), "completed", { reason: "" });
  await tick();
  assert.equal((await nodeOf(orgId, "plan_part_way", "quote_stage")).status, "completed", "the to-do alone finishes the stage");
  assert.equal((await nodeOf(orgId, "plan_part_way", "won_stage")).status, "active");
  activity = await read();
  cadence = activity.cadences[0];
  assert.equal(cadence.state, "stopped");
  assert.equal(cadence.ended.reason, "stage_finished");
  assert.equal(cadence.steps[3].status, "stopped");
  assert.equal(cadence.next, null);

  // The published export gives the same read, with the caller's project access.
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { readPublishedData } = await import("../platform/publication/providers.js");
  const ctx = userPublicationContext(await backgroundAuthContext(orgId, userId), { executionKind: "agent", mode: "command" });
  const published = await readPublishedData(ctx, { provider: "crm", export: "automation_activity", target: { scope: "project", organizationId: orgId, projectId } } as never);
  assert.equal(published.status, "ready");
  if (published.status === "ready") assert.equal((published.value as any).cadences[0].ended.reason, "stage_finished");

  // Past totals, overall and by stage.
  const totals = await client.request("GET", `/v1/crm/organizations/${orgId}/automation-totals`);
  assert.equal(totals.totals.email, 2);
  assert.deepEqual(totals.groups.filter((group: any) => group.template_id === "activity_pipeline").map((group: any) => [group.stage_id, group.stage_title, group.email]), [["quote_stage", "Quote sent", 2]]);
  const none = await client.request("GET", `/v1/crm/organizations/${orgId}/automation-totals?stage_id=won_stage`);
  assert.equal(none.totals.total, 0);
  const past = await client.request("GET", `/v1/crm/organizations/${orgId}/automation-totals?from=2020-01-01T00:00:00.000Z&to=2020-02-01T00:00:00.000Z`);
  assert.equal(past.totals.total, 0);
  const totalsExport = await readPublishedData(ctx, { provider: "crm", export: "automation_totals", target: { scope: "organization", organizationId: orgId }, args: { template_id: "activity_pipeline" } } as never);
  assert.equal(totalsExport.status, "ready");
  if (totalsExport.status === "ready") assert.equal((totalsExport.value as any).totals.email, 2);
});

test("a reply stops the cadence and leaves the stage and its to-do alone", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "activity_reply";
  await createProject(client, orgId, projectId);
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`, cadencePlan("plan_reply", FOUR_STEPS));
  await tick();
  await client.request("POST", `/v1/work/organizations/${orgId}/events/emit`, { event: "communication.received", project_id: projectId, payload: { channel: "sms" } });
  await tick();
  const cadence = (await client.request("GET", `/v1/crm/organizations/${orgId}/projects/${projectId}/automation`)).automation.cadences[0];
  assert.equal(cadence.state, "stopped");
  assert.equal(cadence.ended.reason, "replied");
  assert.equal(cadence.ended.channel, "sms");
  assert.equal(cadence.steps_done, 2);
  assert.equal(cadence.steps[3].status, "stopped", "the three-day step will not go out");
  assert.equal((await nodeOf(orgId, "plan_reply", "quote_stage")).status, "active", "the lead stays in its stage");
  assert.equal((await nodeOf(orgId, "plan_reply", "call")).status, "ready");
});

test("a cadence that sent everything is finished, and a stage with only a cadence is not finished by it", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const projectId = "activity_finished";
  await createProject(client, orgId, projectId);
  const plan = cadencePlan("plan_finished", FOUR_STEPS.slice(0, 2));
  // The stage has no work of its own: only the cadence.
  (plan.root_nodes[0].children[0].children as any[]).shift();
  await client.request("POST", `/v1/work/organizations/${orgId}/projects/${projectId}/plans`, plan);
  await tick();
  const activity = (await client.request("GET", `/v1/crm/organizations/${orgId}/projects/${projectId}/automation`)).automation;
  const cadence = activity.cadences[0];
  assert.equal(cadence.state, "finished");
  assert.equal(cadence.steps_done, 2);
  assert.equal(cadence.next, null);
  assert.equal(cadence.ended, null, "nothing stopped it");
  const stage = await nodeOf(orgId, "plan_finished", "quote_stage");
  assert.equal(stage.status, "ready", "a stage whose only child is a cadence is still a stage with no work of its own");
  assert.equal((await nodeOf(orgId, "plan_finished", "won_stage")).status, "blocked");

  // Someone without the project does not get the read.
  const other = createSessionClient();
  await register(other);
  const denied = await other.raw("GET", `/v1/crm/organizations/${orgId}/projects/${projectId}/automation`);
  assert.ok(denied.statusCode >= 400);
});
