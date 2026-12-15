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
  `(organization_id, door_id, at)`, `(organization_id, user_id, at)`, `(organization_id, at)`.
- `canvassing_territories` — `organization_id, id, branch_id, kind, name, color, polygon_json, min_lat, min_lng,
  max_lat, max_lng, assignee_refs_json, starts_on, ends_on, status, created_by, created_at, updated_at, revision`.
- `canvassing_imports` — `organization_id, branch_id, imported_at, pins` (the old pins were read for this branch).

`address_key` is the lowercased address with punctuation and repeated spaces removed, or `@lat,lng` rounded to
5 places (about a metre) when there is no address. A door is found by id, then by `place_id`, then by
`address_key`. Doors are never deleted: archiving (`archived_at`) hides one.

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
`revisit_days`: the door is due again after that many days. An organization's own list is the branch module
`canvassing` (`data.outcomes`), only when it changed it; otherwise the library entry is used live. The module also
holds `enabled` (canvassing on in that branch, default true). Reading settings never writes.

## Routes

`public/v1/canvassing/api.ts`, under `/v1/canvassing/organizations/:orgId`. Every route requires a signed-in
session of that organization and the app (`requirePlatformAuth({ app: ["portal.canvassing"] })`), the
organization switch, and the branch enabled. Writes need CSRF. The branch is `branch_id` (query or body), default
`default`. Department filters apply to doors as to every other resource.

| Route | Who | What |
| --- | --- | --- |
| `GET /config` | app | `{ outcomes, settings: { enabled }, you: { user_id, can_manage, can_configure } }` |
| `PUT /config` | `manage_company_settings` | `{ outcomes?, enabled? }` → the branch module |
| `GET /doors?bbox=s,w,n,e` | app | doors in the area, max 2,000 (`truncated: true` past that); filters `outcome`, `user`, `territory_id`, `since`, `due=1` (revisit due), `include_archived=1` (managers) |
| `GET /doors/:id` | app | `{ door, knocks }` (latest 100 knocks, newest first) |
| `POST /knocks` | app | `{ door_id? , door?: { lat, lng, address, place_id }, outcome_id, note?, contact?: { name, phone, email }, device?: { lat, lng, accuracy_m }, at?, idempotency_key }` → `{ door, knock, duplicate }`; finds or makes the door |
| `PATCH /doors/:id` | the door's creator or `manage_canvassing` | `{ address?, notes?, do_not_knock?, revisit_after?, contact?: { name, phone, email }, expected_revision? }`; empty strings clear; a contact is matched or made and linked (`contact_id` in the answer) |
| `DELETE /doors/:id` | `manage_canvassing` | archives |
| `POST /doors/:id/promote` | app | the door becomes a lead through `receiveLead` (one lead per door; again answers the same project, `duplicate: true`) |
| `GET /territories` | app | `{ territories }` (the branch's active ones; `status=all` for managers) |
| `POST /territories`, `PATCH /territories/:id`, `DELETE /territories/:id` | `manage_canvassing` | `{ name, kind, color, polygon: [[lat,lng],...], assignee_refs, starts_on, ends_on }`; `assignee_refs` are assignee keys `type:id` (`organization_user:<id>`), or `{ type, id }`, answered as keys |
| `GET /team?since=` | app | `{ since, people: [{ user_id, name, knocks, doors, conversations, appointments, last_knock_at }] }` since `since` (default: today, UTC), for filters and the today strip |

The server owns `project_id`, `knock_count`, `outcome_*`, `created_by` and `revision`; a body that sends them is
ignored. No route takes an actor, organization or role from the body. There is no geocoding route: the browser
uses Google's geocoder (the Maps JavaScript API the portal already loads). The canvassing user writer is gone:
people are added in People, and the Canvasser persona gives them the app.

## Appointments at the door

An outcome with `appointment: true` is set by booking, never picked by hand. `public/libraries/apps/canvassing/appointment.js`
(in the app's bundles) is the one way the app does it:

```js
const answer = await FirstMateCanvassing.setAppointment(door, { outcome, branchId, device, note });
// { booked: true, event_id, project_id, door, knock } or { booked: false, project_id }
```

1. A door with no lead is promoted (`POST /doors/:id/promote` with `force: true`): an appointment makes it a lead
   whatever its last outcome was.
2. The platform's New appointment dialog (`FirstMateBooking.open({ orgId, projectId, lockProject: true, onBooked })`,
   the appointments domain) opens for that project; the rep picks the type and the time there, on a phone in its
   step-by-step form. Nothing in canvassing offers times or writes an event. `onBooked` hands back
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

## Offline

`public/libraries/platform-offline/contracts/canvassing.js` ([offline](offline.md)): a knock is queued with its
`idempotency_key` and sent in order with the branch's other knocks; the server answers a repeat with
`duplicate: true`. A door first knocked without a connection is `door_local_<key>` on the device; its knocks carry
the place (`door: { lat, lng, address }`) and the server ignores a `door_local_` id and finds or makes the door from
the place. `/config`, `/territories`, `/doors/:id` and each `/doors?bbox=` the map asked are saved reads, so the map
should ask for areas it will ask for again (a bbox snapped to a grid), and waiting knocks show in them. The page marks
a waiting door with `PlatformOfflineUI.waitingBadge({ record: <door id> })` (or the knock's key).

## Merges

`contacts/references.ts` registers `canvassingReferenceAdapter` (`canvassing/service.ts`): a contact merge repoints
`canvassing_knocks.contact_id` and a door's `contact_ids`, a project merge a door's `project_id`. Doors change
through their revision and publish `canvassing.changed`.

## Events

Three work events (`work/events.ts`), each with typed payload fields so the automation catalog offers them as
conditions (`payload_types`: string, boolean, id, date, number, list):

| Event | When | Payload |
| --- | --- | --- |
| `canvassing.knock.recorded` | a knock is recorded (not a replayed one) | `knock_id, door_id, user_id, outcome_id, outcome_label, contact, lead_eligible, appointment, do_not_knock, territory_id, branch_id, project_id, contact_id, event_id, address, new_door, distance_m, at` |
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
`{ branch_id, door_ids, territory_ids }`. Open maps re-read those doors (`GET /doors/:id`) and patch their markers;
nothing polls. Pages subscribe with `PlatformRealtime.subscribe(orgId, "canvassing.changed", ...)`.

## Permissions

The app gate is who may canvass (see the doors, record knocks, promote, set appointments). `manage_canvassing` is
the manager's: edit or archive anyone's door, territories. `manage_company_settings`: outcomes and the branch
switch. The Canvasser persona has the app and neither of the others.

## The browser

`public/libraries/apps/canvassing/` is the one app, registered by the apps manifest and loaded when it is opened
(not at page start), drawn with Google Maps like the project map. It registers its tab while the app is offered,
so its welcome shows in More apps. On a phone it is a full-screen map with the person's location, a tap on a house
opens a bottom sheet whose first row is one tap per outcome; on a desktop the list and filters sit beside the map
and managers draw territories. `public/libraries/canvassing-api/canvassing-api.js` (`window.CanvassingAPI`) is the
client for the routes above. The standalone `/apps/canvassing/` page and `libraries/canvassing-app` are retired.

## The old pins

The first read of a branch that has old pins (`shared_documents` namespace `canvassing`, or the file store) and no
`canvassing_imports` row turns each pin into a door and its `status_history` into knocks (ids derived from the pin
id, so a second run changes nothing), keeps `platform_project_id` as the door's `project_id`, maps the old statuses
(`new` → no knock, `no_answer` → `not_home`, `not_interested`, `follow_up`, `appointment_set`, `lead_created` →
the last other status and the project), then records the import. The old documents are left in place.

## Tests

`tests/canvassing.test.ts` (routes, permissions, the import, appointment knocks, offline replays, merges, the
events and default rules, publication, the canvasser field and the Canvasser plan, one door per address, knock
idempotency); the offline case in `tests/offline-contracts.test.ts`;
`tests/canvassing-browser.test.mjs` (the app) and `tests/canvassing-appointment-browser.test.mjs` (appointment.js,
the dialog stubbed). Changes to the rules run `tests/automation-contracts.test.ts` and
`tests/automations-inventory.test.ts`; to publication `npm run test:publication`, `tests/access-gates.test.ts` and
`tests/agent-how-to-index.test.ts`; to pay `tests/pay-rules.test.ts` and `tests/pay-sources.test.ts`.
