# Lead import

Implemented October 6, 2026. Email inboxes, Connections webhooks, synchronized
API resources and the published `leads.import` action share the canonical
`leads/intake.ts` service. Website forms continue to use their forms domain writer.

## Intake and recovery

Each delivery has an organization, source and stable external identity. A durable
claim precedes project creation; PostgreSQL advisory locking serializes competing
hosts. Retries retain the original project identity and do not repeat contact,
workflow or notification creation. Different connections have distinct source
namespaces. Contact-only leads are valid; provider fields and connector version
are retained as provenance.

An interrupted dispatch becomes uncertain. It is never automatically replayed.
An authorized project manager reviews the retained project and workflow, then
records an imported or dismissed outcome and a note. Mapping failures occur
before dispatch and may be corrected and redelivered. Delivery history excludes
raw messages and credentials. Reading history does not mutate receipts.

The ledger is an additive `lead-intake` SqlStore. Rollback preserves it: deleting
receipts or enabling older code that bypasses intake would remove retry protection.

## Unique email inbox

The Cloudflare delivery Bearer token is accepted alongside existing webhook token
headers. Hosted requests fail closed without configuration. A provider message ID
is preferred; a stable sender/subject/body hash is the fallback. Extraction supports
general service inquiries, rather than requiring roofing keywords. Non-lead mail
is recorded as rejected. Inbox regeneration revokes previous aliases; the provider
must be updated to use the new address. Inbox provisioning and settings writes
serialize per branch. Existing FirstMate Mail routing remains the delivery channel.

## Connections

`definition.leadImport` configures webhook or resource mode, branch, external ID
path, provider, notification roles and bounded evaluate-only mapping code. Code
receives `inputs.record` and returns `outputs.lead`, or `outputs.skip` and a reason.
It has no data/action bindings. `connections_lead_preview` validates a sample
without writing leads. Intake checks the current owner's membership, Connections
access, project management permission and lead-import capability. Pausing stops
new intake. Polling consumes complete snapshots in a separate worker lane with a
durable cursor; import latency does not block event automation or synchronization.

Webhooks support HMAC-SHA256, a header token or a JSON body token, with credentials
stored through Connections' private encrypted credential flow. Generic event
allowlists, credential redaction and event deduplication remain in place.
Webhook-only connectors may have no outbound operations.

Google Ads delivery is supported through body-token verification at `google_key`,
`lead_id` identity, a default `lead.received` event and `is_test` suppression.
Map `user_column_data` by `column_id`, preserving useful campaign fields. See
[the official protocol](https://developers.google.com/google-ads/webhook/docs/implementation).
Its guidance entry is not an already connected account. Other providers require
their verified protocol and mapping; unsupported signature or subscription
verification protocols need a host adapter. Provider-side subscription setup must
be performed through an authorized declared operation or completed by the user.

## Google Local Services Ads

Added December 4, 2026 (dev). Google's own LSA lead delivery needs Reserve with Google partnership; this
imports LSA leads through the Google Ads API instead (`integrations/google-lsa.ts`), which needs none.

- **Connection.** Settings › Forms and Leads › Lead import › Google Local Services Ads. Each
  organization signs in with the Google account that runs its ads (or its agency's manager account).
  The OAuth client is the platform's (`google_ads_client_id`/`_secret` in internal `server_config`,
  falling back to Gmail's `gmail_client_id`/`_secret`), scope `https://www.googleapis.com/auth/adwords`,
  PKCE, one redirect URI for every organization:
  `${CONNECTIONS_PUBLIC_ORIGIN}/v1/integrations/google-lsa/oauth/callback`. The single-use state names the
  organization and user; the callback still requires that user's session, `manage_company_settings` and
  `platform.lead_import`. Tokens are in the Connections vault (encrypted, bound to organization and
  account); Settings never receives them. After sign-in the person picks the Ads account (and the manager
  account it is under, sent as `login-customer-id`). Connecting adds a "Google LSA" source to the CRM
  source catalog (rule `lead_source.provider = google_lsa`), so funnel reporting names it.
- **Polling.** The platform worker's `google-lsa` lane polls due accounts every minute (each account every
  5 minutes by default, with backoff on failures). GAQL on `local_services_lead`
  (`creation_date_time >= cursor`, oldest first) feeds `importLead`, so the delivery ledger makes each lead
  arrive once; the cursor commits after each outcome. The first window is `backfillDays` (default 7) before
  connection. Wiped-out leads (no contact details) are recorded as rejected. A number with an extension is
  a Google tracking number shared by many callers: it stays in `provider_fields` and is never given to
  contact matching. Contact matching and merging are otherwise unchanged.
- **Conversations.** `local_services_lead_conversation` (`event_date_time >= cursor`) becomes one
  `lead.conversation` work event per conversation on the lead's project (channel, participant, call
  duration, message text), shown in the project and contact History.
- **Recordings.** `call_recording_url` is fetched on the server with `safeFetch` (audio only, 60 MB, 30 s);
  the account's token is sent only to Google hosts, and `safeFetch` drops `Authorization` on a redirect to
  another origin. Whether Google requires the token or expires the URL is not documented; keeping our own
  copy makes that moot. The copy is project library media (counted in storage billing), listed in the
  project's own `lead_call_recordings` field (type `audio`, added to that project's
  `custom_field_schema`), where it plays inline. A failed fetch retries with backoff, six times.
- **Feedback.** Off by default. When turned on, `opportunity.won` / `.lost` events after that moment send
  `ProvideLeadFeedback` once per lead (defaults: won = `VERY_SATISFIED`/`BOOKED_CUSTOMER`, lost =
  `DISSATISFIED`/`NOT_READY_TO_BOOK`, configurable per account).
- **Sample mode.** On non-production hosts (or with `GOOGLE_LSA_SAMPLES=1`) "Try with sample data" connects
  an account that reads recorded fixtures in the REST response shape (`google-lsa-fixtures.ts`): three
  leads, a wiped-out lead, messages and two calls with recordings.

**Verified against Google:** nothing yet. Field names, enums, the search and feedback REST paths and headers
follow the v26 reference and protos. Not verified: the live response shape, whether `>=` filters on
`creation_date_time`, recording URL access, and feedback acceptance. Google Ads API access now belongs to
the Google Cloud project that owns the OAuth client (developer tokens were sunset 2026-09-09; a token in
`google_ads_developer_token` is still sent if set). Production accounts need Explorer access or higher.

## Sources

Settings › Forms and Leads › Lead import is a grid of **source tiles** (GP-585), not a page per provider. The
kinds of source are data: config library kind `lead_source` (`config-library/kinds/lead_source.ts`), one entry per
tile with its copy, icon, brand colour, order, the switches it needs (`requires`) and how it is set up (`setup`):
`google_lsa`, `email_inbox` (the branch's unique inbox) or `connection` (a provider, webhook or API the assistant
builds as a connection; `connection.prompt` is what the assistant is asked and `connection.match` the words that
claim an existing lead connection, else the generic `webhook` / `api` entry for its protocol claims it). Add a
provider by adding an entry, not code; a new kind of setup is code in `LEAD_SETUPS`
(`libraries/apps/settings/connections.js`) plus a value of the kind's `setup` enum.

`lead-import.sources` (`leads/sources.ts`, `manage_company_settings` and `platform.lead_import`) returns the
entries in order with each one's switches and whether they are on, a status (`connected`, `attention`,
`available`, `off`) and the accounts or connections that are that source (names and states, never credentials).
The page shows connected sources first ("Your sources"), then the rest ("Add a source"). A tile opens its source
on its own (`FirstMateLeadSources.mountSource`); a source whose switch is off says so and turns it on in place
(`Portal.capabilities.update`, as the person; with Connections on, the page draws again with its assistant).
Recent deliveries name the account or connection each lead came through.

The same view is the platform widget `leads.source` (`platform-widgets/catalog.json`, renderer
`platform-widgets/lead-source-widgets.js`, config `source`): asked to set up Google Local Services Ads, the
assistant shows that one tile's setup with `platform_show_widget` instead of the whole page. In the widget,
"Set up with the assistant" sends the source's prompt to the conversation it is in.

"Try with sample data" (Google LSA, dev hosts) is one sample account per branch: a second click while the first
import runs returns the same account instead of a second one that would import the sample leads again.

## UI and assistant

Company settings exposes the source tiles and paginated delivery history.
With Connections on, the shared Connections assistant sits beside them, and a
connection source's "Set up with the assistant" drafts its prompt there.
Connection detail displays its webhook URL, lead configuration and outcomes.
The shared assistant can provision the inbox, inspect deliveries, preview mappings,
author Connections drafts and record an explicit delivery review. Activation is
separate from draft creation. Secrets are entered only in the private credential
widget.

The typed `leads.import` action requires project management, lead-import capability
and an action idempotency key. `lead-import.deliveries` publishes authorized branch
history through the existing catalog. No raw collections or credentials are exposed.

## Verification

`npm run check`, `npm run test:publication`, isolated email and Connections suites
with SQLite and embedded PostgreSQL, and Connections/lead-history browser tests.
Coverage includes token failures, retry races, source/tenant isolation, optional
address, provenance, test webhook suppression, mapping preview without effects,
polling snapshot replay, revoked access, action receipts, pagination, mobile layout
and explicit recovery review.
