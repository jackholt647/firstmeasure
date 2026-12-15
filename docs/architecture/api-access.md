# FirstMate API: outside agents and apps

Started 2026-12-14. The FirstMate API lets a person connect their own agent (Claude, Codex, Cursor, Antigravity,
anything that speaks MCP or HTTP) or their own program to FirstMate, and use the same published data and actions the
in-app assistant and App Studio apps use. Read this before changing anything under `public/v1/api-access/`, the
operation exposure table (`platform/publication/exposure.ts`), operation lifecycles, or the API documentation.

This is not the FirstMeasure customer API (`public-firstmeasure/`, documented at `/documentation/apis/firstmeasure/`).
That one is a hand-written REST API for ordering roof reports with its own `fmk_` keys. It stays as it is; customers
depend on it. Everything else FirstMate publishes reaches the outside through this layer.

## The rules

1. **A connection is a person.** Every call runs as the person who made the key (or approved the OAuth client), with
   their permissions as they are now. Taking away their access, their role, an app, or revoking the key stops the
   agent at its next call. A connection can never do more than its person could do in FirstMate.
2. **Everything is listed; access is the gate.** The whole published catalog (every data export and every action a
   person can run through the API) is visible to a connection. What a connection may actually call is decided by the
   layers below, on the server, on every call.
3. **Layers only take away.** The organization switch, the connection permissions, the restricted list and
   read-only areas each remove access. None of them adds anything the person lacks.
4. **Risky actions are off for everyone until FirstMate turns them on.** Restricted operations stay in the catalog,
   marked, and refuse. Only FirstMate staff can open them for one organization.
5. **One contract for every transport.** HTTP and MCP call the same functions with the same checks. OAuth tokens
   and personal keys resolve to the same connection.
6. **Published operations are the API.** There are no API-only endpoints. A capability reaches the outside by being
   published (`platform/publication/providers.ts`, `actions.ts`), and then every consumer has it at once.

## Who may connect

| Layer | Where | Default |
|---|---|---|
| Organization switch | capability `platform.api_access` | On (config library `capability_defaults`) |
| Connect at all (read) | permission `connect_api` | Administrators (wildcard) and Managers |
| Make changes through a connection | permission `connect_api_write` | Administrators only |
| Restricted operations | `api_access_org_policy.restricted_open` (staff only) | Off for every organization |
| Read-only areas (payments, payroll) | `exposure.ts` | Writes are restricted; reads follow the person |

The permissions are ordinary named permissions (`platform/capability_defs.ts`, group `api_access`), so an
administrator changes them per role or per person in People > Roles & access like any other.

A key or token also carries its own **scope**, chosen when it is made: `read` or `read_write`. A `read_write` key
whose person later loses `connect_api_write` acts as `read`.

## The exposure table

`platform/publication/exposure.ts` classifies every operation for each outside surface (`client` for this API, `app`
for App Studio):

- **open**: decided by the person's permissions and the layers above.
- **restricted**: listed, never runs, unless FirstMate staff opened it for the organization. The model is told it
  exists and that it is off, so it can tell the person instead of guessing.
- **never**: not part of the surface at all (other agents' private tools, sandbox seeding, and for apps the existing
  App Studio blocked list).

Restricted for connections (Jack, 2026-12-14): anything that charges, refunds or saves a card, sets up autopay, sends
a text, email or call, or sends a document for signature; and every write in the payments and payroll areas
(sensitive data is read-only). In the catalog today that is every action whose effect is `external` except the ones
listed as open in the table, plus `payments.*` and `payroll.*` writes. No published action charges or saves a card:
card details are only ever typed into Forward's element (docs/architecture/payments.md).

A new action with effect `external` must be classified in `exposure.ts`; startup fails otherwise
(`assertExposureClassified`). This is how a new sending or charging action cannot reach outside agents by accident.

Data reads follow the person, with one more rule: fields marked sensitive in a provider's schema
(`"x-fm-sensitive": true`) are removed from what a connection reads (see "Build status").

## Credentials

- **Personal access keys** (`fmpk_…`): made by the person in Settings > API & agents, shown once, stored as a sha256
  hash, 1-365 days, revocable by the person or an administrator. A key names its client kind (Claude, Codex, Cursor,
  Antigravity, other) for display only.
- **OAuth 2.1** (planned): the "Connect" button in claude.ai, Claude Desktop, ChatGPT and other hosted clients. Dynamic
  client registration, PKCE, a FirstMate consent screen that shows the scope, short-lived access tokens and refresh
  tokens. A token resolves to the same connection record as a key.

App Studio's per-app keys (`fmak_`) and session replay keys (`fmrk_`) are separate on purpose: they open one app or
one tool set. They can later be re-expressed as connections with a narrower grant without changing this contract.

## The publication context

A connection's calls run in a `client` execution context (`clientPublicationContext`, `platform/publication/
context.ts`). Like the App Studio app grant, the client grant can only be issued by server code and only narrows:

- it runs only actions whose `executionKinds` include `api` (what a person can run through the API);
- `authorizePublication` refuses a write or external action when the grant's scope is `read`, a restricted operation
  unless the organization has it open, and a `never` operation always;
- then every ordinary check runs as the person.

What a connection changes is recorded in project and document history as an `agent` change with
`tool: "client:<connection id>"`, so history shows which connection did it.

## Transports

Base path `/v1/api` (route access declared in `api-access/route-access.ts`):

| Route | What |
|---|---|
| `POST /v1/api/mcp` | MCP over Streamable HTTP (JSON responses, no stream, no sessions) |
| `GET /v1/api/catalog` | The operations this connection can see, with availability |
| `GET /v1/api/operations/:kind/:id` | One operation's schemas, version, lifecycle and availability |
| `POST /v1/api/data/read`, `/data/list` | Read published data |
| `POST /v1/api/actions/invoke` | Run an action (requires `Idempotency-Key`) |
| `GET /v1/api/how-tos`, `/how-tos/:id` | The how-to index |
| `GET/POST/DELETE /v1/api/organizations/:orgId/keys` | Key management, signed-in session |

MCP tools: `firstmate_search`, `firstmate_describe`, `firstmate_read`, `firstmate_list`, `firstmate_invoke`,
`firstmate_how_to_search`, `firstmate_how_to_read`. The tool set is deliberately small and generic: the catalog
changes daily, the tools do not, so an agent's configuration never goes stale. The server's `instructions` teach the
search, describe, then read or invoke loop.

Every call is rate limited per connection (180 a minute to start) and logged with the connection id, the operation
and the outcome. Every call rebuilds the person's authority, so a revocation takes effect at once; keeping it briefly is in
docs/optimization-backlog.md ("The FirstMate API rebuilds the person...").

## Versions and deprecation

Operations are already versioned (`id@version`). For outside builders that is not enough on its own, so every
operation also has a **lifecycle**:

- `beta` (the default): reachable, may change. Most of the catalog starts here.
- `stable`: a version that never changes incompatibly. A breaking change is a new version; the old one keeps working.
- `deprecated`: a stable version with a `sunset` date (at least 6 months out) and a `replacement`. Calls still work
  and carry a warning (`Deprecation` and `Sunset` headers on HTTP, a `warnings` field in MCP results).

A caller may pin a version; without one it gets the newest stable version, or the newest version when none is stable.
A committed catalog snapshot of stable operations (`public/v1/api-access/catalog.lock.json`) makes the guarantee real:
a test fails when a stable version's schema changes incompatibly or a version disappears before its sunset. The
changelog is generated from snapshot differences.

The transport itself is `/v1/api`. It changes only by adding a `/v2/api` alongside it.

## Documentation

- **For people** (customer-facing): the API section of `/documentation/`: what the API is, connecting each client
  (one page with copy-paste setup for Claude Code, Claude Desktop and claude.ai, Codex, Cursor, Antigravity, and plain
  HTTP), keys and permissions, the restricted list, versions and deprecation, the operation reference generated from
  the catalog, and the changelog. The FirstMeasure API keeps its own section.
- **For agents**: the MCP `instructions`, the tool descriptions, operation descriptions and schemas from the catalog,
  and the how-to index. Nothing an agent needs lives only in the human pages.

Operation descriptions are the documentation. A provider or action with a vague description is a documentation bug.

## Relationship to App Studio

App Studio apps and outside connections are two surfaces of the same model: a person's authority, narrowed by a grant
the server issues. They share the exposure table (App Studio's blocked list lives there as the `app` surface) and the
lifecycle metadata. A later App Studio change can let an app's manifest pin operation versions and let outside agents
build apps through a connection instead of a per-app key.

## Build status

| Piece | Status |
|---|---|
| This document, exposure table, client context, keys, HTTP and MCP routes | Core build, this session |
| Lifecycle metadata, catalog snapshot, changelog | Planned |
| Sensitive field marker and provider audit | Planned |
| Settings > API & agents, administrator view of every connection | Planned |
| OAuth 2.1 authorization server and consent screen | Planned |
| Customer and agent documentation | Planned |
| Staff screen to open restricted operations | Later (Jack) |

## Files and tests

- `public/v1/api-access/`: keys and connections (`keys.ts`), the organization policy (`policy.ts`), the shared
  operations (`operations.ts`), MCP (`mcp.ts`), routes (`api.ts`, `route-access.ts`).
- `public/v1/platform/publication/exposure.ts`: the exposure table.
- Tests: `tests/api-access.test.ts`, `tests/api-access-mcp.test.ts`, and `tests/route-access.test.ts` for route
  declarations.
