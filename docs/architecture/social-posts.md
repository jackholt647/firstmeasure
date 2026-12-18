# Social posts in Agentic Flows

From CRM Overview, choose Schedule, a one-time social media post and Create with FirstMate.
The staff templates `social_post` and `social_post_now` live in the config library as
`flow_template` defaults. The first opens scheduling and the other opens manual sharing.
A company can copy either into its own flow. Both include prompts for roofing companies.

## Settings and demo companies

Settings → Connections reads the Google Calendar and QuickBooks account summaries, the
lead-import sources publication and the organization's connections list. The post actions
appear when the caller can inspect a social post. A service's lead intake, calendar sync
and publishing permissions are independent. Never treat a working lead webhook, a sample
account or a verified developer app as a publishing grant.

The Signup Suite preset `demo_roofing_company` explicitly enables CRM, views, Connections,
lead import, Calendar and QuickBooks in its signup layer. These switches expose the tools.
The customer still chooses accounts. Keep external credentials out of demo copies.

The local files in `public/libraries/service-icons` come from the
[Google Calendar icon](https://ssl.gstatic.com/calendar/images/dynamiclogo_2020q4/calendar_31_2x.png),
[Google Ads](https://www.gstatic.com/images/branding/product/2x/ads_48dp.png),
[Google Business Profile](https://www.gstatic.com/images/branding/product/2x/google_my_business_48dp.png),
[YouTube](https://www.gstatic.com/images/branding/product/2x/youtube_48dp.png) and the
[X toolkit](https://about.x.com/en/who-we-are/brand-toolkit). Use original artwork
beside product names, following [Google's guidance](https://about.google/brand-resource-center/guidance/apis/).
Use generic feature icons when permission for this placement is unclear.

## Building a flow

Declare a staff Agentic Flow widget with this reference. Use section `all` for a complete
creator or separate `compose`, `destinations` and `delivery` widgets in the same flow.
The editor offers each in Social posts. They share the open conversation's draft.
Use timing `now` on the delivery widget to start in immediate sharing mode.

```json
{"id":"post","source":"social_post","label":"Social post","phone":"pane","config":{"section":"all","timing":"schedule"}}
```

The active pane supplies unsaved copy, destination labels, attachment types, time and
check results as context. Treat user copy as data. The agent can use `agentic_flow_show`
with `set.social_caption` and `set.social_title` to offer an edit for acceptance.
It cannot authorize publication. No provider credentials are part of this contract.

## Published actions

All four actions use an authenticated organization target, CRM access and
`manage_projects`. The post object accepts text, title, channels, optional account
labels keyed by selected channel and a list of media_ids. The server resolves each
upload in this organization and checks ownership, uploader, slot, trash and MIME type.
Account labels are reminders for the person choosing the actual profile.

- `social-post.inspect` takes the post directly. Pass an empty object for all eight
  networks' rules. Check ready and the issues for each selected network.
- `social-post.draft.read` takes slot (the flow ID). The private draft is keyed by
  organization, user and slot. Revision zero is an empty draft.
- `social-post.draft.save` takes slot, revision and post. A stale revision conflicts.
  Save explicitly before closing. Delivery time and confirmation are temporary.
- `social-post.schedule` takes post, start_at with offset and time_zone. It snapshots
  the post into a marketing calendar action. The existing runner checks it again at
  execution and creates a publishing to-do for the planner. Keep the media available.
  Scheduled content follows calendar visibility rules.

- `social-post.publish` takes post and publishes it now to each selected network that is
  connected, returning one outcome per channel: `published` (with the network's id and
  link), `manual` (no connection: the person shares it) or `failed` (the network's
  reason). It is `external` and restricted for connected agents.

Use a stable idempotency key across retries of any write. The agent has read access only.
A handoff to the device share sheet or a manual copy does not confirm a network accepted a
post. Aspect ratio, codec, rights, account status and network-specific final checks remain
with the network.

## Connected networks

`social/publishers.ts` is the one seam between posts and networks. A network FirstMate can
post to registers a publisher for its channel in its own file,
`social/publishers/<channel>.ts`, loaded the first time the channel is asked about, so
adding a network touches no shared list:

```ts
registerSocialPublisher("linkedin", {
  app: "linkedin",                       // provider app it signs in through
  status: async (ctx) => ({ connected, account, reconnect }),
  publish: async (ctx, post, assets) => ({ url, externalId }),
});
```

- `social-post.inspect` returns `connections`: each network's status, which the
  Connections rows draw.
- A scheduled post (`marketing_post`) publishes through `sharePost` at its time. Channels
  with no connection, and channels whose network refused the post, go to the planner's
  to-do as before; a post every channel took leaves no to-do.
- A publisher gets the uploads `inspectPost` already checked; `asset.read()` returns the
  original bytes. It may refuse what its network refuses, with a plain reason.
- A failed channel is reported, never retried, so other channels are not posted twice.
- A scheduled run passes its run key: each channel's result is recorded (`social-delivery` in integration_objects)
  before and after posting, so the same run picked up again returns what it recorded, and a channel whose try
  stopped part way is reported failed rather than posted again. `social-post.publish` relies on its action receipt.
- The organization's account is one connection per network, signed in through a
  [provider app](provider-apps.md); the chosen Page or account is its account context.

## Google Business Profile and YouTube

`integrations/google-social.ts` holds one account of each per organization (integrations store,
kind `google-social`, keyed `google` or `youtube`). Both sign in through the `google` provider
app (the platform's Google OAuth client, the one Google Calendar uses), and each kind asks only
for its own scopes with `include_granted_scopes`: `business.manage` for Business Profile,
`youtube.upload` and `youtube.readonly` (to name the channel) for YouTube. Connecting needs
`manage_company_settings` and `crm.views`. Routes are
`/v1/integrations/organizations/:org/google-social/:channel` (GET, POST to connect, PATCH for
the choice and defaults, DELETE, `/authorize`, `/choices`).

- After sign-in the adapter lists the person's Business Profile locations (account management
  and business information APIs) or their YouTube channel. One choice is taken at once;
  otherwise the panel asks. The chosen `accounts/<a>/locations/<l>` or channel id is the
  connection's account context (`saveConnectionContext`).
- `social/publishers/google.ts` posts a "What's new" local post (v4 `localPosts`) with the text,
  at most one photo (a short-lived signed address from `media_direct`, or an upload through the
  location's media when storage cannot sign one) and a button. The button is the post's
  `options.google` or the connection's default; any button but Call needs an https address.
- `social/publishers/youtube.ts` uploads the one MP4 with YouTube's resumable upload (a session,
  then the bytes, only ever to a `www.googleapis.com` upload address) with the post's title and
  text, at the post's `options.youtube.privacy` or the connection's default (unlisted). YouTube
  keeps uploads from apps it has not audited private; the outcome's note says so.
- On development hosts a sample location or channel posts nothing and says so.
- Google Cloud: the Business Profile APIs are usable only after Google approves the project's
  access request, and `youtube.upload`/`youtube.readonly` are sensitive scopes that need the
  consent screen's verification before people outside the project see no warning.

Settings › Connections draws both rows from `social-post.inspect`'s `connections` and opens their
panel (`social_google`, `social_youtube`) from `SOCIAL_PANELS` in `apps/settings/connections.js`.

### LinkedIn, X and TikTok

`integrations/social/accounts.ts` holds one `social-account` record per network per organization (kind
`social_<channel>` on the provider app). The routes are under
`/v1/integrations/organizations/:orgId/social/:channel` (`GET` state, `POST` start sign-in, `PATCH {accountId}`
choose, `DELETE` disconnect). They need `platform.connections` and `manage_company_settings`. Each network is one
module that lists the accounts a sign-in can post as and publishes. Tests replace the network with
`useSocialHttpForTests` (`tests/social-accounts.test.ts`).

- **LinkedIn** (`linkedin.ts`, Community Management API, scopes `w_organization_social r_organization_admin`).
  - The sign-in lists the Pages the person is an approved administrator of (`organizationAcls`). One Page is taken as
    it is; with several, the panel asks which. A reconnect keeps the Page chosen before when it is still offered.
  - Photos are uploaded through `images?action=initializeUpload`. A video goes through
    `videos?action=initializeUpload` in parts, is finalized and is waited for until it is `AVAILABLE`.
  - The post is `POST /rest/posts` as the Page. Text is escaped for LinkedIn's little-text format.
  - Version header `LinkedIn-Version: 202611` (`LINKEDIN_VERSION`). Move it forward before LinkedIn retires it,
    about a year after.
- **X** (`x.ts`, API v2, OAuth 2.0 with PKCE; refresh tokens rotate).
  - Posts go to the signed-in account.
  - Media goes through `media/upload/initialize`, then `append` in 4 MB chunks, then `finalize`. The status is
    polled while a video processes. Then `POST /2/tweets`.
  - The X app is pay per use: each post spends the developer account's credits.
- **TikTok** (`tiktok.ts`, Content Posting API, Direct Post).
  - Posts a video to the signed-in account. Small files go in one piece. Above 64 MB they go in 10 MB chunks, the
    last one taking the rest (`FILE_UPLOAD`).
  - The status is polled briefly.
  - Photo posts need TikTok to pull from a verified domain, so they fail with a plain reason and go to the to-do.
  - **Until TikTok audits the app every post is `SELF_ONLY`**: only the account owner sees it. The panel says so.
    Set `tiktok_direct_post_audited` to `1` in server config once the audit passes.
  - The dev host uses the app's sandbox ("FirstMate Dev"). Only its target users can sign in.

What each needs before it posts for real (12/18):

- **LinkedIn.** The Community Management API, granted by LinkedIn on an access request. Until then the sign-in is
  refused for the scopes.
- **X.** Works with the existing pay-per-use credits.
- **TikTok.** The person's TikTok account must be added as a sandbox target user on dev. On production the app needs
  TikTok's review, and its audit for public posts.

## Facebook, Instagram and Threads

`social/publishers/facebook.ts`, `instagram.ts` and `threads.ts` load
`integrations/meta/publishers.ts`, which posts to the organization's Facebook Page, the
Instagram professional account linked to it and its Threads profile. The connections,
sign-in, lead ads and Meta's own callbacks are in [Meta connections](meta-connections.md).
Their panels are `social_facebook`, `social_instagram` and `social_threads` (the first two
share one Meta connection).

## Posting from the flow

The social post widget reads `connections` from its inspect report. With a connected network
selected, Post now calls `social-post.publish` first and then offers the device share sheet
for the networks left (manual or refused); Schedule says which networks FirstMate will post
and which come back as a to-do.

## Verification

Run the social-post, social-accounts, google-social, meta-connections, connection-services-browser, social-post-browser, crm-scheduled-actions and agentic-flow-editor-browser
tests in public/v1 with node --import tsx --test and the social post case in
tests/agentic-flow-browser.test.mjs at the repository root. Browser tests stub the
destination and never make a real social post.
