# Work event queue: fair, and drained by several workers

Status: code ready on `claude/phase3-fair-queue` (2026-12-04, scaling phase 3). Development only until released.
Source: `public/v1/work/storage.ts` (`claimEvents`), `public/v1/work/engine.ts` (`drainWorkEvents`,
`startWorkEventWorker`), `public/v1/src/platform_worker.ts`. Tests: `public/v1/tests/work-event-queue-postgres.test.ts`.

Why: the automation queue was one line for the whole platform (`output/scaling-audit-20261204/00-summary.md`,
item 6). One event was claimed at a time, oldest first across every organization, under one claim lock, by the one
worker process that held the `work-scheduler` task. A busy organization delayed every other one, and a second
worker could not help.

## What the engine is promised

The events of **one organization** are handed out **one at a time, oldest first** (`created_at`, then insertion
order). A second event of an organization is never handed out while one of its events is being processed. A plan
and a node belong to one organization, so their order follows from this.

This is what one worker gave before, kept per organization. Unchanged from before:

- A failed event waits two seconds for its retry, counts its attempts, and stays `failed` after five. While it
  waits, the organization's later events go on.
- An event whose `available_at` is in the future does not hold back later events.
- A claim lasts 90 seconds and the worker renews it every 15. A worker that dies leaves its event `processing`;
  when the lease lapses the event is the organization's oldest claimable one and is handed out again, counting
  another attempt. **Until then that organization's queue waits** (before, the rest of its events went on past
  the dead one; that is the one thing order per organization costs). Other organizations are not affected.
- An organization without `platform.expanded_access` has its events recorded in the feed and completed without
  running automations.

Order **between** organizations is not promised and is no longer arrival order: organizations take turns.

## How a claim works (PostgreSQL)

`claimEvents(workerId, limit)` runs one short transaction:

1. **Whose turn.** Starting after the organization this process served last, walk the organizations that have
   open events, each one index probe further (a loose index scan over `work_events_turn_idx`), and take
   `pg_try_advisory_xact_lock` on each one's turn. A lock another worker holds is skipped, not waited for.
2. **Their next events.** For the organizations locked, one statement marks each one's oldest claimable event
   `processing`, unless the organization has an event in flight (`work_events_inflight_idx`). It is a separate
   statement so that it sees what the previous holder of each lock committed.

The lock is on the organization and not on the row (`FOR UPDATE SKIP LOCKED`) because skipping a locked row would
hand out the event behind it, out of order. It is held for the claim only, never while an event runs; "an event is
in flight" is the row's own `processing` status and lease. Nothing else is shared between workers. The locks are
transaction-level, so the claim works behind a transaction-mode pooler (`connection-pooler.md`).

**Fairness.** A hand gives each organization at most one event, and the next hand continues where the last
stopped, going round. An organization with a hundred thousand events waiting gets one turn per round like any
other; its own events run at the speed one worker gave before.

**Cost.** `work_events_turn_idx` is `(organization_id, created_at, event_sequence)` over open events only
(`pending`, `failed`, `processing`, attempts under 5). Finding the next organization and its next event are index
probes, whatever any organization's backlog or the table's history. An empty queue is one probe and no
transaction. Events out of attempts are not in the index.

SQLite (one process) keeps the previous claim: the next event in arrival order, one per call.

## Workers

`drainWorkEvents` claims only as many events as it can start at once and claims again as each one finishes.

Every platform worker process now drains the queue itself (`startWorkEventWorker`), beside the `work-scheduler`
task, which one worker runs at a time and which emits what is due. Before, draining was the last step of that task:
a second worker host did nothing for the queue, and a tick that failed before its last step drained nothing.

| Variable | Default | Meaning |
| --- | --- | --- |
| `WORK_EVENT_CONCURRENCY` | On the platform worker 4, or half its `POSTGRES_POOL_MAX` when that is less (2 with a pool of 4); 1 elsewhere | Events one process works on at once, each a different organization's. Each uses database connections while it runs, and the worker's other lanes share the pool: keep it under `POSTGRES_POOL_MAX`. |
| `WORK_EVENT_POLL_MS` | 2000 | How often a worker process looks at the queue (events emitted in the worker itself start a drain at once). Minimum 250. |
| `WORK_EVENT_WORKER_DISABLED` | unset | `1` keeps a worker process out of the queue. |

To add capacity, start another platform worker process or host with the same settings. Nothing else changes: the
single-owner tasks stay with whichever worker holds their lease.

## Releasing

- Stop every platform worker on the previous release before starting one on this release. The previous claim
  takes the oldest event without looking at the organization's turn, so an old and a new worker together could run
  two events of one organization at once, or the same event twice. (HTTP processes in a cluster never claim.)
- The work store goes to schema 7 and builds two indexes at first open (seconds on 245k rows; writes to
  `work_events` wait meanwhile).
- With several organizations now processed at once, a large backlog drains faster. Automations run for whatever is
  waiting: check what is pending first.

## The SMS and appointment confirmation claims

`claimNextSmsDelivery`, `claimNextSmsCancellation`, `recoverExpiredSmsDeliveryLeases`
(`messaging/communications_storage.ts`) and `claimDueConfirmationGroups` (`appointments/storage.ts`) held their
whole store while they chose among every organization's rows, so each worker poll stopped every organization's
writes to that store. They now read the candidates with no lock, then take **the candidate's own organization's
key** and claim it only if it still qualifies, read again under the key. Per-organization writers of the same rows
hold that key, so they and the claim still exclude each other. The rows claimed, and their order, are as before.

## Not built

- A claim for some event types only (`drainPhoneEvents`) reads an organization's open events in order until one
  of those types. See `docs/optimization-backlog.md`, "A typed event claim reads past other types".
- The SMS claims' candidate queries have no index of their own. See `docs/optimization-backlog.md`, "The SMS queue
  claims scan deliveries".
