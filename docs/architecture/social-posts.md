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
- The organization's account is one connection per network, signed in through a
  [provider app](provider-apps.md); the chosen Page or account is its account context.

## Verification

Run the social-post, social-post-browser, crm-scheduled-actions and agentic-flow-editor-browser
tests in public/v1 with node --import tsx --test and the social post case in
tests/agentic-flow-browser.test.mjs at the repository root. Browser tests stub the
destination and never make a real social post.
