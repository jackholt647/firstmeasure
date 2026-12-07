/**
 * Commission end to end (docs/architecture/pay-rules.md): the sample estimator rules pay a share of the contract to
 * whoever the project's Estimator field names, say why (the rate and the contract), take it back when the sale is
 * canceled, project the half not earned yet, and a payee reads only their own earnings on a project (the project
 * Earnings tab, project.crew_payouts).
 */
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mkdtempSync } from "node:fs";

// Storage is chosen when the platform modules first load, so every test in this file uses one temporary root.
const ROOT = mkdtempSync(path.join(os.tmpdir(), "commission-earnings-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: ROOT, FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(ROOT, "index.sqlite") });
const ORG = "org_commission_earnings";
const AS_OF = "2026-06-30T12:00:00.000Z";

test("projected sold projects look finished: completed on the end of their last scheduled event", async () => {
  const { projectedProjectRows } = await import("../payroll/pay-sources.js");
  const documents = [
    { id: "sold", data: { title: "Elm St", custom_field_values: { assignments: { estimator: { subject_type: "organization_user", subject_id: "ana" } } },
      events: [{ id: "e1", status: "scheduled", start_at: "2026-07-10T13:00:00.000Z", end_at: "2026-07-11T21:00:00.000Z" }, { id: "e2", status: "canceled", end_at: "2026-09-01T21:00:00.000Z" }] } },
    { id: "done", data: { title: "Oak Ave" } },
    { id: "lead", data: { title: "Pine Rd" } },
    { id: "gone", data: { title: "Ash Ct" } }
  ];
  const facts = new Map<string, any>([
    ["sold", { status: "open", sold_at: "2026-06-01T15:00:00.000Z", completed_at: "", canceled_at: "", contract_cents: 1_840_000 }],
    ["done", { status: "completed", sold_at: "2026-05-01T15:00:00.000Z", completed_at: "2026-06-01T15:00:00.000Z", contract_cents: 900_000 }],
    ["lead", { status: "open", sold_at: "", contract_cents: 0 }],
    ["gone", { status: "canceled", sold_at: "2026-05-01T15:00:00.000Z", canceled_at: "2026-05-20T15:00:00.000Z", contract_cents: 500_000 }]
  ]);
  const rows = projectedProjectRows(documents, facts) as any[];
  assert.deepEqual(rows.map((row) => row.id), ["sold"], "only sold work that is not finished is projected; a lead not sold yet is not");
  assert.deepEqual([rows[0].status, rows[0].completed_at, rows[0].expected_from, rows[0].projected, rows[0].contract_cents], ["completed", "2026-07-11T21:00:00.000Z", "schedule_event", true, 1_840_000]);
  assert.deepEqual(rows[0].assignee_keys, { assignments: { estimator: ["organization_user:ana"] } });
});

test("the sample commission rules pay the Estimator a share of the contract, say why, claw back a canceled sale and read only the payee's own", async () => {
  const root = ROOT;
  const core = await import("../platform/storage.js");
  const store = await import("../payroll/storage.js");
  const rules = await import("../payroll/pay-rules.js");
  const engine = await import("../payroll/pay-refresh.js");
  const { SAMPLE_PAY_RULES } = await import("../payroll/sample-pay-rules.js");
  const { projectedProjectRows } = await import("../payroll/pay-sources.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const { registerDataProvider, readPublishedData } = await import("../platform/publication/providers.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  try {
    await core.createOrganization({ id: ORG, name: "Commission earnings" });
    await saveCapabilityValues(ORG, { "apps.payroll": true, "payroll.self_service_earnings": true, "payroll.commissions": true });
    for (const [id, name] of [["ana", "Ana"], ["ben", "Ben"], ["owner", "Owner"]]) await core.upsertDocument(ORG, "users", { id, data: { name, status: "active", worker_classification: "employee" } });
    const schedule = await store.createPayrollSchedule(ORG, { name: "Monthly commissions", recurrence: { frequency: "monthly", day: 10 }, timezone: "UTC" });
    await rules.savePayDefault(ORG, { subject: { type: "organization", id: ORG }, entries: [], schedules: [{ effective_from: "2026-01-01", schedule_id: schedule.id }] }, { userId: "owner" });
    (await import("../platform/publication/bootstrap.js")).initializePublication();

    // Project facts as payroll.project_records publishes them, here from a test collection so the facts need no indexing.
    const estimator = (id: string) => ({ assignments: { estimator: [`organization_user:${id}`] } });
    const projects: Record<string, any>[] = [
      { id: "p1", revision: 1, title: "Elm St", assignee_keys: estimator("ana"), sold_at: "2026-06-01T15:00:00.000Z", completed_at: "", canceled_at: "", contract_cents: 1_840_000 },
      { id: "p2", revision: 1, title: "Oak Ave", assignee_keys: estimator("ana"), sold_at: "2026-06-03T15:00:00.000Z", completed_at: "2026-06-20T15:00:00.000Z", canceled_at: "", contract_cents: 1_000_000 },
      { id: "p3", revision: 1, title: "Pine Rd", assignee_keys: estimator("ben"), sold_at: "2026-06-04T15:00:00.000Z", completed_at: "", canceled_at: "", contract_cents: 700_000 }
    ];
    for (const row of projects) await core.upsertDocument(ORG, "projects", { id: row.id, data: { title: row.title } });
    const asDocuments = () => projects.map((row) => ({ id: row.id, data: { title: row.title, custom_field_values: { assignments: { estimator: { subject_type: "organization_user", subject_id: row.assignee_keys.assignments.estimator[0].split(":")[1] } } } } }));
    const asFacts = () => new Map(projects.map((row) => [row.id, { ...row, status: row.canceled_at ? "canceled" : row.completed_at ? "completed" : "open" }]));
    const access = { scopes: ["organization"] as const, permissions: [] };
    const collection = { type: "array", items: { type: "object", additionalProperties: true } };
    registerDataProvider({ id: "commission-test", version: "1", apps: [], exports: {
      projects: { schema: collection, schemaVersion: "1", description: "test", access, argsSchema: { type: "object", properties: { facts: { type: "boolean" }, projected: { type: "boolean" } }, additionalProperties: false },
        read: async (_ctx: unknown, ref: any) => ({ value: ref.args?.projected === true ? projectedProjectRows(asDocuments(), asFacts()).map((row: any) => ({ ...row, revision: 1 })) : projects }) }
    } } as any);
    // The library's own estimator rules and plan, reading the test collection instead of the indexed one.
    for (const sample of SAMPLE_PAY_RULES.filter((rule) => rule.id.startsWith("estimator_commission_"))) {
      const definition = JSON.parse(JSON.stringify(sample.definition));
      definition.inputs.projects.source = { provider: "commission-test", export: "projects", args: { facts: true } };
      await rules.savePayRule(ORG, { id: sample.id, name: sample.name, description: sample.description, effective_from: "2026-01-01", definition }, { userId: "owner" });
    }
    await rules.savePayPlan(ORG, { id: "estimator", name: "Estimator", effective_from: "2026-01-01", rules: [{ rule_id: "estimator_commission_sold" }, { rule_id: "estimator_commission_completed" }] } as any, { userId: "owner" });
    // The rate is a parameter on the payee's setup, never in the formula: 4% when sold and 4% when completed.
    const ana = { type: "organization_user" as const, id: "ana" }, ben = { type: "organization_user" as const, id: "ben" };
    const deal = (payee: typeof ana) => [{ kind: "plan", plan_id: "estimator", effective_from: "2026-01-01" },
      ...["estimator_commission_sold", "estimator_commission_completed"].map((rule_id) => ({ kind: "override", rule_id, params: { rate_bps: 400 }, effective_from: "2026-01-01" }))];
    for (const payee of [ana, ben]) await rules.savePaySetup(ORG, { payee, entries: deal(payee) } as any, { userId: "owner" });

    const manager: any = { orgId: ORG, userId: "owner", role: "member", permissions: { manage_payroll: true }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } }, capabilities: { effectiveByKey: { "apps.payroll": true, "payroll.self_service_earnings": true, "payroll.commissions": true } } };
    const context = userPublicationContext(manager);
    const refresh = (payee: typeof ana) => engine.refreshPayeeEarnings(ORG, payee, { context, asOf: AS_OF });

    // ---- Evaluation: 4% of each contract when sold, and again when completed ----
    const first = await refresh(ana);
    assert.deepEqual(first.unresolved, []);
    assert.deepEqual(first.posted.map((entry) => [entry.kind, entry.project_id, entry.amount_cents, entry.state]).sort(), [
      ["commission", "p1", 73_600, "accrued"], ["commission", "p2", 40_000, "accrued"], ["commission", "p2", 40_000, "accrued"]].sort());
    const elm = first.posted.find((entry) => entry.project_id === "p1")!;
    assert.deepEqual((elm.metadata as any).details, { contract_cents: 1_840_000, rate_bps: 400 }, "why: the rate and the contract it is a share of");
    assert.equal(elm.description, "Sold Elm St");
    await refresh(ben);

    // ---- Projected: the half of Elm St earned on completion, never posted ----
    const projection = await engine.projectPayeeEarnings(ORG, ana, { context, asOf: AS_OF });
    assert.deepEqual(projection.unresolved, []);
    assert.deepEqual(projection.earnings.map((earning) => [earning.rule_id, earning.project_id, earning.amount_cents, earning.kind]), [["estimator_commission_completed", "p1", 73_600, "commission"]]);
    assert.deepEqual(projection.earnings[0]!.details, { contract_cents: 1_840_000, rate_bps: 400 });

    // ---- Own data only: the project Earnings tab's read ----
    const payee = (userId: string): any => userPublicationContext({ orgId: ORG, userId, role: "member", permissions: {}, applicationAccess: { field: { enabled: true, permissions: {} } }, capabilities: manager.capabilities } as any);
    const mine = async (userId: string, project_id: string) => {
      const read = await readPublishedData(payee(userId), { provider: "payroll", export: "my_earnings", target: { scope: "organization", organizationId: ORG }, args: { project_id } } as any);
      if (read.status !== "ready") throw Error(`expected own earnings: ${JSON.stringify(read)}`);
      return (read.value as any).earnings[0];
    };
    const anaOnElm = await mine("ana", "p1");
    assert.equal(anaOnElm.subject.id, "ana");
    assert.deepEqual(anaOnElm.entries.map((entry: any) => [entry.kind, entry.amount_cents, entry.basis.rule_id, entry.basis.details]), [["commission", 73_600, "estimator_commission_sold", { contract_cents: 1_840_000, rate_bps: 400 }]]);
    const benOnElm = await mine("ben", "p1");
    assert.equal(benOnElm.subject.id, "ben", "always the signed-in user's own, whatever project is asked for");
    assert.deepEqual(benOnElm.entries, [], "Ben earned nothing on Elm St and sees nothing of Ana's");
    assert.deepEqual((await mine("ben", "p3")).entries.map((entry: any) => entry.amount_cents), [28_000]);
    const someoneElse = await readPublishedData(payee("ben"), { provider: "payroll", export: "earnings", target: { scope: "organization", organizationId: ORG }, args: { payee_type: "organization_user", payee_id: "ana" } } as any);
    assert.equal(someoneElse.status, "denied", "reading another payee's earnings is the manager read");

    // ---- Canceled after it was sold: what the sale paid is taken back as a clawback ----
    Object.assign(projects[0]!, { revision: 2, canceled_at: "2026-06-25T15:00:00.000Z" });
    const canceled = await refresh(ana);
    assert.deepEqual(canceled.posted.map((entry) => [entry.kind, entry.project_id, entry.amount_cents]), [["clawback", "p1", -73_600]]);
    assert.deepEqual((await engine.projectPayeeEarnings(ORG, ana, { context, asOf: AS_OF })).earnings, [], "a canceled sale projects nothing");
  } finally {
    await store.closePayrollDatabase().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
