import assert from "node:assert/strict";
import test from "node:test";

// The work event queue is claimed fairly by any number of workers, and the SMS and appointment confirmation
// claims no longer hold a whole store (scaling audit 2026-12-04, item 6).
// Runs through tests/run-embedded-postgres.mjs.
const url = String(process.env.TEST_POSTGRES_URL ?? "");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}
/** The value, or "timed out" when the promise is still waiting (on a lock) after the wait. */
const within = <T>(promise: Promise<T>, ms: number) => Promise.race([promise, pause(ms).then(() => "timed out" as const)]);

test("the work event queue on PostgreSQL", { skip: !url }, async (t) => {
  process.env.FIRSTMATE_ENV = "test";
  process.env.FIRSTMEASURE_DATABASE_MODE = "postgres";
  process.env.DATABASE_URL = url;
  process.env.POSTGRES_POOL_MAX = "10";
  const database = await import("../src/database/postgres.js");
  const { closeSqlStores, postgresBindings } = await import("../platform/sql_store.js");
  const work = await import("../work/storage.js");
  const sql = (text: string, values: unknown[] = []) => database.queryPostgres(text, values);

  const emit = async (orgId: string, key: string, type = "queue.test") =>
    String((await work.createEventRecord({ organization_id: orgId, branch_id: "default", type, idempotency_key: key, payload: {} })).event!.id);
  /** Ends every open event, so one subtest's leftovers are not the next one's queue. */
  const settle = () => sql("UPDATE work_events SET status='completed', lease_owner=NULL, lease_until=NULL WHERE status <> 'completed'");
  const ids = (events: Array<Record<string, unknown>>) => events.map((event) => String(event.id));
  await emit("queue-warm-up", "warm-up");
  await settle();

  try {
    await t.test("several workers at once: every event once, each organization's in order and one at a time", async () => {
      const organizations = Array.from({ length: 12 }, (_, index) => `queue-many-${index}`);
      const expected = new Map<string, string[]>(organizations.map((orgId) => [orgId, []]));
      for (let round = 0; round < 6; round++) for (const orgId of organizations) expected.get(orgId)!.push(await emit(orgId, `event-${round}`));
      const total = organizations.length * 6;
      const handed = new Map<string, string[]>(organizations.map((orgId) => [orgId, []]));
      const inFlight = new Set<string>();
      let finished = 0, mostAtOnce = 0;
      const worker = async (name: string) => {
        while (finished < total) {
          const events = await work.claimEvents(name, 3);
          if (!events.length) { await pause(5); continue; }
          await Promise.all(events.map(async (event) => {
            const orgId = String(event.organization_id);
            assert.equal(inFlight.has(orgId), false, `${orgId} was handed a second event while one was being processed`);
            inFlight.add(orgId); mostAtOnce = Math.max(mostAtOnce, inFlight.size);
            handed.get(orgId)!.push(String(event.id));
            assert.equal(event.status, "processing");
            assert.equal(event.attempts, 1);
            await pause(1 + Math.floor(Math.random() * 8));
            inFlight.delete(orgId);
            assert.equal(await work.finishEventRecord(String(event.id), String(event.lease_owner)), true);
            finished += 1;
          }));
        }
      };
      await Promise.all(Array.from({ length: 5 }, (_, index) => worker(`queue-worker-${index}`)));
      const all = [...handed.values()].flat();
      assert.equal(all.length, total, "every event was handed out");
      assert.equal(new Set(all).size, total, "no event was handed out twice");
      for (const orgId of organizations) assert.deepEqual(handed.get(orgId), expected.get(orgId), `${orgId}'s events ran in the order they were recorded`);
      assert.ok(mostAtOnce > 1, "different organizations were processed at the same time");
      assert.deepEqual(await work.claimEvents("queue-worker-after", 5), []);
    });

    await t.test("an organization with 10,000 events waiting does not delay another's single event", async () => {
      await sql(`INSERT INTO work_events (id, organization_id, branch_id, type, idempotency_key, status, attempts, available_at, created_at, updated_at)
        SELECT 'queue_big_' || n, 'queue-big', 'default', 'queue.test', 'big-' || n, 'pending', 0, '2026-01-01T00:00:00.000Z',
          to_char(timestamp '2026-01-01' + n * interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"'), '2026-01-01T00:00:00.000Z' FROM generate_series(1, 10000) n`);
      const small = await emit("queue-small", "only");
      // One hand of two: one event each, although every one of queue-big's events is older.
      const hand = await work.claimEvents("queue-fair", 2);
      assert.deepEqual(hand.map((event) => event.organization_id).sort(), ["queue-big", "queue-small"]);
      assert.ok(ids(hand).includes(small));
      assert.ok(ids(hand).includes("queue_big_1"), "queue-big's own events still go oldest first");
      for (const event of hand) await work.finishEventRecord(String(event.id), String(event.lease_owner));
      // One at a time: the organizations alternate, so a new event waits for at most one of queue-big's.
      const next = await emit("queue-small", "second");
      const singles: string[] = [];
      for (let call = 0; call < 2; call++) {
        const [event] = await work.claimEvents("queue-fair", 1);
        singles.push(String(event!.id));
        await work.finishEventRecord(String(event!.id), String(event!.lease_owner));
      }
      assert.ok(singles.includes(next), `the small organization's event is one of the next two claims: ${singles.join(", ")}`);
      await settle();
    });

    await t.test("a dead worker's event is handed out again after its lease, and holds its organization's queue until then", async () => {
      const first = await emit("queue-lease", "first"), second = await emit("queue-lease", "second");
      const [claimed] = await work.claimEvents("queue-dead", 5);
      assert.equal(claimed!.id, first);
      assert.deepEqual(await work.claimEvents("queue-other", 5), [], "the second event waits while the first is being processed");
      await sql("UPDATE work_events SET lease_until=$1 WHERE id=$2", [new Date(Date.now() - 1000).toISOString(), first]);
      const [again] = await work.claimEvents("queue-other", 5);
      assert.equal(again!.id, first, "the lapsed event is the organization's next one");
      assert.equal(again!.attempts, 2);
      assert.notEqual(again!.lease_owner, claimed!.lease_owner);
      assert.equal(await work.finishEventRecord(first, String(claimed!.lease_owner)), false, "the dead worker's lease no longer finishes it");
      assert.equal(await work.finishEventRecord(first, String(again!.lease_owner)), true);
      const [after] = await work.claimEvents("queue-other", 5);
      assert.equal(after!.id, second);

      // Failure accounting as before: a failed event waits two seconds and its attempts count; meanwhile the
      // organization's later events go on, and an event out of attempts is never handed out.
      const third = await emit("queue-lease", "third");
      assert.equal(await work.finishEventRecord(second, String(after!.lease_owner), new Error("boom")), true);
      const failed = await work.readEventRecord("queue-lease", second);
      assert.equal(failed!.status, "failed");
      assert.equal(failed!.error, "boom");
      const [onward] = await work.claimEvents("queue-other", 5);
      assert.equal(onward!.id, third, "a failed event waiting for its retry does not hold back the next one");
      await work.finishEventRecord(third, String(onward!.lease_owner));
      await sql("UPDATE work_events SET available_at=$1 WHERE id=$2", [new Date(Date.now() - 1000).toISOString(), second]);
      const [retry] = await work.claimEvents("queue-other", 5);
      assert.equal(retry!.id, second);
      assert.equal(retry!.attempts, 2);
      await work.finishEventRecord(second, String(retry!.lease_owner), new Error("boom again"));
      await sql("UPDATE work_events SET available_at=$1, attempts=5 WHERE id=$2", [new Date(Date.now() - 1000).toISOString(), second]);
      assert.deepEqual(await work.claimEvents("queue-other", 5), [], "an event that used its five attempts stays failed");
      await settle();
    });

    await t.test("a claim for some event types takes only those", async () => {
      await emit("queue-types", "a", "queue.other");
      const wanted = await emit("queue-types", "b", "queue.phone");
      assert.deepEqual(await work.claimEvents("queue-typed", 5, 5, []), []);
      assert.deepEqual(ids(await work.claimEvents("queue-typed", 5, 5, ["queue.phone", "queue.unused"])), [wanted]);
      assert.equal((await work.claimNextEvent("queue-typed", 5, ["queue.phone"])), null);
      await settle();
    });

    await t.test("with thousands of organizations the claim reads the queue index, not the events", async () => {
      // 3,000 organizations with three open events each, among 90,000 finished ones.
      await sql(`INSERT INTO work_events (id, organization_id, branch_id, type, idempotency_key, status, attempts, available_at, created_at, updated_at)
        SELECT 'queue_wide_' || n, 'queue-wide-' || lpad((n % 3000)::text, 5, '0'), 'default', 'queue.test', 'wide-' || n,
          CASE WHEN n <= 9000 THEN 'pending' ELSE 'completed' END, 0, '2026-01-01T00:00:00.000Z',
          to_char(timestamp '2026-02-01' + n * interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"'), '2026-01-01T00:00:00.000Z' FROM generate_series(1, 99000) n`);
      await sql("ANALYZE work_events");
      const statements = work.eventClaimStatements(5);
      const plan = async (text: string, values: unknown[]) => JSON.stringify((await sql(`EXPLAIN (FORMAT JSON) ${postgresBindings(text)}`, values)).rows);
      const scansEvents = /"Node Type":"Seq Scan"[^{}]*"Relation Name":"work_events"/;
      const now = new Date().toISOString();
      const turns = await plan(statements.turns(false), ["", 16]);
      assert.match(turns, /work_events_turn_idx/, turns);
      assert.doesNotMatch(turns, scansEvents, turns);
      const bounded = await plan(statements.turns(true), ["", "queue-wide-01000", "queue-wide-01000", 16]);
      assert.match(bounded, /work_events_turn_idx/, bounded);
      assert.doesNotMatch(bounded, scansEvents, bounded);
      const claim = await plan(statements.claim, ["owner", now, now, JSON.stringify(["queue-wide-00001", "queue-wide-00002"]), now, now, now, 2]);
      assert.match(claim, /work_events_turn_idx/, claim);
      assert.match(claim, /work_events_inflight_idx/, claim);
      assert.doesNotMatch(claim, scansEvents, claim);
      const open = await plan(statements.open, []);
      assert.doesNotMatch(open, scansEvents, open);

      // And it works: hands of eight go round the organizations, never the same one twice in a round.
      const seen = new Set<string>();
      for (let call = 0; call < 5; call++) {
        const hand = await work.claimEvents("queue-wide", 8);
        assert.equal(hand.length, 8);
        for (const event of hand) {
          assert.equal(seen.has(String(event.organization_id)), false, `${event.organization_id} got a second turn before the others had one`);
          seen.add(String(event.organization_id));
        }
      }
      await settle();
    });

    await t.test("the SMS claims wait on one organization's key, not on the whole store", async () => {
      const store = await import("../messaging/communications_storage.js");
      const delivery = async (orgId: string, to: string) => {
        const message = (await store.createMessageRecord({ organization_id: orgId, channel: "sms", sender: { address: "+12025550100" } })).message;
        return String((await store.createDeliveryRecord({ organization_id: orgId, message_id: message.id, channel: "sms", transport_mode: "live", provider: "test", recipient_address: to })).id);
      };
      const busy = gate(), done = gate();
      const writer = store.withCommunicationsTransaction(async () => { busy.open(); await done.opened; }, "sms-queue-a");
      await busy.opened;
      // Another organization's open transaction holds up none of the three claims.
      const first = await delivery("sms-queue-b", "+12025550101");
      const claimed = await within(store.claimNextSmsDelivery("sms-worker", 5), 5_000);
      assert.notEqual(claimed, "timed out", "the send claim does not wait for another organization's transaction");
      assert.equal((claimed as { id?: string } | null)?.id, first);
      assert.equal((claimed as { status?: string }).status, "submitting");
      await sql("UPDATE communication_deliveries SET lease_until=$1 WHERE id=$2", [new Date(Date.now() - 1000).toISOString(), first]);
      const recovered = await within(store.recoverExpiredSmsDeliveryLeases(), 5_000);
      assert.notEqual(recovered, "timed out", "lease recovery does not wait for another organization's transaction");
      assert.deepEqual((recovered as Array<{ id?: string }>).map((row) => row.id), [first]);
      assert.equal((await store.findDeliveryById(first))!.status, "submission_unknown");
      await sql("UPDATE communication_deliveries SET status='cancel_pending', provider_message_id='sms-queue-provider-1' WHERE id=$1", [first]);
      const cancelling = await within(store.claimNextSmsCancellation("sms-worker"), 5_000);
      assert.notEqual(cancelling, "timed out", "the cancellation claim does not wait for another organization's transaction");
      assert.equal((cancelling as { status?: string } | null)?.status, "cancelling");
      done.open(); await writer;

      // The delivery's own organization still excludes the claim, and concurrent workers share out the queue.
      const second = await delivery("sms-queue-b", "+12025550102"), third = await delivery("sms-queue-c", "+12025550103");
      const own = gate(), release = gate();
      const sameOrg = store.withCommunicationsTransaction(async () => { own.open(); await release.opened; }, "sms-queue-b");
      await own.opened;
      const waiting = store.claimNextSmsDelivery("sms-worker", 5);
      assert.equal(await within(waiting, 400), "timed out", "the claim waits for the delivery's own organization");
      release.open(); await sameOrg;
      assert.equal((await waiting)?.id, second);
      const rest = await Promise.all(Array.from({ length: 6 }, (_, index) => store.claimNextSmsDelivery(`sms-worker-${index}`, 5)));
      assert.deepEqual(rest.filter(Boolean).map((row) => row!.id), [third], "one worker gets the remaining delivery, the others nothing");
    });

    await t.test("the confirmation claim leases each group under its own organization's key", async () => {
      const appointments = await import("../appointments/storage.js");
      const now = new Date();
      const confirmation = (orgId: string, contact: string, eventId: string) => appointments.upsertConfirmationRow({ organization_id: orgId, branch_id: "default", project_id: "project_1", event_id: eventId,
        contact_email: `${contact}@example.test`, contact_phone: "", contact_id: contact, contact_name: contact, timezone: "UTC", local_day: now.toISOString().slice(0, 10),
        send_at: new Date(now.getTime() - 60_000).toISOString(), starts_at: new Date(now.getTime() + 86_400_000).toISOString(), channels: {}, config: {}, event: {} });
      await confirmation("confirm-queue-b", "alice", "event_1");
      await confirmation("confirm-queue-b", "alice", "event_2");
      const busy = gate(), done = gate();
      const writer = appointments.getAppointmentsDatabase().transaction(async () => { busy.open(); await done.opened; }, "confirm-queue-a");
      await busy.opened;
      const groups = await within(appointments.claimDueConfirmationGroups(now, 120, 5), 5_000);
      assert.notEqual(groups, "timed out", "the claim does not wait for another organization's transaction");
      assert.deepEqual((groups as unknown[][]).map((group) => group.length), [2], "the customer's two appointments are one group");
      done.open(); await writer;
      assert.deepEqual(await appointments.claimDueConfirmationGroups(now, 120, 5), [], "a leased group is not claimed again");

      await confirmation("confirm-queue-b", "bob", "event_3");
      const own = gate(), release = gate();
      const sameOrg = appointments.getAppointmentsDatabase().transaction(async () => { own.open(); await release.opened; }, "confirm-queue-b");
      await own.opened;
      const waiting = Promise.all(Array.from({ length: 6 }, () => appointments.claimDueConfirmationGroups(now, 120, 5)));
      assert.equal(await within(waiting, 400), "timed out", "the claim waits for the group's own organization");
      release.open(); await sameOrg;
      assert.equal((await waiting).flat().length, 1, "six ticks at once lease the group once");
    });

    await t.test("a drain works on several organizations at once and ends every event it claimed", async () => {
      process.env.WORK_EVENT_CONCURRENCY = "3";
      const engine = await import("../work/engine.js");
      assert.equal(engine.workEventConcurrency(), 3);
      const created: string[] = [];
      for (const orgId of ["queue-drain-a", "queue-drain-b", "queue-drain-c", "queue-drain-d"]) for (const key of ["one", "two"]) created.push(await emit(orgId, key));
      assert.equal(await engine.drainWorkEvents(), created.length);
      const rows = (await sql("SELECT status, attempts FROM work_events WHERE id = ANY($1)", [created])).rows;
      assert.equal(rows.length, created.length);
      for (const row of rows) {
        assert.notEqual(row.status, "processing", "no event is left claimed");
        assert.notEqual(row.status, "pending", "every event was processed");
        assert.equal(Number(row.attempts), 1);
      }
      delete process.env.WORK_EVENT_CONCURRENCY;
      assert.equal(engine.workEventConcurrency(), 1, "outside the platform worker a process drains one event at a time");
    });
  } finally {
    await closeSqlStores();
    await database.closePostgresPools();
  }
});
