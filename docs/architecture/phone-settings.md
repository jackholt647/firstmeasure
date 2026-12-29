# Unified phone settings

The screens are Communications' settings (GP-745, [Communications](communications-app.md#settings)): My phone, Numbers (lines, teams, new and moved numbers), Calls and Texts. An organization with texting and without Communications keeps its registration in Settings › SMS. This document is the server side. Tracking numbers, website tracking and number reputation are not finished: they are off for everyone (`comms.number_marketing`) and have no screen.

## FirstMate calling is its own switch (GP-659)

Communications (`apps.comms`) is texts, the email inbox, portal chat and call lists. FirstMate calling is the feature
`comms.voice` ("FirstMate Calling", under Communications in Settings › Apps), off unless an organization turns it on
(no `capability_defaults` entry; the Instant full org's `all_on` base has it on). It covers browser calls on the
company's numbers, incoming call routing, voicemail, the live Call center and supervision. Setting up texts
(`comms.setup.start` with `phone`) never turns it on.

- One switch in force everywhere: `voiceSettings()` (`comms/calls/settings.ts`) reads `enabled` as false while
  `comms.voice` is off; `storedVoiceSettings()` is what was saved, kept for when it is turned back on. Every check of
  `settings.enabled` (browser calls, endpoint tokens, incoming routing, conferences, supervision) follows it.
- `voice/status` carries `voice_feature`, and its `channels.calls` is `ready` while calling is off: there is nothing to
  set up, each person calls from their own phone.
- Routes that are only FirstMate calling need `comms.voice` (phone settings and provisioning, voice numbers, endpoint
  sessions and diagnostics, voicemail, `voice/center`, supervision, conference and supervision actions); a browser
  call is refused with `voice_feature_off`. Call records, external calls, call lists, follow-ups and history need only
  Communications.
- In the browser, a call falls back to the device's dialer (`tel:`) and an external call log (calling-runtime.js), the
  Call center member of Communications is not offered (`CommunicationsUI.voiceOn()`), the phone tray has no Voicemail
  and offers no calling setup, and the settings have no Calls page and only the texting half of My phone and Numbers.

Run `tests/customer-calls.test.ts` and `tests/comms-setup.test.ts` for changes here.

## Runtime behavior

The customer-call resource store holds versioned `phone_personal`, `phone_line`, `phone_group`, `phone_messaging`, `phone_greeting`, `phone_lead`, `phone_port`, `phone_order`, `phone_sms` records. Existing SQL storage initializes these without a destructive migration. Writes reject stale revisions; authorization uses existing organization and department permissions. Existing 10DLC registrations and their compliance gates remain authoritative.

Incoming calls snapshot tracking attribution before routing. Configured lines resolve line routing, group routing, individual settings, then company defaults. Personal availability/hours exclude off-duty members. Destinations include users/groups, external forwarding, voicemail, announcements and keypad menus. Strategies include fixed order, longest idle, round robin and simultaneous ringing. A transactional winner claim disconnects late simultaneous answers. Queue limits, timeouts, holidays and after-hours destinations are enforced by the call worker. Existing call recording consent, retention, disposition and transcription policies continue to apply.

Voicemail greetings can be spoken text, uploaded MP3/WAV, or a browser recording converted to mono WAV. Carrier audio URLs are signed and expire. Shared mailbox media requires recording permission, not merely call access. Individual text/missed-call/voicemail/push choices feed the existing notification system.

Scheduled outbound SMS remains locally queued until due so consent, sender authority, active registration and current sending hours can be checked at dispatch. Contact-local windows honor the contact time-zone tracking setting and an explicit unknown-zone hold/fallback. Policies support expiry, cancellation on reply/workflow completion, manual-message inclusion and consent-gated automatic replies with cooldowns. Additional sending lines attach to approved 10DLC registrations and verify carrier campaign assignment at dispatch.

## Attribution

A dedicated static number identifies an advertising source, medium, campaign, ad ID and landing page. Calls retain an immutable snapshot; first/last lead touches tolerate duplicate/out-of-order processing. Unambiguous existing project matches receive attribution. Reports include calls, unique callers, answered/missed calls, voicemail, talk time and qualified/converted inquiries, with CSV export and manual lead/project association. Conversion counts describe current outcomes for inquiries first seen in the selected interval. Website number insertion and visitor/session matching are now implemented in the [phone marketing infrastructure](phone-marketing.md). Ad-platform conversion uploads remain a separate integration.

## Carrier operations

Telnyx contracts were checked against its official OpenAPI specification. Port requests support local drafts, portability checks, carrier drafts, account/service-address details, requested activation date, LOA/bill/CSR uploads, requirements/status refresh, explicit submission and cancellation. PIN/account inputs go directly to Telnyx and are not stored in local resource JSON. Uploaded documents are linked immediately. Port completion imports the owned number and verifies voice routing; SMS authorization remains a separate registration step. Ordinary ports are not force-activated using the FastPort-only activation endpoint.

Purchases require a fresh matching carrier quote and a durable customer reference. An ambiguous purchase/port submission is reconciled by that reference before another POST can occur. Development blocks carrier purchases, port submissions and new SMS registration assignments; local drafts and existing sandbox lines remain usable. No customer number or paid carrier action is exercised by automated tests.

Billing uses existing invoices/subscriptions and real carrier usage records. No customer price or new recurring charge is invented from carrier cost. Status/requirements refresh is user initiated. Browser endpoints retain the existing one-active-device-per-user design; native mobile push ringing is outside this change.

## Hosted policy pages

A 10DLC campaign needs a public privacy policy and SMS terms. Carriers check that both pages name the registered
brand, are public without a login, say mobile numbers and SMS opt-in data are never sold or shared with third parties
for marketing, and agree with the opt-in wording and the HELP/STOP replies. They do not have to be on the brand's own
domain, but a generic FirstMate policy would be refused. So FirstMate hosts one pair of pages per registration
(FM-585, `messaging/policy_pages.ts`):

- The registration chooses with `campaign.policyPages`: `firstmate` (the wizard's default for a new registration) or
  `own`. A draft whose links were typed before this, or a submitted campaign, keeps its own pages.
- With `firstmate`, the server always sets `privacyPolicyLink` and `termsAndConditionsLink` to
  `<PUBLIC_BASE_URL>/v1/messaging/sms/policies/<org>/<registration>/privacy` and `/terms` on create and on every save,
  whatever the browser sent. Every public profile carries those URLs as `hosted_policy_pages`.
- `GET /v1/messaging/sms/policies/:orgId/:profileId/privacy|terms` is public on purpose (carrier reviewers and
  customers open it). It answers 404 unless that registration chose hosted pages and has a business name and a support
  email or phone. The page is static HTML with `default-src 'none'` and `noindex`.
- The wording is config library data, kind `sms_policy_page`, entries `privacy_policy` and `sms_terms`. `{{brand_name}}`,
  `{{legal_name}}`, `{{website}}`, `{{support_email}}`, `{{support_phone}}`, `{{address}}`, `{{message_types}}`,
  `{{privacy_url}}` and `{{terms_url}}` are filled from the registration. A paragraph with an empty placeholder is left
  out. A save is refused if it uses an unknown placeholder, if the title does not name the business, if the page
  gives no contact details, if the privacy policy drops the no-sharing statement, or if the terms drop STOP, HELP,
  frequency, rates or the privacy link. Edit it with `node tools/config-library/cli.mjs`; no release.
- `{{support_email}}` is the company inbox when there is one (FM-584, `orgPublicEmailAddress` in `email/engine.ts`): the
  company's own domain once its email records check out, else its FirstMate Mail address; the registration's typed
  email only before either exists. Mail to it lands in the Communications inbox and notifies like any inbound email,
  whether or not the sender is a customer and whether or not email is set up. The inbox is created as soon as any
  channel is set up (`startCommsSetup`) or a registration is saved (`ensureDefaultSenderIdentities`).
- The page is self-contained (inline CSS, system fonts, no scripts or images): the business name and initials, both
  pages as tabs, numbered sections with an on-this-page list and a contact card, with dark mode and print styles.
- Campaign submission accepts exactly the registration's own hosted URLs without fetching them (it checks the business
  name, the contact details and the wording instead). Any other link must still be a public HTTPS page on the
  registered business website (`verifyPublicPolicyUrl`).
- Reviewers also look at the brand's website, so the wizard asks the business to link both pages from its website
  footer and from any form where customers give their mobile number.

Run `tests/messaging-api.test.ts` (the FM-585 tests) and `tests/policy-url.test.ts` for changes here.

## Deployment and verification

Deploy the additive API and workers together. An older worker must not consume the new `phone_attribution` and `phone_notice` job kinds. Preserve each development role's actual live baseline and compiled dependencies. No production activation is authorized by this task.

Focused tests cover authentication/tenant isolation, revision conflicts, membership/loop validation, DST and missing-zone windows, ordered attribution, simultaneous-answer arbitration, signed audio, development carrier isolation, mocked Telnyx port recovery/documents and after-hours routing. The browser test exercises real form submissions against mocked HTTP contracts, existing 10DLC handoff, billing navigation and mobile bounds. Live carrier audibility and an actual transfer require a separately authorized test number.

The broader communication suite has a pre-existing email-notification visibility failure, reproduced with the original notification module from `f7b6dd78`. It is not hidden by changing that assertion.


## October 11: outgoing voicemail, dialing pools, reputation

My Phone now saves a separate outgoing recording and opt-in voicemail-drop scope
(power dialing or all browser calls). Creation snapshots the recording. Only the
customer carrier leg requests Telnyx premium AMD. The conference waits for a
human result; a confirmed beep starts a single durable playback command. Unknown
results or 45 seconds without a confirmed beep connect the caller normally. A
correlated `call.playback.ended` with `status=completed` records delivery and ends
the customer leg. Duplicate, canceled, inbound and late events cannot start a
second drop. Provider uncertainty is recorded, not retried blindly. Existing
wrap-up requirements still apply. These are audio calls placed by an available
user, not ringless voicemail.

Personal power-dial pools use owned, active, assigned numbers in the correct
branch. Selection and call creation share the SQL transaction/advisory lock.
Round robin chooses the least recently used number; least-used chooses the
fewest outgoing attempts over the rolling 24 hours. All browser outbound calls
count, including manually placed calls. Per-number limits, cooldowns and optional
high-risk exclusion pause the dialer if no number qualifies. Permissions and
number ownership are checked again before carrier dispatch. The chosen number
is retained on the call and stable under request retries. Existing suppression,
call capacity, device readiness and outcome requirements remain enforced.

Reputation uses Telnyx enterprise-scoped APIs. Managers now register their
business and sign its authorization in Phone Settings (see the onboarding
section below). Each enterprise belongs to exactly one organization; tenant
users cannot select arbitrary enterprises from the shared carrier account.
`TELNYX_REPUTATION_ENTERPRISES` remains a legacy operator mapping fallback.
Both reputation `status` and `loa_status` must be approved before monitoring.
Account-level carrier terms remain a separate platform-operator step.

Managers can enroll/remove their active numbers, change the carrier's monitoring
schedule, sync cached results, and request a confirmed billed refresh. Telnyx
runs the scheduled checks. The existing voice maintenance worker polls cached
inventory every 15 minutes and stores the last 30 score snapshots, timestamps,
and errors. Polling uses the list endpoint: a single-number GET could cause a
billed first lookup even without `fresh=true`. The UI shows actual nullable
scores and their carrier update time. Cached high-risk results remain excluded
until refreshed or the user disables that preference; unknown results are not
claimed to be healthy. Development prevents enrollment, fresh lookups and
frequency changes. No real carrier enrollment or calls were used during tests.

No schema migration is required: settings, score snapshots and durable work use
existing tenant-scoped voice resources and call jobs. Web and worker must be
released together because the worker consumes new voicemail detection jobs.

Provider references checked October 11, 2026:
- https://developers.telnyx.com/docs/voice/programmable-voice/answering-machine-detection
- https://developers.telnyx.com/docs/number-reputation/phone-numbers
- https://developers.telnyx.com/docs/number-reputation/settings
- https://developers.telnyx.com/docs/number-reputation/quickstart

## Shared publication contracts

See [Phone Settings data, actions and triggers](phone-publication.md) for the typed
exports, permission-checked domain actions, durable event bridge, dedicated carrier
flows, tests and coordinated worker rollout dependency.


## Reputation onboarding (October 12)

Phone Settings now owns a guided business registration, authorization, approval,
and number-enrollment flow. Save validated company/contact/address details as a
local draft; EIN is entered only when registering/correcting and is sent directly
to Telnyx. Registration creates a tenant-bound Enterprise with a stable customer
reference. Existing operator enterprise mappings remain supported. Customers
cannot select or supply arbitrary enterprise/document IDs.

Download and review Telnyx's current LOA PDF, then draw a signature (embedded by
Telnyx in its PDF) or upload a signed PDF. Submission requires an authorized signer,
explicit authorization/terms acceptance and confirmation of carrier activation
fees. Persist only document references, hashes, signer identity and timestamps;
PDF and signature bytes are transient and are excluded from publications/logs.
The platform account operator separately accepts account-wide Number Reputation
terms. Customer acceptance does not authorize changing shared-account terms.

Both enterprise and LOA approval are shown independently with carrier rejection
reasons. A rejected LOA can be replaced. Correcting rejected business details
explicitly resets the carrier reputation registration and requires a fresh LOA.
Carrier activation starts with manual checks; customers may then choose Telnyx's
refresh cadence, enroll/remove active numbers and request fresh checks. The UI
supports remediation submission and asynchronously polled per-number outcomes;
review does not guarantee removal from every carrier's spam list.

Carrier mutations record an operation intent before dispatch. A per-company lock
prevents concurrent changes, and completed operations reuse their result. Network
or ambiguous outcomes remain locked instead of blindly repeating paid requests.
Refresh can reconcile deterministic enterprise/authorization/enrollment state.
An operator can record the carrier request reference and verified outcome to
release an unresolved attempt after checking the provider records; this does not
automatically retry, reverse or fabricate a provider result.

Disabling reputation removes carrier monitoring while retaining ordinary phone
service. Re-enrollment requires fresh authorization. The existing phone owner
polls enrollment/review state every 15 minutes and uses the same Work outbox.

Per the revised product scope, this work deliberately adds no checkout, price,
subscription, customer charge or billing entitlement. Carrier fees still apply
to explicitly confirmed live Telnyx commands. Development permits local business
drafts and blocks external registration, PDF signing/submission and paid commands.
Provider behavior is covered by injected-carrier tests; no real signup, signature
submission, paid enrollment or remediation is executed during validation.


## Website tracking and broadcast follow-up

[Phone marketing infrastructure](phone-marketing.md) documents stable source links,
website number pools, the consent-aware website snippet, campaign audiences and
controls, background delivery, reporting and shared publication contracts. Missed-call
textbacks now verify customer-care consent purposes and keep a durable event receipt
in addition to their cooldown. The new marketing setup screens live in Phone Settings;
other apps consume the same backend data/actions rather than implementing a second
phone or SMS transport.
