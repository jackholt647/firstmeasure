# Production release c529dae6 (FM-656 follow-up: desk walkaround tips translated), December 9, 2026

Production runs `c529dae62b6f893f3451adf479e13d7cf52f9712` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `6f91c2931be66767e55576f0762538ff55319b8c` (FM-656 first round), recorded on FM-656 before activation.

## What changed

FM-656 ("Order workflow translation"), second round. After 6f91c293 a German customer still saw the three desk
walkaround tips ("Stand far enough back…", "Walk all the way around…", "If anything was hidden…") in English. The plan
branch `claude/fm-656-order-workflow-translation-prod2` is one commit, `c529dae6`, on production-live `dc7cae3f`
(6f91c293's record). It is a cherry-pick of dev's `aab498e0f` with identical diff lines, verified on dev in
`platform-20261209211127-1722c026`. Released as is.

- `public/libraries/apps/firstmeasure/order/exteriors.js`:
  - The desk tips and loop tips were constants (`DESK_STEPS`, `ORBIT_STEPS`) built when the script loaded, before the
    firstmeasure catalog arrived, so they kept the English fallback. They are now `deskSteps()` / `orbitSteps()`,
    built each time the step is drawn.
  - The file-drag check compared the DataTransfer type with a translated "Files" (German "Dateien"), so file drags
    onto the order weren't recognised outside English. It compares the literal `'Files'` again.
- `public/v1/tests/order-workflow-localization.test.mjs`: fails on copy looked up while the order scripts load, and on
  a translated file-drag type.

No catalog, pack, server code, database, data, environment, flag, NGINX or config-library change. `public/v1/dist` is
byte-identical to 6f91c293's.

## Rollout (full path)

The plan proposed the fast path, but `fastpath.sh decide` returned 3 (full procedure): `public/libraries/**` counts as
Node's files. Scripts are in `/srv/agents/work/fm-656b-prodrun-scripts` on fm-agents-1. They are FM-656's first-round
folder with one id pass through placeholders: base 6f91c293, PREVSHA = its archive `09006db7…`.

- Release checks: the plan test passed 5/5 on the release tree; on 6f91c293's tree the 2 new checks fail (3/5).
- Built on the dev worker (`build.sh`, 328 s). Archive sha256:
  `7ab7c95da91ebb6745acf2a23bab1032d855f671a802b78a18940dcf62c39269`. Compared with 6f91c293's archive it differs only
  in the two files above, `release.env` and 6f91c293's record.
- `web_activate.py`: `repin.py` (6f91c293 → c529dae6) repinned `order/exteriors.js` (5 pins). A new FM-656 follow-up
  block checks the file's sha256 (`63f54bd84c4b…`), `deskSteps()` ×2, `orbitSteps()` ×1, no `DESK_STEPS` /
  `ORBIT_STEPS`, `includes('Files')` ×2, and the de-DE `ext_desk_step_fit_house` text. The new tree passed 178/178;
  the rollback asserts passed 176/176 on 6f91c293's tree.
- Installed on compatibility and the worker, then:
  - The worker activated at 21:27:35 UTC (no running jobs).
  - The web channel was published at 21:28.
  - The web nodes rolled one at a time from 21:28:51 to 21:41:50. Every node passed the asserts and came back behind
    the LB.
  - Compatibility: before activation it had only ~80 MB of 3.9 GB available (no swap). Its two HTTP workers, started by
    the 6f91c293 rolling replace, had grown from 1.2 + 0.72 GB to 1.51 + 1.82 GB RSS in 24 h, and memory pressure was
    rising. The gate was run with an extra condition, ≥ 900 MB available. Memory stayed flat at 74–93 MB from 21:24
    to 22:03 while the legacy-action rate fell under 420/min (21:57). A rolling replace replaces each slot itself if
    the old worker dies, and a plain restart would drop every compatibility request for 10–30 s, so the memory
    condition was waived. `release.sh compat` ran at 22:03:30 (rate 408/min, load 2.2) by rolling replace. During it:
    - The old slot-1 worker missed its heartbeat under memory pressure and was killed (the one watchdog kill); its
      replacement took over.
    - The old slot-2 worker logged 40 Node 500s and 6 DB pool connect timeouts between 22:04:24 and 22:05:00 while
      it was retired ("Fastify has already been closed", "premature close"). The new workers logged none.
    - The replace completed in 98 s, with 0 OOM kills. COMPAT_DONE 22:05:40, with 0 Node 500s and 0 exits in the
      20 s after.

## Checks

- `current` was c529dae6 on all 8 hosts, and each web node's and compatibility's own `/v1/health/ready` reported it.
- `https://app.1m8.ai/v1/health/ready` returned ok on c529dae6 10 out of 10 times, at 21:42 UTC (6 instances) and at
  22:26 UTC (5 instances).
- Plan checks over HTTPS:
  - The served `order/exteriors.js` was checked 12 times and passed 12/12 times: it had the branch file's sha256,
    `deskSteps()`, `includes('Files')` and no `DESK_STEPS`.
  - The catalog manifest still names `firstmeasure.8a4a1120e8778113.json`.
  - Its de-DE tips are "Stell dich weit genug weg, damit das ganze Haus ins Bild passt.", "Geh einmal ganz um das Haus
    herum und erfasse alle Seiten und Ecken." and "Wenn etwas verdeckt war, nimm ein zusätzliches Video aus einem
    anderen Winkel auf."
- The worker environment is unchanged: 8 job workers, heartbeat disabled, production, outbound email on.
- 5xx rates against the 30 minutes before:
  - Web nodes from 21:42: 0.01–0.05 % against 0.04–0.07 %, all `top_view_reroll_proxy.php`.
  - Compatibility from 22:05:40: 1.0 % against 0.84 %, all 47 `top_view_reroll_proxy.php`, which fails like this
    every day.
- Worker from activation to 22:17: 0 failed or retried jobs. Jobs completed: 336 `pdf.sync`, 79 `report.delivery`,
  83 `imagery.process` and 49 `report.release`; the 398 queued `report.release` are timers (0 due).
  `worker_watch.sh` from 21:42 to 22:02: 0 worker stops, 0 browser-closed errors, 0 pool timeouts, 0 heartbeat
  failures.
- Compatibility watch from 22:05:55 to 22:24:22 (`compat_watch.sh`, 10 polls 2 minutes apart):
  - The first poll counted the replace itself (1 kill, the 40 old-worker 500s, 6 pool timeouts); every later poll
    had 0 kills, 0 OOM, 0 Node 500s and 0 pool timeouts.
  - MainPID was unchanged and load stayed at 0.6–2.0.
  - Available memory went from ~80 MB before to 851–916 MB with fresh workers (1.08 GB + 0.48 GB RSS at +2 min).
- Not checked: a signed-in customer order in German on production (there is no production test login). The served
  files above are what that page loads.

## Compatibility memory (not part of this fix)

Compatibility's HTTP workers grew about 1.4 GB in 24 h after the previous release, leaving it at ~80 MB available.
The rolling replace reset that. If the growth repeats, compatibility runs low again in about a day. It needs its own
issue: a worker memory limit, or finding what grows.

## Rollback

`cd /srv/agents/work/fm-656b-prodrun-scripts/rollback`, then run these in order:

1. `bash release.sh install`
2. `bash release.sh worker`
3. `bash release.sh publish`. It republishes the channel with 6f91c293's archive, PREVSHA = this release's archive.
4. `bash web_rollout.sh`, detached.
5. `bash release.sh compat`, at a calm minute. Check compatibility's available memory first.
