# Schedule events: resources, parents and children, overlap

Read this before changing what a schedule event stores, who or what it is
assigned to, how events relate to each other, or how double-booking is checked.
The code is `public/v1/scheduling/` (`event-model.ts`, `placement.ts`,
`occupancy.ts`, `roster.ts`); the project event write in `platform/api.ts` and the floating
calendar event write call into it.

## An event

An event is one time range plus the resources it uses for that whole range.
Project events live in `project.events[]`; events with no project live in the
`calendar_events` collection. Both have the same shape. Those documents are the
store; reads by time go through [the event index](#the-event-index).

Anything that needs a different range from its event is a **child event**. A
resource never carries its own dates.

## Resources: one list

`resource_refs` is the only place an event says which crews, companies and
equipment it uses.

```json
{ "kind": "resource_group", "id": "rg_1", "name": "North team", "role": "crew", "unit_id": "unit_2" }
{ "kind": "equipment_type", "id": "lift", "name": "Boom lift", "role": "equipment", "quantity": 2 }
```

| Field | Meaning |
|---|---|
| `kind` | `organization_user`, `resource_group`, `organization_connection` (the three assignee types), `equipment_unit`, `equipment_type` |
| `id`, `name` | The resource. `name` is a display copy. |
| `role` | `crew` for an assignee, `equipment`, or `operator` (a person running equipment). Defaults from `kind`. |
| `unit_id` | Optional. The unit inside the assignee that does the work (see [assignees](assignees.md)). |
| `quantity` | Equipment only. |

The first assignee in the list is the primary one. `eventAssignees(event)`,
`eventEquipment(event)` and `eventAssigneeKeys(event)` in `event-model.ts` are
how server code reads the list; do not read the array by hand.

People attached to an event through `assigned_user_ids` (the sales appointment
path) are still stored there. Readers that need everyone on an event use
`eventAssigneeKeys`, which includes them.

These fields no longer exist on events and must not be written or read:
`work_resource_ref`, `assigned_resource_kind`, `assigned_resource_id`,
`assigned_resource_name`, `resource_id`, `resource_name`, `assigned_crew_id`,
`assigned_crew_ids`, `assigned_crew_name`, `assigned_crew`, `crew_id`,
`crew_name`, and `start_at` / `end_at` on a `resource_refs` entry.

## Link to a list

An event made for a material, labor or equipment list carries
`scope_resource_list_id`, `resource_type` and `list_title`. A list may have more than one
event (two deliveries of one material list): each carries a `list_part_id`, and
the first has an empty one. The list records its first event in `schedule` and
the others under `schedule.parts`. `material_list_id`, `labor_list_id` and
`equipment_list_id` no longer exist, and the same values are no longer copied
into `event.metadata`.

A labor list's own assignment is `list.assignment.work_resource_ref`
(`{ kind, id, name }`) plus `list.assignment.unit_id`. The `crew_id`,
`crew_name` and `resource_kind` copies beside it no longer exist.

## Parents and children

An event may name a parent with `parent_event_id`. The parent drives the child.
There is one relation and it nests: a span for a piece of work, the
installation under it, an equipment reservation under the installation.

- A **span** is an event of `kind: "schedule_group"`. It has its own range, set
  by whoever schedules the work. Its range is not derived from its children.
  Scope templates create one per scope piece and group (`schedule.group_id`).
  A list the scope did not create (a signed document's material set, or a work
  order or equipment list made in the Project tab) has no `schedule.group_id`;
  when its event is ensured, `scopeScheduleFallback` in `materials/storage.ts`
  takes the grouping (group, title, colour, length, placement, never event types)
  that the project's scope defines for that kind of list, so every list of the
  job still sits under one span. The scope is the project's work plans, then the
  scope templates named by the documents that published its material
  (`params.scope_items`, `metadata.on_signed_scope_template_ids`), so a signed
  document whose production plan never started still groups its job. A material
  set whose scope delivers in parts (`scopeDeliveryParts`: one part per material
  list definition, lines matched by that definition's selector, such as dry-in
  and shingles) gets one delivery event per part (`list_part_id`), each with its
  definition's placement; its single unscheduled delivery is then removed. A list
  made without a name keeps none, and is shown by its kind (Work order,
  Equipment), never as "Materials". A saved copy of a preset that predates
  placements takes, list by list, only the schedule fields it lacks (group,
  title, placement) from the preset as it is now (`withPresetSchedule`), so its
  deliveries and work order are placed when the job is. A job a scope defines
  and its scope's items are taken off the calendar with Unschedule, never
  deleted from the Project tab's schedule, so they wait to be placed again. A project whose plans define the
  grouping in more than one template is ambiguous and is left ungrouped. The
  Project tab's Schedule button ensures every list's event first and places the
  span it finds; only with no span does it offer to schedule each list by hand.
  A list's `schedule.group_duration` (an amount, reading `measurements.<key>`)
  gives an unscheduled span the length it should run, as `duration_minutes`.
- A child stores a `placement`: where it sits relative to its parent.

```json
{ "anchor": "start", "offset": { "value": -1, "unit": "business_day" }, "duration": { "value": 1, "unit": "day" }, "all_day": true }
{ "anchor": "span" }
```

| Field | Meaning |
|---|---|
| `anchor` | `start`: measured from the parent's start. `end`: measured from the parent's end. `span`: the child covers the parent's whole range. |
| `offset` | `{ value | expression, unit, adjust? }`. Units: `minute`, `hour`, `day`, `business_day`, `week`. `adjust: { calendar: "business_day", direction: "previous" | "next" }` moves a weekend result to a weekday. |
| `duration` | Same shape as `offset`. Left out, the child keeps the length it has. |
| `all_day` | Whether the child occupies whole days. |
| `manual` | Set by the server when someone moved the child by hand. |

An `expression` is `{ operator, left, right }` / `{ operator, operands }` over
numbers and `{ ref }` paths. The paths are `parent.duration.days`,
`parent.duration.minutes` and `measurements.<key>`. Operators: `add`,
`subtract`, `multiply`, `divide`, `floor`, `ceil`, `round`, `min`, `max`,
`coalesce`.

Rules, enforced in the project event write (`placeChildren` in `placement.ts`):

- **Saving a parent with a new range re-places its children**, and theirs. A
  child whose parent is unscheduled is unscheduled.
- **Locked and completed children never move.** They are returned in
  `blocked_children` so the caller can say they are now out of place.
- **Moving a child by hand rewrites its placement** as a fixed offset from its
  parent (`manual: true`), so it keeps that position when the parent moves. A
  hand-moved child of a `span` anchor stops stretching with the parent. A child
  saved with a range and no placement gets one the same way.
- **A placement sent without a range places the child** against its parent as
  it is now.
- A child sent `placement: null` has none and does not follow its parent.
- Deleting a parent leaves its children on the project with no parent.
- Day arithmetic uses the organization's timezone.

A child is a full event. It keeps every field and its events are still emitted
(`project.event_scheduled` carries `parent_event_id`). What differs is the
default behaviour: a child is not a customer appointment. It is not sent for
confirmation, not offered for customer rescheduling and not shown to the
customer unless it says so itself (`confirmation.required`, `customer_visible`).

`depends_on` links between events are a separate thing: ordering between
siblings, cascaded by the schedule views. They are unchanged.

## Overlap

`assessAssigneeOverlap` (`occupancy.ts`) answers "is this assignee already
booked during this range?" from events and nothing else. It is the only
availability answer; a commitment says what was handed over and for what pay,
not when anyone is free.

- Two events overlap when their ranges intersect and they share an assignee.
  Two all-day events on the same day overlap.
- **Family is ignored.** An event never conflicts with its own ancestors or
  descendants.
- **Capacity comes from the assignee's units.** An assignee with no units does
  one job at a time. With units, it can hold as many overlapping events as it
  has units that have no units under them. An event that names a `unit_id`
  conflicts with another event naming the same unit.
- Cancelled and unscheduled events hold nothing.

What happens on an overlap is a setting, not a rule:

| Setting | Where | Values |
|---|---|---|
| Organization default | branch `scheduling` module, `assignee_overlap` | `warn` (default), `block`, `allow` |
| One assignee | `assignee_scheduling_settings` collection, `overlap` | `inherit` (default), `warn`, `block`, `allow` |

`warn` saves the event and returns the overlaps in `assignee_conflicts`.
`block` refuses the save with `409 assignee_conflict`. `allow` skips the check.
The write also checks every child it re-placed, so one response covers the
whole move. `POST .../schedule/overlap-check` runs the same check on a draft
without saving.

Equipment has its own check with the same modes (`equipment/service.ts`): it is
about units and pooled quantities, not people.

## Appointment slots

Offering times to book (`appointments/availability.ts`) is the overlap rule
above turned around: which assignees are free for each slot of a range, with
working hours, buffers, holds, travel and reserved capacity. When an assignee
works is availability ([assignee base](assignee-base.md#availability)): the
preparation loads every entry once (`loadAvailabilityContext`) and a slot is
offered only when it lies wholly inside the assignee's available time.
`resource_availability["<kind>:<id>"]` in the scheduling settings keeps only
booking settings (enabled, buffer, travel, overlap). It is one engine
in two steps (GP-471):

- `prepareAppointmentAvailability` reads everything once: settings, the event
  type and its policy, the assignees (without their access profiles) with
  their rules and capacity, every scheduled event indexed by assignee, and the
  active holds. It holds no dates.
- `evaluateAppointmentAvailability(prepared, { start_date, end_date })` is
  pure computation over a range. Only events and holds that overlap the range
  count, exactly as when that range is read on its own, so evaluating each day
  of a month from one preparation gives the slots of one request per day.

`appointmentAvailability` is the two together, used by every caller that wants
one range (rescheduling, the customer portal, comms flows, the published
`scheduling.availability` action). The New appointment dialog's calendar asks
`POST /v1/appointments/organizations/:orgId/preview/days` for a whole month
(`requests: [{ date, duration_days? }]`, at most 100): one catalog read, one
preparation, every date evaluated (`previewAppointmentDays`); `/preview` is the
same with one date. The browser picker (`appointment-booking/availability.js`)
uses it through `loadAvailabilityDays` and falls back to one date at a time
when a host has no batch call. Any change to slot rules goes in the evaluation
step and must keep a range and its days equal: `tests/appointment-booking.test.ts`
checks `/preview/days` against `/preview` date by date.

## The event index

"What is scheduled in this range" must not cost a read of every project. On
PostgreSQL every stored event also has a row in `platform_schedule_events`, and
every assignee on an event that holds a range has a row in
`platform_schedule_event_resources`. The code is `scheduling/event-index.ts`
(what a document contributes, pure), `event-index-postgres.ts` (tables, writes,
reads) and `event-store.ts` (what readers call).

- **The documents stay the store.** `project.events[]` and `calendar_events`
  are still what every writer writes and what a project read returns. A row is
  a copy of the stored event plus the columns range reads filter on.
- **One writer, one transaction.** The storage layer writes the rows inside the
  transaction that writes the project or calendar event document
  (`upsertDocument` and `deleteDocument` in `platform/storage_postgres.ts` call
  `syncScheduleIndex`). No domain writer knows the index exists, so the project
  event write, placement, recurrence, equipment downtime, merges and deletes
  cannot leave it behind, and history, rules and realtime events fire exactly
  as before. Never write the tables from anywhere else. A save that leaves a
  project's events and its `title`, `customer_name` and `address` as they were
  runs no index statement.
- **Readers ask `scheduleSources(orgId, query)`.** It returns the documents a
  reader used to list, cut down to the events in the range (optionally only
  those naming given assignees, plus events named outright), in `listDocuments`
  order with each project's events in stored order. The reader loops over them
  and applies its own rules exactly as it does to a whole read, so the index
  only has to return at least the events those rules keep. A row's range is
  the widest any reader gives the event (`looseEventWindow`: equipment still
  honours a legacy `start` / `end`), never narrower.
- **Until the backfill is recorded, nothing changes.** `scheduleSources` reads
  the documents whole, as before, until the platform configuration
  `schedule_events_index` records a completed backfill for
  `SCHEDULE_INDEX_VERSION`; local file storage always does. A change to how a
  row is derived bumps the version, and readers go back to the documents until
  the backfill is run again.
- **Range reads look back a bounded time.** An event that holds at most 31 days
  (`SCHEDULE_INDEX_LONG_MS`) is found by when it starts, between the range's
  end and 31 days before its start; the few longer ones have an index of their
  own. Do not replace this with "ends after the range starts" alone: that walks
  a company's whole history.

Readers on the index: `assessAssigneeOverlap`, `readEventRosters`
(`schedule-roster.events`), the assignee base's `scheduledWork`, the equipment
booking reads (`scheduledEquipmentEvents`) and the calendar range read below.
Saving an event reads the events that can conflict with it and no project but
its own.

`GET /v1/platform/organizations/:orgId/schedule/events?from=&until=` (at most
400 days) returns `{ indexed, projects: [{ id, data: { title, customer_name,
address, events } }], calendar_events: [{ id, data }] }`: every event that
holds part of the range, grouped as it is stored. Unscheduled and cancelled
events hold no range and are not in it. The Scheduling app does not use it yet
([optimization backlog](../optimization-backlog.md#the-scheduling-app-downloads-every-project)).

`scripts/backfill-schedule-events.ts` fills the index from the documents,
rewriting only rows that differ, and records it complete; `--verify` compares
every row with its document and changes nothing (`verifyScheduleIndex`),
`--clear` sends readers back to the documents. Run the backfill after every
process is on a release that writes the index, and `--clear` before rolling
back to one that does not. An organization copy rebuilds its own rows.

## What a write returns

`POST /v1/platform/organizations/:orgId/projects/:projectId/events` returns,
beside `event` and `project`:

| Field | Meaning |
|---|---|
| `related_events` | Children the save re-placed, in their new state. |
| `blocked_children` | Locked or finished children that did not move. |
| `assignee_conflicts` | Overlaps found for the event and for every re-placed child. Each is `{ event_id, assignee: { kind, id, name, unit_id? }, reason: "overlap" | "unit" | "person", capacity, via?, conflicts: [{ event_id, project_id, project_title, title, start_at, end_at, unit_id? }] }`. |
| `equipment_conflicts`, `equipment_operator_warnings` | As before. |

`POST /v1/platform/organizations/:orgId/schedule/overlap-check` takes
`{ project_id?, event }` (a draft, saved or not) and returns
`{ mode, assignee_conflicts }` without saving.

## Roster and warnings

Scheduling reads the assignee base's roster and its check
([assignee base](assignee-base.md#assignment-and-roster)), so who is actually on
an event, unmet staffing requirements and conflicts come from one answer. The
code is `scheduling/roster.ts`, published as `schedule-roster.events`
(`scheduling/publication.ts`, `view_schedule`).

The answer is **derived and read-only**: it is returned beside the events and
never written into them. A page keeps it by event (`PlatformScheduleView.roster`)
and does not put it on the event objects it saves.

- **The assignment** is built from the event's `resource_refs` and
  `assigned_user_ids` with `assignmentFromEvent` (an entry's `op`, `from` and
  `until` are honoured if a writer ever stores them). Equipment is skipped.
- **The roster** is the assignee base's: the people the groups and named people
  put on the event over its range, minus removals and anyone off: blocks and
  time outside their working hours, from the one availability resolver
  ([assignee base](assignee-base.md#availability)). A person in two of the event's groups is
  one person. An outside company is one party.
- **The check** adds the standing staffing requirements of every group on the
  event to the event's own `staffing_requirements` and those of the scope piece
  it was made for (`scope.pieces[].staffing_requirements`).
- **Other work** is every scheduled event in the window the asked-for events
  cover, minus the event's own family. Its people are other work's own
  rosters, so a member of crew A on this event and of crew B on another is seen.
- **Overlap stays `assessAssigneeOverlap`.** It is fed the roster's people
  conflicts (`rosterOverlaps` on a subject). Where the other event names one of
  the assignees that put the person here, the assignee check answers, with its
  units, and the person is not reported again. The rest are reported once per
  person as `reason: "person"`, with `via`. What an overlap does is still the
  organization's and the assignee's setting (a person's own setting, or the
  default), carried as `mode`.
- **Writes check it too.** The project event save, the calendar event save and
  `POST .../schedule/overlap-check` read the roster of the event as it would be
  saved, with the events under it (`rosterForWrite` in `platform/api.ts`). They
  return `roster_warnings` and add the person conflicts to
  `assignee_conflicts`. A person double-booked through another assignee whose
  setting is `block` refuses the save (`assignee_conflict`, with the warnings in
  its details), unless the event's `accepted_roster_warnings` names that
  warning; every other roster warning only warns.
- **Branch scope.** Only assignees in the reader's branches are considered
  ([branches](branches.md#access-the-branch-scope-rule)): an entry naming one
  outside them is left out of the event's assignment and of other work's. The
  members of a group the reader can see are shown, as the group's directory row
  shows them.

`schedule-roster.events` takes `{ events?: [{ project_id?, event_id }], draft?: { project_id?, event }, include_children? }`.
`events` are saved events (a calendar event with no project leaves out
`project_id`); their children come with them unless `include_children` is
false. `draft` is an event being placed, as it would be saved: it replaces the
stored copy, its children are re-placed against it as the save would place
them, and they come back with `draft: true`. At most 200 events per read.

Each event returns:

| Field | Meaning |
|---|---|
| `window` | The range it holds, or null (unscheduled, cancelled). |
| `roster` | `people` (`id`, `user_id`, `name`, `via`, `whole_window`, `present`), `parties`, `absent`, `count`, `party_count`, `min_count`, `max_count`, and `days`: who is on it each local day (`date`, `person_ids`, `party_ids`). Null when it names no one and has no staffing requirement. |
| `staffing_requirements` | Each one checked, met or not, as the check returns it. |
| `warnings` | `{ id, kind, message, accepted, mode, intervals, person_id?, assignee_id?, staffing_requirement_id? }`. Kinds: `staffing_requirement_unmet`, `double_booked` (a person through different assignees), `assignee_overlap` (an assignee over its capacity), `unavailable`, `missing_member` (a member who is no longer active), `unknown_assignee`, `nobody_assigned`. Ids listed in the event's `accepted_roster_warnings` come back `accepted`. |
| `assignee_conflicts` | The overlap check's own answer for the event, including `reason: "person"`. |

**Warnings warn; one can block a save.** The `schedule-roster.events` read
never refuses anything. On a write every roster warning only warns, except a
person double-booked through another assignee whose overlap setting is `block`
and whose warning is not accepted (see **Writes check it too** above). The
assignee overlap check applies `block` to the named assignees as before.

**Where they show.** The project schedule panel, the Scheduling app and every
view of `PlatformScheduleView` (range views, resource views, the day team grid
and the timeline) draw, on each event, the people as faces with a count and a
small badge whose tooltip lists the warnings; only titles are on the chip. A
one-line chip shows the count and the badge icon; a timed chip gives the faces a
line of their own. While placing, the draft chip and the placement banner show
the draft's warnings as the save would find them.

## Action events and layers

Not every event is work. A **schedule layer** (config library kind `schedule_layer`, entries
`sales` and `marketing`) groups event types such as "Text the leads" or "Social media post", each
with a colour, an automation mark (its icon), the action it runs (`text`, `email`, `todo`, `post`)
and who it may reach (`view`, `project`, `none`). Change them on dev with the config library CLI.
An organization may limit a layer to departments (`PUT /v1/crm/organizations/:orgId/schedule-layers/:layerId`,
company settings); its events then carry those `department_ids`, so the ordinary department rule
decides who sees them.

In Scheduling each layer is a row of the header's one **Show** menu, under the departments (GP-679: a filter is
never a header button of its own, and the header never wraps), offered only while one of its events is on the schedule, on until the person turns it off; what is off is kept in
their own scheduling preferences (`preferences.scheduling.hidden_layers`, on the server, like the
department chips), so it follows them to every device.

An **action event** is an ordinary event of such a type: in `calendar_events` when it reaches a
view's rows or no one, in `project.events` when it is for one lead. It carries
`event_type_default_id` (the type), `schedule_layer`, `kind: "scheduled_action"`, its colour and
`action_ref: { id, action, paused }`. **What runs is not on the event**: `action_ref.id` names a
`schedule_actions` row (the list action, its input, its audience and who planned it), written only
by `scheduling/actions.ts`. Moving or deleting the event anywhere (Scheduling, a drag, Google)
moves or cancels the run; no event edit can change what is sent or as whom.

- **Repeating** is the event model's recurrence: a `recurrence_series` whose template carries the
  `action_ref`; each occurrence is a concrete event, kept on the schedule 400 days ahead by the
  sweep. Moving one occurrence is an exception on that event only.
- **Running**: the platform worker's minute sweep (`runDueActionEvents`) reads, for each
  organization with planned actions, the schedule over the last day and an hour (the event index),
  and runs each due action event once ([optimization backlog](../optimization-backlog.md#the-scheduled-action-sweep-reads-a-day-of-schedule-per-organization-every-minute)): a claim per event id (`schedule_action_runs`), then the list
  action's unattended path as the planner, with their access as it is then
  (`crm/scheduled-actions.ts`). The run is written on the event (`action_run`). An event more than a
  day late is skipped, never sent. A `post` has no social connection yet: its planner gets a to-do
  with the post's text.
- **A prepared blast** (audience `{ kind: "broadcast", channel: "sms" | "email", run_id }`, types
  `marketing_text` and `marketing_email`): the text or email blast is prepared and held as a draft by
  its writer (`comms/blast.ts`), which never gets a time of its own; the event is its only clock. At
  the event's time the sweep starts the draft with `launchPreparedBlast` as the planner (the writer's
  start checks them again; the draft's own status makes a second start a no-op), and deleting the
  action abandons the draft with `abandonPreparedBlast`. A blast never repeats and its audience never
  changes.
- Who may plan or change one: what running it by hand needs, plus company settings for a shared
  view and managing the project for one lead; only the planner or someone with company settings
  changes or deletes it.

## The time zone scheduled work is shown in

Scheduled work is shown and placed in the company's time zone, not the viewer's: a 7 AM job is at 7 AM for everyone.
The zone is `configuredOrganizationTimezone` (the branch's scheduling zone, else the organization's), given to pages as
`time_zone` on `/me`. A company with none set uses each person's device, as before. While the two differ the calendar's
corner names the zone ("EST").

In the browser, `platform-scheduling/company-time.js` has a `Date` (and `Intl`) whose "local" is that zone. A screen that
shows or places scheduled work declares it first thing, and then uses ordinary local date code:

```js
const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
```

Never compare its local fields with those of a plain `Date`. `loadBranchConfig` waits for the zone, so a schedule is
never drawn in the wrong one. Other screens (messages, activity times) keep the device's time. Run
`tests/company-time.test.mjs` and `tests/schedule-company-time-browser.test.mjs` for changes here.

## Google Calendar

A person's events can be kept in step with a Google calendar, both ways; edits from Google come in through the
writers above as that person. See [Google Calendar sync](google-calendar-sync.md).

## Not built

No screen lets someone accept a roster warning: a save keeps
`accepted_roster_warnings` when the caller sends it, and the schedule view
carries it with the event. Working hours are applied
when offering appointment slots, not when checking an overlap. A committed labor
list does not learn that its event moved. `assigned_user_ids` is still a second
place people are named. The roster read loads the assignee directory once per
event ([optimization backlog](../optimization-backlog.md#schedule-roster-loads-the-assignee-directory-once-per-event)),
and preparing appointment slots still reads every project's events, once per
request ([optimization backlog](../optimization-backlog.md#appointment-slots-read-every-projects-events)).

Run `tests/schedule-events.test.ts`, `tests/scheduling-event-writes.test.ts`,
`tests/schedule-roster.test.ts` and `tests/schedule-roster-browser.test.mjs`
for changes here, and
`node tests/run-embedded-postgres.mjs tests/schedule-event-index-postgres.test.ts`
for changes to the event index or to a reader on it.
