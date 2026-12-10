# Production property-country cache — December 9, 2026

Release: `1ae2c4b65247cd33cde90147dab49512718d14a4`.
Previous release: `845e6d6c879f3fa17409f7c7b156cd5a7eab0b50`.
User explicitly authorized production activation in the Azure Maps billing chat.

## Change

Country verification now saves successful results in `commerce_property_countries`
in the shared production PostgreSQL database. It replaces the five-minute,
per-process cache. The key hashes the environment, resolver version and exact
numeric coordinates, or the trimmed, lowercased address when coordinates are
absent. A changed location gets a new verification. Successful results do not
expire. Client-supplied country fields still cannot authorize a domestic price.

A database lease coordinates cold misses across processes and hosts. Provider
requests do not hold database connections. Invalid results and failures are not
saved; an expired lease can recover after a crashed process. A storage failure
does not silently bypass the cache and resume paid calls.

The quote refresh remains; it now reads the saved country. Provider selection,
prices, imagery, deployment configuration and credentials are unchanged.

## Build and validation

- Applied development commit `34df1c3883` to production-live `13c51a319`, which
  records the actual deployed `845e6d6c` baseline. No canonical or editor changes
  were bundled into this patch.
- Linux production-source build/type check passed, and the targeted country,
  pricing and ordering suite passed 16/16.
- PostgreSQL tests passed 5/5, including six competing processes, restart reuse,
  lease recovery and a one-connection pool. The build host lacked the embedded
  PostgreSQL binary's ICU dependency, so that suite ran locally against embedded
  PostgreSQL instead. The real production database smoke test below also passed.
- Preserved the previous Linux runtime/dependencies. Artifact comparison permits
  only the changed source/tests, their compiled outputs, the previous release's
  record and release identity. The only application runtime modules changed are
  `commerce/property-market.js` and the new `commerce/property-country-cache.js`.
- All 181 existing release-preservation assertions passed against the stage.
- Before activation, the candidate using production's service environment and
  PostgreSQL passed eight concurrent synthetic lookups with one resolver call,
  then a fresh process reused the saved country. No real provider was called;
  the random test row was removed. The cache table remains for real traffic.
- After the first web node returned, an isolated audit process replayed country
  resolution for 23 real quote locations already present in the cache, three
  times each. All 69 resolved to the stored country with **zero provider fetch
  attempts**, enforced by replacing `fetch` in that audit process. It placed no
  orders and changed no cached values. Reading the growing cache from the
  compatibility host also confirmed that real web traffic shares the database.

Artifact SHA-256:
`f9dd1ca3de23d026ba4a7015447783de3274bf871de3e4707d01fb918f85bf76`
(381,842,975 bytes). Scripts and evidence are under
`/srv/agents/work/azure-country-cache-prod` on fm-agents.

## Rollout

Completed on all eight hosts. Times below are UTC December 10 (December 9 Pacific).
The signed replacement-node channel was published with the previous artifact SHA
as a concurrency guard. Each web node was drained, activated, checked against the
existing release assertions plus exact cache-module hashes, and observed through
the public load balancer before the next node started.

| Host | Back behind the load balancer |
| --- | --- |
| `64.23.240.81` | 01:39:26 |
| `137.184.88.252` | 01:42:26 |
| `137.184.187.218` | 01:44:29 |
| `146.190.150.235` | 01:46:30 |
| `143.198.137.97` | 01:49:34 |
| `143.198.104.224` | 01:51:39 |

The worker activated at approximately 01:39:43 after zero running jobs. Its eight
job slots, production routing and disabled heartbeat were preserved.
Compatibility waited while traffic exceeded its gate, then activated with 413
legacy-action requests/minute, 986 MB available memory and 0.70 load. Its rolling
replacement completed at approximately 01:53:03 in 40 seconds, preserving the
primary process. Eight direct readiness checks returned the new release.

## Post-activation evidence

- All 40 public readiness samples passed on the new release and collectively
  reached all six web instances. The replacement-node channel was rechecked and
  matched the active artifact.
- Every web node's sampled quote requests returned 200, with no country-cache
  errors, pool timeouts or HTTP-worker exits in the corresponding five-minute
  samples. Compatibility's sample likewise had none of those errors.
- The last web node repeated the real-location audit: 27 cached locations,
  81 country resolutions and zero provider attempts. Across the two audits,
  150 repeated resolutions used the cache; the location sets may overlap.
- At approximately 01:54, the shared cache held 78 verified countries and zero
  pending leases. This is a cold cache filling from real traffic, not a backfill.
- Since worker activation: 17 imagery, 64 PDF, 13 delivery and 21 release jobs
  completed; no failed jobs appeared in the status counts. Timed release jobs
  remained queued/running as normal.
- Web 5xx rates after the first canary returned were 0.02–0.08%, versus
  0.02–0.05% in the preceding 30 minutes. Every sampled 5xx was the existing
  `top_view_reroll_proxy.php` failure; no new endpoint accounted for a 5xx.
- Compatibility after activation: zero Node 500s, pool timeouts or cache errors;
  nginx had one existing top-view-proxy 500 among 404 requests (0.25%), versus
  0.74% in its preceding 30 minutes.

No test orders, payments or real provider calls were generated by deployment
checks. The daily/monthly financial reduction still needs observation; these
checks establish deployed behavior, not a reconciled Azure invoice.

## Rollback

The previous release and its signed artifact are retained. On the compatibility
controller, republish `/var/tmp/firstmeasure-release-845e6d6c/release.json` and
`rel.tar.gz` using the retained release's `publish-web-release.sh`, with this
release's artifact SHA as the expected current target. Then drain/activate web
nodes sequentially using the normal workflow and restore compatibility/worker
to `845e6d6c879f3fa17409f7c7b156cd5a7eab0b50`. Do not change the autoscale template.
The old application ignores the additive cache table; rollback requires no
customer-data changes or table deletion, but restores repeated provider calls.
