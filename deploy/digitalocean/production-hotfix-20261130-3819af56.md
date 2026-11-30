# Production release 3819af56 (FM-646 door stickers without an implicit trim frame), November 30, 2026

Production runs `3819af569ef6f44e972021a3004532e80797ad7d` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `5052481d757ed0eb27345c7fe7e7212f31c1cbce` (FM-645), recorded on FM-646 before activation.

## What changed

FM-646 (Ben: "Unwanted door trim"). The plan branch `claude/fm-646-fix-prod` is one commit on production-live
`0d1f487f` (the record of `5052481d`), so it was released as is. Its diff is identical to dev lane commit
`02fc945b6`, verified on dev in `measure-internal-20261130185245-42953bb1`.

- `public/measure/internal/editor_scripts/exterior_rendered.js`: in `openingDetails`, the door/garage branch draws
  the jamb and head frame only for `type==='garage'`. In Textured mode, door stickers now get no frame unless trim is
  drawn; drawn opening trim (`feature.trim`) still renders through `WallFeatures.trimFaces`. Garage doors, windows,
  glass doors and the door handle are unchanged.
- `dev/sticker-defaults.test.cjs`: the FM-646 regression case (not in the archive).

No database, data, environment, flag, NGINX or config-library change. `editor.php` versions the script by its
content (`fm_editor_asset_version`), so open editors pick up the new file on their next load.

## Rollout (fast path)

Scripts: `/srv/agents/work/fm-646-prodrun-scripts` on fm-agents-1 (FM-636's fast-path set with one id pass through
placeholders; the previous channel archive is FM-645's `07fecdb0…`; the old archive is hard-linked from FM-645's run;
rollback is in `rollback/`).

- Built on the dev worker (`build.sh`, 304 s, type check included). Archive sha256:
  `af712c6a6086b62b24fab5d561fb5850feafecc0bd692897878ccf6e29916992`. The archive's `exterior_rendered.js` has
  sha256 `570335791aaa…`, the plan's value.
- `fastpath.sh decide`: fast path. Server, dependencies and configuration are the same. 2 changed files, 0 of them
  Node files (`exterior_rendered.js` and FM-645's record).
- `release.sh install` on compatibility and the worker, then `publish` (previous channel `07fecdb0…`).
  `fastpath.sh web-install` on the six web nodes, then `tools`. `check` passed on all 8 hosts.
- Compatibility kills in the 100 min before the switch: 0 (the last were at 17:09 and 17:29).
- `switch` ran 19:10:52–19:12:45 UTC: compatibility, the six web nodes one at a time, then the worker. Every host
  kept its Node MainPID.

## Checks

- `current` = 3819af56 on all 8 hosts. `/v1/health/ready` returned ok 10/10, all on 5052481d: that is the release
  Node started in, since the fast path doesn't restart Node.
- `https://app.1m8.ai/measure/internal/editor_scripts/exterior_rendered.js`: 12/12 equal the plan's sha256
  `570335791aaa…`. Before the release it was `0214fa7dd068…`.
- Plan tests (`dev/sticker-defaults.test.cjs`, `dev/rendered-mode.test.cjs`, `dev/textured-cover-details.test.cjs`)
  ran in a detached worktree at 3819af56 with Playwright's Chromium:
  - Production's served file after the release: 11/11.
  - Control with the file served before: 10/11. Only the FM-646 case fails.
- 5xx from 19:10:52 to 19:24:
  - Web nodes: 0.03–0.10 %, against 0.03–0.07 % in the 30 min before.
  - Compatibility: 0.55 %, against 0.49 %.
  - Almost every 5xx is the long-standing `top_view_reroll_proxy.php`. The rest: two `editor.php` HEAD requests
    were reset at 19:11:24, the second compatibility's PHP-FPM reloaded (they show as 502 on compatibility and on
    the two web nodes that proxied them). There were also baseline "staff verification failed: HTTP 0" 503s at
    19:05–19:07, before the switch.
- Compatibility to 19:30: 0 watchdog kills, 0 Node 500s, 0 pool timeouts, 0 OOM, and the same MainPID 2046776.
  PHP-FPM's `pm.max_children` warnings follow their usual daily pattern.
- Worker since activation: 176 jobs completed and 0 failed. 16 jobs are queued, all future `report.release` timers
  (0 due). There were 0 error-level or browser-closed journal lines, and MainPID 2747126 was kept.
