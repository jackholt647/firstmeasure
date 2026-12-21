# External connections

Implemented October 5, 2026. This is the external service integration layer,
not the existing partner-organization `connections` domain. Its server namespace
is `integrations`; customers see **Settings → Connections**.

## Relationship to the platform

External accounts publish through the same data and action registries as internal
apps. Agents, document modules, calculations and scope programs consume normal
publication bindings. They do not receive credentials or an HTTP proxy.

```mermaid
flowchart LR
  Settings[Settings Connections] --> Assistant[Shared global assistant]
  Assistant --> Catalog[Playbooks and connector packages]
  Assistant --> Draft[Versioned connector draft]
  Settings --> Vault[Secure credential form and vault]
  Draft --> Host[Bounded connector host]
  Vault --> Host
  Host <--> API[External HTTPS API]
  Host --> Sync[Leased sync and immutable snapshots]
  Sync --> Data[Shared data registry]
  Host --> Actions[Shared action registry]
  Events[Platform events and schedules] --> Automation[Existing code sandbox and publication bindings]
  Automation --> Data
  Automation --> Actions
```

The implementation is in `public/v1/integrations`. `api.ts` mounts at
`/v1/integrations`; `service.ts` owns accounts and execution; `publication.ts`
adapts them to the shared registries. The platform worker runs independent `integrations`, `integration-sync`
and `integration-descriptions` lanes. Sync rotates through due resources in bounded
batches so slow provider I/O cannot hold up event-driven automations. Single-host development uses the same
leased jobs through a local timer; web-only cluster hosts do not start it.

Built-in connections that need the platform's own OAuth client or domain writers are host adapters beside this
layer: Google Ads ([lead import](lead-import.md)) and [calendar sync](calendar-sync.md) (Google Calendar, Outlook and Apple Calendar).

## Definition, installation and credentials are separate

- **Connector version:** immutable, content-addressed instructions for requests,
  transformations, schemas, resources, authentication and webhooks.
- **Connection:** one organization's account installation, owner, optional
  personal visibility, draft/active version, enabled operations and user grants.
- **Credentials:** encrypted account values, separate from every definition,
  package, publication, conversation and ordinary activity record.
- **Playbook:** reusable nonsecret instructions, aliases, domain and documentation
  URLs. It may exist without an executable connector.
- **Package:** a reusable versioned definition. Installation creates a new disabled
  connection without credentials, permissions or automations from the source.

The catalog combines product-supplied guidance with organization-owned playbooks
and packages. It also lists every built-in service (status `builtin`, with `service`, the key of its row in Settings ›
Connections: Google Calendar, QuickBooks Online, Local Services Ads, Facebook Lead Ads and the social networks), so a
search finds them and the assistant sends the person to them instead of building a connector, and guidance (never a
connector) for what trade businesses connect by hand: ABC Supply, SRS, EagleView, Hover, a financing provider, Zapier
or Make. Tenant-authored packages are not automatically shared with
other customers. Additional product connectors can be curated into the catalog;
no production QuickBooks/Gmail integration is claimed by this change. QuickBooks Online was later built as a host
adapter ([quickbooks](quickbooks.md)) on [provider apps](provider-apps.md): services reached through one
FirstMate-registered app, with each organization's account context (such as a realm id) kept on its connection.

Saving a draft never changes the active version. Activation uses optimistic
revisions and explicitly selected operations. Defaults resolve to the active
version, including after rollback. Pinned inactive versions fail closed; the host
never substitutes a different implementation. Pause disables reads and actions;
disconnect also removes stored credentials. Imported history remains retained.

## Flexible contracts

`contracts.ts` defines the authoring schema, also exposed to the assistant by
`connections_contract`. Request and response schemas can be `{}`. Add descriptions,
optional properties and validated fields when supported by real evidence. A
sample is an observation, not a guarantee. Unexpected fields can be preserved.
Invalid records fail the sync generation without replacing the last complete one.

Operations specify an effect, input/output schemas, request template and optional
bounded JavaScript transformations. `{{name}}` interpolates an input; an exact
placeholder preserves its JSON type. `requestCode` receives `inputs.input` and
`inputs.request`; response code receives `inputs.response`, `inputs.input` and
`inputs.status`. Both return `{outputs:{...}}`, following the existing module
runtime. Neither gets platform bindings, arbitrary networking or credentials.
Request code cannot change the declared HTTP method or destination origin.

Resources choose live lookup or synchronized records. Sync definitions provide
the items path, stable record ID, next-page cursor and optional incremental
checkpoint and deletion marker. Live reads are explicitly live and cannot promise
historical replay. Local snapshots support ordinary publication reads for small
datasets and paginated listing for larger datasets.

Example resource configuration:

```json
{
  "id": "projects",
  "title": "External projects",
  "operation": "listProjects",
  "mode": "sync",
  "itemsPath": "items",
  "idPath": "id",
  "cursorPath": "next",
  "cursorInput": "cursor",
  "syncMode": "incremental",
  "checkpointPath": "watermark",
  "checkpointInput": "since",
  "deletedPath": "deleted",
  "intervalSeconds": 300,
  "schema": {}
}
```

Pagination and incremental watermarks are distinct. The next run starts at the
last committed watermark; it does not reuse the exhausted next-page cursor.
Incremental updates copy the preceding generation, then upsert or tombstone IDs.
Snapshot imports replace the complete set. A connector-version change starts a
new import rather than mixing records produced by different mappings.

## Execution, caching and delivery

SQL storage uses the platform's SQLite/PostgreSQL abstraction. Records are indexed
by organization, connection, resource, generation and stable record ID. A worker
stages at most five pages per sync step, resumes unfinished imports, and publishes
the new head only after a complete successful import. Readers do not call the
external API for synchronized resources. Cursor pagination stays on its original
generation even if a new sync finishes mid-list.

Each completed revision records an outbox entry in the same transaction. The
worker emits `connection.resource.updated` with the connection, resource, new
revision and previous revision, then acknowledges that entry. Event idempotency
handles a crash between delivery and acknowledgement. Consumers can use this
event for materialization invalidation; this change does not rebuild Stats or add
its aggregation engine.

Transient sync failures keep the last complete generation. Automatic retries use
bounded exponential backoff, and Settings shows freshness and failures. Limits
include a 15-second HTTP request deadline, bounded response size, 5,000 records
per page, a million processed records per import and the existing code sandbox
budgets. Connectors must use paging or narrower queries when exceeding them.

External writes go through shared action receipts and a durable dispatch claim.
Repeated keys cannot repeat an effect or change the original input. A lost
response after dispatch is **uncertain** and is not automatically retried. A
provider idempotency header can be configured, but this does not imply universal
exactly-once delivery. Operators must reconcile uncertain external effects before
issuing a new operation.

Retained revisions currently have no automatic garbage collection. This preserves
frozen consumer evidence; any future retention policy must account for those
references before deleting snapshots. Initial sync limits and retained-generation
storage cost should be sized for the services actually connected.

## Automations and usage descriptions

Connection automations use the existing bounded document-module code runtime and
publication binding session. They receive `inputs.event`, `inputs.settings` and
private state. They may read declared data and invoke declared actions from
multiple internal apps and external connections. They run as their current author,
with fresh authorization, never as an unrestricted worker principal.

Triggers are organization events, optional project filters and conditions, or
interval schedules. Event delivery and schedule buckets have stable job identities.
Rules retain immutable authored versions. Editing or disabling a rule invalidates
queued jobs for its prior revision. Jobs for one rule serialize state updates;
uncertain runs retain receipts and do not automatically repeat.

Document modules, scope templates, instantiated work plans/nodes and organization
automation rules index declared external references when authored.
Settings lists those uses alongside connection-owned automations. Usage descriptions
are generated with the shared agent runtime, cached by source revisions, and may
group multiple rules into one explanation. Every underlying source ID must occur
exactly once. Grouping changes presentation only, never executable rules. Failed
or stale descriptions fall back to the exact source titles and descriptions.

This index follows declared bindings; it does not claim to infer every possible
relationship from arbitrary source code or historical ad-hoc reads.

## Assistant and Settings

The connection tools are ordinary tools of the shared assistant (agent `assistant`), with its model, settings, user
instructions and memory; connection context augments the global instructions. Lead Import's page still embeds
`PlatformAssistant.mountSurface` with the private `connection:setup` conversation.

### Custom connections

Settings › Connections has one row of search and **Custom**. The search filters the rows and, while it has text, lists
what can be added from the catalog (`GET /library`): a built-in service is its own row (an alias finds it: "twitter" is
X), anything else opens a custom connection with "Help me connect <name>.", and **Custom…** is always last.

**Custom** is the agentic flow `connection_custom` (config library `flow_template/connection_custom`, played by
`libraries/flows/agentic.js` filling the Connections pane): the assistant on the left, the widget `connection` on the
right, and `connection_settings` (the connection's own screen: Overview, Data, Automations, Access, Activity, Setup)
once it has a draft. Its subject is `connection`: the person's own conversation about one connection,
`agentic-flow:connection_custom:<user id>.<key>`, for those with `manage_company_settings`. A new one's key is
`new_<hex>`; the first `connections_draft` in it links that key to the connection it makes, both ways
(`integrations/custom-flow.ts`), so opening the connection from "Your connections" (`conversationKey` on
`GET /connections/:id`) goes on in the same conversation; anyone else gets their own about the connection's id.

- The widget (`mountBuild` in `apps/settings/connections.js`): before a draft, examples a tap says to the assistant
  (ABC Supply, SRS Distribution, EagleView, Hover, a financing provider, Zapier or Make, any REST API with a key); then
  what it reaches, how it signs in and whether its credentials are saved, its operations and which are on, its last
  test (a Test button previews the first read operation) and what it feeds. Every connection tool in the flow pushes
  the widget's render (`showBuild`) and the page reads it again after each reply.
- Secrets: in the flow, `connections_credentials` opens the secure form in the widget (`set.secure_form`), not in the
  chat; the form says to the assistant only that the credentials were entered. The rule below is unchanged.
- Tests: a preview (the tool or `POST /connections/:id/preview`) keeps its outcome as `connection-test`: the operation,
  when, and the sample's shape (count and field names), never its values. The flow's per-turn context says what the
  connection is, its credentials state and its last test.
- Tests: `public/v1/tests/custom-connections.test.ts`, `tests/integrations-browser.test.mjs`,
  `tests/connection-services-browser.test.mjs`.

The assistant first searches guidance/packages, can inspect public documentation,
author drafts, preview a declared read operation, request credentials, activate
selected operations, sync, author automations, pause, save packages and summarize
uses. Existing assistant action gates apply. The UI has Overview, Data,
Automations, Access, Activity and Setup views. Logos are attempted from the service
favicon, fall back to initials, and can be replaced with a customer upload.

Secure credential renders contain only an opaque request ID. The native form
fetches its field specification and posts directly to the authenticated credential
endpoint. Values are never put into a user message, assistant tool result or
conversation history. Requests are bound to user, organization, connection and
authentication destination/configuration, expire after ten minutes, and are
single-use. Replacing a destination/authentication configuration requires new
credentials. Changing ordinary nonsecret mappings does not.

## One connection on its own

Every connection, built in (Google Calendar, QuickBooks Online, Google Ads, Facebook Lead Ads) or made with
the assistant, opens as one panel with one header: the service's mark and name, its state, one line of facts (what
it is connected to, counts, when it last ran), its buttons, and what it does behind an info button. Below the header
come its sections. `connectionPanel` in `apps/settings/connections.js` draws it, and a new connection view uses it
rather than its own header. The panel lays itself out by its own width (a container query), so it works in the
Settings page, beside a conversation and on a phone.

The panel is the widget `connections.connection` (version 1, `platform-widgets/connection-widgets.js`), configured
with `connection`: `google_calendar`, `quickbooks`, `google_ads`, `facebook_lead_ads` or a connection's id. Settings
opens every connection through the widget (`mountConnectionWidget`), so an assistant conversation or an agentic flow
(`source: "platform"`, `widget: "connections.connection"`) shows exactly what Settings shows. The widget reads no
published data of its own: each view calls its connection's routes, which authorize every request as they do in
Settings.

## Authorization and network boundary

Management uses the existing `manage_company_settings` permission; the seven
production flags remain unchanged. Account owners and authorized organization
administrators manage organization connections. Personal connections remain
owner-controlled. Other users require explicit read/write grants for individual
enabled operations. Discovery, live reads, cached reads, frozen replay and action
invocation recheck access and the active version. Cross-tenant discovery does not
publish another organization's definitions.

Outbound traffic requires public HTTPS. The host resolves all destination
addresses, rejects private/local targets, pins the selected address for the
request, and refuses redirects. A test-only exact-origin bypass supports the dummy
API; there is no production private-network switch. Authentication is injected by
the host. Provider error bodies and raw request inputs are not stored in run logs.
Known credential values are redacted before response transformations and previews.

Authentication currently supports bearer/header tokens, Basic and OAuth authorization
code with PKCE. OAuth state is user-bound and single-use. Refresh is serialized;
an uncertain token rotation requires reconnection. Webhooks currently support
HMAC-SHA256 over raw JSON bytes, configured signature/ID/type paths, allowed event
names, deduplicated delivery and connection-specific event namespaces. They cannot
forge internal `document.signed` events.

Unusual authentication/signature protocols, binary protocols and private-network
services require a deliberate host adapter extension. Flexible payload typing does
not bypass these boundaries. Operation effects are an authored contract: actual
provider semantics still need verification before enabling them.

## Runtime configuration and verification

Production and cluster hosts require `CONNECTIONS_ENCRYPTION_KEY`, a base64-encoded
32-byte key shared by the application and relevant workers. Store it through the
deployment secret mechanism, never source control. AES-256-GCM binds encrypted
values to organization and connection. Missing configuration fails closed.
Single-host development may generate a local `.connections-key` under its platform
storage root. Key rotation requires an explicit re-encryption migration or account
reconnection; changing the key alone makes existing credentials unreadable.

OAuth also needs `CONNECTIONS_PUBLIC_ORIGIN` set to the public HTTPS portal origin
and the provider application configured with
`/v1/integrations/organizations/<orgId>/oauth/callback` as its redirect path.
The shared assistant needs its existing model configuration; no new model account
is introduced. Automatic descriptions use that runtime and its usage limits.

Run from `public/v1`:

```text
npm run check
npm run test:publication
npm run test:integrations
npm run test:integrations:ui
npm run test:integrations:postgres
```

The connection fixture starts a real local HTTP server with deliberately irregular
data, paging, failed pages, writes, dropped responses, OAuth token rotation and
signed webhooks. Model responses are scripted while exercising the real shared
assistant tool loop. Browser tests use the real Settings connection component and
assistant renderer at desktop/mobile widths. These tests do not certify live
provider onboarding or a live model's decisions; verify those with the intended
provider account before rollout. No deployment is part of this implementation.

## One connection's screens

Every built-in connection is drawn by `connectionPanel` (`apps/settings/connections.js`) and moves through three screens.
A new connection uses these; it does not draw its own.

1. **Setup** (`panel.setup(key, …)`): not connected. The mark and name, one Connect button, then three one-sentence facts
   from `SETUP`. A sign-in that was started and closed (`authorizing`) is still not connected and shows this again.
2. **Choose** (`panel.choose(…)`): signed in, and a Page, location, channel or account still has to be picked. Nothing is
   picked for the person. "Change" on a connected connection opens it again with Cancel.
   It always says which account is signed in (`who`; the server keeps it as `signedInAs`: a Google address, which every
   Google connection asks for with `GOOGLE_EMAIL_SCOPE`, or a Facebook name). An account with nothing to choose says so,
   and signing in with another becomes the main button.
3. **Connected** (`panel.set(…)` and `panel.body`): the header has the state and the buttons, Disconnect last; the body is
   cards of rows (`cxCard`, `cxItem`, `cxSwitch`), the first always "Account", saying what it is connected to.

A state is one of `STATES` (Not connected, Finish setup, Sign in again, Needs attention, Paused, Connected, Sample), in the
panel's header and in the connection's row alike. A social network's publisher reports `issue: "choose" | "error"` so its
row can say the same as its panel.

Facebook, Instagram, Facebook Lead Ads and Threads are **one** connection, "Facebook & Instagram" (`mountMeta`, widget
connection `meta`): one Facebook sign-in and one Page carry the first three, and Threads is a second sign-in on the same
screen. `social_facebook`, `social_instagram`, `social_threads` and `facebook_lead_ads` open that same screen.

Run `tests/connection-setup-browser.test.mjs` for changes here.
