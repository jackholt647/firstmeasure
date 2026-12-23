# Provider apps

Some services are reached through **one application FirstMate registers with the provider**: an OAuth client id and
secret, and a webhook verifier. Every organization signs in through that one app. Each sign-in yields the
organization's own tokens and its own **account context**: the values that say which outside account was chosen and
that every API call needs. QuickBooks' realm id is the first; Xero's tenant id, a Shopify shop domain or a Salesforce
instance URL are the same shape. Webhooks for every account arrive at one app-wide URL and name the account.

`public/v1/integrations/provider-apps.ts` is that shared shape. A host adapter declares a provider app and gets the
rest. QuickBooks Online ([quickbooks](quickbooks.md)) is the first user. LinkedIn, X and TikTok
([social posts](social-posts.md#linkedin-x-and-tiktok)) use it too, and so do Facebook, Instagram and Threads ([Meta connections](meta-connections.md)); they name the account after sign-in, with
`saveConnectionContext`. It is part of the
[external connections](external-connections.md) layer, beside tenant-authored connectors.

## What an app declares

| Field | Meaning |
| --- | --- |
| `authorizationUrl`, `tokenUrl`, `revokeUrl` | The provider's OAuth endpoints. |
| `tokenAuth` | `basic` (client id and secret in a Basic header, as Intuit wants) or `body`. |
| `pkce` | Whether to send a PKCE challenge. |
| `clientIdParam`, `scopeSeparator` | When the provider differs: TikTok names the client `client_key` and joins scopes with commas. |
| `revokeStyle` | `json` (Intuit, the default), `form` (Google), `form-basic` (X) or `form-body` (LinkedIn, TikTok). |
| `scopes`, `authorizeParams` | What is asked for. |
| `authorizeConfig` | Authorization parameters read from server config (Meta's Facebook Login for Business `config_id`). |
| `exchange` | Turns the code exchange's short-lived token into the one to keep (Meta's `fb_exchange_token`, Threads' `th_exchange_token`). |
| `refresh`, `renewBeforeMs` | Renews a token for providers with no refresh-token grant (Threads' `th_refresh_token`, a week ahead). Null means only a new sign-in can; a failed renewal keeps using the token while it is still valid. |
| `config` | Server-config keys (each also read as an upper-case environment variable) for the client id, secret and webhook secret. Never read from an organization. |
| `context` | Fields to keep from the sign-in: `{ key, from: "callback" \| "token", param, required }`. |
| `accountKey` | The context field that names the account in app-wide webhooks. |
| `userKey`, `deauthorization` | The context field naming the person who signed in, and how to read the provider's signed "app removed" or data-deletion request. |
| `webhook.verify`, `webhook.parse` | Checks a raw delivery against the app's secret; splits it into `{ account, events }`. |
| `webhook.subscribeToken` | Server-config keys for the token the provider echoes when it checks the webhook URL (`GET`, Meta's `hub.verify_token`). |

Apps live in `PROVIDER_APPS`: `intuit`, `google`, `linkedin`, `x`, `tiktok`, `meta` and `threads`. A consumer may name its own `scopes`, which replace the app's
when that kind signs in, so one app serves several kinds that each ask only for what they need (Google's incremental
consent); with `requireScopes` a sign-in that did not grant all of them is refused (Google lets people untick
scopes). `revokeStyle` says how the provider takes a revocation. The `google` app has no `revokeUrl` on purpose: Google revokes the person's whole grant to the shared client, so disconnecting one Google connection would sign them out of the others. A consumer
whose account is chosen after sign-in saves it with `saveConnectionContext`. The kinds of connection made through them (`quickbooks`) are in `CONSUMERS`. Each kind
is owned by a host adapter that implements `AppConnectionConsumer`:

- `capability` and `permission`: what the person finishing sign-in must have.
- `accepts`: an optional check that refuses an account before any token is kept. QuickBooks uses it to refuse
  reconnecting to a different company.
- `authorized`: called after the tokens and context are stored.
- `notified`: an optional handler for app-wide webhooks naming the connection's account.
- `revoked`: optional; the person removed the app at the provider, so the adapter marks its connection disconnected.

## Flow

1. **Begin.** `beginAppAuthorization(ctx, kind, connectionId)` stores a single-use state in the system organization.
   The state is bound to the app, the organization, the person, the connection and the redirect URI, and lasts ten
   minutes. The person's browser goes to the provider.
2. **Callback.** The provider calls `GET /v1/integrations/apps/:appId/oauth/callback`.
   - `authorizationTarget` reads which organization and kind the state belongs to.
   - The session must be that organization's, with the kind's capability and permission.
   - `completeAppAuthorization` claims the state, then exchanges the code.
   - It reads the declared context from the callback query or the token response; a missing required field refuses.
   - It runs the consumer's `accepts`, then stores the tokens and links the account. Only then does it call
     `authorized`.
   - The page posts `fm-app-<appId>-connected` (or `-error`) to the opener.
3. **Tokens.** Tokens are kept in the connection vault (`credentials.ts`): AES-256-GCM, bound to the organization and
   connection, under `appVault(app)`.
   - `appAccessToken(org, appId, connectionId)` returns a current access token. It refreshes under a lock, so two
     workers never spend one refresh token.
   - It marks the attempt before calling the provider, so a crash after a refresh token has rotated means reconnect,
     not reuse.
   - A rotated refresh token replaces the old one, and `x_refresh_token_expires_in` is kept.
4. **Account context.** The context is stored per connection (`provider-app-context`, `<app>:<connection>`) and read
   with `connectionContext`. When the app has an `accountKey`, the system organization keeps an index
   `provider-app-account`, `<app>:<account>`, listing every organization and connection linked to that account.
5. **Webhooks.** `POST /v1/integrations/apps/:appId/webhook` takes the raw body and refuses it unless `verify` passes
   with the app's secret. It splits the delivery by account and calls `notified` once per linked connection.
   - Before each call it checks that the connection's own context still names that account, so a stale index entry
     delivers nothing.
   - An unknown account is acknowledged and dropped.
   - Adapters treat a notification as "look now" and read the changes themselves, so a replayed delivery changes
     nothing.
6. **Forget.** `forgetAppConnection` revokes at the provider when the app has a `revokeUrl`. It deletes the tokens,
   unlinks the account and deletes the context.
7. **Removed at the provider.** `POST /v1/integrations/apps/:appId/deauthorize` and `/data-deletion` take the
   provider's signed request (Meta's `signed_request`, HMAC-SHA256 with the app secret). It names only the person, so
   the index also keeps `<app>:user:<person>` when the app has a `userKey`. Each connection that person signed in is
   forgotten and its consumer's `revoked` runs. A data deletion answers `{ url, confirmation_code }`; the status page
   is `GET /v1/integrations/apps/:appId/data-deletion/:code` and shows only the date.

Adapters can also keep extra vault values beside the tokens (`appSecrets`, `storeAppSecrets`: Meta's Page tokens) and
replace a connection's context after sign-in when the account is chosen in FirstMate (`saveConnectionContext`: which
Page).

## Siloing

Everything an organization holds is keyed by its organization and connection: tokens, context, the adapter's own
records. The only shared rows are the app's configuration (server config) and the account index, and the index is
used for nothing but delivering a webhook to the connections that hold that account. Provider apps never use a
credential a tenant typed. A tenant-authored connector cannot reach a provider app's tokens.

## Configuration

| Key | Used for |
| --- | --- |
| `CONNECTIONS_PUBLIC_ORIGIN` | The public HTTPS origin. Redirect URI `<origin>/v1/integrations/apps/<app>/oauth/callback`, webhook URL `<origin>/v1/integrations/apps/<app>/webhook`. |
| `intuit_client_id`, `intuit_client_secret` | Intuit's OAuth client (server config, or `INTUIT_CLIENT_ID` / `INTUIT_CLIENT_SECRET`). |
| `intuit_webhook_verifier` | Intuit's webhook verifier token. |
| `google_calendar_client_id`, `google_calendar_client_secret` | The platform's Google OAuth client, also used by the `google` app (falls back to `gmail_client_*`). Its redirect URIs must include `<origin>/v1/integrations/apps/google/oauth/callback`. |
| `meta_app_id`, `meta_app_secret`, `meta_login_config_id`, `meta_webhook_verify_token` | The FirstMate Meta app ([Meta connections](meta-connections.md)). |
| `threads_app_id`, `threads_app_secret` | The same app's Threads API id and secret. |
| `CONNECTIONS_ENCRYPTION_KEY` | The vault key (unchanged). |
| `linkedin_client_id`, `linkedin_client_secret` | LinkedIn app "FirstMate" (verified company Page FirstMate). |
| `x_client_id`, `x_client_secret` | X app 33742945, OAuth 2.0 confidential client. |
| `tiktok_client_key`, `tiktok_client_secret` | TikTok app "FirstMate"; dev holds its sandbox "FirstMate Dev". |
| `tiktok_direct_post_audited` | `1` once TikTok has audited the app, so posts may be public. |

Each app's callback is `<origin>/v1/integrations/apps/<app>/oauth/callback`. It is registered for
`https://dev.1m8.ai` (12/18). Production needs its own origin added in each developer portal.

### Entering an app's keys

`/v1/integrations/provider-keys` (`integrations/provider-app-keys.ts`) is where a FirstMate platform administrator
enters these keys; they never go through a terminal, chat or commit. It is write-only: it says which keys are set and
never answers with one, a part of one or a digest. The gate is `isPlatformAdministrator` on the signed-in person's own
staff record, so an organization's owner, or the manager of a test organization, is refused. A save needs the CSRF
token, names only the app's own keys, refuses a new client ID without its secret, and records who changed which keys
(not their values) in `security_audit`. The page loads no portal script, so session replay never records it.

A service called with one key of FirstMate's own (Anthropic, for [auto draft](auto-draft.md)) is in `API_KEYS` there.

Google is not listed: its client is shared with Gmail and Google Calendar sign-in. A new provider app is added to
`LISTED` there. The older staff console setting (`/v1/internal/server-config`) still returns stored values to full
administrators. Run `tests/provider-app-keys.test.ts` for changes here.

## Adding an app

Add an entry to `PROVIDER_APPS` and a consumer to `CONSUMERS`. If the provider names the account somewhere other than
the callback query or the token response (Xero lists tenants from a connections endpoint), have the consumer's
`authorized` read it and save the connection's context. The index then still routes webhooks.

## Not built

- Google Calendar still runs its own OAuth with the platform's Google client (`google-calendar.ts`). It could become
  a consumer of the `google` provider app, which Google Business Profile and YouTube (`google-social.ts`,
  [social posts](social-posts.md)) and Google Ads (`google-ads.ts`, [lead import](lead-import.md#google-ads)) use.
- Tenant-authored connectors cannot use a provider app (an `auth.kind` naming one, with `{{account.realmId}}` in
  request templates). That would let an organization build its own automations on the same sign-in.

Run `tests/quickbooks.test.ts`, `tests/google-social.test.ts` and `tests/meta-connections.test.ts` for changes here.
