# Production release 6f91c293 (FM-656 Full Exterior order workflow translated), December 8, 2026

Production runs `6f91c2931be66767e55576f0762538ff55319b8c` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `c9e07330f4c0b3d9eab8c9a893b20d9bba93acd6` (FM-655), recorded on FM-656 before activation.

## What changed

FM-656 ("Order workflow translation"). The plan branch `claude/fm-656-order-workflow-translation-prod` (`bfe13d16`)
was written on production-live `0422dd14` (the record of `fa453350`). FM-655 (`c9e07330`) was released after the
plan was written, so the plan's rollback target `fa453350` was out of date. The plan commit was cherry-picked onto
production-live `acf31d8d` (FM-655's record). Verified on dev in `platform-20261208192443-01ca38e3` (commit `1c69f602`,
built on top of FM-655's dev commit).

The Full Exterior order workflow named 134 hand-written language keys that no catalog or pack had, so every language
showed English. A few strings were never wrapped at all.

- `public/libraries/apps/firstmeasure/order/exteriors.js`, `order/app.js`, `project-request/app.js`: the leftover bare
  English is wrapped in PlatformLanguage (REC / Full loop badges, "Review N videos", "Structure N · Video walkaround",
  the recorder's step line, "No photos yet", the footer button, app.js tooltips). The garbled fallback
  "Couldnâ€™t submit order" now reads "Couldn’t submit order".
- `public/v1/platform/localization/catalog-source.json` and the 15 packs: the order-workflow keys and their
  translations are added (German "Video-Rundgang", "Gebäudehülle"). The diffs only add entries.
- `public/libraries/platform-language/catalogs/`:
  - New `firstmeasure.8a4a1120e8778113.json`, byte-identical to dev's.
  - New `project-request.b66d25394f9d6c34.json`, rebuilt on this tree. The plan's `project-request.07698c648016b773.json`
    lacked FM-655's `m_38ccbd6c134964` ("Full name"); the rebuilt catalog has both.
  - `manifest.json` changes only these two lines. The `errors` catalog that `localization:build` also regenerates
    (stale `report_not_ready` on production-live) was left as it is, with its catalog-source key and `coverage.json`.
- New test `public/v1/tests/order-workflow-localization.test.mjs`.

No server code, database, data, environment, flag, NGINX or config-library change. `public/v1/dist` is byte-identical
to c9e07330's.

## Rollout (full path)

The release changes `public/libraries/**` and the localization sources, which count as Node's files, so the full
procedure ran. Scripts are in `/srv/agents/work/fm-656-prodrun-scripts` on fm-agents-1. They are FM-655's folder
with one id pass through placeholders: base c9e07330, PREVSHA = FM-655's archive `1e363dad…`.

- Release checks on the release tree: `node --test tests/order-workflow-localization.test.mjs
  tests/report-type-labels-localization.test.mjs` 7/7 and `node --check` on the 3 JS files.
- Built on the dev worker (`build.sh`). Archive sha256:
  `09006db723b82d40c956d19be4812c8846200db799ada65f7fb00bf5fdf501b7`. Compared with c9e07330's archive it differs
  only in the files above, `release.env` and FM-655's record.
- `web_activate.py`:
  - `repin.py` (c9e07330 → 6f91c293) repinned `order/exteriors.js` (FM-530/563/567/568/573 pins),
    `project-request/app.js` and the catalog `manifest.json`.
  - The FM-396 and FM-531 checks named the previous active firstmeasure catalog (`88074127…`). They now read
    `8a4a1120…`, with the same values (`ext_scope_roof` "Dach", `exteriors_standard_label` "Standard · 12 hours").
  - FM-655's checks read the rebuilt project-request catalog.
  - A new FM-656 block checks the wrapped strings, the served files and manifest, and the de-DE catalog values.
  - Results: the new archive tree passed 176/176 asserts. The rollback asserts passed 172/172 on c9e07330's tree.
- Installed on compatibility and the worker, then:
  - The worker activated at 20:19:44 UTC (no running jobs).
  - The web channel was published at 20:20.
  - The web nodes rolled one at a time from 20:21:02 to 20:34:09. Every node passed the asserts and came back
    behind the LB.
  - Compatibility's gate (legacy-action < 420/min, load < 10) waited 54 min at 452–802/min. It opened at 21:14:49
    and activated by rolling replace, with 0 Node 500s and 0 worker exits in the first 20 s; COMPAT_DONE 21:15:54.

## Checks

- `current` was 6f91c293 on all 8 hosts, and each web node's and compatibility's own `/v1/health/ready` reported it.
- `https://app.1m8.ai/v1/health/ready` returned ok on 6f91c293 10 out of 10 times (20:35 UTC, 4 instances).
- Plan checks over HTTPS, 12 requests each, all 12/12:
  - The catalog manifest names `firstmeasure.8a4a1120e8778113.json` and `project-request.b66d25394f9d6c34.json`.
  - That firstmeasure catalog's `de-DE.ext_desk_upload_video_walkaround` is "Video-Rundgang hochladen".
  - The project-request catalog's `de-DE.m_38ccbd6c134964` is still "Vollständiger Name" (FM-655).
  - The served `order/exteriors.js` has the release's sha256 (`f9294cc6ead7…`).
- The worker environment is unchanged: 8 job workers, heartbeat disabled, production, outbound email on.
- 5xx rates against the 30 minutes before:
  - Web nodes from 20:34:30: 0.05–0.09 % against 0.03–0.07 %. That window includes compatibility's restart.
    Nearly every 5xx was `top_view_reroll_proxy.php`, which fails like this before every release. The rest were 3
    `google-3d/capture` 502s; that route returns 502s on December 7 too, and the server code is unchanged.
  - Compatibility from 21:15:54: 0.81 % against 0.83 %, all `top_view_reroll_proxy.php`.
- Worker from activation to 21:18: 0 failed or retried jobs. `worker_watch.sh` from 20:39 to 21:14: 0 worker stops,
  0 browser-closed errors, 0 pool timeouts, 0 heartbeat failures. Jobs completed: 497 `pdf.sync`, 127
  `report.delivery`, 116 `imagery.process` and 47 `report.release`. The queued `report.release` jobs are timers for
  later (0 due).
- Compatibility watch from 21:16 to 21:40 (`compat_watch.sh`, 13 polls 2 minutes apart): 0 watchdog kills, 0 OOM,
  0 Node 500s, 0 pool timeouts. MainPID was unchanged (the primary is not restarted by a rolling replace).
  Legacy-action ran at 447-839/min and load stayed between 0.8 and 3.0. Available memory went from 2.4 to 1.5 GB as
  the two new HTTP workers warmed up (RSS 1.2 and 0.72 GB at +23 min) and held at 1.46-1.51 GB from 21:22. Before
  activation it was 1.8 GB. No old workers were left; the server code is identical to c9e07330's.
- `https://app.1m8.ai/v1/health/ready` again returned ok on 6f91c293 10 out of 10 times at 21:42 UTC.
- Not checked: a signed-in customer order in German on production (there is no production test login). The served
  files above are what that page loads; dev showed the order workflow's text in German.

## Rollback

`cd /srv/agents/work/fm-656-prodrun-scripts/rollback`, then run these in order:

1. `bash release.sh install`
2. `bash release.sh worker`
3. `bash release.sh publish`. It republishes the channel with c9e07330's archive, PREVSHA = this release's archive.
4. `bash web_rollout.sh`, detached.
5. `bash release.sh compat`, at a calm minute.
