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
| Read-only areas (payments, payroll) | `exposure.ts` | Writes are restricted; reads follow the person (Jack, 2026-12-14) |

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

Data reads follow the person (Jack, 2026-12-14): a connection reads everything its person may read in FirstMate, and an
administrator's reads everything, payments, transactions, pay and payroll included. The field rules below take out only
credentials and payment account numbers, and pay rates from people without payroll access (see "Sensitive fields").

## Sensitive fields

Two markers on a property of a data export's schema, a list item schema or an action's output schema
(`platform/publication/sensitive.ts`). Both are plain JSON Schema annotations: the validator ignores them, and they show
in `firstmate_describe`, so an agent can see in advance which fields it may not get.

- **`"x-fm-sensitive": true`** (or a reason, `"x-fm-sensitive": "bank account"`): credentials (passwords, secrets,
  tokens, API keys, OAuth credentials) and full card or bank account and routing numbers. Removed from everything an
  outside connection reads, whoever its person is, administrators included. People, the in-app assistant and
  automations see it. Card numbers are never stored at all (Forward's element takes them, docs/architecture/payments.md).
- **`"x-fm-requires-permission": "manage_payroll"`**: removed unless the person holds that permission, in every context
  with a person: signed in, the assistant, an App Studio app and a connection. Automations and system contexts are
  unchanged. Used for pay rates (docs/architecture/pay-sheets.md, "Who sees rates").

`readPublishedData`, `listPublishedData` and `invokeAction` apply them at any depth (inside arrays and nested objects)
before the value leaves the publication layer, and add `withheld`, the paths removed (`bank_account_number`,
`[].entries[].rate_cents`), so an agent or a screen can say the value exists and why it is missing. A read whose
value path points into a withheld field is `denied` with `source_field_sensitive`. Frozen bindings and action receipts
keep the whole value; a replayed action is filtered again. For a schema built elsewhere (zod, a shared constant),
`markSensitive` and `requirePermissionFor` return a marked copy and fail at startup when a path no longer exists.

Tax ids, SSNs, EINs and other identifiers are not withheld: they follow the person's permissions like any other field.

**Open parts.** A schema cannot mark what it does not declare: custom field values, `metadata` blobs, document params,
`additionalProperties: true`. There a key whose whole name is plainly a credential or an account number
(`password`, `secret`, `*_secret`, `api_key`, `access_token`, `refresh_token`, `private_key`, `oauth_token`,
`account_number`, `bank_account_number`, `routing_number`, `iban`, `card_number`, `cvv`, in snake or camel case) is
withheld from connections too. Declared properties follow only their marks.

**The check.** `tests/api-sensitive-fields.test.ts` lists every declared property in every export and action output
whose name contains `account_number`, `routing_number`, `card_number`, `iban`, `password`, `secret`, `token` or
`api_key`, and fails unless it is marked or listed in `SENSITIVE_NAME_ALLOWED` (sensitive.ts) with the reason. The
allow list is empty today.

### Audit, 2026-12-14

Every export and action output schema was listed after `initializePublication()` (97 providers, 263 exports, 361
action versions) and their declared property names searched for account, card, tax, government id, credential,
token, signature, pay and earnings terms; the exports whose schemas are open were read in the code.

No export or output declares a bank or card account number, a routing number, a password, a secret, a token, an API
key or an OAuth credential. Lead import says it never publishes credentials; `widget-objects.secure-entry` publishes
only `available: true`; payroll artifact and call recording links are signed-in routes, not bearer links;
`documents.signed` publishes a signed snapshot's parameters, never the signature image or the signing ledger. So no
declared field carries `x-fm-sensitive` today, and the marks are:

| Export / action | Field | Rule |
|---|---|---|
| `pay-sheets.catalog` | `[].entries[].rate_cents`, `[].entries[].minimum_cents`, `[].equipment[].rate_cents` | `manage_payroll` |
| `pay-sheets.sheet.save` (output) | `entries[].rate_cents`, `entries[].minimum_cents`, `equipment[].rate_cents` | `manage_payroll` |
| `pay-sheets.evaluation`, `pay-sheets.try` | `lines[].rate_cents` (`evaluation.lines[]` for try) | `manage_payroll` |
| `workforce-setup.status` | `assignees[].pay` | `manage_payroll` |
| Any open part of any export or action output | credential and account-number names above | Connections |

Readable by whoever may read the export: payroll and payments exports (none carries an account number), job-level
labor totals, tax ids and other identifiers, contact `birthday`.

For Jack:

1. **Pay sheets: decided** (2026-12-14). Rates need `manage_payroll`, for people and connections alike; changing a
   sheet needs it too.
2. **Labor lists and job totals.** A labor list, its commitments and the assignee comparison carry each line's rate and
   amount, readable with `manage_projects`, because a work order sent to a crew is priced. A rate can be worked out
   from a line amount and its quantity. Left as is.
3. **Custom fields.** A company can make a field called "Bank account" or "Portal password" (a `text` field). The
   open-part rule catches names like `bank_account_number` and `password`, but not `bank` or `login`. A "sensitive"
   switch on a custom field definition would close this; not built.
4. **Selections** (`select.ts`, used by bindings) are not filtered, and a filter on a withheld field would reveal it
   by its result. No connection can reach them today; App Studio should be filtered there before it opts in.

## Credentials

- **Personal access keys** (`fmpk_…`): made by the person in Settings > API & agents, shown once, stored as a sha256
  hash, 1-365 days, revocable by the person or an administrator. A key names its client kind (Claude, Codex, Cursor,
  Antigravity, other) for display only.
- **OAuth 2.1** (`api-access/oauth.ts`): the "Connect" button in claude.ai, Claude Desktop, ChatGPT and any MCP client
  that follows the MCP authorization specification (2025-11-25). A token resolves to the same connection record, and
  the same `Caller`, as a key.

### OAuth

| Piece | What FirstMate does |
|---|---|
| Discovery | A 401 from `/v1/api/*` carries `WWW-Authenticate: Bearer resource_metadata="<origin>/v1/api/oauth/protected-resource", scope="read write"`. That protected resource metadata (RFC 9728) names the resource `<origin>/v1/api/mcp` and the issuer `<origin>/v1/api/oauth`. Authorization server metadata (RFC 8414) is at `/.well-known/oauth-authorization-server/v1/api/oauth`, `/.well-known/openid-configuration/v1/api/oauth` and `/v1/api/oauth/.well-known/openid-configuration`; the protected resource metadata also at `/.well-known/oauth-protected-resource/v1/api/mcp` and `/.well-known/oauth-protected-resource`. |
| Clients | Dynamic client registration (RFC 7591, `POST /v1/api/oauth/register`): `client_id` `fmoc_…`; public clients (`none`) by default, `client_secret_post`/`_basic` get a `fmcs_` secret (hash stored). Redirect URIs: https, http on a loopback address, or an app's own scheme; no fragments. Client ID metadata documents (CIMD) are not offered yet: claude.ai and ChatGPT fall back to registration. |
| Authorization | Code flow only, PKCE S256 only, `resource` (RFC 8707) must be the MCP URL or `/v1/api` (default: the MCP URL), exact redirect matching (a loopback http redirect may change only its port, RFC 8252). The response carries `iss` (RFC 9207). A pending request lives 15 minutes server side; the sign-in redirect and the consent page carry only its id. |
| Consent | `/v1/api/oauth/consent`, FirstMate's own page: the signed-in person and organization (switch in FirstMate to use another), the client's name and redirect host, read only or read and changes (changes only with `connect_api_write`), and what connected agents never do. Someone without `connect_api`, or in an organization with the API off, is refused there. A code lasts 60 seconds and is single use. |
| Connection | Exchanging the code makes an ordinary connection: `credential_kind: "oauth"`, `oauth_client_id`, named after the client, `client_kind` guessed from its name and redirect, 90 days, extended while the client refreshes. It is listed, checked and revoked exactly like a key. |
| Tokens | Access `fmat_…` for one hour; refresh `fmrt_…` for 90 days, rotated on every use. A used refresh token or code that comes back ends the connection. Revocation (RFC 7009, `POST /v1/api/oauth/revoke`): a refresh token ends the connection, an access token ends itself. Revoking the connection in Settings kills its tokens. Only hashes are stored. |
| Limits | Registration 20 an hour per address (600 an hour in all, per node); token and revocation 60 a minute per address; then the usual 180 calls a minute per connection. |

Redirects the hosted clients use: claude.ai and Claude Desktop `https://claude.ai/api/mcp/auth_callback`; Claude Code
`http://localhost:<port>/callback`; ChatGPT `https://chatgpt.com/connector_platform_oauth_redirect` (it uses this one
because FirstMate returns `iss`). Each registers its own through dynamic registration, so nothing is preconfigured.

**The web server must send OAuth discovery to Node.** Clients fetch the root `/.well-known/...` paths first. nginx on a
dev web node sent everything outside `/v1/` to PHP, which redirected these to `/portal/`, so discovery failed. Since
2026-12-15 the dev site has the `location ~ ^/\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)`
block (exactly these three; `acme-challenge` and the rest still go to PHP), applied in place on the web node (backup
`firstmeasure-development.before-oauth-well-known-20261215`) and kept identical in
`deploy/digitalocean/nginx-development-web.conf` and `tools/dev-push/host/install.sh` (which adds it on new nodes).
The matching block is staged in `nginx-web.conf.template`. It has not been activated on production.

On dev, Settings > Connections > API & agents uses the shared Connections panel. When the person
cannot see Connections, Settings > API & agents opens the same panel directly. Consent defaults to read.
A client explicitly requesting read alone cannot receive write access. Both HTTP and MCP require a
unique retry key (1–200 characters, `Idempotency-Key` or `idempotency_key`) for each invocation.
Keep this key unchanged when retrying the same operation.

Checked on dev 2026-12-15 with the official MCP TypeScript SDK client (what Claude Code and the MCP Inspector use):
401, protected resource metadata, authorization server metadata at the root well-known path, registration, consent,
token, `tools/list` and a tool call.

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
| `/v1/api/oauth/*` | OAuth: metadata, `register`, `authorize`, `consent`, `token`, `revoke` (see "Credentials") |
| `GET /v1/api/catalog` | The operations this connection can see, with availability |
| `GET /v1/api/operations/:kind/:id` | One operation's schemas, version, lifecycle and availability |
| `POST /v1/api/data/read`, `/data/list` | Read published data |
| `POST /v1/api/actions/invoke` | Run an action (requires `Idempotency-Key`) |
| `GET /v1/api/how-tos`, `/how-tos/:id` | The how-to index |
| `GET /v1/api/reference`, `/reference/:kind/:id`, `/reference/changelog` | Public, no key: every operation a connection can see (open or restricted, with reason, permission names, lifecycle, schemas; `?summary=1` without schemas). No organization data |
| `GET /v1/api/llms.txt`, `/llms-full.txt` | Public plain-text guide for language models, built from the same sources; the full one lists every operation |
| `GET /v1/api/install.md` | Public: how an agent installs the MCP server, built from `libraries/api-access/agent-setup.js` `installs()` (the same text as the install page). The site root `/llms.txt` (a static file, relative links) points here first |
| `GET/POST/DELETE /v1/api/organizations/:orgId/keys` | Key management, signed-in session |

MCP tools: `firstmate_search`, `firstmate_describe`, `firstmate_read`, `firstmate_list`, `firstmate_invoke`,
`firstmate_how_to_search`, `firstmate_how_to_read`. The tool set is deliberately small and generic: the catalog
changes daily, the tools do not, so an agent's configuration never goes stale. The server's `instructions` teach the
search, describe, then read or invoke loop.

Every call is rate limited per connection (180 a minute to start) and logged with the connection id, the operation
and the outcome. Every call rebuilds the person's authority, so a revocation takes effect at once; keeping it briefly is in
docs/optimization-backlog.md ("The FirstMate API rebuilds the person...").

## Versions and deprecation

Built 2026-12-14. Operations are already versioned (`id@version`): a registered version is immutable
(`action_version_immutable`, provider versions refuse duplicates). For outside builders that is not enough on its
own, so every operation version also has a **lifecycle**, stated where it is registered:

```ts
registerAction({ id: "company-profile.save", version: "1", ..., stability: "stable" });
registerDataProvider({ id: "contacts", version: "2", exports: { record: { ..., stability: "stable" } } });
// a stable version being replaced:
{ stability: "stable", deprecated: { since: "2027-01-10", sunset: "2027-07-10", replacement: "2", note: "..." } }
```

- `beta` (the default): reachable, may change in place. Most of the catalog is beta.
- `stable`: this version never changes incompatibly. A breaking change is a new version; the old one keeps working.
- `deprecated` (`{ since, sunset, replacement?, note? }`, ISO dates, UTC): calls still work and carry a warning until
  the sunset day ends; after it the API refuses the version with `api_version_sunset` (HTTP 410). A stable version's
  sunset is at least 6 months after `since`; registration fails otherwise (`platform/publication/lifecycle.ts`). A
  `replacement` is a bare version of the same operation or `id@version`, and must exist (`tests/api-versions.test.ts`).

Lifecycle is per data **export** (each export of a provider version is its own operation) and per action version.
It is shown by `describeAction` and `describeDataProvider` (`lifecycle` on each export), App Studio's
`describeOperation`, and the API's catalog and describe (`lifecycle` on every summary).

### Which version a call gets

The FirstMate API only (`api-access/versions.ts`):

1. A pinned `version` is used as asked: a retired one refuses with `api_version_sunset`, an unknown one with the
   usual not-found error.
2. Without a version: the newest stable version not past its sunset (versions compare numerically, so 10 is newer
   than 2); when there is none, the default version (the newest registered, or for an installed connector the
   version the organization installed).
3. The catalog and `describe` without a version show exactly the version an unpinned call would get. A pinned
   `describe` shows that version even when it is retired, marked.

Nothing inside FirstMate changes: the in-app assistant, automations, App Studio apps and bindings keep resolving
versions as before (pinned, or the registered default; external connectors through
`selectExternalActionVersion`/`selectExternalProviderVersion`). Lifecycle never substitutes a version for a pinned
one (publication-architecture.md).

### Warnings

A call that uses a deprecated version (pinned, or the only one left) answers normally and says so:

- HTTP: `Deprecation: @<unix seconds of since>` (RFC 9745), `Sunset: <HTTP date the version stops>` (RFC 8594),
  `Link: </v1/api/operations/<kind>/<id>?version=<v>>; rel="successor-version"` when there is a replacement, and
  the same `warnings` array in the JSON body.
- MCP: the tool result (`structuredContent` and its text) gains `warnings: [{ code: "api_version_deprecated", kind,
  id, version, since, sunset, replacement?, message }]`. The server instructions tell the agent to pass it on.

### The guarantee: the catalog snapshot

`public/v1/api-access/catalog.lock.json` holds every stable operation version's contract: kind, id, version,
effect, and the action's input and output schemas or the export's args schema, value schema and whether it is
listable (documentation keys such as `description` and `title` are left out, so rewording never moves it).
`tests/api-versions.test.ts` compares the registered catalog with it and fails when:

- a stable version's contract changed incompatibly (rules below);
- a stable version disappeared, or stopped being stable, before its sunset (never deprecated counts as no sunset);
- a stable operation, a compatible change, a new deprecation or a retirement is not yet in the snapshot.

After an intended change, rewrite it:

```
UPDATE_API_VERSIONS=1 node --experimental-sqlite --import tsx --test --test-force-exit tests/api-versions.test.ts
```

The rewrite refuses incompatible changes (publish a new version instead) and appends what changed to
`public/v1/api-access/changelog.json` (`{ date, operation, kind, version, change, detail }`, change one of `added`
(became stable), `changed` (compatible), `deprecated`, `removed` (retired after its sunset)). The API
documentation renders the changelog; commit both files with the change.

### Compatibility rules

What a caller **sends** (action input, data export arguments): the new schema must accept everything the old one
accepted. Incompatible: a field removed; a type no longer accepted (integer to number is fine, the reverse is not);
a newly required field; an enum value removed; extra fields newly refused (`additionalProperties: false`); a lower
maximum or higher minimum (length, items, value), or a new one; a changed `pattern`.

What a caller **receives** (action output, export value and list items): everything the old schema promised must
still hold. Incompatible: a field removed; a required field no longer required; a field that may now have another
type (including `null`); a field newly marked sensitive (`"x-fm-sensitive"`), because connections stop receiving it.

Either side: a changed `effect`, an export no longer listable, and any change inside `anyOf`, `oneOf`, `allOf`, `not`
or `$ref` (the checker cannot prove those compatible). Moving an announced sunset earlier, or withdrawing a
deprecation, is also refused.

Compatible, and what outside code must tolerate: new optional inputs, wider input types and enums, looser limits,
new output fields, new enum values in outputs, reworded descriptions, and new operations or versions. The checker
lives in `api-access/catalog-lock.ts`.

### Stable today

`company-profile.profile@1` and `company-profile.save@1` (2026-12-14). Everything else is beta. A version is marked
stable only when its schema is settled; the contacts reads wait for the sensitive-field audit, which may change what
a connection receives from them. Marking a version stable is a promise: never do it to fill the snapshot.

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
| Lifecycle metadata, API version selection and deprecation warnings, catalog snapshot, changelog | Built 2026-12-14; two operations stable |
| Sensitive field marker, redaction and provider audit | Live on dev (see "Sensitive fields") |
| Settings > API & agents, administrator view of every connection | Built 2026-12-14; one list since GP-647 (2026-12-15): own keys, or every connection with whose it is for administrators (`apps/settings/api-agents.js`; setup text shared in `libraries/api-access/agent-setup.js`) |
| OAuth 2.1 authorization server and consent screen | Built 2026-12-14 (`api-access/oauth.ts`); on dev with the nginx discovery block (2026-12-15); CIMD not yet |
| Customer and agent documentation | On dev 2026-12-14: `/documentation/apis/firstmate/`, public `GET /v1/api/reference` (+ `/reference/:kind/:id`, `/reference/changelog`) and `GET /v1/api/llms.txt` (`api-access/reference.ts`, `llms.ts`) |
| Agent self-install | On dev 2026-12-15: root `/llms.txt` (static `public/llms.txt`; production serves it on `app.1m8.ai` with no nginx change, and the marketing site `1m8.ai` needs its own copy pointing at `app.1m8.ai`), `/documentation/apis/firstmate/install.html`, `GET /v1/api/install.md`, Cursor install deeplink; registry entry drafted in `deploy/mcp-registry/` (not published) |
| Staff screen to open restricted operations | Later (Jack) |

## Files and tests

- `public/v1/api-access/`: keys and connections (`keys.ts`), the organization policy (`policy.ts`), the shared
  operations (`operations.ts`), MCP (`mcp.ts`), routes (`api.ts`, `route-access.ts`).
- `public/v1/platform/publication/exposure.ts`: the exposure table.
- `public/v1/platform/publication/sensitive.ts`: the sensitive marker, redaction and the name check.
- `public/libraries/apps/settings/api-agents.js`: Settings > API & agents (My keys, Everyone's connections for
  `manage_company_users`). `public/libraries/api-access/agent-setup.js`: the setup for each agent (Claude Code, Claude
  Desktop and claude.ai, Codex, Cursor, Antigravity, ChatGPT, any MCP client, curl), one module for this page and the
  documentation; each snippet names the vendor page it was checked against. ChatGPT's custom connectors take OAuth or
  no sign-in, never a key, so ChatGPT uses OAuth. Browser test: `tests/api-agents-settings-browser.test.mjs`.
- Versions: `platform/publication/lifecycle.ts` (lifecycle rules), `api-access/versions.ts` (which version a call
  gets, warnings, headers), `api-access/catalog-lock.ts` (snapshot and compatibility), `api-access/catalog.lock.json`
  and `api-access/changelog.json`.
- `public/v1/api-access/oauth.ts`: the OAuth authorization server and consent screen.
- Tests: `tests/api-access.test.ts`, `tests/api-oauth.test.ts`, `tests/api-sensitive-fields.test.ts`,
  `tests/api-versions.test.ts`, and `tests/route-access.test.ts` for route declarations.
