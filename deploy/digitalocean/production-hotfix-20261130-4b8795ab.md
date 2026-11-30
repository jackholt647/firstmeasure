# Production release 4b8795ab (FM-649 Cancel Project while holding for release), November 30, 2026

Production runs `4b8795ab23361bc5be57dc33e6dd3dc266b8d625` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `1156cd5346d582aad4f70189676e6c80416a5efb` (FM-647), recorded on FM-649 before activation.

## What changed

FM-649 (Ben: "Enable held cancellation"). The plan branch `claude/fm-649-fix-prod` is one commit on production-live
`c074bd7a` (the record of `1156cd53`), so it was released as is. Its diff body is identical to canonical-based
commit `1f84709d9`, shipped to dev as lane commit `12bb5bcca` and verified in `measure-internal-20261130211507-19f292ed`.

- `public/measure/internal/portal_scripts/projects.js`: the project details modal's Cancel Project button uses
  `projectModalCanCancel(status, releaseHoldIsActive(m))`. A completed project can be cancelled only while its release
  hold is active (hold `holding` and its release time still ahead). Rejected and cancelled projects stay disabled, and
  active projects are unchanged.
- `public/measure/internal/index.php` `cancel_project`: also accepts a completed project whose hold is active
  (`portalProjectReleaseHoldActive`, the same rule the release job uses). That cancel also writes
  `delivery_hold_status: cancelled` and `delivery.release_hold.status: cancelled`, so the queued `report.release` job
  ends as `stale_release_job` (code already on production) and nothing reaches the customer. The refund choice is
  unchanged.
- `dev/cancel-held-project.test.cjs`: the regression test (not in the archive).

No customer portal, Node, database, data, environment, flag, NGINX or config-library change.

## Rollout (fast path)

Scripts: `/srv/agents/work/fm-649-prodrun-scripts` on fm-agents-1 (FM-646's fast-path set with one id pass through
placeholders; the previous channel archive is FM-647's `9d1ab878…`; the old archive is hard-linked from FM-647's run;
rollback is in `rollback/`).

- Built on the dev worker (`build.sh`, 339 s, type check included). Archive sha256:
  `628dc2368aedd775d33b5e2c2f21ed56fa24bc8b2898d13b2b527ac096ee8ee3`. The archive's `projects.js` (`6e701d154bbf…`)
  and `index.php` (`dfe1cc178747…`) equal the plan commit's blobs; `php -l` is clean.
- `fastpath.sh decide`: fast path. Server, dependencies and configuration are the same. 3 changed files, 0 of them
  Node files (`projects.js`, `index.php` and FM-647's record).
- `release.sh install` on compatibility and the worker, then `publish` (previous channel `9d1ab878…`).
  `fastpath.sh web-install` on the six web nodes, then `tools`. `check` passed on all 8 hosts.
- Compatibility kills in the 3 h before the switch: 0. Node 500s: 0.
- `switch` ran 21:32:19–21:34:22 UTC: compatibility, the six web nodes one at a time, then the worker. Every host
  kept its Node MainPID.

## Checks

- `current` = 4b8795ab on all 8 hosts. `/v1/health/ready` returned ok 10/10 at 21:35 and again at 21:46, all on
  1156cd53: that is the release Node started in, since the fast path doesn't restart Node.
- `https://app.1m8.ai/measure/internal/portal_scripts/projects.js`: 12/12 equal the plan's sha256 `6e701d154bbf…`.
  Compatibility's `current/public/measure/internal/index.php` has 2 `portalProjectReleaseHoldActive` matches (the
  plan's value) and passes `php -l`.
- Plan test `dev/cancel-held-project.test.cjs`, run on production's served `projects.js` plus compatibility's
  `index.php`:
  - After the release: 4/4.
  - Control with the files served before: 0/4.
- 5xx from 21:32:19 to 21:45:
  - Web nodes: 0.02–0.13 %, against 0.05–0.07 % in the 30 min before. Almost all of it is the long-standing
    `top_view_reroll_proxy.php`, plus single Node `/v1/firstmeasure/projects/…` responses (Node unchanged).
  - Compatibility: 0.46 %, against 0.54 %.
- Compatibility since activation: 0 watchdog kills, 0 Node 500s, 0 pool timeouts, and the same MainPID 2046776.
- Worker since activation: 128 jobs completed and 0 failed. The 440 queued jobs are all future `report.release`
  timers (0 due). There were 0 error-level or browser-closed journal lines, and MainPID 2915563 was kept.

## Rollback

`NEW=4b8795ab23361bc5be57dc33e6dd3dc266b8d625 OLD=1156cd5346d582aad4f70189676e6c80416a5efb bash fastpath.sh rollback`
from the run folder, then `bash rollback/release.sh publish` (republishes 1156cd53's archive), then `fastpath.sh
verify` with the ids swapped.
