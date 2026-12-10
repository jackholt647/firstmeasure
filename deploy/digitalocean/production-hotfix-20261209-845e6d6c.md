# Production release 845e6d6c (FM-656 third round: placed-order status and details tray translated), December 9, 2026

Production runs `845e6d6c879f3fa17409f7c7b156cd5a7eab0b50` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `c529dae62b6f893f3451adf479e13d7cf52f9712` (FM-656 second round), recorded on FM-656 before activation.

## What changed

FM-656 ("Order workflow translation"), third round. After c529dae6 a German customer still saw, once a Full Exterior
order was placed, "Measurements", "Full Exterior Report Processing" and the delivery labels ("Standard · 12 hours",
"Under 6 hours", "Under 3 hours") in English. The plan branch `claude/fm-656-order-workflow-translation-prod3` is one
commit, `845e6d6c`, on production-live `20e91bd07` (c529dae6's record). Its `measurements/project.js` diff is identical
to dev's `f24b17254`, verified on dev in `platform-20261209225853-0f398a84`; the catalogs were rebuilt on the production
tree. Released as is.

- `public/libraries/apps/measurements/project.js`: the Full Exterior delivery labels in the Ordered row and on the
  expedite buttons are drawn by option key (`exteriorDeliveryLabel`) in the person's language. Stored order data is
  unchanged.
- `public/v1/platform/localization/catalog-source.json` (+21) and all 15 `packs/*.json` (+42 each): entries added only,
  none changed or removed (checked key by key). They cover the details tray ("Measurements" = "Messungen", Project
  details, …), "Full Exterior Report Processing/Pending", the delivery labels, and the rejected-order and
  report-unavailable copy.
- `public/libraries/platform-language/catalogs/`: new `measurements.9852be9a24f3dfb4.json` and
  `project-request.70e36dc75e82c8af.json`; `manifest.json` changes only those two lines. Compared with the catalogs they
  replace, no entry in any locale was lost or changed; FM-655's `m_38ccbd6c134964` ("Vollständiger Name") is kept.
- `public/v1/tests/order-workflow-localization.test.mjs`: also covers `measurements/project.js` and the tray keys.

No server code, database, data, environment, flag, NGINX or config-library change. `public/v1/dist` is byte-identical to
c529dae6's; the release tree differs from c529dae6's only in the files above.

## Rollout (full path)

Scripts are in `/srv/agents/work/fm-656c-prodrun-scripts` on fm-agents-1: the second round's folder with one id pass
through placeholders (base c529dae6, PREVSHA = its archive `7ab7c95d…`).

- Release checks: the plan test passed 6/6 on the release tree; on c529dae6's tree its 2 new checks fail (4/6).
- Built on the dev worker (`build.sh`, 334 s). Archive sha256:
  `04ed7eae56283ef13696b4afe8308961fb9d978d333aa767e82ef39242003226`.
- `web_activate.py`:
  - `repin.py` (c529dae6 → 845e6d6c) repinned `measurements/project.js` (4 pins) and the catalog `manifest.json` (1).
  - The FM-655 / FM-656 checks now read `project-request.70e36dc75e82c8af.json` from the manifest.
  - The FM-574 manifest check now names `measurements.9852be9a24f3dfb4.json` and asserts it keeps every entry of
    FM-574's `measurements.7c9ed5f27c785c31.json`.
  - A new FM-656 third-round block checks `project.js`'s sha256 (`f48bfff89f27…`), `exteriorDeliveryLabel`, both
    catalogs served and named by the manifest, and the de-DE texts.
  - The new tree passed 181/181; the rollback asserts passed 178/178 on c529dae6's tree.
- Installed on compatibility and the worker, then:
  - The worker activated at 23:15:08 UTC (no running jobs).
  - The web channel was published at 23:16.
  - The web nodes rolled one at a time from 23:16:23 to 23:29:32. Every node passed the asserts and came back behind
    the LB.
  - Compatibility had 768–778 MB available before activation (fresh workers from c529dae6's 22:05 replace). The gate
    (legacy-action < 420/min, load < 10, ≥ 600 MB available) opened at once at 23:29:55 (229/min, load 0.4).
    `release.sh compat` activated by rolling replace: 0 Node 500s and 0 worker exits in the 20 s after,
    COMPAT_DONE 23:31:07.

## Checks

- `current` was 845e6d6c on all 8 hosts, and each web node's and compatibility's own `/v1/health/ready` reported it.
- `https://app.1m8.ai/v1/health/ready` returned ok on 845e6d6c 10 out of 10 times at 23:30 UTC, and again at the end
  of the watch.
- Plan checks over HTTPS, 12 rounds, 12/12 passed:
  - The catalog manifest names `measurements.9852be9a24f3dfb4.json`, `project-request.70e36dc75e82c8af.json` and still
    `firstmeasure.8a4a1120e8778113.json`.
  - de-DE: `full_exterior_report_processing` "Gebäudehüllenbericht wird verarbeitet", `details_tray_measurements`
    "Messungen", `exteriors_standard_label` "Standard · 12 Stunden", `exteriors_under_6h_label` "Unter 6 Stunden",
    `exteriors_under_3h_label` "Unter 3 Stunden", FM-655's "Vollständiger Name".
  - The served `libraries/apps/measurements/project.js` has sha256 `f48bfff89f27…` and contains `exteriorDeliveryLabel`.
- The worker environment is unchanged: 8 job workers, heartbeat disabled, production, outbound email on.
- 5xx rates against the 30 minutes before:
  - Web nodes from 23:32: 0.01–0.10 % against 0.04–0.09 %, all `top_view_reroll_proxy.php`.
  - Compatibility from 23:31:10: 0.71 % against 0.64 %, all 38 `top_view_reroll_proxy.php`, which fails like this
    every day.
- Worker from activation to 23:53: 0 failed or retried jobs, 0 worker stops, 0 browser-closed errors, 0 pool timeouts.
  Jobs completed: 226 `pdf.sync`, 57 `report.delivery`, 36 `imagery.process` and 58 `report.release`; the 417 queued
  `report.release` are timers (0 due).
- Compatibility watch from 23:31 to 23:56 (`compat_watch.sh`, 13 polls 2 minutes apart): 0 kills, 0 OOM, 0 Node 500s,
  0 pool timeouts at every poll; MainPID unchanged; load 0.4–1.8 at 358–870 legacy-action/min. Available memory was
  2.2–2.4 GB until 23:53, then 1.0 GB from 23:55 and steady there to 23:59 (the two new HTTP workers at ~1.2 GB RSS
  each after 28 min). That is the growth noted in c529dae6's record ("Compatibility memory"), not this release, which
  changes no server code; it still needs its own issue.
- Not checked: a signed-in customer order in German on production (there is no production test login). The served
  files above are what that page loads.

## Rollback

`cd /srv/agents/work/fm-656c-prodrun-scripts/rollback`, then run these in order:

1. `bash release.sh install`
2. `bash release.sh worker`
3. `bash release.sh publish`. It republishes the channel with c529dae6's archive, PREVSHA = this release's archive.
4. `bash web_rollout.sh`, detached.
5. `bash release.sh compat`, at a calm minute. Check compatibility's available memory first.
