# Development tools

The portal code icon is mounted only after the sandbox lookup and the authenticated
`GET /v1/signup-sandbox/development` eligibility check succeed. The browser library
lives at `public/libraries/development-tools`; the existing dev bar lazy-loads it
independently of whether the bottom test-run bar is dismissed. It is a single top-right anchored dropdown with button toggle, outside-click,
close-button and Escape dismissal. No generator is loaded by production boot.

`synthetic-data.ts` owns the category/company catalog, strict request schema,
authorization, durable organization lease, and orchestration. `roofing-company.ts` owns the connected development company fixtures. `fixtures.ts` holds
legacy fixtures used by the older sandbox sample button. The older module
is a re-export, not a second implementation.

Only the authenticated organization may be changed: it must be in the development
data environment, have sandbox metadata, and match a real sandbox instance record.
Company settings permission and each selected category's capability/permission
are checked before any writes. Requests require the normal platform CSRF token.
This private development operation is not published to document modules or agents.

All nine category toggles default on. Unselected categories are not synthesized.
Events can stand alone. Material lists and draft estimates attach only to the
known sample projects; if Projects is off and none exist, results explain how to
add them. Contacts are linked when generating new projects together. Channels
create fictional members; Communication adds retained inbound inbox examples and,
when Channels is selected, fictional channel replies. No transport is invoked.
Equipment creates registry data without hidden calendar events.

Stable organization-scoped identifiers and create-only checks preserve edits on
repeat runs. A ten-minute durable lease prevents concurrent web nodes from running
the same organization seed simultaneously. Category failures are reported
individually, and retry fills missing samples. This is additive seeding, not reset
or bulk replacement. Existing samples are not repopulated after user edits.

Roof measurements are typed project datasets published through the domain service.
Roofing templates reuse the organization price book and existing document material
recipes. Drafts remain unsigned: test the real customer acceptance path to publish
artifacts. Manual material samples coexist with these eventual document sets.

To add a category: declare its catalog entry, permission/capability preflight, and
bounded idempotent generator; add independent-selection and repeat-run coverage.
To add a company: add the allowed schema value and catalog entry, then select an
explicit company fixture implementation. Never accept arbitrary collection names,
source code, organization IDs, provider recipients or unbounded counts.

Tests: `tests/development-tools.test.ts` and `tests/signup-sandbox-samples.test.ts`.
Browser verification scripts and screenshots: `output/development-tools-20261005`.

Amount selects 1, 3, 5 or 10 fixture batches per click. The UI sends a UUID request_id;
request-scoped AsyncLocalStorage namespaces additive fixture IDs. Company users,
equipment and shared channels use stable organization IDs. A
retry keeps that UUID; a successful click clears it so the next click adds new data.
Templates remain shared. API amounts must be integers from 1 to 10; calls without
a request_id retain the original additive/idempotent fixture behavior.

## Roofing company balance

Each 1x batch adds 24 contacts and 16 residential roofing projects. Projects include
customer identity, addresses, scope notes, estimated values, measurements and real
work plans on the organization's sales pipeline, spread across its configured
stages. Manual fixture nodes contain no automation bindings; generating data does
not sign an estimate, order materials or send a message externally.

People (the `users` category, `roofing-people.ts`) builds a 40-person residential
and commercial roofing contractor from the platform's own concepts: custom access
roles beside the seeded ones (a user's types are their roles) with role-shaped
permissions and app defaults, six departments with icons and colours plus
department-scoped Department Manager grants, and three group types that are kinds
of group, each giving a role on joining: Crew, Sales team and Canvassing team.
Every install crew is a Crew; what it does is its capabilities, the scopes it is
marked as doing (`capability_scope_ids`) and its declared kinds of work
(`labor/capabilities.ts`): two shingle crews and a low-slope crew do roofing,
replacement and repairs, the gutter crew does gutters. Each crew requires a crew
foreman and a CDL driver. Repair technicians hold the seeded Repairman role in
Service & Repair and are in no group. Five company types and six outside companies
carry their own capabilities. Assignment tags, people fields on roles, the Crew type
and company types with sample values, worker classification, three sample pay
schedules and pay defaults from `payroll/sample-pay-rules.ts` (hourly for
installers and hourly staff, salary for the office, commission plans for sales, a
split by hours on the Crew type, committed labor for install subcontractors) and
own pay for leads and the general manager complete it. The sample pay sheets'
Crew A, B and C and two subcontractors are found by name and filled in rather than
doubled. Every Instant Full Org created in the development data environment gets
it at creation; the toggle refreshes it.

An organization with the earlier version's structure converges: its crews move to
Crew, and the generated Shingle, Low-slope, Gutter and Repair & service types and
the generated repair group are archived once nothing else uses them, with the
generator's pay default and field definitions on them cleared first.

Running it again changes only what it made: its roles, people, groups and
companies (`metadata.source = development_roofing_company`) and pay entries
carrying its note. Lists of roles, members, tags, types and department members
only grow; a role, type, department or pay default someone else made keeps its own
settings, and a typed field value wins over the sample. A suspended sample person
stays suspended and is an inactive member of their group. People have no login
identity, no notification roles, `@example.test` addresses and 555-01xx numbers;
companies are unlinked. Nothing is invited or messaged. Only development sandbox
organizations are accepted. Test: `tests/roofing-people.test.ts`.

Equipment creates four tracked units with reusable types and one yard;
only units count in the result. Both are organization-scoped and remain bounded
across batches and repeated clicks. Channels reuses two shared team spaces;
Communication fills those with threaded conversations and adds discussions to
only two project channels per project batch. Authors are the existing sample
team, or the requesting user when Users is off. Disabling Channels prevents new
channels while allowing Communication to populate existing ones.

New company scenarios are isolated in this library. The old sandbox fixtures are
preserved for that older API. Prior generated projects are not deleted or reset;
the project viewer's No board group exposes records with no workflow, and No stage
exposes cards missing a stage. Additional sample batches preserve user edits.

## Demo history (`demo-history/`)

A `profile` in the synthetic-data request (the Signup Suite's "Fully set up" launch) builds a demo
company instead of the fixtures: `demo-company/` makes the people, board and settings, and
`demo-history/` writes about eighteen months of a roofing company's jobs into it.

- `plan.ts` is the history as data, pure and deterministic: ~300 projects placed relative to the
  launch time (new leads, upcoming appointments, proposals out, signed, in production, ~135
  completed, ~240 lost with reasons, for a close rate of ~48% of inspected leads), lead sources, trade mix, seasonality, ticket sizes, a
  crew calendar with no double-booking, the 40 / 30 / 30 invoices and when each was paid. Prices
  come from each address's measured roof and are scaled so the trailing twelve months invoice
  about $1.6M. A trade turned off drops its jobs. `summarizePlan` reports the numbers.
- `run.ts` writes each project through the domain writers, stopping at its stage: `receiveLead`
  with its source, the first call, the appointment, the measurement report (`demo-reports/`),
  a proposal from the company's template sent with no portal link and signed through the real
  acceptance path (in person when presented on the spot), receivables, material list, checklist,
  crew or subcontractor on the schedule, customer portal, invoices and payments, completion with
  photos, lost outcomes with reasons, notes, calls and to-dos by the company's people, and the
  shared channels. A signed sale finishes on Sales and starts its trades' production boards as the
  Signed stage's bindings say (same plan keys as the engine); a finished job closes out its production
  boards once paid in full, which is the completion date stats reads.
- `clock.ts` gives every write its time. No writer takes a caller time, so `atTime(when, run)`
  shifts `Date.now()` / `new Date()` for that work only (AsyncLocalStorage). It installs only in
  the history's own worker process (`worker.ts`) or a test, never in a web or platform worker. Database
  `now()` columns (sync watermarks) stay real, so incremental syncs still see the records.
- Nothing is sent: no portal link or PDF email, executed copies are not mailed, appointment
  confirmations are off, payments are recorded check/cash (or the payments simulator when it
  exists), never a processor charge.
- `index.ts` (`startDemoHistory`) forks `worker.ts` and returns: the worker is a cluster member
  with its own role, so it serves nothing, drains no shared queue (work events are recorded and
  left for the platform worker; signing events are delivered for this organization only with
  `drainSigningOutboxFor`). Progress and per-project phase checkpoints are
  `onboarding_events/development_demo_history` (`status.ts`, `demoHistoryStatus`); a worker that
  died is marked failed, and starting again resumes at the same launch time, each project at its
  next unfinished phase. Read it at `GET /v1/signup-sandbox/development/demo-history` (the dev
  console's Synthetic data section) and `GET /v1/signup-suite/instances/:id/demo-history` (the
  Suite's instance view); both poll, no streams.
- `features.ts` turns on the apps it writes into and starts pending app offers as the owner.

Tests: `tests/demo-history.test.ts` (plan, clock, a small generation); the whole history on PostgreSQL, timed, with
the stats the assistant reads: `DEMO_FULL=1 node tests/run-embedded-postgres.mjs tests/demo-history-postgres.test.ts`
(about 15 minutes at 6 projects at a time).
||||||| cf2f05e7e

## Demo company (`demo-company/`)

`demoCompany(ctx, { profile, trades })` sets up the company a Signup Suite "Fully
set up" launch runs on, before any project exists, and returns the ids the
project history builds on (roster, board stages, templates, price book items).
Default profile `roofing_with_subs`: Sales and Production only (others archived),
three in-house roofing groups of the Crew type (foreman and two installers), a
service technician, two gutter and two siding subcontractors, equipment and a
yard, and its boards: Sales (`generic_roofing`, rewritten with First call →
Signed and a Lost column, intake routed to it) and a production board per trade
(`demo_roofing`, `demo_gutters`, `demo_siding`: Materials → Closed out), every
other board off. Sales' Signed stage starts each trade's board the job has
(`scopes.activateTemplate.v1` bindings with a condition on the project's tags),
so a roof-and-gutters job is on both. Trades
(`roofing`, `gutters`, `siding`, all on unless `false`) drop their
subcontractors and price book items when off.

Settings are what finishing each setup writes, through its own writer: the
price book setup (GAF and Owens Corning, Northeast) plus the company's prices and
gutter and siding items, pay sheets per group and subcontractor, the document
setup for proposal (Good / Better / Best, `thm_margin`, named "Proposal"), invoice,
change order and completion certificate, a 40 / 30 / 30 schedule as the proposal
delivery default and the proposal's default. There is one proposal for every
trade: a job's proposal covers its trades through `scope_pieces`, never another
template (an earlier build's gutter and siding proposals are archived and unpinned),
invoice and tax settings, the checklists setup's roofing
picks and three stats views (Sales, Production, Money). The people come from
`roofing-people.ts` with a smaller company definition (`seedPeopleCompany`).

Sales people hold the `sales_appointments` role so sales appointments can be
booked to them. The organization's time zone is the profile's (`America/New_York`,
or `time_zone` at launch). It never turns on an app, capability or offer: the
launch's configuration decides what the organization has (the test checks it), so
it sets up no texts or calls in a configuration without them. Not here: the merchant account and payments readiness
(`demoPayments.ensureReady()`), app flags and offers (the Suite starts offered
apps and turns on Stats), guided experiences, projects and their history.
Test: `tests/demo-company.test.ts`.
