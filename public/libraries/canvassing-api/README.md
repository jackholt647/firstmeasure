# Canvassing API browser library

`libraries/canvassing-api/canvassing-api.js` (`window.CanvassingAPI`) is the one browser client for `/v1/canvassing`.
The contract is [docs/architecture/canvassing.md](../../../docs/architecture/canvassing.md) ("Routes"). It loads with
the Canvassing app (`portal.canvassing` bundles), not at page start.

Every call names the organization; the branch is `{ branchId }` in the last argument (default `default`).

- `config.get(orgId)` → `{ outcomes, settings: { enabled }, you: { user_id, can_manage, can_configure } }`
- `config.save(orgId, { outcomes?, enabled? })` (manage_company_settings)
- `doors.list(orgId, [south, west, north, east], { outcome, user, territory_id, since, due, include_archived })` →
  `{ doors, truncated }`
- `doors.get(orgId, doorId)` → `{ door, knocks }`
- `doors.patch(orgId, doorId, { address?, notes?, do_not_knock?, revisit_after?, expected_revision? })`
- `doors.archive(orgId, doorId)` (manage_canvassing)
- `doors.promote(orgId, doorId, lead)`: the door becomes a lead through `receiveLead`
- `knocks.create(orgId, { door_id? | door: { lat, lng, address, place_id }, outcome_id, note?, contact?, device? })` →
  `{ door, knock, duplicate }`. An `idempotency_key` made on the device is added when the caller has none
  (`CanvassingAPI.idempotencyKey()`), so a knock sent twice is one knock.
- `territories.list | create | patch | archive` (writes need manage_canvassing)
- `team.list(orgId)` → `{ people: [{ user_id, name, knocks_today, last_knock_at }] }`

There is no geocoding route: the app uses Google's geocoder in the browser.
