# The compatibility host: what still depends on it, and how it stops being a single point

Status: investigation and plan (2026-12-04, scaling phase 3). Two code changes ship with this document (see
[What changed in code](#what-changed-in-code)); nothing was changed on any host or in the DigitalOcean console.

The compatibility host (role `legacy`; "legacy" and "compatibility" are the same machine) is one 2 CPU / 4 GB
droplet per environment with no spare. Dev: `firstmeasure-development-compatibility`, 10.124.16.5. Production:
10.124.0.9 (from [DEPLOYMENT.md](../../DEPLOYMENT.md); production was not inspected).

Everything below marked **dev, measured** was read from the dev hosts on 2026-12-04. Everything marked
**production, from documents** comes from DEPLOYMENT.md and the files in `deploy/digitalocean/` and was not checked
on a production host.

## Short answer

- A web node's API already starts and stays in the load balancer when the compatibility host is down. Readiness
  reports `legacy_state: false` as a warning only (`public/v1/src/runtime_health.ts`,
  `tests/runtime-health.test.ts`).
- What goes down with the host: the measurement editor and staff console (`/measure/internal/`), the staff routes
  under `/v1/internal` and `/v1/communications`, and the campaign and referral ledger.
- The real boot dependency is **production only**: a new production web node downloads its settings from the
  compatibility host in its user data and never starts without them.
- Only one file on the host's disk is still written every day: the referral ledger, a SQLite database. That file,
  the tutorials folder and PHP's file sessions are what stop a second host from being added today.
- Recommendation: **retire it in stages (option b)**, starting with the three steps that remove the outage risk
  without moving any data. Running two of them (option a) needs most of the same data moves first and leaves a
  tier to run.

## Inventory

### 1. What nginx on a web node sends there

| Path | Dev (measured: `/etc/nginx/sites-enabled/firstmeasure-development` on the web node) | Production (`deploy/digitalocean/nginx-web.conf.template`) |
|---|---|---|
| `/measure/internal/**` | proxied | proxied |
| `/measure/sales/**` | proxied; the directory no longer exists (removed with the legacy CRM), so it answers 404 | proxied; same |
| `/sync.php` | proxied | proxied |
| `/api.php`, `/ide.php`, `/login.php`, `/add_user.php` | proxied (developer file manager and its sign-in) | 404 on web and on the compatibility host |

Everything else (`/portal/**`, `/sites/**`, `/index.php`, static files, `/v1/**`) is served by the web node.

Dev traffic through that proxy in the sampled access log: 59 requests, all static editor files. On dev the editor
files are already on every web node: the measure-internal lane activates on legacy, web and worker
(`tools/dev-push/lanes/measure-internal/lane.mjs`, `ROLES`). In production the release tree on a web node also
contains `public/measure/internal` (Node there reads files from it; AGENTS.md, "Production run fast path").

When the host is down these paths answer nginx's own 502 page.

### 2. What the Node API on a web node sends there

| Caller | What | When the host is down |
|---|---|---|
| `public/v1/src/app.ts`, proxy for `/v1/internal/**` | Staff console actions (`/v1/internal/legacy-action`, called by browser code in `/measure/internal`), staff users, feature-flag console, AI usage report, CRM staff routes, tutorials, data agent | Was: 500 with the socket error and the private address in the body. **Now: 503 `compatibility_service_unavailable`**, `Retry-After: 15` |
| `public/v1/src/app.ts`, proxy for `/v1/communications/**` | Staff Gmail integration | Same |
| `public/v1/internal/crm/referrals_service.ts`, POST `/v1/private/referrals/<operation>` | The campaign and referral ledger. Dev, measured: 140 `customerReferralStatus` calls in an hour, the only steady traffic | See the next table |
| `public/v1/src/runtime_health.ts`, GET `/v1/health/ready` | The deep readiness check (`legacy_state`) | A warning; the node stays ready |

Referral calls from `public/v1/platform/api.ts` (it runs on every web node), and what a visitor sees during an
outage:

| Route | During an outage |
|---|---|
| Signup: `POST /auth/register`, `POST /auth/google`, `/auth/legacy-action` `register` | Signup succeeds. Campaign attribution and the referral discount for that signup are lost (the error is caught). Was: each signup first waited up to 15 s. **Now: at most one caller in 10 s waits** |
| `GET /referrals/public/:code`, `referral_public_lookup` | 503; the signup widget shows "Referral invite unavailable" |
| `POST /acquisition/public/track`, `POST /acquisition/event` | 503; the page carries on, the events are lost |
| `/referrals/status`, `/referrals/event`, published action `referrals.customer.ensure` | 503 |
| `portal_acquisition_bonus_offer_status` | 503; the onboarding wizard hides the bonus offer |
| `stripe_create_checkout` with the acquisition bonus offer | **The checkout fails with 503.** This is deliberate: continuing would charge a customer without the advertised bonus. Checkout without that offer is unaffected |

Sign-in is not affected.

### 3. State on its disk

Dev, measured (`/var/lib/firstmeasure-legacy-development`, a 50 GB volume holding 1 GB; `/var/cache/firstmeasure-development`; the release tree; `/var/lib/php/sessions`).

| State | Where | Still written? | Blocks a second host? |
|---|---|---|---|
| Referral and campaign ledger | `CRM_STORAGE_ROOT/databases/referrals.sqlite` (205 MB, 5 tables; `internal/crm/referrals.ts`, no Postgres branch) | **Yes, continuously.** The only file changed in the last 7 days | **Yes.** SQLite has one writer; this is why web nodes call the host |
| Referral partner logos | `CRM_STORAGE_ROOT/referral-logos`, served from disk (`internal/crm/api.ts`) | On upload | Yes |
| Tutorials: curriculum, each person's progress, tutorial project manifests and artifacts | `MEASURE_INTERNAL_TUTORIALS_ROOT` (116 KB on dev), written by Node (`internal/api.ts` from line 2244) and by PHP (`measure/internal/_tutorials.php`, `project_resources.php`) | Yes (last on dev: October 29) | Yes |
| PHP sessions | `/var/lib/php/sessions`, the default file handler; 3 files on dev | Yes | Yes for writes: CSRF tokens (`fm_csrf` in `public/includes/web_security.php`, `full_house_csrf`) live only in the session. Who is signed in does not: staff pages verify the `fm_platform_session` cookie with Node and re-verify every 10 minutes (`public/includes/node_api.php`) |
| Apple key file | `public/storage/measure/internal/config/apple_key.json` inside the release tree (`measure/internal/apple_endpoint.php`, `index.php`) | Rarely | Yes, and it is lost when the release folder is not the one it was written in |
| Old leads archive | `CRM_STORAGE_ROOT/databases/leads.sqlite` (592 MB), opened read-only by the staff `lead_*` actions and the data agent | No (August) | Copy it, or retire the actions |
| Data agent tools | read-only SQLite and JSON under the internal and CRM roots (`internal/data_agent.ts`) | No | Copy, or point at Postgres |
| Landing page clone | `internal/crm/api.ts` (lines 258 to 333) copies folders into `public/portal/landing/variants` **in the release tree** | On use | Already wrong with more than one PHP host: the clone exists only on the host that made it and disappears with the release |
| `sync.php` | replay nonces and backups beside the release's public root | On use | Yes: a nonce is known to one host, and a write changes one host |
| Developer file manager (dev only) | `auth_users.json`, `.ide_trash`, `.ide_jobs` | On use | Dev only; keep on one host |
| Staff users, state documents, commissions, call scripts, Gmail tokens, diagnostics | Postgres (`internal_users_index`, `internal_documents`, shared documents). `users.sqlite`, `commissions.sqlite`, `internal/state/*.json` (232 MB) are leftovers, unchanged since August | No | No |
| Project, platform, messaging caches | `/var/cache/firstmeasure-development` (2.7 MB) | Cache | No |

No cron job, timer or queue runs only on this host on dev (`systemctl list-timers`, crontabs; the code has no
timer that checks for the `legacy` role). Its API runs one worker with a pool of 4 connections on dev.

**Production, from documents, one more responsibility:** the compatibility host's `firstmeasure-legacy` is the
only platform heartbeat owner (DEPLOYMENT.md, `zz-production-heartbeat.conf`). On dev that work runs on the
worker host's platform worker service. If the production host is down, scheduled platform work stops until it is
back.

One-time rule still in the code: on a database that has never been set up, the internal user and document
imports must run on the compatibility host before any web node starts (`internal/storage.ts`, lines 376 to 395).
It does not apply to an existing database.

### 4. What a web node needs from it at boot

| | Needs the host? | Why |
|---|---|---|
| API process, any environment | **No.** It needs `LEGACY_SERVICE_URL` and `LEGACY_PROXY_SECRET` to be *set* (otherwise it would serve staff routes from its own empty disk and readiness refuses), but never contacts the host to start or to be ready | `runtime_health.ts` |
| A new dev web node | **No.** Its settings are in the pool image; the dev push router gives it the current release (`deploy/digitalocean/dev-pool-user-data.sh`, dev lanes "New web nodes") | Measured: the node the pool added today booted that way |
| A new **production** web node | **Yes.** `deploy/digitalocean/production-web-user-data.sh` fetches the shared settings overlay from `http://10.124.0.9/__firstmeasure_bootstrap_20260908/production.env`, 12 tries 5 s apart, then gives up and the web service is never started | The image holds only the settings from the day it was built; everything added since lives on the compatibility host |

So with the production host down, the pool cannot add or replace a web node. Existing nodes keep serving.

## What changed in code

Branch `claude/phase3-compat-host`. Behaviour is unchanged while the host answers.

1. **A clear answer for the proxied routes.** `legacyProxyOnError` in `public/v1/src/app.ts`: when the host
   refuses, resets or cannot be reached, `/v1/internal/**` and `/v1/communications/**` answer
   503 `compatibility_service_unavailable` with `Retry-After: 15`. When it accepts a request and then does not
   answer in time, 504 `compatibility_service_timeout`, worded so the caller does not assume the change failed.
   Tests: `public/v1/tests/legacy-proxy-payload.test.ts`.
2. **The referral client reports an outage as its own 503 and stops queueing behind it.**
   `createReferralService` in `public/v1/internal/crm/referrals_service.ts`: a call that got no answer at all
   used to surface the socket error (a 500 on routes that do not catch it), and every signup during an outage
   waited for the timeout before carrying on. Now it throws `referral_service_unavailable` and pauses calls for
   10 s; the first call after the pause tries the host again, and any answer ends the pause. An HTTP error from a
   host that is up does not pause. Tests: `public/v1/tests/referral-service-outage.test.ts`.

Not changed, with the exact change needed, because each is more than a contained edit or needs a decision:

| Dependency | Exact change | Why not here |
|---|---|---|
| Production boot overlay | Publish the overlay as a signed object beside the web release channel in the private bucket (`deploy/digitalocean/release-channel.mjs` already signs, uploads and verifies with `release-signing-public.pem`; the image's base settings already hold the bucket access). In `production-web-user-data.sh`, read the bucket first and the host second, keep the three assertions, and extend `deploy/digitalocean/test_web_bootstrap.py`. Republish whenever `/etc/firstmeasure/production-cutover.env` changes | Puts production secrets in the bucket: Jack's decision. Needs a new image and new pool user data |
| Referral ledger in SQLite | Give `internal/crm/referrals.ts` a Postgres store: the 5 tables as they are, the same SQL through `withPostgresTransaction`, a one-time import of the SQLite file guarded by an `internal_storage_migrations` key, as the user and document imports were done. Then `createReferralService` calls it locally on every role and `/v1/private/referrals` goes away | About 3,000 lines of synchronous SQLite calls become asynchronous; money (bonus offers) depends on it. Medium to large, with its own tests |
| Tutorials on disk | Store curriculum, progress and manifests as `internal_documents` and artifacts in Spaces, in Node; make `_tutorials.php` and `project_resources.php` call Node instead of the folder | Touches the editor lane's PHP, owned by another session. Medium |
| CSRF tokens in PHP sessions | In `public/includes/web_security.php`, derive the token instead of storing it: `hash_hmac('sha256', scope . '|' . <fm_platform_session cookie value>, <the signing secret node_api.php already selects>)`, and compare the same way in `fm_csrf_valid`; same for `full_house_csrf`. Then any host accepts a token issued by another | Security code with no PHP on this PC to test it; small once it can be tested on a host |
| Apple key file | Read and write it as one `internal_documents` record through Node | Small; editor lane PHP |
| nginx answer for the editor paths | In the web site templates (`nginx-web.conf.template`, `nginx-development-web.conf`): `proxy_connect_timeout 3s;` and an `error_page 502 503 504` that serves a small static "the editor is temporarily unavailable" page for the proxied locations | Host configuration |

## Option a: two or more identical compatibility hosts

Web nginx and `LEGACY_SERVICE_URL` would point at more than one host, or at an internal load balancer in front
of them.

**Must be shared or stateless first**

1. Referral ledger to Postgres (above). Without it the second host cannot take referral calls, and pointing every
   web node at one "ledger owner" keeps the single point for signup attribution and bonus checkout.
2. Tutorials to Postgres and Spaces (above), or a shared network volume mounted on both. DigitalOcean volumes
   attach to one droplet, so a shared folder means an NFS server, which is another single machine.
3. Sessions: either the stateless CSRF change (above), or stickiness in web nginx
   (`upstream ... { hash $cookie_fm_platform_session consistent; server A; server B; }`). With stickiness alone, a
   failover loses the page's token and the person reloads once.
4. Referral logos to Spaces; Apple key to Postgres; a copy of `leads.sqlite` on each host.
5. `sync.php`: retire it or pin it to one host.
6. Production: the heartbeat owner must not be "every compatibility host". Move it to the worker, as dev has it.

**Releases through the lane tooling**

- Roles `legacy`, `legacy-2`, ... in the inventory file (`DEV_PUSH_INVENTORY`, `tools/dev-push/router/hosts.mjs`).
- `tools/dev-push/router/rollout.mjs` puts every non-web role in the first wave, so both would restart together.
  Change `rolloutWaves` to stagger roles that share a name stem the way web nodes are staggered.
- `tools/dev-push/lanes/platform/lane.mjs` and `lanes/measure-internal/lane.mjs` name `"legacy"` literally for the
  PHP lint and `ROLES`; make them use every legacy role (lint on the first).
- `tools/dev-push/host/install.sh` already installs a `legacy` role; the second host is built from a snapshot of
  the first and installed the same way.
- Production: `activate-release.sh ... firstmeasure-legacy.service` once per host, one after the other; the
  compatibility gate in DEPLOYMENT.md then applies per host.

**Health checks**: nginx passive checks (`max_fails=3 fail_timeout=5s`, `proxy_next_upstream error timeout` for
GET only), or an internal load balancer checking `GET /v1/health/ready` on port 80.

| | |
|---|---|
| Effort | Large: items 1 and 2 are the bulk of option b as well, plus a second host, the rollout changes and stickiness |
| Risk | Medium. Two hosts with any state left unshared fail in ways that look random (a tutorial saved on one, missing on the other) |
| Result | Survives one host failing. Still a separate tier to size, release and watch, at about twice the cost |

## Option b: retire it, one responsibility at a time (recommended)

Ordered so that each step is useful alone and the first three need no data move.

| # | Step | What it removes | Effort | Risk |
|---|---|---|---|---|
| 1 | Production boot overlay from the bucket, host as fallback (above) | New web nodes no longer need the host | Small, plus an image and user data update | Low |
| 2 | Serve the editor's static files from the web node: in web nginx, `location ^~ /measure/internal/` tries the local file first and proxies only `*.php` and misses. Dev root: `/opt/firstmeasure/lanes/measure-internal/current/public`; production: the release | Most of the host's requests; the editor's scripts keep loading during an outage | Small (nginx on each web node, in the image) | Low; the `X-FirstMate-Lane` header must be kept on dev |
| 3 | Move the production heartbeat to the worker | Scheduled platform work no longer stops with the host | Small (two settings files) | Low; exactly one owner at every moment during the switch |
| 4 | Referral ledger to Postgres | The only live writer on the disk; the `/v1/private/referrals` hop; signup and bonus checkout stop depending on the host | Medium to large | Medium; reconcile counts before and after (`tests/referral-ledger-reconcile.test.ts` exists) |
| 5 | Referral logos to Spaces; Apple key to Postgres | Two small files | Small | Low |
| 6 | Tutorials to Postgres and Spaces | The last state Node and PHP share through a folder | Medium | Medium; training is in use |
| 7 | Old leads archive and data agent tools: import `leads.sqlite` into a Postgres table or retire the `lead_*` read actions (Jack: are they still used?) | The last read-only files | Small to medium | Low |
| 8 | Landing page clone writes data, not the release tree | A bug that already exists with several web nodes | Medium | Low |
| 9 | Register `/v1/internal`, `/v1/communications` on web nodes and remove the proxy. In `app.ts` the switch is the `proxyLegacyState` condition; add an explicit setting (for example `LEGACY_STATE_LOCAL=1`) that also satisfies `cluster_legacy_state` in `runtime_health.ts`, so it is turned on per environment only after steps 4 to 7 | The Node half of the host | Small | Medium; route access tables already cover these routes |
| 10 | Editor PHP on web nodes: the PHP settings the compatibility pool has (`FIRSTMEASURE_API_BASE`, `MEASURE_INTERNAL_TUTORIALS_ROOT` until step 6, `PROVIDER_KEYS_PATH`, `STAFF_TRACKING_*`, `FIRSTMEASURE_FULL_HOUSE_SIGNING_SECRET`), ffmpeg, stateless CSRF, then nginx serves `/measure/internal/` locally | The PHP half | Medium | Medium; staff tracking posts to a loopback receiver that each node then needs |
| 11 | `sync.php` and, on dev, the developer file manager: retire, or keep on the dev sync droplet | The last paths | Small | Low |
| 12 | Turn the host off, keep its volume snapshot | | | |

After step 3 an outage of the host costs: the editor's PHP pages, staff console actions, referral attribution and
bonus checkout. After step 4, only staff-facing features. After step 10, nothing.

**Why b and not a.** The expensive parts of a (ledger and tutorials off the disk) are steps 4 and 6 of b. Once
they are done, what remains on the host is stateless PHP and Node that web nodes can already run, so a second
host would be built only to be removed. Steps 1 to 3 give most of the protection in days.

**Until step 4 is done**, protect the one machine: see the console list.

## What Jack must do in the DigitalOcean console

Nothing here was done. In order of value:

1. **Backups for the production compatibility droplet and a snapshot of its data volume**, if not already on
   (Droplet > Backups; Volumes > Take snapshot). The referral ledger exists nowhere else.
2. **Resize the production compatibility droplet** from 2 CPU / 4 GB to 4 CPU / 8 GB (Droplet > Resize, CPU and
   RAM only, so it can be undone). It needs a power-off: the editor, staff console and referral ledger are down
   for a few minutes, web nodes keep serving. DEPLOYMENT.md records restarts overloading it at its current size.
3. **For step 1:** decide whether the settings overlay may live in the private release bucket. If yes: a new
   production web image that contains the updated `production-web-user-data.sh` dependencies, and the pool's user
   data replaced with the new file (editing a pool's configuration replaces its members, new ones first).
4. **For step 2 and for the dev drift below:** rebuild the dev pool image from the current primary dev web node
   after the host steps are applied, and set the pool to it.
5. **Only if option a is chosen:** create the second droplet from a snapshot of the first, in the same VPC, and
   an internal load balancer (Networking > Load Balancers, network type internal) with health check
   `GET /v1/health/ready` on port 80. Whether internal load balancers are offered in the account's region was not
   checked.
6. **Firewall check (dev):** the dev compatibility host answers port 80 from the internet (its access log holds
   scanner requests). Production's template closes unknown hosts with 444; dev has no such block. Restrict port
   80 to the VPC in the cloud firewall.

## What else would stop "add droplets to scale" on dev after phases 1 to 3

Measured on the two dev web nodes: the primary (147.182.236.135) and the member the pool added on 2026-12-04 at
22:01 UTC (146.190.122.111), which is serving behind the load balancer now.

| Finding | Evidence | Exact fix | Belongs in |
|---|---|---|---|
| A new node gets `POSTGRES_POOL_MAX=4`; the primary has 10 | `/etc/firstmeasure/development-runtime.env` on each | Stop keeping tuning in a file only the image carries. Add a `node-settings` file to the release (non-secret values: pool size, workers, drain) and have `fm-release activate` write it to a drop-in that sorts last | **Release** (so every node gets a change in the next ship). Until then: the image |
| The readiness `config_digest` did not notice | Both nodes report `fa5cb7b977228c10`: the digest covers setting names, not values (`configDigest` in `runtime_health.ts`) | Add the values of an explicit list of non-secret tuning settings to the digest, so the router's fleet check (`tools/dev-push/router/fleet.mjs`) flags a node whose numbers differ | **Release** |
| The new node has none of phase 1's nginx changes | Its API upstream still says `max_fails=1`; `/etc/nginx/conf.d` has no `firstmeasure-log-format.conf`; no timed access log | `tools/dev-push/host/install.sh` already edits the site file for `__dev-push`; add the three phase 1 edits there (it runs on every new node from user data), then bake them into the image | **Release** (install.sh), then **image** |
| The new node has no App Studio content site | `sites-enabled` holds only `firstmeasure-development`; the primary also has `firstmeasure-development-usercontent` | `deploy/digitalocean/install-development-usercontent.sh` from install.sh, or in the image. Name the file so it never sorts first (a first-sorting site file answers the health check) | **Image**, or install.sh |
| Phase 2's standby handover is on neither node | `/etc/firstmeasure/dev-push-role.json` has no `standby` key on either; the upstream line is `server 127.0.0.1:3202 backup;` without `max_fails=0` | Run the host steps in [no-drop-releases.md](no-drop-releases.md). New nodes: the current `install.sh` writes `standby` when the standby unit exists (the node added at 22:01 UTC fetched an older copy); add the `max_fails=0` edit to it | Host steps once, then **release** (install.sh) and **image** |
| User data fetches `fm-release.py` and `install.sh` from GitHub | `dev-pool-user-data.sh` (`raw.githubusercontent.com/.../codex/consolidated-firstmeasure-20260923`) | GitHub is a mirror of the router's repository and can lag or be unreachable. Serve the two files from the dev sync droplet over the registration key, or have the router install them at adoption | **User data** |
| Every web node reaches the compatibility host by a fixed private address | `LEGACY_SERVICE_URL="http://10.124.16.5"` and the nginx upstream | A rebuilt host gets a new address and every node needs editing. Use one name (a hosts-file entry written by install.sh, or an internal load balancer address) | **Release** (install.sh) or **console** |
| The dev compatibility API has one worker and 4 connections | its service definition and settings | Its load grows with every web node (each proxies staff routes and referral calls to it). Until option b step 4: two workers with rolling replace, as production has | **Host settings** on that machine |
| The live layer and status files exist per node | `/opt/firstmeasure/live` (267 MB) on each node; the router fans saves out to adopted nodes | Already handled by the router (dev lanes, "New web nodes"); listed so it is not rediscovered. A node adopted while a save is in flight gets it at the next check | nothing to do |
| The image is the only source of secrets for a new dev node | 11 settings files in `/etc/firstmeasure`, the newest from November 18 | A secret added by hand after the image was cut is missing on the next node (GP-208 was this). Same remedy as production step 1: one current source read at boot | **User data** plus the bucket |

## Not checked

- Production hosts, the production database and the DigitalOcean console.
- Whether production's compatibility droplet already has backups, and its present size beyond what DEPLOYMENT.md
  records.
- The staff tracking receiver PHP posts to on loopback: which process answers it was not traced.
- Whether anything still calls `sync.php` in production.
- PHP changes were designed, not written: there is no PHP on the PC this was written on.
