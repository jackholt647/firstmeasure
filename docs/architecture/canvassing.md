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
| `PATCH /doors/:id` | the door's creator or `manage_canvassing` | `{ address?, notes?, do_not_knock?, revisit_after?, expected_revision? }`; empty strings clear |
| `DELETE /doors/:id` | `manage_canvassing` | archives |
| `POST /doors/:id/promote` | app | the door becomes a lead through `receiveLead` (one lead per door; again answers the same project, `duplicate: true`) |
| `GET /territories` | app | `{ territories }` (the branch's active ones; `status=all` for managers) |
| `POST /territories`, `PATCH /territories/:id`, `DELETE /territories/:id` | `manage_canvassing` | `{ name, kind, color, polygon: [[lat,lng],...], assignee_refs, starts_on, ends_on }` |
| `GET /team` | app | `{ people: [{ user_id, name, knocks_today, last_knock_at }] }` for filters and the leaderboard strip |

The server owns `project_id`, `knock_count`, `outcome_*`, `created_by` and `revision`; a body that sends them is
ignored. No route takes an actor, organization or role from the body. There is no geocoding route: the browser
uses Google's geocoder (the Maps JavaScript API the portal already loads). The canvassing user writer is gone:
people are added in People, and the Canvasser persona gives them the app.

## Realtime

Every write publishes `canvassing.changed` (`publishRealtimeEvent`, at most once a second per organization) with
`{ branch_id, door_ids, territory_ids }`. Open maps re-read those doors (`GET /doors/:id`) and patch their markers;
nothing polls. Pages subscribe with `PlatformRealtime.subscribe(orgId, "canvassing.changed", ...)`.

## Permissions

The app gate is who may canvass (see the doors, record knocks, promote, set appointments). `manage_canvassing` is
the manager's: edit or archive anyone's door, territories. `manage_company_settings`: outcomes and the branch
switch. The Canvasser persona (`canvasser` in `factoryPersonaDefinitions`, GP-641; [sales app](sales-app.md),
"Canvasser") has the app, Canvassing as its phone's home app, and neither of the others.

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

`tests/canvassing.test.ts` (routes, permissions, the import), `tests/canvassing-store.test.ts` (one door per
address, knock idempotency, areas).
