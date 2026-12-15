# Canvassing API

Mounted at `/v1/canvassing`. The design, data model, routes and permissions are in
[docs/architecture/canvassing.md](../../../docs/architecture/canvassing.md).

- `store.ts`: the SQL store (doors, knocks, territories, the old-pin import marker).
- `service.ts`: every reader and writer, called with a verified session.
- `outcomes.ts`: the outcome schema; the platform's list is the config library entry `canvassing_outcomes/default`.
- `api.ts`: the routes.

Tests: `tests/canvassing.test.ts`.
