# Optimization backlog

The one place that lists work deferred on purpose to a later optimization pass. Each entry says what is slow or
wasteful today, where the change goes, and why it can wait. None of these changes what any feature computes: an
optimization here must return exactly the same results.

Add an entry when you knowingly ship something that reads more than it needs, repeats work, or will not scale, and
link the entry from the architecture doc's "Not built" section. Remove an entry when it is done.

## The project value scans proposals and payment obligations

**Today.** `project-summary.value` (`projectState` in `priority_fields/publication.ts`), which the project window's
Value pill reads once per opened project (GP-518), lists the organization's whole `proposals` collection and its
whole payment obligations collection and keeps the rows of one project.

**Where the change goes.** Read obligations with `listProjectDocuments`, which the money of one project already uses
(`financials/facts.ts`), and add `proposals` to the collections it indexes by project.

**Why it can wait.** It runs once per project opened, not on a timer, and an organization's obligations and legacy
proposals are a few hundred rows.

## A company's Financials checks every money document for changes on each read

**Today.** `companyMoney` (`financials/facts.ts`) keeps a company's money in the process and, before every company
read, asks PostgreSQL for the id and time of change of every project and money document, then reads only the changed
ones. The figures are always current, and the check grows with the number of documents. On top of it, each list, count
and total is worked out over every record in the process (`financials/records.ts`), not by a query.

**Where the change goes.** One change counter per organization raised by a trigger on `platform_documents` for the
money collections, as `company-cache.md` does for company data, so an unchanged company needs one row.

**Why it can wait.** With 400 projects and 8,200 documents the check takes tens of milliseconds, and one project's money
never uses it.

## QuickBooks sync reads every invoice and payment on each pass

**Today.** Each pass of an organization's QuickBooks sync (`loadPass` in `integrations/quickbooks/sync.ts`) lists the
whole `payment_invoices`, `payment_allocations`, `payment_transactions` and `payment_payouts` collections. It maps
every record dated on or after the start date to its QuickBooks payload and compares hashes with its link, read one by
one. The cost side does the same with `documents`, `material_orders`, `materials_calculus_ledgers`,
`payment_payables`, `payment_receipts` and `payment_expense_items`. It runs every five minutes per connected company.
Nothing is written for unchanged records, but they are all read.

**Where the change goes.** Use `payment_events` (or an `updated_at` index on these collections) as a change feed with
a stored watermark, and read links in one query per pass.

**Why it can wait.** An organization's invoices and payments since connecting are hundreds of rows, and one pass reads
them in well under a second.

## The QuickBooks lists read everything for each page

**Today.** `quickbooksRecords` (`integrations/quickbooks/records.ts`) lists every invoice, payment, cost and link of the
organization to answer one page, because a record's state is worked out, not stored. `customerRows`
(`integrations/quickbooks/matching.ts`) lists every contact and, once a minute per company, every QuickBooks customer.

**Where the change goes.** Reuse the built rows while the organization's version is unchanged (company cache), or write
the state with the link on each pass and page it with `queryDocuments`.

**Why it can wait.** Only people with company settings open these lists, and organizations hold hundreds of records.
Linked from docs/architecture/quickbooks.md.

## Social media links stream through Node

**Today.** Meta's servers fetch a post's photo or video from a signed one-hour link
(`GET /v1/integrations/social-media/:orgId/:mediaId`, `integrations/meta/media-links.ts`). The route checks the link
and the upload, then reads the bytes from storage and sends them through the Node process, so a 100 MB reel occupies a
web worker while Meta downloads it.

**Where the change goes.** Answer with a redirect to a short-lived signed bucket URL (`platform/media_direct.ts`)
once it covers video, keeping the same checks before the redirect.

**Why it can wait.** Posts are a few per organization per week, and Meta fetches each file once.

## Google Calendar sync reconciles a year of schedule on every pass

**Today.** Each sync of one person's Google Calendar (`syncAccount` in `integrations/google-calendar.ts`) reads the
schedule range from a week back to a year ahead (`readScheduleRange`), maps every event to its Google payload and
compares hashes with the stored links, which it lists from the organization's `google-calendar-link` objects. It runs
every two minutes per connected person. Our own changes reach Google only on that pass, so they take up to two
minutes. Google's changes are read with a sync token (only what changed), but also on that timer, not pushed.

**Where the change goes.** Mark an account dirty from the event writers (or the schedule index's write) for the people
on the changed event and push only those events; keep links in a table indexed by account; subscribe to Google push
notifications (`events.watch`) so Google's edits arrive at once and the timer becomes a fallback.

**Why it can wait.** The range read uses the schedule event index, a person is on a few hundred events a year, and
writes to Google happen only for events whose payload changed. Organizations syncing every event for many people
would be the first to need it.

## A lowered owner lists their organization's users on each request

**Today.** `restoreOwnerWithoutSuperAdmin` in `platform/auth.ts` (FM-353) lists the organization's users on every
request by a person whose identity membership says `owner` but whose record is no longer a super admin, to see whether
anyone active still is. Usually that is an owner another super admin lowered (1M8-251), in an account that has one.

**Where the change goes.** Mark the membership when another super admin lowers the owner, or cache the organization's
"has an active super admin" answer briefly.

**Why it can wait.** Few people are in that state, and the list is one query of a small organization's users.

## Feature flag counts scan every organization

**Today.** The feature flag console's counts (`scanOrganizations` in `platform/flag-console.ts`) read every
organization's `app_flags` in pages of 2000, keep one byte per flag per organization, and work out each flag's count in
Node, cached for a minute. At 50,000 organizations that is about 10 MB and a few seconds on the compatibility host,
yielding between batches. It runs only when an administrator opens the console or recounts.

**Where the change goes.** Counters kept current by the flag writers, or a summary table refreshed by the worker.

**Why it can wait.** A handful of people use it, it never runs on a customer's request, and a percentage is evaluated
per organization at read time without any of this.

## Dispute filing queue scans organizations

**Today.** FirstMate staff's dispute filing list (`listDisputeFilingQueue` in `payments/disputes.ts`, GP-76) lists every
organization and reads each one's `payment_disputes` to find responses waiting to be filed in Forward. It runs only
when a platform administrator opens **FirstMate filing** in the Disputes widget.

**Where the change goes.** Index the response status in the dispute's metadata (already written as
`response_status`) and query it across organizations, or keep a small cross-organization queue record per submission.

**Why it can wait.** Few organizations take card payments yet, disputes are rare, and only staff open it.

## Customer summaries load every order's manifest

**Today.** Each internal Customers row (`buildOrganizationSummaryRow` in `internal/api.ts`) is built from the
organization's full user and project documents and every indexed order's list manifest, then compacted to about
6 KB (`compactOrganizationSummary`). On dev the 200 full rows of one page serialize to about 260 MB. The reads are
batched (1M8-225, two queries per 250 organizations) and full summaries are compacted per batch, so the pool and the
heap are no longer the limit, but a page still spends about 3 s on dev (5,700 organizations) moving and parsing that
data, and sorting or filtering by a summary column still builds every organization's row.

**Where the change goes.** A summary query that returns only what the compact row uses: per-order timestamps, owner
and issuer emails, status, property country and currency, plus the user fields `organizationUserView` reads. Or a
per-organization summary table kept current by order and user writes, which would also make column sorts a query.

**Why it can wait.** The October 22 hotfix had to keep every row identical and ship the same day.

## Full-house filter in the drafting queue reads the manifest

**Today.** A drafter without the full-house qualification claims from the queue with an extra condition on
`manifest_json->>'measurement_scope'` (`candidateSql` in `firstmeasure/queue_postgres.ts`). The claim indexes narrow
the rows first (queued, unassigned, unreserved or reserved to the drafter), so the JSON is read only for those
candidates, not the whole table. The "PostgreSQL hot queue paths do not search JSON documents" check in
`tests/firstmeasure-postgres-indexed-queue.test.ts` fails because of it.

**Where the change goes.** A derived `measurement_scope` column on `projects`, filled by `migrateDerivedQueueColumns`
like the other queue columns (schema version bump), and the condition on that column instead of the JSON.

**Why it can wait.** The candidate set is small (the queued backlog), and adding a column to the core order queue
was not done on the October 20 production release day.

## Queue Monitor counts by report type scan the projects table

**Today.** With a report type chosen in the Queue Monitor (FM-335), `queue/counts` cannot use
`project_queue_counters`, which do not split by report type, so `getPostgresQueueCounts` groups every project in the
table by queue group, testing the id (`appendReportType` in `firstmeasure/project_index_postgres.ts`). It reads no
manifest: about 90 ms on production (120,000 projects), every 5 s while a filtered Queue Monitor is open. Unfiltered,
the queue still reads the counters.

**Where the change goes.** A report type dimension on `project_queue_counters`, kept by its trigger like `team_id`.

**Why it can wait.** A few queue admins use the filter, and only while a report type is chosen.

## The price book setup sends its options once per step

**Today.** The roofing price book setup's steps share one guided source (`pricebook.roofing_setup`,
`public/v1/guided-experiences/definitions/materials.ts`), and `resolve` in `guided-experiences/service.ts` fills each
step's `options` with its own copy: about 58 KB (every manufacturer's products, the generic items, the kinds of roof and
the suppliers) five times in the experiences list, about 290 KB, each time the list is fetched while the setup is
unfinished.

**Where the change goes.** Resolve each source once per response and let steps name it (`options_ref`), or send the
source once beside the steps; the widgets read the same data.

**Why it can wait.** The list is fetched only while the setup is unfinished for someone who may run it, which is once
or twice per organization, and the payload compresses well.

## The Labor column reads every material list when nobody does labor

**Today.** For an organization whose Labor column waits for someone to do labor (`shown: when_configured` in Operations setup, or legacy `shown: with_assignees`, saved when the
price book setup's labor step is skipped) and that has no group, outside company or pay sheet yet,
`laborColumnShown` (`public/v1/materials/resource-types.ts`) reads every material list to see whether a labor list
exists, each time the resource types are listed (opening the Materials tab, generating).

**Where the change goes.** Keep a count of non-archived labor lists per organization, updated by the material list
writer, or answer it from an indexed query on `resource_type`; the answer stays the same.

**Why it can wait.** Only organizations that skipped the step and still have nobody to do labor reach the read, and
those are new organizations with few lists. Every other case answers before it.

## Projects map loads every project

**Today.** My Projects > Map (`public/libraries/apps/projects/map-view.js`) asks `list_projects` for every project
(`limit: 0`, as Stages and the board list already do) and places each one from its stored pins or lat/lng. Since
2026-12-04 the server looks up a project's address once when it is saved and stores the point on the project
(`public/v1/projects/location.ts`); the browser geocoder (8 at a time, cached in localStorage) only covers projects the
server has not placed yet.

**Where the change goes.** For very large organizations, a bounds-limited projects query (only what is in view,
clustered on the server) replaces loading every project. The pins shown stay the same. Once every project carries its
point, the browser geocoder and its cache can go.

**Why it can wait.** Organizations have hundreds of projects, and with points stored the map draws them all at once.

## Visit timers re-read the person's fixes on every pass

**Today.** After a phone batch is stored, `runVisitTimers` (`public/v1/assignee-tracking/visit-timers.ts`; at most once a
minute per person) reads the person's visits from the schedule index and, when one of them is timed by location, every
fix since two hours before the earliest one (up to 20 hours) to rebuild its geofence stays. Where the schedule index is
not ready (SQLite, or before its backfill), `scheduleSources` reads every project instead.

**Where the change goes.** Keep each open stay per person and project (inside since, last fix inside) and update it from
the new batch only.

**Why it can wait.** It runs only for people with a location-timed visit that day, and a day is a few hundred fixes.

## The tracking day reads every project and receipt

**Today.** `GET /v1/payroll/organizations/:orgId/tracking/day` (`public/v1/assignee-tracking/service.ts`) lists every
project of the organization to find each person's assignments and nearby geofences, and every receipt to find the ones
captured that day; geofences are checked against every fifth kept fix. Action points come from `work_events` by actor
and time, which has no index on (organization, actor, created_at).

**Where the change goes.** Ask the schedule for the day's assigned work (it has a date index), keep a spatial index of
project points (a geohash column) to find fences near a track, read receipts by uploader and date, and add a
`work_events (organization_id, actor_user_id, created_at)` index. The day stays the same.

**Why it can wait.** It runs only when someone opens the map, organizations have hundreds of projects, and a day has a
few thousand fixes per person.

## Project locations sweep reads every project

**Today.** The platform worker's `project-locations` task (`sweepProjectLocations` in `public/v1/projects/location.ts`)
runs hourly and lists every project of every organization to find the few with an address and no point (projects saved
before lookups were stored, and lookups that failed for a passing reason).

**Where the change goes.** Keep the ids of projects that still need a lookup in a small queue written by the save hook
(`noteProjectSaved`) and by a failed lookup, and have the sweep read only those; the points stored stay the same.

**Why it can wait.** Saves already look up their own address, so the sweep finds almost nothing, and listing projects
hourly is cheap at today's organization counts.

## Document style pin sweep reads every document

**Today.** The platform worker's `document-style-pins` task (`sweepUnpinnedDocuments` in
`public/v1/documents/style-pins.ts`) runs daily and lists every document of every organization to find the ones made
before documents pinned their theme and branding versions
([document themes](architecture/document-themes.md#a-document-pins-its-style)).

**Where the change goes.** Once a run on production pins nothing, delete the task: every document made since is pinned
when it is made.

**Why it can wait.** It runs once a day and writes nothing after its first run.

## Website forum search reads every thread file

**Today.** Forum search (`website-next/forum/index.php`, `?q=`) opens every thread's JSON file and scans each post body
for the query, newest first, stopping at 50 matches.

**Where the change goes.** Keep a small lowercase word index (word to thread ids) in the forum data directory, updated
by the same locked writers, and open only the candidate threads; the matches and their order stay the same.

**Why it can wait.** The forum is new and holds a handful of threads; a full scan of a few hundred small files takes
milliseconds.

## Session replay search for people and organizations scans their tables

**Today.** "Who is recorded" finds people and organizations with `ILIKE '%text%'` over `platform_identities` and
`platform_organizations` (`searchIdentities`, `searchOrganizations` in `platform/storage_postgres.ts`), which reads
every row and returns the first page.

**Where the change goes.** A `pg_trgm` GIN index on the email, name and id expressions makes the same query use the
index; the results stay the same.

**Why it can wait.** Only platform administrators search, a few times a session, and tens of thousands of rows scan in
milliseconds. (docs/architecture/session-replay.md, "Who is recorded")

## Session replay chunk bodies live in the database

**Today.** Every replay chunk body (gzip JSON, a few KB each, one every 20 seconds per active person) is a `BYTEA` row
in `session_replay_chunks` (`session-replay/storage.ts`), and the viewer reads them back through the platform API as
base64.

**Where the change goes.** Write chunk bodies and blobs to object storage (Spaces) under
`<org>/<session>/<page>/<seq>.json.gz`, keep only the metadata rows, and let the viewer fetch signed URLs. The bytes
stored and replayed stay the same.

**Why it can wait.** It only records organizations a platform administrator switched on, and dev volumes are small.
Database storage costs about five times object storage, so it matters before replay is on for many organizations.
(docs/architecture/session-replay.md, "Not built")

## Session replay seeks back by rebuilding the page

**Today.** Seeking backwards in the viewer rebuilds the page from its snapshot and re-applies every event up to the
new time (`applyTo` in `public/libraries/session-replay/session-replay-player.js`).

**Where the change goes.** Keep a cloned keyframe of the mirror (DOM plus id map) every minute of a page and start a
backwards seek from the nearest one. The replayed DOM stays the same.

**Why it can wait.** Rebuilding takes tens of milliseconds for the pages recorded so far; it matters for hour-long
single-page sessions. (docs/architecture/session-replay.md, "Replay and the viewer")

## Session replay asks for its configuration on every page load

**Today.** Every signed-in page load sends one `GET /v1/platform/session-replay/config`
(`session-replay-loader.js`), which resolves the organization's capabilities, even when replay is off.

**Where the change goes.** Put the flag in the page bootstrap (`window.__APP` in `portal/index.php` and the other
shells) and only fall back to the request where the bootstrap does not carry it. The decision stays the same.

**Why it can wait.** One small authenticated request per page load next to the dozens a page already makes.
(docs/architecture/session-replay.md, "How a page is recorded")

## Session replay flows scan steps

**Today.** `replay_flows` reads a screen's click steps (up to 200,000, ordered by session) and counts paths in memory
(`flows` in `public/v1/session-replay/insights/query.ts`). At 5,000 sessions that is 250 ms.

**Where the change goes.** Count paths of length 2 to 4 per screen and day at index time, next to the transitions,
and read longer paths from a random sample of sessions. The paths and counts reported stay the same for the lengths
kept.

**Why it can wait.** It answers in a quarter of a second at today's volumes and is not on any page.
(docs/architecture/session-replay-search.md, "Not built")

## Session replay friction groups error messages per call

**Today.** `replay_friction` reads up to 20,000 error steps of the period and groups messages in memory.

**Where the change goes.** A per-day aggregate of error messages (normalised key, screen, count, sessions) kept with
the other aggregates in `insights/store.ts`. The lists returned stay the same.

**Why it can wait.** About 100 ms at 5,000 sessions. (docs/architecture/session-replay-search.md, "Not built")

## Session replay indexing lists sessions newest first

**Today.** Each minute the index job pages through recordings newest first, up to 2,000, to find sessions that are
new or changed since they were indexed (`indexPendingReplaySessions` in `insights/jobs.ts`).

**Where the change goes.** Keep a watermark of the newest fully indexed `last_at` and read only past it, plus a queue
for re-indexing after an `INDEX_VERSION` change. The sessions indexed stay the same.

**Why it can wait.** Two small queries a minute at today's volumes.

## Contact date rules read every contact

**Today.** A rule on a date on each contact (`schedule.contact_date`) reads every contact of the organization when its
time of day comes (`emitContactDateEvents` in `work/scheduler.ts`), once per rule per day, and compares the date in
code.

**Where the change goes.** An index on the contact date (the birthday in `extra_json`, or a date custom field) as
month-day and full date in the contacts store, and a query for the target day in `emitContactDateEvents`. The events
it emits stay the same.

**Why it can wait.** One read per rule per day; it matters only for organizations with very many contacts and several
date rules. (docs/architecture/automation-authoring.md, "Rules that start from a contact")

## Indexed selections and change feeds for pay refresh

**Today.** A pay rule declares its inputs as selections (`platform/publication/select.ts`). Every selection is
answered by reading the whole published collection and filtering it, up to 50,000 rows, so pricing one person's June
hours reads every shift. Every refresh selects all inputs again; unchanged results are skipped by digest, but the
reads still happen.

**Where the change goes.** Both halves are centralized and are drop-in:

- *Indexes:* a provider adds the optional `select` hook already declared in `platform/publication/providers.ts`.
  `selectPublishedData` uses it when present and falls back to the scan otherwise (`selectionSupport` reports which).
  The hook must return exactly the rows the scan would, so no rule, plan or setup changes. Add a test per provider
  that runs the same selections both ways and compares.
- *Change feeds:* a source publishes "rows changed since revision N". A refresh then starts from those rows and uses
  `pay_rule_evidence` (already stored, keyed by source row) to find the earnings they affect, instead of selecting
  everything. This lives in `payroll/pay-refresh.ts` only.

**Why it can wait.** Results are identical either way; only cost changes. Worth doing when a real organization's time
clock, projects or commitments make a refresh noticeably slow, starting with the time clock.
(docs/architecture/pay-rules.md, data-publication.md "Declared selections")

## Pay previews and projections run every payee's rules

**Today.** Previewing a rule, plan or default change, and the managers' projected earnings totals, evaluate every
affected payee's rules on demand, capped at 200 payees (results say `truncated` beyond that). The projected totals
only run when someone presses the button for that reason.

**Where the change goes.** `payroll/pay-rules.ts` previews and `projectPayeeEarnings` in `payroll/pay-refresh.ts`:
reuse stored unit digests, and run payees in batches in the background with progress instead of one request.

**Why it can wait.** Organizations on the platform are far below 200 payees.

## Payroll bills and payment routes read whole collections

**Today.** Payees paid through payables (`payroll/payables.ts`): working out how each payee is paid reads every user
document and every outside company once per pay run draft, reopen and upcoming preview; the bills list
(`payroll.bills`), the reconcile action and every pay run action's bill sync read every payable and keep the payroll
bills, then read each bill's pay run. Export templates that show branches or departments resolve the whole
organization structure, and approved hours read the pay period's shifts (up to 1,000).

**Where the change goes.** Payables stored with an index by kind and by `source.batch_id` in `payments/storage.ts`
(a Money change), and a payee lookup by id in place of the user list in `paymentRoutes`. Results do not change.

**Why it can wait.** Pay runs hold tens of payees and an organization has hundreds of payables, not thousands.
(docs/architecture/pay-rules.md "Paid with payroll or through payables")

## Labor commitments are listed by reading the whole collection

**Today.** Commitments for a project or an assignee are found by reading every commitment and filtering
(`labor/commitments.ts`; the published `labor_commitments` source does the same).

**Where the change goes.** An index by project and by assignee in the labor store, and the `select` hook on the
published source (see the first entry).

**Why it can wait.** Fine until an organization has many thousands of commitments. (docs/architecture/assignees.md)

## Assignee directory and roster read everything on every request

**Today.** The assignee directory reads every assignee, and each user's custom fields one at a time, on every read.
(The roster's other work now comes from the schedule event index: `scheduledWork` reads only the events in its window.)

**Where the change goes.** `public/v1/assignees/directory.ts` (batch the field reads; cache per request).

**Why it can wait.** Small organizations; the cost grows with users times fields.
(docs/architecture/assignee-base.md)

## Schedule roster loads the assignee directory once per event

**Today.** `schedule-roster.events` (`public/v1/scheduling/roster.ts`) answers up to 200 events per read. The other
work in the window, and the overlap check's events, come from the schedule event index in one bounded query each
(docs/architecture/schedule-events.md, "The event index"); time off and the scheduling settings' days off are read
once per read. Each event still runs `checkAssignment`, which loads the assignee directory (with the fields of only
the people involved) and the base records, so a read of a busy week does that once per event. On local file storage,
and on PostgreSQL until the index backfill is recorded, the events are still read from every project.

**Where the change goes.** `checkAssignment` / `loadRoster` would take an already loaded directory as one more
`sources` entry (an assignee-base change: the contract itself is unchanged).

**Why it can wait.** The views ask only for the events on screen, in one read per render, and cache the answer for a
minute. Cost grows with events on screen.
(docs/architecture/schedule-events.md, "Roster and warnings")

## The Scheduling app downloads every project

**Today.** The Scheduling app and the project schedule views build the calendar in the browser from every project
document (`Scheduling.listProjects`, `PlatformAPI.projects.list`) and every calendar event, whatever range is on
screen. The server can answer a range from the schedule event index
(`GET /organizations/:orgId/schedule/events?from=&until=`), but no page asks it yet.

**Where the change goes.** `public/libraries/platform-scheduling/platform-scheduling.js` and
`public/libraries/apps/scheduling/app.js`: load the visible range (and the unscheduled items, which hold no range and
need their own read) instead of the project list, and re-read on navigation. The views also read project fields
beyond the three the range read returns; each one needs either adding to the index row's `project` (a version bump
and a backfill) or a read of the projects on screen by id (`readDocuments`).

**Why it can wait.** It cannot for long: it is the largest read the app makes for an organization with thousands of
projects. It was left out of the index change because it rewrites how the schedule views hold their data.
(docs/architecture/schedule-events.md, "The event index")

## Appointment slots read every project's events

**Today.** `prepareAppointmentAvailability` (`public/v1/appointments/availability.ts`) reads every project and every
calendar event of the organization to find the work of the assignees it offers, then indexes it by assignee. Since
GP-471 that happens once per request (the booking calendar asks for a month at once) instead of once per day, and
people are listed without their access profiles; on the dev test organization (230 projects) the read is about 70 ms.

**Where the change goes.** The schedule event index exists now (`scheduleSources` in
`public/v1/scheduling/event-store.ts`), but preparation holds no dates: it reads once and evaluates any range
afterwards. It would take the earliest and latest date it will evaluate (the callers know them) and read only the
events in that range for the assignees it offers.

**Why it can wait.** One read per calendar month is a small part of the request now, and organizations have hundreds
to a few thousand projects. (docs/architecture/schedule-events.md, "Appointment slots")

## Payroll work roster reads every scheduled event

**Today.** `payroll.work_roster` and the time clock's projected reading (`public/v1/payroll/roster-sources.ts`,
`workRosterRows` and `projectedShiftRows`) read every project to find the schedule events that name an assignee, then
ask `readEventRosters` for each of them in batches of 200, each batch paying the schedule roster's own cost (see
[Schedule roster loads the assignee directory once per event](#schedule-roster-loads-the-assignee-directory-once-per-event)). A split rule that reads the roster selects
it once per group refresh, and a projection of a rule that reads the time clock selects the projected reading once per
payee, so a refresh of many groups reads every event's roster once per group.

**Where the change goes.** `workRosterRows` only: take the window from the selection (the earliest and latest earned
day the refresh can touch) instead of reading every event, and keep one answer for a whole organization refresh
rather than one per group. With the schedule event index (`scheduleSources`), the window becomes one bounded query.

**Why it can wait.** Organizations on the platform schedule a few hundred events, a roster read is milliseconds per
event, and an unchanged refresh skips the formulas by digest; only the reads repeat.
(docs/architecture/pay-rules.md, "Split rules" and "Projected earnings")

## Stats datasets over full scans and fast-changing sources

**Today.** Stats materializations accept sources that can only be fully scanned; very high-cardinality or
continuously changing sources still need an indexed or snapshot adapter.

**Where the change goes.** A provider-specific adapter per such source. (docs/architecture/stats-materializations.md)

**Why it can wait.** No current dataset hits these limits.

## Generation outcomes read one query per run

**Today.** `history/outcomes.ts` answers `project-history.generations` and `generation-outcomes` by listing runs,
then, for each run, reading the next run of the same list and that list's changes in between. Reading 500 runs
across an organization is about 1,000 small queries.

**Where the change goes.** `generationsWithOutcomes` only: read the runs and the `project_changes` rows of their
subjects in one ranged query each, then pair them in memory. The outcome must stay exactly the same, so compare both
ways in `tests/project-history.test.ts`.

**Why it can wait.** It is read only by an agent looking for patterns, on demand, and is fast for the run counts a
company has today. (docs/architecture/project-history.md, "Known limits")

## Contact options and projection fan-out

**Today.** `contactOptions` (`contacts/service.ts`), which fills typed contact pickers, pages through every contact
(up to 5,000) and returns them all. A contact edit rewrites `project.contacts` on every linked project, one document
write each (`refreshProjections` in `contacts/records.ts`). Contact file import (`buildExistingContactIndex` in
`platform/contact_import/api.ts`) and the partner-sharing contact list (`sharingOptions` in
`collaboration/resources.ts`) page through every contact to match or list them.

**Where the change goes.** Pickers call `contacts.records` with a text query instead of loading options, and options
is removed; import matches each row with `findExactMatches` plus a name query and sharing pages with a cursor. The
fan-out goes away when readers use the contacts client instead of the projection.

**Why it can wait.** An organization has few contacts per project, and pickers stay fast below a few thousand
contacts. (docs/architecture/contacts.md)

## CRM views build every row on every query

**Today.** A CRM query (`crm/records.ts`, `crm/views.ts` `runQuery`) builds a row for every project, plan, contact
link and user of the organization, then filters, sorts and groups in memory. What was cut on 2026-12-14 (measured with
`tests/crm-scale-bench.test.ts` at 430 leads, and on dev with the routes' `Server-Timing` header):

- Projects are read with only the fields the CRM uses (`crm/project-source.ts` `CRM_PROJECT_FIELDS`, not whole
  documents with their reports) and, on PostgreSQL, kept per organization with each project's write stamp: a request
  reads the ids and stamps (`listDocumentStamps`) and re-reads only the projects that changed.
- The funnel's milestones and the Lost lane read `work_events` through `work_events_org_type_idx`
  (`organization_id, type, created_at`) instead of every event of the organization.
- The opportunities collection reads only open nodes that can be follow-ups and active nodes that can be stages
  (`metadata_contains` / `terminology_contains`, a superset the code still filters).
- The rail's counts are one request (`POST .../counts`) that builds each collection once for every pinned view.
- The Lost lane reads its lost plans and their nodes in one query each.

- GP-772 (2026-12-30, measured at 5,000 leads on a local PostgreSQL): a page of leads by stage takes about 0.2 s warm
  where the whole answer took 2.2 s. Sales plans are kept per organization by write stamp like projects
  (`crm/work-source.ts`), contacts are read in 3 reads instead of about 100, reads nothing asked for are skipped
  (`readsFor`), and the browser is sent the first rows of each group with only the fields it draws
  (docs/architecture/crm.md, "What a query sends").

Still per query: the write stamps of every project and sales plan, every contact link, every active stage node, every
open follow-up node when a to-do date is asked for, and one row built in memory for each lead. The first query after a
process starts reads everything (about 3.5 s at 5,000 leads). The overview's pipeline map (`POST .../map`, `crm/map.ts`)
builds the collection once more per view drawn, and reads the whole automations inventory (every scope template, rule,
flow and connection) to count automations per stage; the inventory is not cached between requests.

People, money and documents (GP-790) are built whole on every query too: the money kind reads every payment record of the
company through Financials' own read, the people kind every assignee and a year of schedule, and only
document rows are kept by write stamp. A view that never shows how busy people are still reads the schedule.
The first documents read after a process starts opens and prices every document: 12 s for 699 on dev on 12/31, 0.15 s after.

**Where the change goes.** Keep the row builders as the one definition of a row, and make them incremental: a
`crm_rows` table per collection refreshed from the domain events that change a row (project and plan writes,
`work_events`, results), with an index on the fields views filter and sort on most (state, stage, source, dates). A
query whose filter only names indexed fields selects from the table; anything else falls back to today's scan. The
milestone read becomes a per-project milestone table written when a matching work event is processed. Add a test that
runs every preset view both ways and compares rows.

**Why it can wait.** After the cuts above a page of 5,000 leads takes about 0.2 s. Worth doing when an organization
passes about 20,000 leads or a view takes over half a second on dev again.
(docs/architecture/crm.md, "Views")

## Sticker hover copies the wall edits

**Today.** Hovering with a sticker (window, door, feature) tool must not change the saved model, but finding the host
face and its snap scene materializes a draft for every wall. Each preview frame therefore deep-copies the project's
wall edits, previews against the copy and drops it (`perf_previewFeature` in
`public/measure/internal/editor_scripts/wall_face_draft.js`).

**Where the change goes.** Give `placementHost` and `stickerPlacement` a read-only scene: the derived wall drafts
built once per tool session and reused until the wall edits change, with the same faces and snap targets the
materializing scene produces. Add a test that compares placements made both ways.

**Why it can wait.** Previews already run at most once per animation frame, and building the scene costs more than
the copy. Worth doing if sticker hover is slow on a large saved house.
(dev/EXTERIOR_ENGINE.md, "Saved-model safety, 2026-10-18")

## Base previews rebuild the whole sketch graph per pointer move

**Today.** Every face drag, height and pitch preview in the base editor calls `BaseSketchGeometry.rebind` on the whole
base for each pointer move (`base_editor.js` `move` and `preview`). `rebind` now narrows its searches spatially and
reuses the plan outline when only heights change, but a plan drag still recomputes the outline union of every face,
and the kernel's curve matching (`annotateCurveGraph`) still scans a curve's samples for each edge near it. A base
with four arcs (about 1,000 face points) previews in roughly 50-70 ms.

**Where the change goes.** Rebind only the faces the preview changes plus their neighbours, keeping the rest of the
graph, and give `curveEdgeRange` a spatial index of each curve's samples in `exterior_geometry.js`. Compare the
partial result with a full `rebind` in a test, as `dev/base-editing-regressions.test.cjs` does for the curve test.

**Why it can wait.** Bases without curves preview in a few milliseconds, and the curved case is several times faster
than before the 2026-10-18 changes. Worth doing if a heavily curved foundation stutters while dragging.
(dev/EXTERIOR_ENGINE.md, "Base editing, 2026-10-18")

## Signing ledger appends share one lock

**Today.** Every signing write that appends to the ledger (`documents/signing/ledger.ts`) takes one global lock,
`platform-store:document_signing:ledger`, inside its document's transaction, because the chain is a single sequence
across all organizations. Signing is serialized platform-wide for the duration of that transaction.

**Where the change goes.** Give each organization its own chain (prev_hash per organization) and anchor all chain
heads together in one Merkle root per interval. Verification then checks the organization's chain and the Merkle
path. Entries and their hashes stay the same; only how they link changes.

**Why it can wait.** Signing is a few writes per agreement, so the lock is held for milliseconds and contention
needs thousands of concurrent signers. (docs/architecture/document-signing.md, "Seal, timestamp and signing ledger")

## Wall drafting redraws serialize the whole project to validate their caches

**Today.** Every draw pass serializes the project state and composed walls (`beginRenderCache` in
`wall_face_draft.js`) to decide whether derived geometry is still valid; wall mode serializes only the composition's
inputs (`wallSceneInputs`, about a quarter of the state) to reuse composed walls. On a 420 KB house the full
serialization is about 1 ms, several per frame. Frames whose model
changed (a preview that moved, undo) also rebuild every face's parts, the wire graph and support faces.

**Where the change goes.** Compute one value signature per redraw in wall mode and give it to the drafting editor
through its host, in place of its own serialization (walls and visibility flags appended as today). Finer reuse on
changed frames needs per-face dependencies: chimney clipping reads the whole building, so only faces whose inputs are
known can be reused by content.

**Why it can wait.** Correct invalidation depends on the full key; it is a fixed few milliseconds per frame.
(dev/EXTERIOR_PERFORMANCE.md, "Draw memos")

## The 2D wall view rebuilds every SVG element each redraw

**Today.** Wall mode clears the SVG and `draw2D` emits every wire, draft edge, point and line-center tick again on
each redraw, about 3.5 ms per frame on a large house even when nothing moved.

**Where the change goes.** Retain SVG elements keyed like the 3D render parts and update only changed attributes,
in `wall_mode.js` `render2DContent` with the drafting editor's `draw2D`.

**Why it can wait.** The output is correct and the cost is bounded by the number of visible elements.
(dev/EXTERIOR_PERFORMANCE.md, "Draw memos")

## Exterior selection rebuilds the whole scene

**Today.** Clicking a face, line or point in the full-house editor runs a full exterior render: the face-draft
objects, labels and the 2D plan are rebuilt to show the new highlight. On a heavily drafted house (about 1,200 points,
171 surfaces) a click costs roughly 40-50 ms (`wall_mode.js` `render`, `wall_face_draft.js` `draw3D`/`draw2D`). Only
point markers have an in-place highlight path (`redrawSelection`).

**Where the change goes.** Give faces and lines the same treatment as point markers: keep the built objects and
recolour the previously and newly selected ones, falling back to a full render when the selection changes geometry
(previews, guides). Compare the recoloured scene with a full rebuild in a WebGL test.

**Why it can wait.** A click is a single frame, and the 2026-10-19 speed pass removed the shader recompiles and
occlusion work that made it longer. Worth doing if selection still feels late on large houses.
(dev/EXTERIOR_PERFORMANCE.md, "Speed pass, 2026-10-19")

## Each committed exterior edit copies the state several times

**Today.** Placing, undoing or redoing an exterior edit snapshots the history keys with `JSON.parse(JSON.stringify())`
in `recordEdit` and again in `finishEdit`, compares the two snapshots as strings, then `persist` reads, parses and
rewrites the whole local backup (`wall_mode.js`). On a 420 KB state that is about 10-20 ms per commit.

**Where the change goes.** Build the after-snapshot once and share unchanged subtrees with the before-snapshot (as
`EditorHistory.share` already does for stored history), and keep the last written backup timestamp in memory so
`persist` only reads storage when another tab may have written it. Keep the existing reload and multi-tab tests.

**Why it can wait.** It runs once per commit, not per frame, and is a small part of an undo (about 60 ms in total).

## Textured mode redraws its shadow map while idle

**Today.** In textured display the editor re-renders the lit presentation scene, including a 4096 x 4096 soft shadow
map, at the 100 ms idle interval even when nothing moved (`scene_3d.js` `_animate3D`, `exterior_rendered.js`
`render`). The shadow map depends only on the shadow casters and the sun, not on the camera.

**Where the change goes.** Turn `shadowMap.autoUpdate` off for the presentation scene and request a shadow update from
`update`, `lighting` and any visibility change of a caster; a test should compare a frame drawn with the reused map
against one with a fresh map after each of those changes.

**Why it can wait.** Drafting happens in the translucent and opaque modes; textured mode is for review. Worth doing if
textured review drains laptops or slows other tabs.

## Exterior point projection reads layout per point

**Today.** `host.screen` in `wall_editor.js` and `wall_mode.js` reads `renderer.domElement.getBoundingClientRect()` for
every projected point during previews and snapping, a few hundred times per frame on a large house (about 1 ms per
frame). Inside `renderer.render` these reads already share one rectangle (`exteriorRendererRect`).

**Where the change goes.** Cache the rectangle per animation frame and invalidate it from a `ResizeObserver` and any
pane-layout change; prove the canvas cannot move during a frame before reusing the value outside rendering.

**Why it can wait.** The reads are cheap once layout is clean; the cost is mostly call overhead.

## Face-move previews rebuild the scene topology every frame

**Today.** Moving a whole face (M, or E on a draft region) recomputes the vertex/edge topology of the gesture's
entire snap scene on every pointer move (`moveSurface` and `moveFabric` in `wall_solid_geometry.js` call
`ExteriorGeometry.topology`, whose edge chaining scans every vertex for every edge). On the 420 KB benchmark house
that is roughly a quarter of a face-move frame (about 15 of 60 ms, CPU only).

**Where the change goes.** Build the topology once per tool session from the tool's scene and pass it in, and give
`topology` a spatial index for its edge chaining. Before caching, the tool scene must really be read-only:
`applyRoofMoves` writes heights into whatever `edits.$surfaces` holds, and `moveFabric` returns unchanged faces by
reference, so a roof fit can currently write through to scene faces. Compare cached and rebuilt previews with
`dev/exterior-preview-equivalence.test.cjs`.

**Why it can wait.** Line moves and extrusions (the common drags) do not use it; face moves are slower but stay
interactive on typical houses. (dev/EXTERIOR_PERFORMANCE.md, "Preview interaction, 2026-10-19")

## Geometry moves retry hundreds of full previews when the requested move is invalid

**Today.** When a geometry transform (M on selected points or a face) cannot move as far as the cursor asks,
`validTranslation` searches for the nearest valid translation by building complete candidate previews: up to about
700 builds per pointer move, each copying the wall edits, transforming the selection, following trim and validating.
On the benchmark house that is seconds per pointer move while the cursor is past the limit.

**Where the change goes.** `previewGeometry` in `wall_face_draft.js` and `validTranslation` in
`wall_solid_geometry.js`: validate a candidate translation without building and copying the whole result (a check
that answers exactly what `build` answers), or remember the last valid limit for the gesture and search only when
the cursor crosses it. The search's answer must not change.

**Why it can wait.** It only happens while dragging beyond a valid position; valid moves preview in one build.
(dev/EXTERIOR_PERFORMANCE.md, "Preview interaction, 2026-10-19")

## Preview frames still deep-copy the wall edits and reconcile chimneys

**Today.** Each line, entity and face preview frame copies the gesture's snapshot of the wall edits (and line moves
also copy their snap scene), then `prepareEdits` copies the result again before publishing it and re-fits every
vertical face to chimney roof contacts (`reconcileChimneys`, `WallChimneys.alignRoofContacts`). The extrude and face
move tools also copy the shown preview for rollback. The copies are now an exact non-text clone (about 5 times faster
than the JSON round trip), but on the 420 KB house each is still 0.5-1 ms, and the chimney fit is about 2-3 ms.

**Where the change goes.** Share unchanged members of the snapshot instead of copying them, as line moves already do
(`shareWithDrafts`), once each writer that changes edits in place is known; and restrict `alignRoofContacts` to faces
and draft points near a chimney footprint (a bounding-box test that keeps its exact contact tests).

**Why it can wait.** Rendering dominates the frame time on large houses. (dev/EXTERIOR_PERFORMANCE.md,
"Preview interaction, 2026-10-19")

## Resources frame extraction reads the whole video

**Today.** To save one video frame, `public/measure/internal/_resource_frames.php` copies every stored part of the
video from artifact storage into a temporary file on the PHP host, then runs ffmpeg on it. The copy is reused for an
hour on that host, so saving several frames from one walkthrough fetches it once, but a different host, or the first
frame, reads the whole video (about 25 requests for a 200 MB walkthrough) to decode a few seconds of it.

**Where the change goes.** Only `fm_resource_frame_video_file`: give ffmpeg a byte-range source instead of a full copy
(a local range endpoint or an `ffmpeg -i` URL backed by the part index), so only the container index and the parts
around the frame are read. The frame chosen must stay exactly the same (the extraction test checks frame identity).

**Why it can wait.** It is server-to-storage traffic in the background; the browser sends no image and the UI never
waits on it. Worth doing if frame saves on long videos feel slow or storage egress matters. (dev/RESOURCES_UI.md,
"Server-side frame saving")
## Payment checkouts and refunds scan collections

**Today.** `findCheckoutByPaymentId` (`payments/intake.ts`) derives the checkout id from the payment id and only
falls back to reading every `payment_checkouts` record for payment ids it did not mint. `refundsOf`
(`payments/provider_refunds.ts`) reads every payment transaction to find one payment's refunds, as `refundPayment`
already did.

**Where the change goes.** Store the checkout id in the payment's metadata lookup index and list refunds through a
`related_payment_id` metadata query in the storage layer.

**Why it can wait.** Both run once per refund or per unmatched processor event, on one organization's records.
(docs/architecture/payments.md "Not built")


## The company Documents list reads every document and project

**Today.** `GET /v1/documents/organizations/:orgId/documents?scope=organization` (the company Documents app and
global search, GP-69) lists the whole documents collection and, to name each document's project, the whole projects
collection, then filters by department access in memory. It returns no priced summary (that would price every
document), so the list's amount is the one the document's own data carries.

**Better.** Page the list (newest first, by updated time) from an index on the documents table, and read only the
projects on the page. (docs/architecture/app-experience.md, "The apps overlay")

## Typing into a document as sent resolves it twice

**Today.** `editDocumentAsSent` (`public/v1/documents/service.ts`) runs a full traced resolution of the document to
check that every written path is an input the document shows, then saves and resolves it again to return the
recomputed page. Each resolution reads the template, the project entities, sources and widget data.

**Where the change goes.** Validate the paths against the traced bindings the editor already has (cached per document
revision on the server), so only the post-write resolution runs. The paths accepted and the page returned stay the
same.

**Why it can wait.** It runs once per typed value, by one person, on one draft; a resolution takes well under a second
on dev. (docs/architecture/document-as-sent-editing.md, "Writing an input")

## A roof change after wall work runs the wall generator twice

**Today.** `smartRebuild` (`public/measure/internal/editor_scripts/wall_mode.js`) runs the full wall generator on the
roof the walls were built from and again on the changed roof, then applies only the difference
(`wall_roof_rebuild.js`). The first run repeats work that was done when the walls were built; about 0.25 s each on
the pilot house.

**Where the change goes.** Keep the edit-free generator output of the last build or rebuild with the wall state
(keyed by the roof signature and base) and reuse it as the "before" run. The walls and edits produced stay the same.

**Why it can wait.** It runs once per switch back to wall mode after a roof edit, not per edit or per frame.
(docs/architecture/exterior-roof-rebuild.md, "When it still falls back")
## Document history payloads are plain gzip JSON

**Today.** Each document revision's payload (a whole state at a checkpoint, a structural patch otherwise) is JSON
gzipped on its own (`json-gzip-1` in `documents/versions/codec.ts`). Small patches repeat the same keys and paths
(`params`, `scope_items`, `props.blocks`) and gzip has too little input to find them.

**Where the change goes.** Add an encoding in `codec.ts` (a token dictionary over document vocabulary and paths, or
a compressor with a shared dictionary) and make it `CURRENT_ENCODING`. Rows name their encoding, so older rows keep
decoding and nothing else changes; reconstruction and checksums are unaffected.

**Why it can wait.** Measured histories already store about a tenth of gzip whole copies (docs/architecture/document-history.md);
it matters once histories reach many thousands of revisions per organization.

## Document history keeps a head copy per document and lists recompute actor names

**Today.** `document_revision_heads` keeps the newest state and the one before it, gzipped, for every document,
template, theme and workflow, so a save diffs without replaying patches. Listing a document's revisions reads each
distinct user's record to show a name.

**Where the change goes.** Drop `parent_state` and rebuild it from the chain when a fold needs it; cache user names
per request or join them. Results stay the same.

**Why it can wait.** A head is two compressed copies per document, constant however long its history; a history list
names a handful of people. (docs/architecture/document-history.md, "Not built")

## A completed report scans every project to find the ones that link it

**Today.** When a FirstMeasure report becomes `completed`, `publishReportCompleted`
(`public/v1/firstmeasure/project-events.ts`) lists every project of the report's organization and publishes
`measurement.report.completed` on those whose `measurement_project` links the report. The report manifest keeps no
pointer back to its platform projects. The completed-report dataset projection
(`platform/publication/firstmeasure-datasets.ts`) makes the same scan.

**Where the change goes.** Record the platform project id on the report when the project links it (or keep a
report-to-project index updated by the project writer), and read the linked projects from it in both places. The
projects found, and so the events and datasets published, stay the same.

**Why it can wait.** It runs once per report completion, not per request, and organizations have hundreds of projects.
(docs/architecture/automation-authoring.md, "Report, document and materials milestones")

## Global search lists every scope template to decide whether scopes are offered

**Today.** `GET /organizations/:orgId/search/types` (`public/v1/platform/search/result-types.ts`) calls
`listScopeTemplates`, which reads every template's current version, only to count the ones switched on.

**Where the change goes.** Count enabled templates from the scope flags and the `scope_templates` rows without reading
versions. The count, and so the offered types, stay the same.

**Why it can wait.** The top bar asks once per page load (and after a switch changes), and organizations have a handful
of scope templates. (docs/architecture/app-experience.md, "Global search")

## A project merge reads every document markup record

**Today.** The merge adapter for markup on project documents (`projectDocumentMarkupAdapter`,
`public/v1/projects/document-markup.ts`) lists the organization's whole `project_document_markup` collection to find
the merged project's records, because their ids are derived from the project and the document key and the store has no
query by field.

**Where the change goes.** Read the merged project's records by an indexed `project_id` (a SQL store or a JSON-path
index on `platform_documents`), or keep a per-project list of its document keys; the records moved stay the same.

**Why it can wait.** Merges are rare and done by hand, and an organization has at most a few records per project. The
generic document adapter beside it already reads its collections the same way. (docs/architecture/document-markup.md)

## Operations setup checklist lists suppliers and equipment

**Today.** `operationsSetupStatus` in `public/v1/operations/onboarding.ts` lists the organization's suppliers and fleet to derive completion each time the hub refreshes. This is read-only and reports the same existing records users can open; the guide keeps no second setup-completion boolean for those resources.

**Where the change goes.** Add indexed existence/count queries to the supplier and equipment domain readers, preserving their authorization and exactly the same completion criteria.

**Why it can wait.** The checklist is opened during initial setup, when these collections are small. Revisit before large organizations use the hub frequently.


### Message notification bell fallback authorization

`platform/notifications/view.ts` rechecks each retained message through
`channels/service.ts:messageNotificationVisible`. This repeats channel, message,
read-state and collaboration preference reads for the same viewer. A future
request-scoped cache/batch must preserve media/project access, per-message audience,
thread/channel mute, deletion and read-sequence results exactly. See
[notifications](architecture/notifications.md).

## Every signed-in request resolves the organization structure

**Today.** `buildAuthContext` (`platform/auth.ts`) calls `resolveOrganizationStructure` on every request without
expanded access, which reads every user of the organization plus its departments, groups and connections. Since the
November 3, 2026 hotfix the users are read with `listDocumentFields` (five fields, about 41 KB for the 394 staff users
instead of 1.2 MB), but the work still grows with the organization's size on every request. Before that, staff
traffic on the compatibility host spent most of its time parsing whole user documents (legacy actions went from a
9 ms to a 4 s median).

**Where the change goes.** Resolve the structure only for requests that read it, or cache it per organization and
invalidate on writes to users, groups, departments, branches and connections.

**Why it can wait.** With the projected read the cost is a few milliseconds even for the staff organization; the
largest customer organizations are smaller.

## Pinned offline projects are refreshed by reading everything again

**Today.** A project made available offline is kept current by running every contract's `prefetch` for it again
(the project, its lists, its documents, its thumbnails) when the connection returns and every 15 minutes while a page
is open ([offline](architecture/offline.md#saved-reads)). With the ten most recently opened projects pinned
automatically, that is a few hundred requests per device per refresh, almost all of which answer what the device
already has. The server has no way to say "nothing changed since".

**Where the change goes.** A change feed per organization (the project change history and the platform event stream
already record most writes): the device sends the last position it saw and re-reads only the reads a change touched.
Until then, conditional requests (`ETag` on the larger reads) would at least make an unchanged read cheap.

**Why it can wait.** The reads are the ones a person opening the project makes anyway, the refresh runs only for
people who pinned projects, and offline is on development only.

## Messages kept for offline are downloaded again at every start

**Today.** So that messages read without a connection, a page load downloads the newest page of up to 25 channels
the person is in, the channel list, the directory and the Communications inbox
([offline](architecture/offline.md#messages)), at most every ten minutes per device: about 55 requests, most of
which answer what the device already has. Each kept project adds its two newest pages of messages, up to ten threads
and its Comms tab to the refresh above. The realtime stream already says which channels got a message; the download
does not use it.

**Where the change goes.** The same change feed as above, or sooner: `after=<last seq>` on the messages read (the
route takes it) merged into the saved page by a contract effect, and skipping channels whose `message_seq` in the
channel list equals the one already saved.

**Why it can wait.** One page of messages is a few kilobytes, the run is throttled and in the background, and
offline is on development only.

## A kept project downloads every document template and resolves each document twice

**Today.** So that a document can be made and edited without a connection, each project kept on a device downloads
the published version of every active document template (40 at most), every document workflow the catalog lists, and
two resolves of each of its documents: the plain one the preview and editor ask for and the traced one "Edit
manually" asks for ([offline](architecture/offline.md#documents)). Templates and workflows are the same for every
project of an organization, and they are fetched again for each kept project at every refresh.

**Where the change goes.** Keep organization-wide reads once per person instead of once per kept project (a prefetch
entry that is not tied to a project), and let one saved resolve answer both forms: a traced resolve renders the same
page, so the plain one can be served from it.

**Why it can wait.** A template version is a small JSON read, a project has a handful of documents, and offline is on
development only.

## The offline asset manifest hashes every file once per release in every process

**Today.** `offlineAssetSet` in `platform/offline/assets.ts` walks the served release's browser files (547 files,
40 MB) and reads and hashes each one the first time `GET /v1/platform/offline/assets` is asked after a release,
in every Node process of every web node, about a third of a second each time. The answer is then kept in memory for
that release. A checkout without a release link stats every listed file on every request.

**Where the change goes.** Write the list when the release is built (a release is built once and never changes) and
have the route read that file; the walk stays as the fallback for a checkout.

**Why it can wait.** It runs once per release per process, off the request path of everything but the first
manifest check, and yields between files.

## Offline idempotency receipts are pruned by whichever web process sees a keyed request

**Today.** `pruneOfflineIdempotency` in `platform/offline/idempotency.ts` deletes up to 500 expired receipts by
`expires_at` when a request with an offline key arrives, at most every ten minutes in each web process. Every
process does this separately, a quiet period prunes nothing, and a burst larger than the batches can keep up with
leaves expired rows in the table until later (they are never used: an expired receipt is ignored and replaced). A
claim whose process died stays as a `running` row for 30 days.

**Where the change goes.** One scheduled job on the platform worker that deletes by `expires_at` until none are
left, or a table partitioned by day that drops whole partitions.

**Why it can wait.** A receipt is a few hundred bytes plus its answer (at most 1 MB, usually under 2 KB), only
queued offline changes make them, and offline is on development only.

## After a queued change is sent, at most 25 saved reads are read again

**Today.** When the server accepts a queued change, `offline-core.js` reads again the saved answers that change
affected, so the device holds the server's version. It stops at 25 reads per change (`limits.rereadLimit`); a
change that touches more (a contract whose effects match many saved lists) leaves the rest as they were until the
app next reads them with a connection, which replaces them then.

**Where the change goes.** The change feed that will refresh pinned projects (above): the server names what
changed, and the device re-reads exactly that.

**Why it can wait.** A saved read is only ever used when the server cannot be reached, a read made online always
replaces it, and today's contracts touch a handful of reads each.

## Each waiting photo reads the project again before its list save is sent

**Today.** A photo added without a connection queues two changes: its upload and the project's photo list save
([offline](architecture/offline.md#the-list-save-is-merged-when-it-is-sent)). The page sends the whole list each
time, so twenty photos taken on a roof queue twenty list saves; when they are sent, each one reads the project
document, merges the list photo by photo and posts the whole list again. That is one project read and one growing
list per photo.

**Where the change goes.** One list save per run of uploads: the photos route could take only the photos a change
adds or alters and append them (it replaces the list in the writer's order today, which decides the cover when a
project has none), or the queue could fold consecutive list saves of one project into the last one before sending.
Either must leave the stored list exactly as the per-photo saves do.

**Why it can wait.** The reads are small beside the uploads they follow (a project document against a photo of
several megabytes), they happen in the background, and the merge is what keeps another person's change to a photo
from being undone.

## Inbound mail for an address with no inbox of its own scans that domain's sender identities

**Today.** `findEmailInboxOwner` in `public/v1/email/engine.ts` (FM-516) looks an inbound recipient up by exact
address first. When nothing matches and the address is at a company's own domain (the domain's catch-all sends every
address to FirstMate), it reads the email sender identities whose address ends in `@<domain>` with a `LIKE '%@domain'`
query, which no index serves, and picks the domain's identity in Node.

**Where the change goes.** Store the address's domain in its own indexed column (or an expression index on it) and
look the domain identity up by `domain = ?`.

**Why it can wait.** It runs only for mail to an address that has no inbox of its own, the identities table holds a
few rows per organization, and the exact-address path (every FirstMate Mail address, every domain's own address) is
unchanged.

## Storage totals measure every store on request

**Today.** `organizationStorageUsage` in `platform-billing/storage-usage.ts` loads every media record of the
organization (`listMedia`) on each media upload, each Billing › Storage view and each hourly snapshot, and sums record
sizes with `pg_column_size` over the organization's `platform_documents` rows plus SQL sums over the other stores. The
non-media part is cached for ten minutes per process.

**Where the change goes.** Keep a running byte count per organization and category, updated by the writers (media
store, artifact catalog, call recordings, payroll exports, document history) and reconciled by the hourly snapshot;
sum media in SQL instead of loading documents.

**Why it can wait.** Organizations hold thousands of media records at most today; the sums are single indexed queries.

## App Studio: a build is kept whole in its row, and a turn lives in one process

**Today.** `app_studio_builds` and `app_studio_versions` keep a build's script, stylesheet and pictures as one JSON
text per row (up to 4 MB), and the gateway reads the whole version to answer a request (kept in memory for the 300
most recent). `app_studio_previews` keeps each screenshot as base64 text, 24 per app. An assistant turn runs in the
web process that started it: a restart ends it, and Stop reaches only a turn on the same process. Every tool call the
assistant makes is also kept as an action receipt with its whole result (file contents included).

**Where the change goes.** Put bundles and screenshots in object storage keyed by hash and keep only the manifest and
requirements in the row; run turns as leased jobs on the platform worker, with stop as a flag the job checks; give
read-only assistant tools a way to skip the receipt.

**Why it can wait.** Apps are small and few per organization, the version cache covers the hot path, and a lost turn
only loses work not yet saved (every edit is a commit as it happens).

## App Studio: the organization's published apps are read on sign-in paths

**Today.** With the App Studio switch on, building a person's access (`buildAuthContext`) asks for the organization's
published apps: one query, cached per process for 15 seconds (`publishedApps` in `app-studio/apps.ts`). A request
that needs a published version's permission check also rebuilds the publisher's and each giver's access, cached for
30 seconds (`currentAuthOf` in `app-studio/permissions.ts`). Caches are per process, so a publish or a revoked
permission can take that long to reach another web node.

**Where the change goes.** Invalidate both caches from the realtime events App Studio already publishes, and keep
the published list in the organization's cached capability state.

**Why it can wait.** Nothing is read at all while the switch is off, and the staleness only ever delays a change that
a person made on purpose seconds earlier; nothing is granted by it that was not granted before.

## Photo search scans an organization's vectors

**Today.** A photo search (`nearest` in `public/v1/media-search/store.ts`, GP-260) compares the words with every
indexed photo of the organization, or of one project, exactly: a B-tree on `(organization_id, project_id)` picks the
rows and pgvector computes each distance. A project has tens to hundreds of photos (under a millisecond); an
organization with 100,000 photos is a scan of about 150 MB of `halfvec(768)` rows, tens of milliseconds.

**Where the change goes.** An HNSW index on `embedding` (`halfvec_cosine_ops`) used for organization-wide searches
with pgvector's iterative scans (`hnsw.iterative_scan`), keeping the exact scan for a project. It returns nearly but
not exactly the same nearest photos, so it needs a recall check against the exact answer before it replaces it.

**Why it can wait.** No organization has more than a few hundred indexed photos yet, search is never asked for
anything wider than one organization, and the exact answer is the reference an index would be checked against.

## Public API report lookups filter JSON without an index

**Today.** `listPublicFirstMeasureReports` in `public-firstmeasure/reports.ts` (FM-640: `GET /reports?external_id=`,
idempotent order replays, the report for a project) filters `app_shared_documents` by `document->>'org_id'` and the
asked-for field in the query. No index covers those fields, so Postgres reads every public API report row (about 1,200
on production in November 2026) for each lookup.

**Where the change goes.** An expression index on `(document->>'org_id', document->>'created_at')` for
`namespace='public_firstmeasure' AND collection='reports'`, or a small table of those reports with real columns.

**Why it can wait.** A few thousand rows scan in milliseconds; it matters at tens of thousands.

## A project window loads every project tab's app at boot

**Today.** A project window document loads the script of every project tab app, and the CSS that comes with it,
when it boots, whichever tab is shown (GP-442 left out the portal-only apps: 158 scripts are left). Each tab app
registers its tab (`visible`, `enabled()`, `panelHtml`, routes) when it loads, so it cannot simply be deferred.
At 4x CPU each evaluates in about 20-45 ms.

**Where the change goes.** Tab registration moves into the apps manifest, so a tab is declared without its
bundle and the bundle loads when the tab first mounts or when the window is idle. Its CSS does not need to
move for speed: GP-450 measured that removing a quarter of the window's rules saves under 15 %. See [frontend performance](architecture/frontend-performance.md), rule 9.

**Why it can wait.** Boot evaluation of these apps is a few hundred milliseconds at 4x, while data handling at
boot costs seconds (GP-448), and it touches every tab app.

## Every project window re-reads organization data the portal has

**Today.** Each project window document (and the spare) reads its own copy of organization-wide data the portal
page already holds: `capabilities` (about 285 KB, 216 KB of it the 341 definitions), the guided experiences list
(about 530 KB with every step and its copy), and the session and `/me`, which carry the same 42 KB entitlement list
four times (`access_profile.app_entitlements`, `..._by_id`, `membership.app_entitlements`, `app_entitlements`).
The `assignable-subjects/resolve` route still builds each user's access profile only to drop it (GP-448).

**Where the change goes.** Share these from the parent portal into its frames (a structured copy, because objects
from another realm break `instanceof`), or cache them per session by revision; drop the duplicate entitlement lists
after auditing what `core.js` reads; build only the fields the resolve route returns.

**Why it can wait.** GP-448 cut boot responses from 75 MB to 5.5 MB; these are the larger part of what remains but
each needs a payload or cross-document decision. See [frontend performance](architecture/frontend-performance.md),
rule 14.

## Comparing payments with Forward reads every merchant config

**Today.** `runProviderReconcileTick` (`payments/provider_reconcile.ts`) reads the merchant config of every organization
that has one each hour to find the accounts due, and a comparison reads all of an organization's payment records.

**Where the change goes.** Keep the next due time in an indexed key, and read payments by processor id.

**Why it can wait.** It runs on the worker, one account at a time, every six hours per account, and few organizations have
a merchant account. See [payments](architecture/payments.md), "Notices that never came".

## Forward webhook routing reads every merchant config

**Today.** `findOrganizationByForwardIds` (`payments/merchant_config.ts`) reads every organization's merchant config to
find which one a Forward event belongs to. It used to stop at the first match; since several organizations can share
one sandbox account (payments.md, "A shared sandbox account"), a payment-side event reads them all to choose between the
owner and the sharers.

**Where the change goes.** Index merchant configs by Forward account, application and business id (a small lookup
collection written by `upsertMerchantConfig`).

**Why it can wait.** One read per organization per webhook; production has few organizations with merchant configs and
no shared accounts, and the early stop still applies there when no routing hint is given.


## Every authenticated request rebuilds its auth context from the database

**Today.** `buildAuthContext` (`platform/auth.ts`) reads the session, identity, organization, user, capability values,
billing entitlements, rollout, access roles and the organization structure (branches, departments, users, groups,
connections) on every request: about 20 pool checkouts on an empty organization (`tests/postgres-request-usage.test.ts`
locks the ceiling). Since 2026-12-04 a request builds it once (`authContextFromRequest` keeps it per request; it used
to be built two or three times) and organization-scoped document reads no longer check the organization separately.
Since phase 1 of the 2026-12-04 scaling audit: outside companies are listed in three queries however many there are
(`connections/storage.ts`), each request reads an organization's global document once (`runWithRequestGlobalScope`
in `platform/storage.ts`), the boot and polling reads in `commerce/price-free-routes.ts` skip the pricing and
commercial-policy reads, and sign-in reads its memberships in one query. About 19 to 25 checkouts per request with
12 outside companies (was 44 to 55).

**Where the change goes.** Keep the organization's structure, roles and capability values per process with a revision
the writers bump (or a `publishRealtimeEvent` invalidation), so a request reads only its session and user.

**Why it can wait.** The reads are indexed single-row or per-organization queries; the pool exhaustion of 2026-12-04
came from the repeats now removed and from `/boards` and the event queue's sequential scans, which are fixed.

## Work boards read every project in full

**Today.** `listWorkBoards` (`work/service.ts`) lists the organization's projects whole to title its cards and find new
leads, and keeps them for the board-field reads. On dev's largest organization (588 projects, 760 plans) that is
14.6 MB, mostly two copies of the measurement report on each project, about half of the route's ~1 s. The query count
no longer grows with plans (35 on an empty organization, 18 on that one).

**Where the change goes.** List projects without `measurement`/`measurement_project` for the card fields and read the
full records of only the cards whose board has custom fields, in one query.

**Why it can wait.** It is one indexed query; the per-plan queries that made the route take 5-40 s are gone.

## Email runs read every recipient for a preview, a report and an audience add

`comms/list-messaging.ts` keeps a run's recipients in chunks of up to 500 in the
phone resource store. `previewEmailRun` checks every recipient in one request (a
contact read and an opt-out read each), `emailRunReport` and `addEmailAudience` load
every chunk, and `listEmailRuns` reads all of the organization's runs. Fine at
hundreds; at the 10,000 cap a preview is tens of thousands of reads. Do later: a
recipients table with state and address indexed (as `phone_broadcast_recipients`),
a paginated preview like the broadcast's, and counts kept on the run. Results must
not change. See [list actions](architecture/list-actions.md).


## Automation totals and counts read plans and work items per request

**Today.** `automationTotals` (`crm/automation-activity.ts`, the "n texts in the last 30 days" in the pipeline automation
list and the `crm.automation_totals` export) reads up to 20,000 executions of the period joined to their
events, every plan of the organization to name the pipeline, the work items of each plan that sent something to find
its stage, and every project to apply the viewer's access. `leadAutomationActivity` reads one project's plans, work
items and executions plus the events of each cadence's work item, on every open of a lead. The `opportunities` rows
carry no automation counts for this reason: a count per row would join executions to events for every lead on every
query.

**Where the change goes.** Stamp `template_id` and the stage's `template_node_id` on the execution row when it is
written (two columns and an index on `(organization_id, created_at)` exists already), so totals are one grouped query
and a per-lead count is one grouped query the CRM collection can join once.

**Why it can wait.** Totals are read when someone opens the Automations screen and the activity when someone opens a
lead; both are bounded by the period or by one project.

## A contact's history matches contact events by payload text

**Today.** `listContactActivityRecords` (`work/storage.ts`), which the contact window's History tray reads (GP-533),
finds a contact's own events (`contact.*`, which carry no project) with `payload_json LIKE '%"contact_id":"<id>"%'`,
so the database walks the organization's work events newest first until it fills the page.

**Where the change goes.** A `contact_id` column on `work_events` (set from the payload when a contact event is
written, backfilled once) with an index on `(organization_id, contact_id, created_at)`.

**Why it can wait.** It runs when someone opens a contact's History tray and on its 30-second refresh while open, and
stops at the first page of 100.

## A typed event claim reads past other types

**Today.** `claimEvents` with `eventTypes` (`work/storage.ts`; only `drainPhoneEvents` on the compatibility host
passes them) takes each organization's oldest claimable event of those types by walking that organization's open
events in order (`work_events_turn_idx`) until one matches. Where general events are never drained, an organization's
open events of other types are read on every claim.

**Where the change goes.** A second partial index with the type before the order,
`(organization_id, type, created_at, event_sequence)` over open events, and one probe per requested type.

**Why it can wait.** The typed claim runs only on the compatibility host, for phone events, where organizations
without expanded access record no work events at all.

## The SMS queue claims scan deliveries

**Today.** `claimNextSmsDelivery`, `claimNextSmsCancellation` and `recoverExpiredSmsDeliveryLeases`
(`messaging/communications_storage.ts`) find their candidates among every organization's deliveries by status and
lease with no index that starts with those columns, on the delivery worker's two-second poll.

**Where the change goes.** Three partial indexes on `communication_deliveries` (unsent by
`COALESCE(next_attempt_at, queued_at, created_at)`, `cancel_pending` by `updated_at`, leased by `lease_until`), with
the store's `schemaVersion` raised so they are built.

**Why it can wait.** Deliveries are few today, and the claims no longer hold the store while they look
(`docs/scaling/work-event-queue.md`).

## Stats record kinds are rebuilt from whole stores

**Today.** The stats warehouse's record kinds (GP-538, `public/v1/stats/records.ts`: schedule events and their
assignees, payments, invoices, expenses, documents, labor, materials, time clock, payroll, to-dos, stages, calls,
messages, photos, contacts, reviews, checklist items) are rebuilt for an organization every two minutes (every 20
seconds while its event log moves) by reading each source store whole: the projects' embedded events, the payment and
document collections, the work, workforce, payroll, communications and contacts tables and the media list. A kind is
written only when its rows changed (a digest), so a quiet organization costs reads, never writes.

**Where the change goes.** Tail each store by its own change marker (`updated_at`, a revision or an event) and rebuild
only the records that changed, as the project rows already do from the work-event tail.

**Why it can wait.** It runs on the worker's stats scheduler, never on a request, and only for organizations that use
stats; the reads are one pass per store and the largest stores (projects, media) are read with only the fields the
adapters need.


## Heavy work still inside web requests

**Today.** After phase 3 of the 2026-12-04 scaling audit, document send, PDF generation and the signing review hold
the document with a lease and no transaction (`documents/signing/store.ts`), document and proposal PDFs share one
Chromium per process (`platform/shared_browser.ts`), and an upload under a storage allowance is stored outside the
billing transaction. These still do slow work in the request, some of it under a transaction:

- An assistant turn (the model loop, up to 300 s) runs inside `POST .../threads/:id/messages` and the page draws the
  reply from that response (`assistant/api.ts`, `agents/api.ts`, `app-studio/assistant.ts`).
- Confirming an uploaded paper document (`confirmUploadedDocument`) reads the original from object storage and makes
  a snapshot inside its signing transaction: `importSigningEvidence` is called from within it.
- A document step called from inside another transaction (an automation action, a module) still renders in that
  transaction: `withDocumentWorkLock` can only use the caller's transaction there. Set
  `EXTERNAL_WORK_TRANSACTION_WARN=1` to log each kind once when it happens (`platform/external_work.ts`).
- The report PDF runtimes (`firstmeasure/pdf_runtime.ts`, `firstmeasure/instant_pdf.ts`, `code-reports/pdf.ts`) and
  App Studio previews launch a browser per render. Previews run an organization's own code and stay on a browser of
  their own on purpose.
- A send still renders, stores and emails before the request answers; it only no longer holds a connection meanwhile.

**Where the change goes.** Assistant turns: accept the turn, run it from the worker or a detached task, and deliver
progress and the result as realtime events on the thread (the page must then draw from events, resume after a
reload, and cancel by request instead of by closing the connection). Upload confirmation: take the work lock at the
top of `confirmUploadedDocument` and group its writes. Sends: a queued send with its state on the document.

**Why it can wait.** None of these holds a pool connection across a render for an ordinary request any more, which
was what exhausted the pool. Upload confirmation is rare.

## Paged lists: what still reads whole collections

Paged lists ([paged lists](architecture/paged-lists.md)) moved the portal's project list and the `projects` and
`users` list routes to pages of cards. Left on purpose, in the order they will hurt:

**Server code that lists every project to find a few** (49 places). Worst first: `workforce/assignment_scope.ts:97`
(`assignedProjectIdsForUser`, on requests of people limited to their own projects), `scheduling/occupancy.ts:99` and
`scheduling/roster.ts:207` (each schedule read; the events table work moves these), `platform/api.ts:4115`
(`buildPlatformSearchIndex`, the top bar search), `platform/api.ts:3897` (`cachedContactProjectSummaryDocuments`),
`crm/records.ts:113` (every CRM collection read), `work/service.ts:869` (boards), `channels/feed.ts:263`,
`routing/service.ts:232`, `comms/lists.ts:78`. All of them: `appointments/availability.ts:310`, `assignees/roster.ts:290`, `assistant/agent/definition.ts:316`, `channels/feed.ts:263`, `collaboration/resources.ts:37`, `comms/call-lists.ts:426`, `comms/calls/migration.ts:13`, `comms/calls/service.ts:55,295`, `comms/calls/worker.ts:51`, `comms/lists.ts:78`, `comms/phone/service.ts:121`, `contacts/migration.ts:14,54`, `crm/api.ts:72`, `crm/publication.ts:77`, `crm/records.ts:113`, `development/demo-reports/index.ts:306`, `development/software-layers.ts:70`, `development/synthetic-data.ts:54`, `documents/api.ts:739`, `equipment/service.ts:206`, `firstmeasure/project-events.ts:98`, `internal/api.ts:3705,3823,4775`, `payments/invoices.ts:317`, `payments/payouts.ts:197`, `payments/storage.ts:916`, `payroll/pay-sources.ts:80,132`, `payroll/roster-sources.ts:30`, `platform/api.ts:3897,4115,5287,11428`, `platform/portal_widgets.ts:563`, `platform/publication/firstmeasure-datasets.ts:117`, `projects/location.ts:191`, `routing/service.ts:232`, `scheduling/occupancy.ts:99`, `scheduling/roster.ts:207`, `scopes/agent/definition.ts:466`, `stats/sync.ts:450`, `websites/api.ts:259`, `work/service.ts:869`, `workforce/assignment_scope.ts:97`, `workforce/crew_api.ts:753`, `workforce/sales_api.ts:197`.
Where the change goes: `queryDocuments` with `ids`, a tag (add the key to the projects deriver and bump its
version) or a search, instead of `listDocuments`. Why it can wait: each returns the same rows as before; the largest
dev organization has 3,504 projects.

**Server code that lists every user** (54 places): `appointments/sales-team.ts:64`, `assignees/adapters.ts:91`, `canvassing/service.ts:359`, `channels/service.ts:213,247`, `collaboration/api.ts:45`, `comms/calls/migration.ts:14`, `comms/calls/service.ts:289`, `comms/phone/notifications.ts:7`, `comms/phone/service.ts:125`, `crm/records.ts:86`, `development/demo-history/adapters.ts:64`, `development/demo-reports/cli.ts:51`, `development/fixtures.ts:116`, `development/roofing-company.ts:24`, `development/roofing-people.ts:390,436`, `equipment/service.ts:486`, `firstmeasure/notifications.ts:36`, `internal/api.ts:1686,3415,3704,3822,4774`, `labor/labor-setup.ts:250`, `messaging/approval_notifications.ts:28`, `payments/merchant_config.ts:277`, `payroll/export-templates.ts:514`, `payroll/operations.ts:24`, `payroll/pay-refresh.ts:890`, `payroll/pay-rule-publication.ts:73`, `payroll/payables.ts:55`, `payroll/timesheets.ts:36`, `platform/api.ts:6000,6016,6029,10411,10650,10681`, `platform/auth.ts:628`, `platform/flag-console.ts:450`, `platform/notification_delivery.ts:179`, `platform/notification_events.ts:23`, `platform/notifications/delivery.ts:59,73`, `platform/notifications/subscriptions.ts:26`, `signup-sandbox/service.ts:774,803`, `signup-suite/service.ts:282`, `stats/service.ts:59`, `websites/api.ts:252`, `work/context.ts:110`, `workforce/service.ts:102,114`. Same change; the notification and
permission scans come first.

**Browser code that still asks for every project**: the top bar search fallback, the contacts app, the schedule and
the pickers call `PlatformAPI.projects.list`; `existingPlatformProjectsByMeasurementKey` and
`bonusDiagnosticsLoadProjects` in `portal/scripts/core.js` too. Where the change goes: `PlatformAPI.projects.listPage`
with a search or ids. The People list and the people pickers likewise still read `PlatformAPI.users.list`; the `users`
route already pages and searches (`limit`, `search`, `branch_ids`).

**Stages are filled from the loaded list.** A column's cards and counts come from the boards read and the projects
the page holds, so a long list is complete only when its last page has arrived (pages of 500 behind the first 200).
Where the change goes: the stage as a list tag written when a plan moves, a count grouped by tag, and a page per
column. The CRM's collections are built on the server from whole collections the same way (`crm/records.ts`).

**Search scans.** A search is `strpos` over `list_search` of the organization's rows (no trigram index; `pg_trgm`
is not installed on dev). Fine to tens of thousands of rows per organization.

**A numbered page far into a list** (`offset`) reads the index entries before it. Tiles asks for 25 at a time; a
continued list uses `after` and does not.

**The first list read of an organization after a release, or after the rule changes, writes its keys** (100
documents a statement). `scripts/backfill-list-keys.ts` does it ahead of time.

**Rows with exactly the same date.** One row that stands for several projects of one order is placed by its own
write time; the browser used the newest write among them. Same rows; the order can differ only among rows whose
dates are equal to the millisecond, and only for such rows.

**A changed project's order-mates.** After a `projects.changed` event a long list re-reads the projects named. If
the change made a different project of the same order the one that is listed, that one is picked up by the next
whole read.

**The empty-draft rule hides nothing.** A listed project always has a title ("New Project" when it has no other), so
`isDraftPlatformProject` is never true and `hide_drafts` removes no platform project. Kept as it is (the server key
copies the rule); deciding what a draft is belongs to the projects app.

## The customer portal reads every feedback request for its card

**Today.** `portalFeedbackRequest` in `feedback/service.ts`, which the customer portal payload calls once per portal
view to show the feedback card only after a request was sent there, lists the organization's whole `feedback_requests`
collection (`listFeedbackRequestRecords`) and keeps the rows of one project.

**Where the change goes.** Read the collection by `project_id` (a list key or an indexed column), or keep the
project's portal request id on a per-project record when the portal send is recorded.

**Why it can wait.** An organization asks for feedback at most once per project, so the collection grows with
finished projects (hundreds), and the read runs once per portal view, not on a timer.

## Schedule widget contact dates read the view and every contact

**Today.** The CRM overview's schedule widget asks for contact date automations in range
(`GET .../schedule-actions?view_id=&dates=<days>`, `upcomingContactDates` in `crm/scheduled-actions.ts`): when
the organization has a rule on a contact date, it reads the view's rows and every contact, then counts per day in code.
It runs once each time the widget loads.

**Where the change goes.** The same month-day index on contact dates as "Contact date rules read every contact", queried
for the range and joined to the view's contact ids.

**Why it can wait.** It runs only for organizations with a contact date rule, once per widget load, and reads what the
view's own query already reads.


## The scheduled action sweep reads a day of schedule per organization every minute

**Today.** `runDueActionEvents` (`scheduling/actions.ts`, [schedule events](architecture/schedule-events.md#action-events-and-layers))
runs each minute on the platform worker and, for every organization with a planned action, reads the schedule over the
last day and an hour through `readScheduleRange`. With the event index complete that is a small indexed read; before the
backfill (and on file storage) it reads every project of those organizations.

**Where the change goes.** A due-time column on the index rows for action events (or a per-organization next-due time
kept by the sweep), so organizations with nothing due are skipped without a read.

**Why it can wait.** Only organizations that planned an action are read, dev and production run the index, and the read
is the same range read the calendar uses.

## Payroll's Past list reads 100 runs with every payee

**Today.** Payroll › Pay runs › Past reads `payroll.batches.list` with `limit: 100`. Since GP-634 the list leaves out
each item's allocated earnings (`entries`, counted in `entry_count`; an opened run reads `payroll.batch.read`), which
was nearly all of its size, but it still carries every payee item of every run to show one row per run with a
people count. An organization paying a few hundred people weekly would bring the list back toward the publication
limit (100,000 nodes).

**Where the change goes.** Have Past page the runs (`batches` already has a paged `list`) or read headers with an item
count, as `payroll.dashboard`'s `history` does, and let an opened run read its items.

**Why it can wait.** Items are about twenty values each; the largest dev demo organization's 39 runs are a few
thousand nodes without their earnings.

## The FirstMate API rebuilds the person and checks the whole catalog on every call

**Today.** Every call with a connection key (`connectionCaller` in `api-access/keys.ts`) rebuilds its person's
authority with `backgroundAuthContext` (about 25 reads) and reads the organization policy, so a revoked permission
stops the next call. `firstmate_search` and `GET /v1/api/catalog` (`catalog` in `api-access/operations.ts`) then run
the discovery check for every matching operation (about 620 for an empty query).

**Where the change goes.** Keep a connection's authority for a few seconds, the way App Studio's `currentAuthOf`
does for checks that only take away, and keep the discovery result per person and catalog version.

**Why it can wait.** Calls are limited to 180 a minute per connection, a search returns 40 matches, and agents search
far less often than they read or act. Linked from docs/architecture/api-access.md.

## The workflows list reads each workflow's current version for its icon

**Today.** `GET /organizations/:orgId/workflows` reads every listed workflow's current version definition, the
organization's document types and its templates to work out each icon (`withWorkflowIcons` in
`documents/workflows/icon.ts`), and a workflow's history reads up to 24 version definitions for the icon each had.

**Where the change goes.** Record the definition's `icon` and its field kinds on the workflow row when it is published,
so the list reads only rows, and read the templates' `default_workflow_id` with a field read rather than whole templates.

**Why it can wait.** An organization has a dozen or so workflows, the reads run together, and the list is read when
Template Studio's Workflows tab opens. Linked from docs/architecture/document-thumbnails.md.

## Upcoming messages and the call queue read every open to-do and timer

**Today.** The Inbox's Upcoming filter (`comms/upcoming.ts`) reads all of an organization's waiting automation timers to
find the ones that send a text or an email. Reading the call queue (`comms/call-lists.ts`) reads the organization's open
to-dos made by people, to keep calls to make and their list entries in step.

**Where the change goes.** Record on a waiting timer which channel it sends on, and read by channel and due time. Keep
to-dos and entries in step from the to-do writer, and drop the pass on the read.

**Why it can wait.** An organization has at most a few thousand of either, Upcoming is read only while that filter is
open (every 30 seconds), and both are single indexed reads. Linked from docs/architecture/crm.md.

## Projected pay runs a sandbox for every payee and rule

**Today.** `projectOrganizationEarnings` (`payroll/pay-refresh.ts`) reads each source once and works out four payees at
a time, but starts one sandbox worker per payee and rule version. With 32 of them it takes about 2 seconds compiled.
`refreshOrganizationEarnings` goes one payee at a time and reads the sources again for each.

**Where the change goes.** Evaluate every payee's units of one rule version in one worker, and hand the refresh the
shared reads the projection uses (`projectionReads`).

**Why it can wait.** Projected totals fill in on their own after the People list is shown, and a refresh runs before a
draft or quietly behind a screen. Linked from docs/architecture/pay-rules.md.

## Statements, sales tax, reminders and bills read whole collections

**What happens.** `payments/receivable_lines.ts` reads every invoice, amount owed, payment, allocation and credit of the
organization for one customer's statement, the sales tax report and each hour's reminders. `listBills`, `paymentsOf` and
`filedReceipts` do the same for bills, payments made on them and receipts.

**Where the change goes.** Read them by project through list keys (`queryDocuments`, docs/architecture/paged-lists.md);
the sales tax report and reminders by issue and due date.

**Why it can wait.** An organization has hundreds of these, not hundreds of thousands, and reminders are off until
switched on. Linked from docs/architecture/payments.md.

## The click widgets load with the portal, and a video without a signed address is read whole for each range

**What happens.** `libraries/doc-widgets/slide-widgets.js` (about 53 KB gzipped) is on the page from the start, because
anything that draws a document may meet one of its widgets. Where storage gives no signed address,
`platform/media_send.ts` reads the whole file to answer each range a video asks for.

**Where the change goes.** Give the renderer a way to load a widget's file when it first meets an unknown one, and read
ranges from storage.

**Why it can wait.** The file is parsed once and does nothing until a widget is drawn, and on dev and production videos are
played from storage by a signed address. Linked from docs/architecture/presentation-visuals.md.
