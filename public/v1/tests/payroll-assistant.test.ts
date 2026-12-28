import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ORG = "org_payroll_assistant";

// What the assistant does in Payroll (docs/architecture/payroll-app.md "The assistant"): a week approved in one
// operation, a person saying when they stopped, and the open page told of what the assistant changed.
test("the assistant approves a week, a person settles their own clock-out, and the page is told", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "payroll-assistant-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: "local", FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite") });
  const core = await import("../platform/storage.js");
  const { saveCapabilityValues, effectiveCapabilities } = await import("../platform/capabilities.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { invokeAction } = await import("../platform/publication/actions.js");
  const { pollRealtimeEvents } = await import("../platform/realtime.js");
  try {
    await core.createOrganization({ id: ORG, name: "Payroll assistant", timezone: "UTC" });
    await saveCapabilityValues(ORG, { "platform.expanded_access": true, "apps.payroll": true, "apps.crew": true, "crew.time_clock": true, "apps.timesheets": true });
    for (const id of ["ana", "ben", "sam", "owner"]) await core.upsertDocument(ORG, "users", { id, data: { name: id[0]!.toUpperCase() + id.slice(1), status: "active" } });
    (await import("../platform/publication/bootstrap.js")).initializePublication();
    const capabilities = await effectiveCapabilities(ORG);
    const auth = (userId: string, permissions: Record<string, boolean> = {}, extra: Record<string, unknown> = {}): any => ({ orgId: ORG, userId, role: "member", user: { id: userId }, permissions, applicationAccess: { management: { enabled: true, permissions: { "*": true } } }, capabilities, ...extra });
    const target = { scope: "organization" as const, organizationId: ORG };
    let key = 0;
    const act = async (who: any, action: string, input: Record<string, unknown>, id = "", executionKind: "agent" | "api" = "agent") => (await invokeAction(userPublicationContext(who, { mode: "command", executionKind }), { action, target: { ...target, ...(id ? { id } : {}) } }, input, { idempotencyKey: `pa:${++key}` })).value as any;
    const owner = auth("owner", { manage_payroll: true });

    const { listCrewTimeShiftPage, readCrewTimeShift } = await import("../workforce/crew_storage.js");
    await listCrewTimeShiftPage(ORG, { limit: 1 });
    const db = (await import("../workforce/storage.js")).getWorkforceDatabase();
    const now = new Date().toISOString();
    const shift = (id: string, userId: string, day: string, hours: number, status = "pending", extra: Record<string, unknown> = {}) => db.prepare(`INSERT INTO crew_time_shifts
      (id, organization_id, user_id, status, clocked_in_at, clocked_out_at, break_seconds, metadata_json, revision, created_at, updated_at) VALUES (?, ?, ?, 'closed', ?, ?, 0, ?, 1, ?, ?)`)
      .run(id, ORG, userId, `${day}T08:00:00.000Z`, new Date(Date.parse(`${day}T08:00:00.000Z`) + hours * 3_600_000).toISOString(), JSON.stringify({ timesheet: { status }, ...extra }), now, now);
    await shift("a1", "ana", "2026-06-01", 8); await shift("a2", "ana", "2026-06-02", 13); await shift("a3", "ana", "2026-06-03", 8, "rejected");
    await shift("b1", "ben", "2026-06-01", 8); await shift("b2", "ben", "2026-06-02", 10, "pending", { clock_out_review: { status: "open", reason: "auto_closed", recorded_out_at: "2026-06-02T18:00:00.000Z" } });
    await shift("s1", "sam", "2026-06-01", 8); await shift("s2", "sam", "2026-05-20", 8);

    await t.test("everyone except long shifts: approved in one go, and what is left says why", async () => {
      const week = { from: "2026-06-01", through: "2026-06-07" };
      const first = await act(owner, "payroll.timesheets.approveWaiting", { ...week, user_ids: ["ana", "ben"], max_hours: 12 });
      assert.deepEqual([first.approved_count, first.people_count, first.approved_seconds, first.left_count], [2, 2, 57600, 2]);
      assert.deepEqual(first.left.map((row: any) => [row.id, row.name]).sort(), [["a2", "Ana"], ["b2", "Ben"]]);
      assert.match(first.left.find((row: any) => row.id === "a2").reason, /12 hours/);
      assert.match(first.left.find((row: any) => row.id === "b2").reason, /when this shift ended/);
      const rest = await act(owner, "payroll.timesheets.approveWaiting", { ...week, except_ids: ["a2"] });
      assert.deepEqual([rest.approved_count, rest.left.map((row: any) => row.id).sort()], [1, ["a2", "b2"]]);
      const state = async (id: string) => { const row: any = await readCrewTimeShift(ORG, id); return row.approval_status; };
      assert.deepEqual([await state("s1"), await state("a3")], ["approved", "rejected"]);
      assert.notEqual(await state("s2"), "approved", "another week is not touched");
      // Without days it is the weeks payroll.attention lists; with days, what the same people have waiting on others is said.
      const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10), monday = (new Date().getUTCDay() + 6) % 7;
      await shift("n1", "sam", day(monday + 7), 1); await shift("n2", "sam", day(monday + 5), 1);
      const some = await act(owner, "payroll.timesheets.approveWaiting", { from: day(monday + 7), through: day(monday + 6), user_ids: ["sam"] });
      assert.deepEqual([some.approved_count, some.still_waiting_other_days], [1, 1]);
      const all = await act(owner, "payroll.timesheets.approveWaiting", { user_ids: ["sam"] });
      assert.deepEqual([all.approved_count, all.still_waiting_other_days, all.from], [1, 0, day(monday + 7)]);
      await assert.rejects(act(auth("ben"), "payroll.timesheets.approveWaiting", week), "only someone who manages payroll");
    });

    await t.test("a person says when they stopped on their own shift, and on nobody else's", async () => {
      const clock = { appEntitlements: [{ id: "portal.crew_overview", allowed: true, option_values: { time_clock: true } }] };
      const ben = auth("ben", {}, clock), claimed = await act(ben, "payroll.timesheets.claimStop", { stopped_at: "2026-06-02T16:00:00.000Z", note: "Left at 4" }, "b2");
      assert.equal(claimed.clock_out_review.claimed_out_at, "2026-06-02T16:00:00.000Z"); assert.equal(claimed.clock_out_review.status, "open");
      await assert.rejects(act(ben, "payroll.timesheets.claimStop", { stopped_at: "2026-05-20T12:00:00.000Z" }, "s2"), /not found/);
      await assert.rejects(act(auth("ben"), "payroll.timesheets.claimStop", { stopped_at: "2026-06-02T15:00:00.000Z" }, "b2"), /time clock/);
    });

    await t.test("what the assistant changed is said on the person's event stream, and only that", async () => {
      const seen = async (userId: string) => (await pollRealtimeEvents(ORG, userId, 0)).events.filter((event) => event.topic.startsWith("published."));
      const before = (await seen("owner")).length; assert.ok(before >= 2);
      await act(owner, "payroll.settings.save", { approval_required: false });
      const events = await seen("owner"); assert.equal(events.length, before + 1);
      assert.deepEqual([events.at(-1)!.topic, events.at(-1)!.payload, events.at(-1)!.user_ids], ["published.payroll", { action: "payroll.settings.save" }, ["owner"]]);
      assert.equal((await seen("sam")).length, 0, "nobody else is told");
      await act(owner, "payroll.attention.read", {});
      await act(owner, "payroll.settings.save", { approval_required: true }, "", "api");
      assert.equal((await seen("owner")).length, before + 1, "neither a read nor the page's own write is announced");
    });

    await t.test("the assistant's tools: another company is refused, and answers come without record keeping", async () => {
      const { leanForModel } = await import("../agents/lean.js"), { platformAgentTools } = await import("../agents/platform_tools.js");
      const run: any = { agentId: "assistant", orgId: ORG, userId: "owner", ctx: owner, settings: {}, scratch: {}, input: {}, renders: [], trace: [] };
      const tool = (name: string) => platformAgentTools.find((entry) => entry.name === name)!;
      await assert.rejects(Promise.resolve(tool("platform_read").execute(run, { source: { provider: "payroll", export: "attention", target: { scope: "organization", organizationId: "org_other" } } })), /outside this company/);
      const shift = { id: "s1", organization_id: ORG, worked_seconds: 0, note: "", metadata: { audit: [] }, clock_in_location: { latitude: 1, distance_to_project_meters: 40 } };
      assert.deepEqual(leanForModel("payroll.timesheets", { timesheets: [shift] }), { timesheets: [{ id: "s1", worked_seconds: 0, clock_in_location: { distance_to_project_meters: 40 } }] });
      const batch = { id: "b1", total_cents: 5, items: [{ net_cents: 5, entries: [{ id: "e1", amount_cents: null }] }] };
      assert.deepEqual(leanForModel("payroll.batch.create", { batch }), { batch: { id: "b1", total_cents: 5, items: [{ net_cents: 5 }] } });
      assert.deepEqual(leanForModel("payroll.batch.read", batch), batch, "one run still has the earnings behind it, and an amount not known stays null");
      assert.equal(leanForModel("contacts.list", shift), shift, "other apps are as they were");
    });
  } finally { await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); }
});
