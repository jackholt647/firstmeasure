# Development: edge visibility and containment (2026-12-04)

Phase 1 of the scaling audit (`output/scaling-audit-20261204/`, findings 07-5, 07-7, 07-8, 07-11, 02-8, 05-7,
05-10). On December 4 one source took every database connection on dev, and the cause had to be found by hand.
This record covers what was changed on hosts by hand, what the release changes, and what was deliberately left.

Production was not touched.

## Host changes (dev web node 147.182.236.135 only)

Made 2026-12-04 23:03 UTC. `nginx -t` passed, nginx was reloaded, `http://127.0.0.1/v1/health/ready` answered 200
five times and `https://dev.1m8.ai/v1/health/ready` answered 200.

| Change | Where | Undo |
|---|---|---|
| New `log_format fm_timed`: the combined format followed by `rt=$request_time urt=$upstream_response_time ua=$upstream_addr us=$upstream_status` | new file `/etc/nginx/conf.d/firstmeasure-log-format.conf` (copy in this folder: `nginx-firstmeasure-log-format.conf`) | delete the file after removing the `access_log` line below |
| `access_log /var/log/nginx/access.log fm_timed;` in the `dev.1m8.ai` server block | `/etc/nginx/sites-available/firstmeasure-development` | restore `firstmeasure-development.before-edge-visibility-20261204` (same folder) |
| Upstream `127.0.0.1:3201 max_fails=1` changed to `max_fails=3` (`fail_timeout=5s` kept) | same file, line 1 | same backup |
| `CREATE EXTENSION pg_stat_statements` (version 1.12) | dev Postgres, database of `firstmeasure_development_app`; the application role was allowed to create it | `DROP EXTENSION pg_stat_statements` |

Reading the new log: the format is still combined at the start, so existing readers keep working. Lines written
before 23:03 UTC on December 4 have no timing fields. Slowest routes of the last hour, for example:

    awk '{ for (i = NF; i > 0; i--) if ($i ~ /^rt=/) { print substr($i, 4), $6, $7; break } }' /var/log/nginx/access.log | sort -rn | head -30

Reading `pg_stat_statements` (the application role sees its own statements, which is all of the application's):

    SELECT calls, round(total_exec_time::numeric) AS total_ms, round(mean_exec_time::numeric, 1) AS mean_ms, rows, left(query, 120)
    FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 30;

It held 1,977 statements a moment after creation. `pg_stat_statements_reset()` needs a role with more rights
than the application's.

### What a new autoscale node would lack

A node built from the pool image gets none of the nginx changes above: not the `log_format` file, not the
`access_log` line, not `max_fails=3` (the image's site file predates them, as it predates the standby and live
layer edits; audit finding 07-10). The repository's `nginx-development-web.conf` is also behind the live node's
site file and was not brought up to date here. Until the image or its template is rebuilt, apply the three by hand
on each new node: copy `nginx-firstmeasure-log-format.conf` to `/etc/nginx/conf.d/firstmeasure-log-format.conf`,
add the `access_log` line, change `max_fails`, `nginx -t`, reload, then check `curl http://127.0.0.1/v1/health/ready`
several times (a new file in `conf.d` cannot become the default server; a new file in `sites-enabled` can, see
`install-development-usercontent.sh`).

`pg_stat_statements` lives in the database, so every node has it. Everything under "In the release" travels with
the code and needs no host step.

## Found, not changed

- **HTTP/2 is the load balancer's to give.** nginx listens on port 80 only; TLS ends at the DigitalOcean load
  balancer (the access log's client is always `10.124.16.7`). `curl` negotiates HTTP/1.1 with dev.1m8.ai. nginx is
  built with the HTTP/2 module, but it never sees the browser's connection. Owner: turn HTTP/2 on in the load
  balancer's forwarding rule (console).
- **Brotli: the module is not installed.** nginx 1.24.0 (Ubuntu) has only the geoip2 and stream modules. Ubuntu
  offers `libnginx-mod-http-brotli-filter` and `-static` (1.0.0~rc-5build1); nothing was installed. If wanted:
  install the two packages, add `brotli on; brotli_comp_level 5; brotli_types` (the list in
  `firstmeasure-static.conf`), reload, and add the packages to the pool image.
- **`Cache-Control: immutable` for `?v=` was not applied.** Files named by their content hash
  (`<name>.<16 hex>.json|js|css`) already get `public, max-age=31536000, immutable`. Files asked for with `?v=`
  stay at one hour plus `stale-while-revalidate=86400`, as `conf.d/firstmeasure-static.conf` set them on
  October 22, for reasons that still hold: many `?v=` values are written by hand (`versionedBundle('…',
  '20261026-live-layer')`) and are not always bumped; some loaders copy their own `?v=` onto other files
  (brand-kit.css, project_resources.css); and during a release a new page can ask a node still on the old release
  for a new `?v=` and be given old bytes. With `immutable` each of these would pin wrong code in a browser for a
  year with no way to recall it. The safe way to get there is to make the name itself carry the hash (as the
  language catalogs do), or to have the page take every `?v=` from `portalAssetVersion` and have nodes refuse a
  `?v=` they do not have; then the map can treat a 16-hex `?v=` as immutable.
- **No rate limits were added.** Proposed configuration below.
- A second dev web node was reported in today's releases. It was not changed and has none of the above.
- Dev Postgres settings seen (not changed): `track_io_timing off`, `log_min_duration_statement 1000`, server
  defaults `lock_timeout 0`, `idle_in_transaction_session_timeout 86400000` (24 h), `max_connections 100`. The
  application role cannot read `shared_preload_libraries` and is not in `pg_read_all_stats`.

## Proposed nginx rate limits (not installed)

TLS ends at the load balancer, so `$remote_addr` is the load balancer; the visitor's address is `$fm_client_ip`
(`conf.d/firstmeasure-geoip.conf`). Signed-in requests are keyed on the session cookie, so an office behind one
address is not treated as one caller. Start in dry-run: nginx logs what it would have refused and refuses nothing.

    # /etc/nginx/conf.d/firstmeasure-rate-limits.conf (http level)
    limit_req_status 429;
    limit_conn_status 429;
    limit_req_log_level warn;

    # Signed in: per session. An empty key is not limited.
    limit_req_zone $cookie_fm_platform_session_development zone=fm_session:20m rate=30r/s;
    # Not signed in: per visitor address.
    map $cookie_fm_platform_session_development $fm_anonymous_key { "" $fm_client_ip; default ""; }
    limit_req_zone $fm_anonymous_key zone=fm_anonymous:10m rate=5r/s;
    # Sign-in, sign-up and password routes: per visitor address, signed in or not.
    limit_req_zone $fm_client_ip zone=fm_auth:10m rate=1r/s;
    # Open connections per visitor address (an event stream holds one per page).
    limit_conn_zone $fm_client_ip zone=fm_connections:10m;

    # In the dev.1m8.ai server block:
    location = /v1/health/ready { proxy_pass http://firstmeasure_development_node; }   # never limited
    location ~ ^/v1/platform/auth/(login|register|password|phone|google) {
        limit_req zone=fm_auth burst=10 nodelay;
        limit_req_dry_run on;
        # ... the same proxy_* lines as location ^~ /v1/
    }
    location ^~ /v1/ {
        limit_req zone=fm_session burst=120 nodelay;
        limit_req zone=fm_anonymous burst=40 nodelay;
        limit_conn fm_connections 100;
        limit_req_dry_run on;
        limit_conn_dry_run on;
        # ... existing proxy_* lines
    }

Notes for whoever installs it:
- The numbers are placeholders for the owner to choose. A portal page start makes about 15 API requests at once
  and an idle page about 18 a minute, so 30 a second with a burst of 120 leaves a person untouched; the source that
  took dev down on December 4 sent about 80 a second.
- Automated agents share these limits. Keep `limit_req_dry_run on` until a week of `limiting requests, dry run`
  lines in `error.log` shows who would be refused, then exempt or raise as chosen.
- The health check location must stay unlimited: the load balancer asks by address with no cookie, and all its
  checks come from one address.
- Production's cookie name differs (`PLATFORM_SESSION_COOKIE_NAME`); the zone key must use it.
- The browser's realtime client honours `Retry-After` on its fallback poll and backs off on failures; other
  callers treat 429 as an error.

## In the release (code, branch `claude/phase1-edge-visibility-23bdc8`)

No host step is needed for these; they take effect when the branch is released to dev.

- **API completion line.** `request completed` now has `res.method`, `res.route` (the registered pattern, never the
  address asked for), `res.org`, `res.db_checkouts`, `res.db_wait_ms` (`public/v1/src/request_context.ts`). Slowest
  routes by database wait, from the journal:

      journalctl -u 'firstmeasure*' --since -1h -o cat | grep '"request completed"' \
        | jq -r '[.res.db_wait_ms, .res.db_checkouts, .responseTime, .res.org, .res.method, .res.route] | @tsv' | sort -rn | head -30

- **Readiness.** `GET /v1/health/ready` answers from process state: draining or not, and whether any query on the
  process succeeded within `READINESS_DATABASE_MAX_AGE_MS` (30 s; a light probe runs every
  `READINESS_DATABASE_PROBE_MS`, 5 s). Storage and the other dependencies come from the last deep check, refreshed
  in the background every `READINESS_CACHE_MS`. `GET /v1/health/deep` is the old full check plus the pool's
  numbers, for people and alerting. Keep the load balancer on `/v1/health/ready`.
- **Pool safety.** The application pool sets `lock_timeout` (`POSTGRES_LOCK_TIMEOUT_MS`, 25 s) and
  `idle_in_transaction_session_timeout` (`POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS`, 5 min); 0 turns either off.
  A connection the database closes while checked out no longer ends the process.
- **Organization cap.** `ORG_INFLIGHT_LIMIT` (requests in flight per organization per API process; 0 = off, the
  default) answers 429 with `Retry-After: ORG_INFLIGHT_RETRY_AFTER_SECONDS` (2). Nothing is limited until the
  owner sets it. The real ceiling is the limit times the number of API processes (dev: 2 workers plus a standby).
- **Body limits.** 16 MB by default (`API_BODY_LIMIT_BYTES`); 128 MB (`API_UPLOAD_BODY_LIMIT_BYTES`) only on the
  routes listed in `public/v1/src/body_limits.ts`. nginx still allows 256 MB (`client_max_body_size`), unchanged.
- **Browser.** The realtime client spreads and backs off its fallback poll and its stream reconnect.
- **Portal page.** Asset hashes are computed once per release and kept in
  `/tmp/firstmate-asset-versions-<16 hex>.json` (php-fpm on the web node has no private `/tmp`; one small file per
  release directory, safe to delete at any time).
