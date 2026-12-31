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

Google Ads is built in (below), not a webhook connector: the assistant never authors one for it. Other providers
require their verified protocol and mapping; unsupported signature or subscription verification protocols need a
host adapter. Provider-side subscription setup must be performed through an authorized declared operation or
completed by the user.

## Google Ads

Rebuilt December 18, 2026 (dev). One connection per organization (`integrations/google-ads.ts`, record
`google-ads/google_ads`) brings in both kinds of lead an advertiser gets from Google Ads. It is the
`connections.connection` widget and Settings › Connections › Google Ads, drawn with the shared connection panel; the
Lead import tile of setup `google_ads` shows the same panel. Google's own LSA lead delivery needs Reserve with
Google partnership, so Local Services leads are read through the Google Ads API instead.

- **Sign-in (Local Services leads only).** The shared Google provider app (`google`,
  [provider apps](provider-apps.md)) with the consumer `google_ads`, which asks only for
  `https://www.googleapis.com/auth/adwords` (incremental consent) and refuses a sign-in that did not grant it.
  Callback `/v1/integrations/apps/google/oauth/callback`; the client is the platform's Google client. Tokens stay in
  the vault. After sign-in the
  consumer lists the Ads accounts it reaches (`listAccessibleCustomers`, then `customer_client` level 1 under each
  manager); a single client account is chosen automatically, otherwise the person ticks the accounts to import
  from (status `choose_accounts`). Only accounts that sign-in was seen to reach can be chosen; a client reached
  through a manager is read with that manager as `login-customer-id`. One sign-in covers up to 100 accounts.
- **Polling.** The platform worker's `google-ads` lane polls a due connection (every 15 minutes by default, with
  backoff). Per chosen account, GAQL on `local_services_lead` (`creation_date_time >= cursor`, oldest first) feeds
  `importLead` with `source_id` `google-ads:lsa:<customer id>` and provider `google_lsa`, so the delivery ledger
  makes each lead arrive once; each account has its own cursor. The first window is `backfillDays` (default 7).
  Wiped-out leads are recorded as rejected. A number with an extension is a Google tracking number shared by many
  callers: it stays in `provider_fields` and is never given to contact matching.
- **Conversations and recordings.** `local_services_lead_conversation` becomes one `lead.conversation` work event
  per conversation on the lead's project. `call_recording_url` is fetched on the server with `safeFetch` (audio
  only, 60 MB, 30 s; the token goes only to Google hosts) and kept as project library media in the project's own
  `lead_call_recordings` field (type `audio`). A failed fetch retries with backoff, six times.
- **Feedback.** Off by default. When on, `opportunity.won` / `.lost` after that moment send `ProvideLeadFeedback`
  once per lead.
- **Lead forms (no sign-in).** Turning lead forms on gives the connection a webhook URL,
  `${CONNECTIONS_PUBLIC_ORIGIN}/v1/integrations/google-ads/lead-forms/<hook id>`, and a key (vault secret
  `google_ads_forms`). The person pastes both into each lead form's lead delivery options in Google Ads. Google posts
  each submission ([protocol](https://developers.google.com/google-ads/webhook/docs/implementation)); the route takes
  no session: the hook id names the connection and `google_key` must match the key (timing-safe). The lead is
  imported as the person who connected, after `authorizeLeadImport`, with `source_id` `google-ads:form`, provider
  `google_ads`, `lead_id` as its identity and `gcl_id` kept. Contact columns (`FULL_NAME`, `EMAIL`, `PHONE_NUMBER`,
  address columns and their work variants) become the contact and address; every other answer goes in the
  summary and `provider_fields.answers`. `is_test` deliveries ("Send test data") are noted and make no lead.
  Answers: `{}` (200) when taken in or already taken; 403 for a wrong key or forms turned off and 404 for an unknown
  address, which Google does not retry; 409 while the same lead is being taken in, which it does. "Get a new key"
  retires the old one; the URL stays. Disconnecting deletes the address.
- **CRM sources.** Turning either part on adds a "Google LSA" (`lead_source.provider = google_lsa`) or "Google Ads"
  (`= google_ads`) source to the organization's CRM source catalog if it has none for that provider.
- **Sample mode.** On non-production hosts (or with `GOOGLE_ADS_SAMPLES=1`) "Try a sample account" connects a
  sample that reads recorded fixtures (`google-ads-fixtures.ts`): three leads, a wiped-out lead, messages and two
  calls with recordings. "Send a sample lead" posts a sample lead form through the real route with the real key.
  The sample cannot be turned into a Google sign-in; disconnect it first.

**Google Cloud project `firstmate-493422` (December 18, 2026).** The Google Ads API is enabled and has **Explorer**
access: 2,880 operations a day against live accounts, the reason for the 15-minute default. Basic access needs
Google's brand verification first. The OAuth consent screen lists the `adwords` scope, which is sensitive: until
Google verifies the app (a justification and a demo video), people see the unverified-app screen and at most 100
users can sign in. Developer tokens were sunset 2026-09-09; a token in `google_ads_developer_token` is still sent
if set.

**Verified against Google:** nothing yet. Field names, enums, the search and feedback REST paths follow the v26
reference. Not verified: the live response shape, whether `>=` filters on `creation_date_time`, recording URL
access, feedback acceptance, and the exact menu path to a lead form's webhook in Google Ads.

## Sources

Settings › Forms and Leads › Lead import is a grid of **source tiles** (GP-585), not a page per provider. The
kinds of source are data: config library kind `lead_source` (`config-library/kinds/lead_source.ts`), one entry per
tile with its copy, icon, brand colour, order, the switches it needs (`requires`) and how it is set up (`setup`):
`google_ads` (the Google Ads connection's own panel), `email_inbox` (the branch's unique inbox) or `connection` (a provider, webhook or API the assistant
builds as a connection; `connection.prompt` is what the assistant is asked and `connection.match` the words that
claim an existing lead connection, else the generic `webhook` / `api` entry for its protocol claims it). Add a
provider by adding an entry, not code; a new kind of setup is code in `LEAD_SETUPS`
(`libraries/apps/settings/connections.js`) plus a value of the kind's `setup` enum.

`lead-import.sources` (`leads/sources.ts`, `manage_company_settings` and `platform.lead_import`) returns the
entries in order with each one's switches and whether they are on, a status (`connected`, `attention`,
`available`, `off`) and the accounts or connections that are that source (names and states, never credentials).
The page shows connected sources first ("Your sources"), then the rest ("Add a source"). A tile opens its source
on its own (`FirstMateLeadSources.mountSource`); a source whose switch is off says so and turns it on in place
(`Portal.capabilities.update`, as the person). "Set up with the assistant" asks the page's own assistant: the page has no
conversation of its own.
Recent deliveries name the account or connection each lead came through.

The same view is the platform widget `leads.source` (`platform-widgets/catalog.json`, renderer
`platform-widgets/lead-source-widgets.js`, config `source`): asked to set up Google Ads leads, the
assistant shows that one tile's setup with `platform_show_widget` instead of the whole page. In the widget,
"Set up with the assistant" sends the source's prompt to the conversation it is in.

"Try a sample account" (Google Ads, dev hosts) is one sample connection per organization: a second click returns the
same connection instead of a second one that would import the sample leads again.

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
