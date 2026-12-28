import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ORG = "org_timesheets_app";

/*
 * docs/architecture/timesheets.md. Timesheets without Payroll: the shifts, their approval and, with Pay for hours, what
 * approved hours are worth from the same pay rules Payroll uses, marked paid with the same record Payroll keeps for a
 * payment made outside a pay run. No pay schedule exists, as in an organization that never set Payroll up.
 */
test("timesheets work without Payroll: approve shifts, read what the pay rules made of them, mark it paid", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "timesheets-app-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite") });
  const core = await import("../platform/storage.js");
  const store = await import("../payroll/storage.js");
  const { seedSamplePayRules } = await import("../payroll/sample-pay-rules.js");
  const { saveCapabilityValues, effectiveCapabilities } = await import("../platform/capabilities.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { invokeAction } = await import("../platform/publication/actions.js");
  const { readPublishedData } = await import("../platform/publication/providers.js");
  try {
    await core.createOrganization({ id: ORG, name: "Timesheets only" });
    await saveCapabilityValues(ORG, { "platform.expanded_access": true, "apps.payroll": false, "apps.crew": true, "crew.time_clock": true, "apps.timesheets": true, "timesheets.hours_pay": true });
    for (const [id, name] of [["ben", "Ben"], ["ana", "Ana"], ["owner", "Owner"]]) await core.upsertDocument(ORG, "users", { id, data: { name, status: "active", worker_classification: "employee" } });
    await core.upsertDocument(ORG, "projects", { id: "p1", data: { title: "Maple St", latitude: 40, longitude: -105 } });
    (await import("../platform/publication/bootstrap.js")).initializePublication();
    const authFor = async () => ({ orgId: ORG, userId: "owner", role: "member", permissions: { manage_payroll: true }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } }, capabilities: await effectiveCapabilities(ORG) }) as any;
    let auth = await authFor();
    const target = { scope: "organization" as const, organizationId: ORG };
    let key = 0;
    const act = (action: string, input: Record<string, unknown>, id = "") => invokeAction(userPublicationContext(auth, { mode: "command" }), { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `ts:${++key}` });
    const read = async (name: string, args: Record<string, unknown> = {}) => readPublishedData(userPublicationContext(auth), { provider: "payroll", export: name, target, args });
    // A refresh reads as the rule's author; this test's people have no sign-in, so it is given the owner's context, as
    // tests/pay-sources.test.ts does. The action itself is invoked once below to show its gate opens without Payroll.
    const engine = await import("../payroll/pay-refresh.js");
    const refresh = async (...ids: string[]) => { for (const id of ids) await engine.refreshPayeeEarnings(ORG, { type: "organization_user", id }, { context: userPublicationContext(auth) }); };
    const pay = async () => {
      const result = await read("timesheet_pay", { from: "2026-06-01", through: "2026-06-07", payees: [{ type: "organization_user", id: "ben" }, { type: "organization_user", id: "ana" }] });
      if (result.status !== "ready") throw Error(`expected pay: ${JSON.stringify(result)}`);
      return Object.fromEntries((result.value as any).people.map((person: any) => [person.user_id, person]));
    };

    const { listCrewTimeShiftPage } = await import("../workforce/crew_storage.js");
    await listCrewTimeShiftPage(ORG, { limit: 1 });
    const db = (await import("../workforce/storage.js")).getWorkforceDatabase();
    const now = new Date().toISOString();
    const shift = (id: string, userId: string, out: string, hours: number, status: string) => db.prepare(`INSERT INTO crew_time_shifts
      (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, break_seconds, metadata_json, revision, created_at, updated_at) VALUES (?, ?, ?, 'closed', ?, ?, 0, ?, 1, ?, ?)`)
      .run(id, ORG, userId, new Date(Date.parse(out) - hours * 3_600_000).toISOString(), out, JSON.stringify({ project_id: "p1", timesheet: { status } }), now, now);
    await shift("s1", "ben", "2026-06-02T22:00:00.000Z", 8, "approved");
    await shift("s2", "ben", "2026-06-03T22:00:00.000Z", 8, "approved");
    await shift("s3", "ben", "2026-06-04T22:00:00.000Z", 8, "pending");
    await shift("s4", "ana", "2026-06-04T22:00:00.000Z", 6, "approved");

    // Everyone's shifts are the Timesheets app's, with Payroll off.
    const listed = await act("payroll.timesheets.list", { from: "2026-06-01", through: "2026-06-07" });
    assert.deepEqual((listed.value as any).timesheets.map((row: any) => row.id).sort(), ["s1", "s2", "s3", "s4"]);

    // Ben is paid by the hour through the sample rule; Ana has no pay set up.
    await seedSamplePayRules(ORG, { userId: "owner" });
    const ben = { type: "organization_user", id: "ben" };
    await act("payroll.paySetup.save", { payee: ben, entries: [{ kind: "plan", plan_id: "hourly_staff", effective_from: "2026-01-01" }, { kind: "override", rule_id: "hourly_time_clock", params: { rate_cents: 2500 }, effective_from: "2026-01-01" }] });
    // Reading works nothing out: until someone asks for a refresh, nothing prices the hours, and that is said, not $0.
    assert.equal((await pay()).ben.worked_out, false);
    await act("payroll.earnings.refresh", { payees: [ben] });
    await refresh("ben");
    // With no pay schedule nothing can be posted, so it is still not worked out (the screen asks how often hours are paid).
    assert.equal((await pay()).ben.earned_cents, 0);
    // How often hours are paid is chosen from Timesheets, through Payroll's own writers: a schedule and the organization's choice.
    const weekly = await act("payroll.schedule.create", { name: "Weekly", recurrence: { frequency: "weekly", weekday: 5 }, timezone: "UTC" });
    await act("payroll.payDefault.save", { subject: { type: "organization", id: ORG }, entries: [], schedules: [{ effective_from: "2000-01-01", earning_kind: "hourly", schedule_id: (weekly.value as any).id }] });
    await refresh("ben", "ana");
    let people = await pay();
    assert.deepEqual([people.ben.worked_out, people.ben.earned_cents, people.ben.owed_cents, people.ben.unresolved.length], [true, 40_000, 40_000, 0], "sixteen approved hours at $25");
    assert.deepEqual([people.ana.worked_out, people.ana.earned_cents, people.ana.owed_cents], [false, 0, 0], "Ana's hours are priced by nothing");

    // Approving posts no pay; the next refresh prices the approved shift.
    await act("payroll.timesheet.approve", { expected_revision: 1 }, "s3");
    assert.equal((await pay()).ben.earned_cents, 40_000);
    await refresh("ben");
    assert.equal((await pay()).ben.earned_cents, 60_000);

    // Marking it paid is a payment made outside a pay run, of kind hourly: owed goes to nothing, paid says when.
    await act("payroll.offCycle.record", { payee: ben, kind: "hourly", amount_cents: 60_000, paid_on: "2026-06-08" });
    people = await pay();
    assert.deepEqual([people.ben.earned_cents, people.ben.owed_cents, people.ben.paid_cents, people.ben.last_paid_on], [60_000, 0, 60_000, "2026-06-08"]);
    // A shift fixed after it was paid comes out as a correction: owed again for the difference, never re-paid in full.
    await act("payroll.timesheet.correct", { expected_revision: 2, clocked_out_at: "2026-06-04T23:00:00.000Z" }, "s3");
    await refresh("ben");
    assert.equal((await pay()).ben.owed_cents, 0, "a fixed shift goes back for approval, so its hours are not paid until approved again (and nothing already paid is owed back by Ben here: owed is never below zero)");
    await act("payroll.timesheet.approve", { expected_revision: 3 }, "s3");
    await refresh("ben");
    assert.equal((await pay()).ben.owed_cents, 2_500, "the extra hour");
    assert.equal((await pay()).ben.earned_cents, 62_500, "the correction counts in the week it corrects");
    // Hours taken back are kept as an adjustment for hours: what is owed and what was earned both go down by them.
    const { reversePayrollLedgerEntry } = await import("../payroll/service.js"), { payrollEarnings } = await import("../payroll/earnings.js");
    const extra = ((await payrollEarnings(ORG, [ben as any], {})).earnings[0] as any).entries.find((entry: any) => entry.amount_cents === 2_500);
    await reversePayrollLedgerEntry(ORG, extra.id, { occurred_at: "2026-06-04T12:00:00.000Z" });
    people = await pay();
    assert.deepEqual([people.ben.owed_cents, people.ben.earned_cents], [0, 60_000]);

    // A rate nobody set is unresolved, never zero.
    await act("payroll.paySetup.save", { payee: { type: "organization_user", id: "ana" }, entries: [{ kind: "plan", plan_id: "hourly_staff", effective_from: "2026-01-01" }] });
    await refresh("ana");
    assert.deepEqual((await pay()).ana.unresolved.map((item: any) => item.reason), ["Set this payee's hourly rate."]);

    // Without Pay for hours the hours are still managed, and pay is not offered.
    await saveCapabilityValues(ORG, { "timesheets.hours_pay": false });
    auth = await authFor();
    assert.equal((await act("payroll.timesheets.list", {})).receipt?.status ?? "succeeded", "succeeded");
    assert.equal((await read("timesheet_pay", { payees: [ben] })).status, "denied");
    await assert.rejects(() => act("payroll.offCycle.record", { payee: ben, kind: "hourly", amount_cents: 100, paid_on: "2026-06-09" }), /not available/);
    // With neither Timesheets nor Payroll, there are no timesheets to manage.
    await saveCapabilityValues(ORG, { "apps.timesheets": false });
    auth = await authFor();
    await assert.rejects(() => act("payroll.timesheets.list", {}), /not available/);
    // Payroll alone has both, as before.
    await saveCapabilityValues(ORG, { "apps.payroll": true });
    auth = await authFor();
    assert.equal((await read("timesheet_pay", { payees: [ben] })).status, "ready");
  } finally {
    await store.closePayrollDatabase().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
