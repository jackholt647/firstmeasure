# Releases that drop no requests

Status: code and tests ready, **not run against dev** (2026-12-04, scaling phase 2). Until the host steps below are
done, a dev release behaves as before on the node (the role settings name no standby) and, with one web node, the
wave rollout is one wave: the same activation as today.

## Why `no live upstreams` still happens

Dev web: nginx sends the API to `127.0.0.1:3201` (the main service) with `127.0.0.1:3202 backup` (the standby, one
worker). 300 `no live upstreams` errors on 2026-12-04 came in bursts at release times
(`output/scaling-audit-20261204/07-infrastructure.md`, finding 6). Reading the tooling and the node:

1. **A release that changes `dist/src/server.js`, or meets a primary that cannot roll, restarts the main service**
   (`fm-release.py` `rolling_possible`). The rolling replace (FM-389) is only for an unchanged primary. A restart is
   up to 55 s of drain plus a cold start with port 3201 closed.
2. **During that gap the only upstream is the standby, still on the old release, with one worker**, and every event
   stream of every open page reconnects to it at once. nginx counts one failed or timed-out request against a
   `backup` server (`max_fails` defaults to 1) and takes it out for 10 s. Main closed + standby out = no live upstreams.
3. **The standby is restarted about 35 s later** by `firstmeasure-dev-standby-sync` with `ROLLING_DRAIN_MS=0`: its
   in-flight requests and streams are cut. If the main service is slow that moment, the same hole opens again.
4. **Across nodes there is no order at all**: `lanes/platform/lane.mjs` activated every role with one `Promise.all`,
   so a second and third web node would restart in the same seconds as the first, and a failed release rolled every
   node back together, a second gap.

## What changed

**On a node (`tools/dev-push/host/fm-release.py`, `handover`).** For a role whose settings name a standby
(`"standby": {"service": "..."}` in `/etc/firstmeasure/dev-push-role.json`), when the rolling replace is not possible:

1. `current` moves to the release (as before).
2. The **standby** restarts onto the release. fm-release waits until port 3202 answers `/v1/health/ready` for that
   release id (90 s, `FM_RELEASE_STANDBY_TIMEOUT`). The main service is still serving the old release.
3. Not ready: **abort**. `current` and the standby go back; the main service was never touched. The answer says
   `main_restarted: false`.
4. Ready: the **main service** restarts. Its drain finishes requests in flight; new requests and reconnecting event
   streams go to the standby, which is already on the new release. fm-release waits for 3201 to answer ready for the
   release (as before).
5. Main never ready: `current` goes back, the main service restarts onto the old release **while the standby keeps
   serving**, and only when main answers ready does the standby go back too.

At every restart the other port is serving a release it is ready on. The rolling replace is still preferred when it
is possible (it restarts nothing). Event streams are closed by the restart of the process that held them and
reconnect with the jitter added in phase 1; there is no new stream endpoint.

Known limits, unchanged by this: PHP and browser files switch when `current` moves (step 1), a little before Node; a
role without a standby (legacy, worker) restarts as before; the standby still has one worker, so step 4 is slower
than normal service, not a gap.

**Across nodes (`tools/dev-push/router/rollout.mjs`, used by `lanes/platform/lane.mjs`).** Activation goes in waves:
worker and legacy with the first web wave, then the remaining web nodes, one per wave by default or
`DEV_PUSH_ROLLOUT_FRACTION` of them (0.25 = a quarter at a time), and never all web nodes in one wave when there is
more than one: with N web nodes at least N-1 (or N minus the wave) keep serving. A wave starts only after every node of
the wave before answered ready on the release. The first failure stops the rollout: nodes not reached are not touched,
and the nodes that moved are put back in the same waves. A release that keeps the server (no Node change) still
goes to every role together: it restarts nothing. A pool node that vanishes mid-release is left out as before.

**The node list is data.** `DEV_PUSH_INVENTORY=/home/dev/dev-push/inventory.json` (in the router's environment)
replaces the built-in list: `{"web": {"address": "root@<ip>"}, "web-2": {...}, "worker": {...}, "legacy": {...}}`.
A role named `web` or `web-<anything>` is a web node. Autoscale pool members still join and leave through the fleet
check as today.

## Try it on dev (not done; in this order)

Nothing below was run. Steps 2 to 4 change the dev web node and are for the coordinator or Jack.

1. **Ship the branch** through the dev push router as usual. The release that carries `tools/dev-push/` moves the
   router to the new code (`docs/architecture/dev-lanes.md`, "The router"). From then on activation is in waves; with
   one web node that is one wave. If the router does not start: `router/install-droplet.sh update <previous sha>`.
2. **Install the new helper and role settings on the dev web node** (root, from a checkout of the release):
   `bash tools/dev-push/host/install.sh web tools/dev-push/host/fm-release.py "<router public key line>"`
   (the same line already in root's `authorized_keys`; the script is idempotent). Check:
   `python3 -c 'import json;print(json.load(open("/etc/firstmeasure/dev-push-role.json")).get("standby"))'`
   prints the standby service. To switch the handover off again, delete the `standby` key from that file.
3. **Install the standby sync script** so it does not restart a standby fm-release already moved:
   `install -m 0755 deploy/digitalocean/dev-web-standby/firstmeasure-dev-standby-sync /usr/local/sbin/firstmeasure-dev-standby-sync`
   (check where the unit runs it from first: `systemctl cat firstmeasure-dev-standby-sync.service | grep ExecStart`).
4. **nginx, one line** in the API upstream on the dev web node, so one slow answer never takes the standby out:
   `server 127.0.0.1:3202 backup max_fails=0;` then `nginx -t && systemctl reload nginx`. (Do not add a site file.)
5. **Watch one release that changes server code.** In one terminal on the web node:
   `journalctl -fu firstmeasure-development-web -u firstmeasure-development-web-standby`. In another, a request loop
   from outside: `while true; do curl -s -o /dev/null -w '%{http_code} %{time_total}\n' https://dev.1m8.ai/v1/health/ready; sleep 0.2; done`.
   Submit a platform change that touches `public/v1/src/server.ts` (a comment is enough), so the rolling replace is
   not possible. Expected: the standby restarts first, then the main service; the loop prints only 200; the router's
   answer for web has `"handover": ["firstmeasure-development-web.service"]`.
   `grep -c 'no live upstreams' /var/log/nginx/error.log` does not rise, and the timed access log from phase 1
   (`fm_timed`) shows no 502/503 in that minute.
6. **Abort path.** Do not stage a failure on the shared node to see it. It is covered by
   `tests/dev-push-fm-release.test.mjs`; on dev it shows by itself the first time a standby fails to start on a
   release: the submission is rejected, the answer for web says `main_restarted: false`, and the request loop of
   step 5 never leaves 200.
7. **A second web node**: when the pool adds one, the release log shows `activating wave 1 of 2: worker, legacy, web`
   then `wave 2 of 2: web-<id>`. With `DEV_PUSH_ROLLOUT_FRACTION` unset that is one node at a time.

## Roll back

- The handover: remove `standby` from `/etc/firstmeasure/dev-push-role.json` on the node (fm-release then restarts as
  before), or reinstall the previous `fm-release.py`.
- The waves: `router/install-droplet.sh update <sha before this change>`.
- nginx: remove `max_fails=0` and reload.

## For a real fleet (not built here)

- Nodes without a standby: give each node the standby pair (`deploy/digitalocean/dev-web-standby`), or drain the node
  at the load balancer before its restart; the wave rollout already keeps N-1 nodes serving either way.
- Schema setup still runs lazily from whichever process opens a store first; a rollout should run it once, before the
  first wave (audit finding 6).
- Production has its own release tooling (`DEPLOYMENT.md`); nothing here touches it.

Run `tests/dev-push-fm-release.test.mjs` (Linux: it needs symlinks, bash and python3) and
`tests/dev-push-rollout.test.mjs` for changes here.
