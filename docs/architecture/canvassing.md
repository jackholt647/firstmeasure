# Canvassing

Door-to-door canvassing: reps knock doors, record what happened, set appointments at the door and turn good doors
into leads. It is the Canvassing app (`portal.canvassing`, organization switch `canvassing.app`). It is not a
separate product: a door's lead is an ordinary lead (`receiveLead`), its appointment an ordinary schedule event, its
people ordinary contacts, and a canvasser's pay ordinary pay rules (GP-640).

## Words

| Word | Meaning |
| --- | --- |
| **door** | One address on the map (a house, a unit). One record per address, ever: knocking it again adds a knock. |
| **knock** | One visit to a door by one rep: who, when, the outcome, where the rep stood, a note. Append-only. |
| **outcome** | What happened at a knock (Not home, Not interested, Follow up, Appointment set, ...). Data. |
| **door-knocking list** | Leads to knock, given to a person or a group (optionally for a day and a territory): each lead is a door, in walking order, ticked off by a knock. Made from the CRM's list action `door_knocking_list`. |
| **lead door / cold door** | A knock on a door that was already a lead's house (`door_kind: "lead"`) against a knock on a house that was no lead (`"cold"`). |
| **territory** | A polygon on the map assigned to assignees. `kind: "turf"` is where to knock; `kind: "no_knock"` is an area nobody knocks (a no-solicitation town, a gated estate). |

"Pin" is the old word: the old pin store is read once per branch and turned into doors and knocks (below).

## Storage

`public/v1/canvassing/store.ts`, an `openSqlStore` store (`id: "canvassing"`; SQLite locally and in tests,
PostgreSQL on dev and production), tables:

- `canvassing_doors` — `organization_id, id, branch_id, lat, lng, address, address_key, place_id, territory_id,
  outcome_id, outcome_at, knock_count, last_knock_user_id, revisit_after, do_not_knock, contact_ids_json,
  project_id, department_ids_json, notes, created_by, created_at, updated_at, archived_at, revision`.
  Indexes: `(organization_id, branch_id, lat, lng)` (the map asks for one area), `(organization_id, address_key)`
  (one door per address), `(organization_id, territory_id)`.
- `canvassing_knocks` — `organization_id, id, door_id, branch_id, user_id, at, outcome_id, note, contact_id,
  event_id, device_lat, device_lng, device_accuracy_m, distance_m, idempotency_key, created_at`. Unique
  `(organization_id, idempotency_key)`: a knock sent twice (offline replay) is one knock. Indexes
  `(organization_id, door_id, at)`, `(organization_id, user_id, at)`, `(organization_id, at)`. Also `list_id` (the
  door-knocking list the knock ticked off) and `lead_project_id` (the lead the door already was; empty for a cold knock).
- `canvassing_territories` — `organization_id, id, branch_id, kind, name, color, polygon_json, min_lat, min_lng,
  max_lat, max_lng, assignee_refs_json, starts_on, ends_on, status, created_by, created_at, updated_at, revision`.
- `canvassing_imports` — `organization_id, branch_id, imported_at, pins` (the old pins were read for this branch).
- `canvassing_lists` — `organization_id, id, branch_id, name, assignee_refs_json, scheduled_on, territory_id, status
  (open, archived), source_json (the action and the CRM scope it came from), created_by, created_at, updated_at, revision`.
- `canvassing_list_entries` — `organization_id, list_id, door_id, position, project_id, contact_id, label, state
  (pending, knocked, skipped), knock_id, outcome_id, knocked_at, knocked_by, added_at`; one row per door and list.

`address_key` is the lowercased address with punctuation and repeated spaces removed, or `@lat,lng` rounded to
5 places (about a metre) when there is no address. A door is found by id; a tap on the map is the branch's door with
the same `place_id` or `address_key` only when that door is within `SAME_DOOR_METRES` (12 m) of the tap, the nearest
one. A looked-up address is often the neighbour's (several houses share one), so a match further away is another
house: it gets its own door where it was tapped, and no door ever moves to where its address is thought to be
(GP-640). A door-knocking list places a lead's door by its address alone (`findDoorRow`). Doors are never deleted:
archiving (`archived_at`) hides one.

The door's `outcome_id`, `outcome_at`, `knock_count` and `last_knock_user_id` are the latest knock's, written in the
same transaction as the knock. A door's `revisit_after` is the knock date plus the outcome's `revisit_days`.

## Outcomes are data

Config library kind `canvassing_outcomes`, one entry `default`:

```json
{ "outcomes": [
  { "id": "not_home", "label": "Not home", "color": "#f59e0b", "icon": "fa-door-closed", "order": 10,
    "contact": false, "lead_eligible": false, "revisit_days": 2 },
  { "id": "not_interested", "label": "Not interested", "color": "#64748b", "icon": "fa-thumbs-down", "order": 20,
    "contact": true, "lead_eligible": false, "revisit_days": 90 },
  { "id": "follow_up", "label": "Follow up", "color": "#8b5cf6", "icon": "fa-clock", "order": 30,
    "contact": true, "lead_eligible": true, "revisit_days": 3 },
  { "id": "appointment_set", "label": "Appointment set", "color": "#16a34a", "icon": "fa-calendar-check",
    "order": 40, "contact": true, "lead_eligible": true, "appointment": true },
  { "id": "do_not_knock", "label": "Do not knock", "color": "#991b1b", "icon": "fa-ban", "order": 90,
    "contact": true, "do_not_knock": true }
] }
```

`contact`: a conversation happened (contact rate). `lead_eligible`: the door can become a lead. `appointment`: the
outcome is set by booking an appointment, not picked by hand. `do_not_knock`: sets the door's `do_not_knock`.
`revisit_days`: the door is due again after that many days. `tags` (optional, up to 12, 30 characters each): the
organization's own words for the outcome; they change nothing by themselves and travel on `canvassing.knock.recorded`
as `outcome_tags`, so rules can match them. An organization's own list is the branch module `canvassing`
(`data.outcomes`), only when it changed it; otherwise the library entry is used live. Reading settings never writes.
Canvassing is on wherever the organization's app flag `canvassing.app` is: there is no per-branch switch (an old
`enabled` in the module is ignored and dropped on the next save, GP-656; `settings.enabled` is always true).
`appointment_type_ids` (module, optional): the appointment types (appointment preset ids from
`PlatformAPI.appointments.catalog`) a rep may book at a door, as picked: every type picked is every type, and a saved
list names at least one (an empty list is refused; `null` goes back to the default). A branch that never saved one gets
its sales appointment types (`isSalesPreset` in `appointments/sales-team.ts`: a sales kind's id or the
`sales_appointment` event type), or every type when it has none (GP-661). `GET /config` answers the resolved list in
`settings.appointment_type_ids`, with `settings.appointment_types_default` true while it is the default, so Settings
shows those chips picked. The booking dialog opened from a door offers only those, and goes straight to the one when
there is one.

Canvassing settings (`settings.js`) draws each outcome as one line (drag grip on its left edge, label, colour, icon
menu, ⋯ menu with Delete) with its tags under it: the four flags above are the behaviour tags (Conversation, Can
become a lead, Requires appointment, Do not knock again, marked with a bolt), the rest are the organization's own.

## Routes

`public/v1/canvassing/api.ts`, under `/v1/canvassing/organizations/:orgId`. Every route requires a signed-in
session of that organization and the app (`requirePlatformAuth({ app: ["portal.canvassing"] })`), the
organization switch (`canvassing.app`). Writes need CSRF. The branch is `branch_id` (query or body), default
`default`. Department filters apply to doors as to every other resource.

| Route | Who | What |
| --- | --- | --- |
| `GET /config` | app | `{ outcomes, settings: { enabled, appointment_type_ids, appointment_types_default }, you: { user_id, can_manage, can_configure } }` |
| `PUT /config` | `manage_company_settings` | `{ outcomes?, appointment_type_ids? }` → the branch module |
| `GET /doors?bbox=s,w,n,e` | app | doors in the area, max 2,000 (`truncated: true` past that); filters `outcome`, `user`, `territory_id`, `since`, `due=1` (revisit due), `include_archived=1` (managers) |
| `GET /doors/:id` | app | `{ door, knocks, appointment }` (latest 100 knocks, newest first; `appointment` is the event the newest knock with an `event_id` booked, as it stands on the door's project: `{ event_id, project_id, start_at, end_at, all_day, status, title }`, or null) |
| `POST /knocks` | app | `{ door_id? , door?: { lat, lng, address, place_id }, outcome_id, note?, contact?: { name, phone, email }, device?: { lat, lng, accuracy_m }, at?, idempotency_key }` → `{ door, knock, duplicate }`; finds or makes the door |
| `POST /doors` | app | `{ door: { lat, lng, address?, place_id? } }` → `{ door, created }` (201 when made): the door at that spot, found as a knock finds it or made there with no knock; the app saves a door this way before booking an appointment at it |
| `PATCH /doors/:id` | the door's creator or `manage_canvassing` | `{ address?, notes?, do_not_knock?, revisit_after?, contact?: { name, phone, email }, expected_revision? }`; empty strings clear; a contact is matched or made and linked (`contact_id` in the answer) |
| `DELETE /doors/:id` | `manage_canvassing` | archives |
| `POST /doors/:id/promote` | app | the door becomes a lead through `receiveLead` (one lead per door; again answers the same project, `duplicate: true`) |
| `GET /territories` | app | `{ territories }` (the branch's active ones; `status=all` for managers) |
| `POST /territories`, `PATCH /territories/:id`, `DELETE /territories/:id` | `manage_canvassing` | `{ name, kind, color, polygon: [[lat,lng],...], assignee_refs, starts_on, ends_on }`; `assignee_refs` are assignee keys `type:id` (`organization_user:<id>`), or `{ type, id }`, answered as keys |
| `GET /team?since=` | app | `{ since, scope, people: [{ user_id, name, knocks, doors, conversations, appointments, last_knock_at, team_ids, invited? }], teams: [{ id, name, lead_user_ids, member_user_ids, parent_team_ids, depth }], names }` since `since` (default: today, UTC): every rep the caller may see, zeros included ([The team](#the-team)); `names` names everyone who knocked, for doors |

The server owns `project_id`, `knock_count`, `outcome_*`, `created_by` and `revision`; a body that sends them is
ignored. No route takes an actor, organization or role from the body. There is no geocoding route: the browser
uses Google's geocoder (the Maps JavaScript API the portal already loads). The canvassing user writer is gone:
people are added in People, and the Canvasser persona gives them the app.

## The team

`canvassing/team.ts` (GP-663). There is no canvassing list of people or teams: both come from the assignee base
([assignee base](assignee-base.md)).

- **Reps.** Everyone in the branch who holds the Canvasser access role (active or invited), every member of a
  canvassing team in the branch, and anyone who knocked in the branch in the period. Reps who have not knocked are
  listed at zero, so a manager sees who is not out.
- **Teams.** A canvassing team is an ordinary group of users whose group type is marked **Canvassing team**
  (`canvassing_team: true` on the type, a switch in People › group types). Its members are reps; its leads
  (`is_lead`) manage it.
- **Hierarchy without nesting.** Groups never nest. A team sits under the teams its leads are members of: a director
  leads a team of managers, each manager leads a team of reps, to any depth. `teams` comes in tree order with
  `depth` and `parent_team_ids` among the teams the caller sees.
- **Who sees what** (`scope`, decided on the server): `manage_canvassing` and leading no canvassing team in the
  branch, or `manage_company_settings` as well: everyone (`all`). `manage_canvassing` and leading one or more
  teams: those teams and every team led by someone in them, and only the reps in them (`teams`). Anyone else: only
  their own counts (`self`); `names` still names who knocked, so doors keep saying who knocked them.
- **The pane.** One team or none is one list (titled with the team's name when there is one); two or more are
  broken down by team in tree order, indented by depth, each with its reps and knocks, then anyone not on a team.

## Appointments at the door

An outcome with `appointment: true` is set by booking, never picked by hand. `public/libraries/apps/canvassing/appointment.js`
(in the app's bundles) is the one way the app does it:

```js
const answer = await FirstMateCanvassing.setAppointment(door, { outcome, branchId, device, note });
// { booked: true, event_id, project_id, door, knock } or { booked: false, project_id }
```

0. A door tapped on the map and never knocked has no id yet: it is saved first, where it was tapped (`POST /doors`),
   and `onDoorSaved(door)` lets the app turn the dropped pin into it. A door made offline (`door_local_`) waits for
   its knocks to sync.
1. A door with no lead is promoted (`POST /doors/:id/promote` with `force: true`): an appointment makes it a lead
   whatever its last outcome was.
2. The platform's New appointment dialog (`FirstMateBooking.open({ orgId, projectId, lockProject: true, onBooked })`,
   the appointments domain) opens for that project; the rep picks the type and the time there, on a phone in its
   step-by-step form. Only the types the branch names (`settings.appointment_type_ids`, passed as `typeIds`) are
   offered; with one the dialog opens on it, past the type step (GP-658). Nothing in canvassing offers times or writes an event. `onBooked` hands back
   `{ event_id, project_id, event }`; a page holding an older dialog that hands back nothing is answered by the event
   the project gained.
3. The knock is recorded with the outcome and `event_id`, its `idempotency_key` `appt:<event id>`, so recording the
   same booking twice is one knock.

Closing the dialog without booking records nothing (the door stays the lead it became). A door made without a
connection (`door_local_...`) cannot get an appointment until it is saved. The server refuses an appointment knock
without an `event_id` (`appointment_event_required`) or whose event is not in the door's project's `events`
(`appointment_event_mismatch`). The rep who set it is the knock's `user_id`. The homeowner hears from the
appointment itself: confirmations are the appointments domain's (`appointments/README.md`, per branch and type,
off unless the organization turns them on); a message on `canvassing.knock.recorded` with `appointment: true` is an
organization rule.

**Changing it from the door (GP-683).** A door with an appointment shows an Appointment card (its date and time, struck
through when canceled) above Open lead. A tap opens the lead's project window on its Schedule tab and calls
`Portal.ProjectScheduleApp.editEvent(event_id)` there: the same editor the item's own Edit opens, never a canvassing
editor. When that window's schedule saves (relayed up as `fm:calendar:refresh`), the open door is read again, so a
moved or canceled appointment shows as it now is.

## Offline

`public/libraries/platform-offline/contracts/canvassing.js` ([offline](offline.md)): a knock is queued with its
`idempotency_key` and sent in order with the branch's other knocks; the server answers a repeat with
`duplicate: true`. A door first knocked without a connection is `door_local_<key>` on the device; its knocks carry
the place (`door: { lat, lng, address }`) and the server ignores a `door_local_` id and finds or makes the door from
the place. `/config`, `/territories`, `/doors/:id` and each `/doors?bbox=` the map asked are saved reads, so the map
should ask for areas it will ask for again (a bbox snapped to a grid), and waiting knocks show in them. The page marks
a waiting door with `PlatformOfflineUI.waitingBadge({ record: <door id> })` (or the knock's key).

## Door-knocking lists

The CRM (a stage, a view, checked rows) and My Projects send leads to knock through the list action
`door_knocking_list` (config library `list_action/door_knocking_list`, source copy
`tools/list-actions/defaults/door_knocking_list.json`; handler `public/libraries/list-actions/door-knocking.js`, on the
portal page at start like the other list handlers). It asks for a name, who knocks (a person or a group of users from
the assignee base), and optionally a day and a territory, then `POST /door-lists`. Service: `canvassing/lists.ts`.

- **Placing a lead.** A project subject is placed at its project's stored map point (`projectSatellitePoint`, written
  by the project location lookup, `projects/location.ts`); up to 25 leads a request that have an address but no point
  yet are looked up on the spot (`locateProject`), the rest wait for the worker's sweep. A contact subject is placed at
  its open lead's house (`contactProjectIds`). The subjects must be ones the person may see (`allowedSubjects`, the
  CRM's row access). Every lead not placed is answered in `skipped` with its `reason` and name, never dropped:
  `unavailable`, `not_found`, `no_project`, `no_address`, `no_location` (an address the lookup did not find),
  `do_not_knock` (the door at that address asked not to be knocked), `already_on_list`.
- **The door.** Each lead finds the door at its address (`address_key`) or makes one with the lead's `project_id` and
  contact; a cold door at that address with no lead takes the lead; an archived one is put back on the map. A list
  holds a door once; leads are in walking order (nearest next door, from the first lead sent).
- **Knocks tick it off.** `recordKnock` marks the door knocked on every open list it waits on, in the knock's
  transaction (an offline knock made before the door was put on a list does not count), and the knock keeps the list
  it was made from (`list_id`, the one the rep named, else the first) and `lead_project_id`. Nothing counts progress
  by hand: `progress` (`total, knocked, skipped, remaining`) is read from the entries. A rep can skip a door or put it
  back; only a knock makes it knocked.
- **Results on the lead.** A knock on a lead's door is `canvassing.knock.recorded` on that lead's project
  (`project_id`), with `door_kind: "lead"`, `list_id`, the lead's `contact_id` and `summary: "Door knock: <outcome>"`,
  so it shows in the project's and the contact's history (their Activity) and reaches the lead's pipelines: a stage
  can move on it (an external trigger or a scope binding on `canvassing.knock.recorded`, conditioned on
  `payload.appointment` or `payload.outcome_id`), and an appointment set at the door is also booked on the lead's
  project through the booking dialog, so the pipeline's own appointment triggers run. A cold knock has
  `door_kind: "cold"` and no project until the door is promoted.
- **Who.** Making, changing, adding to or putting away a list needs `manage_canvassing`. A list is seen by its
  assignees (the person, or a member of the group) and by canvassing managers; anyone else gets 404. The routes are
  open to the Canvassing app, the CRM and My Projects (`DOOR_LIST_APPS` in `api.ts`).
- **With `key`** (the handler sends one per run) a retried create answers the list it made (`duplicate: true`).

| Route | Who | What |
| --- | --- | --- |
| `GET /door-lists?mine=1&ids=&status=all` | assignees, managers | `{ lists: [{ id, name, assignee_refs, scheduled_on, territory_id, status, source, progress }] }` |
| `GET /door-lists/assignees` | `manage_canvassing` | `{ assignees: [{ key, kind, name, member_count }] }` (people and groups of users) |
| `POST /door-lists` | `manage_canvassing` | `{ key?, name, assignee_refs: ["organization_user:<id>" or "resource_group:<id>"], scheduled_on?, territory_id?, subjects: [{ type, project_id?, contact_id? }] (≤ 2000), source? }` → `{ list, entries, added, skipped, skipped_counts, duplicate }` |
| `GET /door-lists/:id` | assignees, managers | `{ list, entries: [{ door_id, position, project_id, contact_id, label, state, knock_id, outcome_id, knocked_at, knocked_by, door }], outcomes }` |
| `PATCH /door-lists/:id` | `manage_canvassing` | `name, assignee_refs, scheduled_on, territory_id, status` (`archived` puts it away) |
| `POST /door-lists/:id/entries` | `manage_canvassing` | `{ subjects }`: more leads, answered like a create |
| `PATCH /door-lists/:id/entries/:doorId` | assignees, managers | `{ state: "skipped" or "pending" }` |
| `DELETE /door-lists/:id/entries/:doorId` | `manage_canvassing` | takes the door off the list |

`FirstMateDoorLists.progress(orgId, listIds)` (the handler's library) answers each list's progress for a surface that
shows it next to the action; the handler resolves with `{ list_id, name, progress, added, skipped, skipped_counts }`.
In Canvassing, a rep opens their lists from the map (phone and desktop); `?tab=canvassing&door_list=<id>` or the
`fm:canvassing:open-door-list` event opens one.

## Merges

`contacts/references.ts` registers `canvassingReferenceAdapter` (`canvassing/service.ts`): a contact merge repoints
`canvassing_knocks.contact_id`, `canvassing_list_entries.contact_id` and a door's `contact_ids`; a project merge a
door's `project_id`, `canvassing_list_entries.project_id` and `canvassing_knocks.lead_project_id`. Doors change
through their revision and publish `canvassing.changed`.

## Events

Three work events (`work/events.ts`), each with typed payload fields so the automation catalog offers them as
conditions (`payload_types`: string, boolean, id, date, number, list):

| Event | When | Payload |
| --- | --- | --- |
| `canvassing.knock.recorded` | a knock is recorded (not a replayed one) | `knock_id, door_id, user_id, outcome_id, outcome_label, contact, lead_eligible, appointment, do_not_knock, outcome_tags, territory_id, branch_id, project_id, contact_id, event_id, address, new_door, distance_m, at, door_kind (lead, cold), lead_project_id, list_id, list_ids, summary` |
| `canvassing.door.promoted` | a door becomes a lead | `door_id, project_id, contact_id, canvasser_user_id, address, territory_id, branch_id` |
| `canvassing.territory.assigned` | a territory is saved with people on it | `territory_id, name, assignee_refs, branch_id` |

They have no project of their own, so organization rules run them. The defaults are config library
`automation_rule_default` entries (data, edited with the CLI; the copy the tests save is
`public/v1/tests/fixtures/canvassing-automation-rule-defaults.json`):

- `platform_canvassing_follow_up_todo` (on): a Follow up knock makes a to-do for the rep who knocked, due in two days
  (`work.createTodo.v1`, `due_offset_minutes: 2880`), opening the person taken at the door.
- `platform_canvassing_appointment_tell_closer` (on): an appointment knock with `event_id` tells whoever is on that
  appointment (`notification.create.v1` with `notify_event_assignees: true`: the event's assignees, a group's members
  today). With nobody on it, nothing is sent; an empty audience is never everyone.
- `platform_canvassing_appointment_text_homeowner` (off): texts the homeowner a confirmation through
  `communications.sendSms.v1` when the project's first contact has a phone. Off by default because texting must be
  set up first; an organization switches it on in Settings › Automations.

Settings › Automations lists them with the event words "When a rep records a knock at a door", "When a canvassed
door becomes a lead" and "When a canvassing territory is drawn or given to people" (`automations/inventory.ts`).

## Publication

`canvassing/publication.ts`, provider `canvassing` version 2, registered in the publication bootstrap:

- `canvassing.doors` (args `bbox`, `territory_id`, `due`, `branch_id`), `canvassing.territories` (args
  `include_archived`, `branch_id`): what the map shows, through the same service reads.
- `canvassing.knocks`: one row per knock with who (`user_id`, `user_name`, `assignee_key`), when (`at`), the door,
  territory and lead project, the outcome and its flags (`contact`, `lead_eligible`, `appointment`, `do_not_knock`,
  read from the branch's outcomes), the appointment (`event_id`, `appointment_at`, `appointment_status`,
  `appointment_sat_at`: its end, once past and not canceled or a no-show) and `distance_m`. A declared selection by
  period on `at` and one rep (`user_id` or `assignee_key` equals) is answered from the index
  (`provenance.selection: "indexed"`, at most 100,000 rows scanned) and every row is then filtered exactly as the
  host filters (`rowInSelection` in `select.ts`). Department filters apply through the door's departments.
- Reading needs the app, `view_canvassing` or `manage_canvassing`; knocks also `manage_payroll`, so pay rules run as a
  payroll manager can count them. The organization switch and, with `branch_id`, the branch switch apply.

Actions (version 1, idempotent, run as the person through the service writers, app `portal.canvassing`):
`canvassing.knock.record`, `canvassing.door.save` (the door's creator or `manage_canvassing`; `archived: true`
archives, managers only), `canvassing.door.promote`, `canvassing.territory.save` (`manage_canvassing`). The old
`canvassing.pins.list`, `canvassing.pin.save` and the `canvassing.records` rows are gone. The agent recipe is the
how-to `work_canvassing`.

## Pay

Who is paid for a canvassed lead is the project assignee field `assignments.canvasser` (an organization user, like
`assignments.estimator`): `promoteDoor` fills it with the credited canvasser through `receiveLead`'s
`project_data` (`custom_field_value_meta` source `canvassing`), only for an active user. Scope templates that want it
on their form declare the field; the pay source reads it either way.

The sample pay rules (`payroll/sample-pay-rules.ts`) and the **Canvasser** plan:

- `canvasser_appointment_sat`: a flat amount (default $50) per appointment set at the door that sat, earned at
  `appointment_sat_at`, from `canvassing.knocks`.
- `canvasser_commission_sold`: a share of the sale (default 2 %) when the project is sold, from
  `payroll.project_records` with `role("canvasser")`.
- `canvasser_weekly_knocks_bonus`: a weekly bonus (default $100) at a knock threshold (default 300; optionally
  conversations only), counted over `canvassing.knocks`.

## Realtime

Every write publishes `canvassing.changed` (`publishRealtimeEvent`, at most once a second per organization) with
`{ branch_id, door_ids, territory_ids, list_ids }`. Open maps re-read those doors (`GET /doors/:id`) and patch their markers;
nothing polls. Pages subscribe with `PlatformRealtime.subscribe(orgId, "canvassing.changed", ...)`.

## Permissions

The app gate is who may canvass (see the doors, record knocks, promote, set appointments). `manage_canvassing` is
the manager's: edit or archive anyone's door, territories. `manage_company_settings`: outcomes and the branch
switch. The Canvasser persona has the app and neither of the others.

## The browser

`public/libraries/apps/canvassing/` is the one app, registered by the apps manifest and loaded when it is opened
(not at page start). It registers its tab while the app is offered, so its welcome shows in More apps.
`public/libraries/canvassing-api/canvassing-api.js` (`window.CanvassingAPI`) is the client for the routes above. The
standalone `/apps/canvassing/` page and `libraries/canvassing-app` are retired.

It looks and moves like the My Projects map (`apps/projects/map-view.js`, GP-640): the Google map fills the tab and
everything floats over it.

- **Desktop:** a glass tray on the left with tabs. **Doors** shows the person's numbers today, the outcomes as
  coloured chips with how many doors in view have each (a legend that filters: pick one or more), pills for rep,
  territory, when and revisit due, and the doors in view grouped by outcome. **Lists** shows door-knocking lists with
  their progress (a manager sees the team's too). **Team** (managers) shows every rep they see, zeros included, with knocks, talks and
  appointments today, in 7 or 30 days (`GET /team?since=`), by team when there are two or more ([The team](#the-team)); a rep shows their doors. Map controls float on the
  right; a door, territories and settings slide in as a glass panel on the right.
  The [docked assistant](assistant-dock.md) floats over the map as a panel beside the tray (GP-809): place anything new
  with `--cv-left`, `--cv-right` or `--cv-dock-l/r` in `canvassing.css`, never a bare `left:12px`.
- **Phone:** the full-screen map with floating buttons and today's strip; the same content opens in bottom sheets
  (window manager `mobileSheet`).
- **Pins** (`map-layer.js`, which styles them itself) are teardrops in the outcome's colour with its icon. They drop
  in, cluster (two or more in a cell, up to zoom 16) into a ring of their colours, and pop when an outcome changes.
  The camera flies (the project map's path) and aims at the part of the map the tray and panel leave visible
  (`setInsets`).
- **A new door:** a tap on the map drops a pin there. The person can drag it onto the right house (the address is
  looked up again), and the first knock turns it into the door where it stands (an appointment saves it first). It
  stays where it was put: when its address already has a door further away, the panel offers to open that door
  instead of merging. Closing the panel takes the pin away.
- **Territory outlines** (`map-layer.js` `startDrawing`): the panel slides away and a bar at the bottom says what to
  do. Clicks add corners, with a line following the pointer, and a click on the first corner closes the outline; an
  existing territory opens closed. Every corner drags, the dot in the middle of an edge is pulled out into a new
  corner, and a double-click (or right-click) removes one. Undo takes back the last change; Escape cancels, Enter is
  Done. The outline stays on the map while its form is open (`previewOutline`). Territories do not overlap unless
  **Allow overlap** (in the bar, off each time) is on: the part other territories of the same kind already cover is
  left out as the outline is drawn (`clipOutline`, the vendored `polygon-clipping` in `libraries/vendor`; turf is not cut
  around no-knock areas, which sit inside turf on purpose). The corners the cut makes sit on the other outline's edge
  and are shown, not dragged; if the cut splits the outline only the largest part is kept, and one inside it is joined
  in by a zero-width cut. A kind changed in the form after drawing clips again on save. Corner handles are placed with
  `translate`, so their hover `scale` grows them in place.
- **Name, phone and note** opens as a card under the outcomes. The phone is the platform phone input
  (`libraries/phone-input`, calling codes from the signup options): it formats as typed and is saved in E.164. A phone
  that is not complete, or an email that is not valid, stops the knock or save with a message by the field.
- **Storms** (`storms.js`, on the [weather](weather.md) pieces): see [Storms](#storms).
- **Loading doors:** doors are read for the area in view at any zoom (at most 2000 a read, which the count says).
  The outcome chips filter in the page, so their counts stay true. The camera opens where the person left it, else
  on the branch's doors; on a phone the first location fix wins.

## Storms

Only for a company with `weather.storms`: without it the page has no button, no request and no file of it.

- The **Storm button** lays the hail of two years under the pins and brings the strip of storms up from the bottom. Picking
  a bar shows that storm alone; a size in the legend hides what was smaller. On, the storm and the size are kept on the
  device; the storm is in the address (`?storm=YYYY-MM-DD`), which is what an alert and the storm map widget link to.
- **Doors:** a hit door carries its size on the pin, in the list and in clusters. With a storm or a size picked the others
  step back, and the list shows only the hit doors, grouped by size, largest first. A door is hit from the size picked, and
  never below the smallest size shown. A home that asked not to be knocked is never marked: hail is a reason to knock.
- A door's size is read from the painted picture, which holds the server's cells, so running along the strip asks nothing.
  Only a view too wide for that asks `POST /storms/history`.
- **The door's panel** says the largest hail on the house and opens into every storm (`houseStorms`). A storm there opens on
  the map. It says what fell, never that a roof is damaged.
- **Make territory** (`manage_canvassing`) outlines the picked storm in view, less what other territories cover, and opens
  the ordinary territory form with a name filled in. The storm's other patches wait beside it; a tap takes one instead.
- **Read by others:** `canvassing.doors` with `storm` and `min_in` answers the doors a storm hit (`doorsHitBy`).

## The old pins

The first read of a branch that has old pins (`shared_documents` namespace `canvassing`, or the file store) and no
`canvassing_imports` row turns each pin into a door and its `status_history` into knocks (ids derived from the pin
id, so a second run changes nothing), keeps `platform_project_id` as the door's `project_id`, maps the old statuses
(`new` → no knock, `no_answer` → `not_home`, `not_interested`, `follow_up`, `appointment_set`, `lead_created` →
the last other status and the project), then records the import. The old documents are left in place.

## Tests

`tests/canvassing-storms.test.ts` covers which doors a storm hit, for the map and the assistant.

`tests/canvassing.test.ts` (routes, permissions, the import, appointment knocks, offline replays, merges, door-knocking lists, the
events and default rules, publication, the canvasser field and the Canvasser plan, one door per address, knock
idempotency); the offline case in `tests/offline-contracts.test.ts`;
`tests/canvassing-browser.test.mjs` (the app) and `tests/canvassing-appointment-browser.test.mjs` (appointment.js,
the dialog stubbed). Changes to the rules run `tests/automation-contracts.test.ts` and
`tests/automations-inventory.test.ts`; to publication `npm run test:publication`, `tests/access-gates.test.ts` and
`tests/agent-how-to-index.test.ts`; to pay `tests/pay-rules.test.ts` and `tests/pay-sources.test.ts`.
