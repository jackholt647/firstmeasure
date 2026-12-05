# Assignee location tracking

While someone is clocked in, the FirstMate phone app records where they go. Payroll › Timesheets shows each day as a
journey on a map, with stops, project arrivals, receipts and the actions they took. Jack asked for it on 2026-12-04,
after comparing us with Jobber. Jobber records a GPS pin only at actions (clock in and out, visit timers, notes,
completions). It shows a day's pins in a report and has no trail between them. Its live tracking needs vehicle
hardware.

The term is "assignee" ([assignees](assignees.md)). The word shown for a group comes from the organization's group
types, never a fixed word.

## Switches and who is recorded

- **Organization:** the capability `crew.location_tracking` ("Location Tracking", in the field app next to the time
  clock, which it needs). It is off until an organization turns it on. The map is part of Timesheets, so it shows
  with Payroll or with the Timesheets app (`apps.payroll` or `apps.timesheets`).
- **Person:** everyone who clocks in is included, except people listed in `excluded_user_ids` in the tracking
  settings (`GET/PUT /v1/payroll/organizations/:orgId/tracking/settings`, payroll managers).
- **Only while clocked in.** The server keeps a fix only inside one of that person's shifts, from clock in to clock
  out, with two minutes of grace at each end. It refuses everything else (`not_clocked_in`), whatever the phone sends.
  Breaks are recorded unless `record_breaks` is false.
- **The person knows.** The app shows an in-app indicator while recording. On Android a foreground-service
  notification shows for as long as the tracker runs. On iOS the system's blue location indicator shows. People can see
  their own day (`GET /v1/workforce/organizations/:orgId/crew/me/location-tracking/day`) and nobody else's.
- **Who sees others:** the Timesheets permission, `manage_payroll|manage_company_settings`, with Payroll or the
  Timesheets app on.
  Branch scope applies through `payeeScope`, as for Timesheets.

## Phone to server

The native app (`native/firstmate`, capability `locationTracking`; see its README) records adaptively. It samples
often while moving and rarely while still, with a distance filter, using the `sampling` values the server sends. It
queues fixes on the device and posts them in batches when online, even after the web view has closed:

- `GET /v1/workforce/organizations/:orgId/crew/me/location-tracking` answers what the phone should do now (`enabled`,
  `recording`, the open shift, `upload_url`, `sampling`). The clock action answer carries the same object as
  `tracking`, so the page starts or stops the tracker without a second call.
- `POST …/crew/me/location-points` takes at most 500 fixes and 256 KB per batch. It uses the session cookie and the
  CSRF header. The offline identity headers and an `fmo1-` idempotency key make retries safe
  ([offline](offline.md#server)). A fix is keyed by organization, person, device and time, so a resent batch stores
  nothing twice. Each batch carries the phone's permission report. It is stored when it changes and classified as
  `ok`, `foreground_only` (background denied), `denied`, `never_granted`, `services_off` or `no_app`.

No stream or socket is involved ([realtime](realtime.md)): batches are posted, and the map reads when opened.

## The day (`GET /v1/payroll/organizations/:orgId/tracking/day`)

`?date=YYYY-MM-DD&tz=<IANA>` covers everyone with a shift that day. Optional filters are `user_ids`, `group_ids`,
`branch_id` and `project_ids`. `?shift_id=` alone opens one person's day from a timesheet row. The pure rules are in
`public/v1/assignee-tracking/core.ts`:

1. **Cleaning.** Fixes worse than `max_accuracy_m` (default 100 m) are dropped. A fix is also dropped when reaching it
   from the last trusted one would need more than 70 m/s after allowing for both fixes' error. The day reports how
   many fixes were dropped and why.
2. **Stops.** A stop is staying within 75 m (plus accuracy) for at least 3 minutes. Time between sparse still fixes
   counts.
3. **Segments.** A stretch between stops is `drive` or `walk` by median speed and smoothed with an accuracy-weighted
   average. A stretch with only two fixes is drawn `straight`. When the phone said nothing for over 15 minutes, the
   segment is a `gap` and is drawn as such, never as a road.
4. **Roads.** The platform worker task `assignee-tracking-snap` snaps the drives of shifts that closed in the last two
   days with the Google Roads API, once each, and stores the result. The day view uses a stored snap (`method: "roads"`)
   and otherwise the smoothed line; it never calls a provider and never writes. If Google refuses the key, the task
   pauses for six hours, and `tracking.road_snapping` says so. Cost is about $10 per 1,000 requests of 100 points: a few
   requests per person per day.
5. **Projects.** The projects someone was assigned to that day come from the schedule. Their geofences (`geofence_m`,
   default 150 m, around the project's stored point; see `public/v1/projects/location.ts`) give arrival and
   leave times. The geofences of other located projects near the track count too. A clock-in naming a project counts
   as a visit even without breadcrumbs.
6. **Receipts.** A receipt the person captured belongs to the stop they were at, or had left less than 30 minutes
   before, at its printed purchase time, or at upload time when nothing is printed. That stop is then labelled with
   the vendor.
7. **Action points.** These are clock in and out and breaks (which carry the device's own fix), plus the person's work
   events: checklists, checklist items, photos, payments, visit steps and notes. Each is placed by the device's fix,
   else the nearest breadcrumb within 10 minutes, else the project. `located` says which.
8. **Colours.** Each group has a colour (`metadata.display_color` on the group, set with
   `PUT …/tracking/groups/:groupId/color`), else a distinct palette colour that is stable per group. Each member gets a
   close shade of it, so a group reads as one family.

## Visit timers

An appointment type says how its visits are timed, in `visit_timing` on its configuration
([appointment planning](appointment-planning.md)). The assistant sets it with `scheduling.appointment.configure`, like
any other preset field. Jack asked for this on 2026-12-04; it is Jobber's "location timers":

- `manual`, the default (absent means manual): the person presses I've arrived and Complete.
- `location`: the phone's location starts each person's timer when they arrive at the project and stops it when they
  leave.
- `both`: whichever comes first. A press never undoes what location recorded, and the other way round.

How it works (`public/v1/assignee-tracking/visit-timers.ts`):

- **Per person.** Each person on a visit has their own timer, `visit_state.timers[userId]` (`arrived_at`, `arrived_by`
  `location`/`person`, `arrived_point`, and the same for `left_*`). The members of a group arrive and leave on their own
  phones. A press of I've arrived or Complete fills the same timer (`crew_api.ts`, `pressedVisitTimer`).
- **When it runs.** After a phone's batch is stored, for that person, at most once a minute. It reads that person's
  visits from the schedule index (two hours either side of each appointment) and only for types that are not manual.
  It never fails an upload. It re-reads the person's fixes each time ([optimization backlog](../optimization-backlog.md)).
- **Arriving and leaving.** It uses the day view's geofence rules (`geofence_m` around the project's stored point).
  Arriving needs a minute inside. Leaving is known once the phone has been outside for five minutes, and is set to the
  last fix inside. Times are when it happened, not when the batch arrived.
- **The visit's workflow.** The first arrival moves the visit past On my way and I've arrived, as pressing would. It
  does not text the customer, and it records `project.event.started` with the key a press uses, so a press afterwards
  adds nothing. Leaving stops the timer and does not complete the visit: completing still runs the workflow's own steps.
- **Choosing.** When two or more of the person's visits that have not started share the project at that time, none
  starts by location. They choose by pressing I've arrived on the one they are doing, and location then stops that one.
- **Needs background location.** Without it (`foreground_only` and the other permission states above), nothing
  arrives while the app is closed. Use `both` where phones may not allow it.

The day view shows each timer as a waypoint (`visit_start` and `visit_stop`, `automatic` when location set it, placed at
the fix that set it) and lists them per person as `visit_timers` with their duration. The writes go through
`updateProjectData` inside `withChangeSource({ kind: "automation", tool: "visit_timer_location" })`, so project history
tells them apart from presses.

## The map in Timesheets

The map viewer is `public/libraries/apps/payroll/journey-map.js`; `journey-map-timesheets.js` joins Timesheets through its extension hook
([timesheets](timesheets.md), "Extending"), never by editing `payroll/app.js`. It adds a Map view and a map button on
each shift for managers while the switch is on (the view's `available`; it calls the hook's `refresh()` when capabilities
load). A shift's button opens the Map on that shift (`showView('map', { shiftId })`). That file loads at start (Payroll
draws Timesheets from a start file, so no bundle is loaded when it opens); the viewer waits and is loaded with
`FirstMateEmbeddableApps.need('FirstMateJourneyMap')` when a map opens ([lazy apps](lazy-apps.md)). A day with nothing to draw opens on the
day's `area`, the median of the organization's located projects (`workArea`), not the whole map.

The same day is published as data `assignee-tracking.day` (`publication.ts`), so pay rules, stats and agents can read
time on site or miles between projects.

## Storage and retention

`assignee-tracking.sqlite` / Postgres store `assignee-tracking` (`store.ts`) holds these tables:

- points (one row per fix)
- status reports (one per change)
- settings
- snapped drives

Bump `schemaVersion` when adding a column. The daily worker task `assignee-tracking-retention` deletes points and
snaps older than `retention_days` (default 90, 7–730). Billing › Storage counts the points as "Location history", at
about 120 bytes per fix.

## Tests

Run `public/v1/tests/assignee-tracking.test.ts` for changes here. It covers the journey rules, time zones, snapping,
and the routes end to end: recording only while clocked in, permission states, the manager and own views, the off
switch and settings. `public/v1/tests/assignee-tracking-visit-timers.test.ts` covers visit timers: the rules, and a
visit started and stopped through the phone's upload. Native and viewer tests are listed in `native/firstmate/README.md` and the payroll journey map's
browser test.
