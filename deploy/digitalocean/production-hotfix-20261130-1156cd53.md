# Production release 1156cd53 (FM-647 flat Full Exterior price), November 30, 2026

Production runs `1156cd5346d582aad4f70189676e6c80416a5efb` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `3819af569ef6f44e972021a3004532e80797ad7d` (FM-646), recorded on FM-647 before activation.

## What changed

FM-647 (Ben: "Flat exterior pricing"). The plan branch `claude/fm-647-fix-prod` is two commits on production-live
`5ca33f07` (the record of `3819af56`), so it was released as is. `f92b1bd5` equals dev platform commit `25f0bf8b` line
for line (verified on dev in `platform-20261130194050-ea26f945`). `1156cd53` equals measure-internal lane commit
`6cb4fde4` (verified in `measure-internal-20261130194151-93070e77`).

- `public/v1/firstmeasure/exteriors.ts`: `exteriorQuote(count)` prices each option as base + fee, one flat price per
  order. It no longer multiplies by the structure count. The market (US, or the international euro list) sets only
  the price level. New `EXTERIOR_MAX_STRUCTURES = 5`. `validateExteriorOrder` refuses more than 5 structures; the old
  limit was 10.
- `public/v1/platform/api.ts`: `exteriors_quote` clamps `structure_count` to 1..5. A new order stores
  `exteriors_base_amount` as the flat base, not base × pins, so expedite refunds and upgrades are flat too.
- `public/measure/internal/portal_scripts/prices.js`: the staff Prices page labels say "Full house standard / property
  (up to 5 structures)" and "/ property" instead of "/ structure".
- Tests: exteriors-order, property-market-pricing, europe-pricing, regional-commerce.

No database, data, environment, flag, NGINX or config-library change. Orders placed before the release keep their
stored amounts, and nothing was rewritten.

## Rollout (full path)

Node code changed, so this release took the full path. Scripts: `/srv/agents/work/fm-647-prodrun-scripts` on
fm-agents-1. They are FM-645's folder (the last full run) adapted with one id pass through placeholders: base 3819af56,
previous channel archive FM-646's `af712c6a…`. The rollback set is in `rollback/`: FM-645's forward `web_activate.py`
with release/base swapped, plus FM-645's rollback scripts re-pointed, archive hard-linked from FM-646's run.

- The release was built on the dev worker (`build.sh`, 296 s). Archive sha256:
  `9d1ab878a59f6fb9366dc4329ada0b5c598788b6d913b4d81a4fb1dab33dee00`.
- The extracted old/new trees differ only in the fix's files, their compiled `dist/`, the previous record and
  `release.env`.
- `repin.py` found no pins to change. An FM-647 block was added to `web_activate.py`: flat `exteriorQuote` amount,
  5-structure limit, flat stored base amount, quote clamp and Prices labels.
  - New archive tree: 167/167 asserts pass.
  - Old tree: the FM-647 block fails, as it should.
  - Rollback asserts on the old tree: 164/164 pass.
- Order: worker, web channel, web nodes, compatibility last.
  - The worker activated at 19:58:44 UTC (no running jobs).
  - The web channel was published.
  - The web nodes rolled one at a time from 19:56:16 to 20:09:37. Every node passed the asserts and came back behind
    the LB.
  - Compatibility's gate opened at 20:10:58 (legacy-action ~420/min, load 5.9). It activated at 20:11:00 by rolling
    replace, with 0 Node 500s and 0 worker exits in the first 20 s.

## Checks

- `current` was 1156cd53 on all 8 hosts.
- Both compatibility HTTP workers report `RELEASE_ID` 1156cd53. The cluster primary keeps its original environment
  across rolling replaces.
- `https://app.1m8.ai/v1/health/ready` returned ok on 1156cd53 10 out of 10 times, at 20:10 and again at 20:36 UTC.
- The worker environment is unchanged: 8 job workers, heartbeat disabled, production, outbound email on.
- Plan check 2 was a read-only in-process probe (`probe647.mjs` + `probe_run.py`) on the worker. It used the worker's
  environment and production's stored expedite pricing (revision 2), and placed no orders.

  | Release | US, 1 structure | US, 3 structures | US, 5 structures | France, EUR account, 1 / 3 / 5 structures |
  |---|---|---|---|---|
  | 3819af56 (before, control) | 25/30/35 | 75/90/105 | 125/150/175 | 60/70/85, 180/210/255, 300/350/425 |
  | 1156cd53, installed but not yet active | 25/30/35 | 25/30/35 | 25/30/35 | 60/70/85 for every count |
  | 1156cd53, live `current` | 25/30/35 | 25/30/35 | 25/30/35 | 60/70/85 for every count |

- `https://app.1m8.ai/measure/internal/portal_scripts/prices.js` served "Full house standard / property (up to 5
  structures)" and no "/ structure" in 6 of 6 requests (sha256 `da61560a…`).
- Worker from activation to 20:33:
  - Completed jobs: 296 `pdf.sync`, 79 `imagery.process`, 68 `report.delivery` and 23 `report.release`.
  - 0 failed, 0 retried, 0 browser-closed, 0 pool timeouts and 0 heartbeat failures.
  - The queued `report.release` jobs are scheduled for later.
  - 72 h baseline: 2 `report.delivery` email failures (11/29 19:00).
- Web 5xx from 20:12:30 to 20:35: 0.05-0.07 % per node, against 0.04-0.06 % in the 30 minutes before. Apart from one
  request, every 5xx was `top_view_reroll_proxy.php`, which fails like this before every release.
- Compatibility 5xx: 0.56 % against 0.50 % before, all `top_view_reroll_proxy.php`.
- Compatibility watch from 20:12 to 20:34:
  - 0 watchdog kills, 0 OOM, 0 Node 500s and 0 pool timeouts.
  - MainPID was unchanged.
  - legacy-action ran 297-421/min and load 1.4-5.7.
  - Available memory went from 2.4 to 2.15 GB.

## Rollback

`cd /srv/agents/work/fm-647-prodrun-scripts/rollback`, then run these in order:

1. `bash release.sh install`
2. `bash release.sh worker`
3. `bash release.sh publish`. It republishes the channel with 3819af56's archive, PREVSHA = this release's archive.
4. `bash web_rollout.sh`, detached.
5. `bash release.sh compat`, at a calm minute.

Orders placed while this release was live store a flat `exteriors_base_amount`. A rollback does not change them.
