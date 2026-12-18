# Meta connections

An organization connects **Facebook** (one Page, and the Instagram professional account linked to it) and
**Threads** (one profile) in Settings › Connections, so FirstMate posts for it
([social posts](social-posts.md#connected-networks)). The same Facebook sign-in brings in **lead ads** from that
Page. Both are [provider apps](provider-apps.md): one Meta app, registered by FirstMate, that every organization
signs in through.

The code is `public/v1/integrations/meta/`:

| File | What it does |
| --- | --- |
| `apps.ts` | The two provider apps (`meta`, `threads`), the Graph hosts and version (`META_GRAPH`), webhook signature and parsing, Meta's `signed_request`. |
| `graph.ts` | Calls to the Graph and Threads APIs. Tokens never reach a log or a response; Meta's errors become reconnect, permission, rate-limit or "refused" answers. |
| `connection.ts` | The organization's `meta-account` and `threads-account` records, choosing the Page, lead ads on or off, disconnect, and the consumers that finish sign-in. |
| `publishers.ts` | The `facebook`, `instagram` and `threads` social publishers. |
| `media-links.ts` | Signed one-hour links Meta's servers fetch a post's photo or video from. |
| `leads.ts` | Reads a lead the webhook announced and imports it. |

## Who can

Every route is under `/v1/integrations/organizations/:orgId/meta` and needs `manage_company_settings` with the
CRM (`crm.views`) on. Writes need the CSRF header.

| Method | Path | Does |
| --- | --- | --- |
| `GET` | `/meta` | `{ configured: { meta, threads }, account, threads }`. No token is ever returned. |
| `POST` | `/meta` | Starts Facebook sign-in; returns `authorizeUrl`. |
| `POST` | `/meta/authorize` | Signs in again (Reconnect). |
| `PATCH` | `/meta` | `{ pageId?, leads?, expectedRevision? }`: chooses the Page, turns lead ads on or off. |
| `DELETE` | `/meta` | Unsubscribes lead ads, forgets the tokens, marks the connection disconnected. |
| `POST`/`DELETE` | `/meta/threads` | Starts Threads sign-in / disconnects it. |

## Facebook and Instagram

1. **Sign-in** uses Facebook Login for Business with the app's configuration (`config_id`): the permissions come
   from that configuration, not from `scope`.
2. The code exchange gives a short-lived user token, swapped at once for a 60-day one (`fb_exchange_token`).
3. `authorized` reads `me` (the person's app-scoped id, kept as `metaUserId` in the context for deauthorization)
   and `me/accounts`: each Page the person allowed, its Page token and its linked Instagram account. Page tokens are
   kept in the vault beside the user token (`storeAppSecrets`); they do not expire, so posting does not depend on
   the person's 60-day token.
4. The Page chosen before is kept when it is still allowed; one Page is chosen automatically; otherwise the status
   is `choose_page` and the person picks one. The chosen Page (and its Instagram id) is the connection's account
   context, `accountKey` `pageId`.

Statuses: `authorizing`, `choose_page`, `connected`, `reconnect`, `disconnected`. A Graph error 190 (or a session
subcode) while posting marks the connection `reconnect`; it is then posted by hand until someone signs in again.

**Posting.** Facebook: photos go up unpublished (`/{page}/photos`, `published=false`) and are attached to one
`/{page}/feed` post; a video goes to `graph-video /{page}/videos` with `file_url`. Instagram: a container per photo
or video (`/{ig}/media`, carousel children for several), wait until `status_code` is `FINISHED`, then
`/{ig}/media_publish`. Media are fetched by Meta from `media-links.ts` links, so `CONNECTIONS_PUBLIC_ORIGIN` must be
HTTPS; only uploads `inspectPost` already checked (this organization, the post's slot, JPEG, PNG or MP4) are served.

## Threads

Threads signs in on its own endpoints (`threads.net/oauth/authorize`, `graph.threads.net`) with the Threads app id
and secret. The token response carries `user_id`, the context `threadsUserId`. The 60-day token is swapped once
(`th_exchange_token`) and renewed a week before it expires (`th_refresh_token`), which Threads allows only while it
still works. Reconnecting to a different profile is refused. Posting: a container on `/{user}/threads` (`TEXT`,
`IMAGE`, `VIDEO` or `CAROUSEL`), wait for `status` `FINISHED`, then `threads_publish`.

## Lead ads

Turning lead ads on (`PATCH { leads: true }`) needs the person to be able to import leads (`manage_projects` and
`platform.lead_import`) and subscribes FirstMate's app to the Page's `leadgen` field (`/{page}/subscribed_apps`).
Leads are then imported as that person.

Meta posts each submission to `POST /v1/integrations/apps/meta/webhook`, signed with the app secret
(`X-Hub-Signature-256`). Meta first checks the URL with a `GET` carrying `hub.verify_token`
(`meta_webhook_verify_token`). The delivery only says which lead; `leads.ts` reads it with the Page token
(`GET /{leadgen_id}`) and imports it through `importLead` with source `meta-leads:<connection>`, once per lead id.
Standard questions map to the contact; the rest go in the summary. The lead source library entry
`lead_source/facebook_lead_ads` has `setup: "meta_lead_ads"`, so Settings shows the Page's lead forms from this
connection.

## Removing the app

Meta calls `POST /v1/integrations/apps/meta/deauthorize` (and `/threads/deauthorize`) when a person removes the app,
and `/data-deletion` when they ask for their data to be deleted. Both carry a `signed_request` naming only the
person. Every connection that person signed in is forgotten (tokens, Page tokens, account context) and marked
disconnected. A deletion answers a status URL and confirmation code.

## The Meta app

FirstMate's Meta app is a Business app with the Pages, Instagram, Threads and lead ads use cases, unpublished
(development mode) until App Review. On dev:

| Where | Value |
| --- | --- |
| Facebook Login for Business › Settings | Redirect `https://dev.1m8.ai/v1/integrations/apps/meta/oauth/callback`; deauthorize and data deletion under `/v1/integrations/apps/meta/`. |
| Facebook Login for Business › Configurations | "FirstMate posting and leads": user access token, the permissions in `META_SCOPES` except `public_profile`. Its id is `meta_login_config_id`. |
| Threads › Settings | Redirect `https://dev.1m8.ai/v1/integrations/apps/threads/oauth/callback`; uninstall and delete under `/v1/integrations/apps/threads/`. |
| Webhooks › Page | Callback `https://dev.1m8.ai/v1/integrations/apps/meta/webhook`, the verify token, field `leadgen`. |
| Server config | `meta_app_id`, `meta_app_secret`, `meta_login_config_id`, `meta_webhook_verify_token`, `threads_app_id`, `threads_app_secret` (internal `server_config`, never in a terminal, chat or commit). |

While the app is unpublished, only people with a role on it (administrators, developers, testers) can sign in, and
only their own Pages and profiles work. Posting for customers needs App Review of `pages_manage_posts`,
`instagram_content_publish`, `threads_content_publish`, `leads_retrieval` and the rest, which needs business
verification. Production needs its own redirect URIs added and the same server config.

## Not built

- Instagram accounts not linked to a Page (Instagram Login), and more than one Page per organization.
- Reading comments, insights or messages.
- Media are streamed through Node for Meta's fetch ([optimization backlog](../optimization-backlog.md#social-media-links-stream-through-node)).

Run `tests/meta-connections.test.ts`, `tests/social-post.test.ts` and `tests/connection-services-browser.test.mjs`
for changes here.
