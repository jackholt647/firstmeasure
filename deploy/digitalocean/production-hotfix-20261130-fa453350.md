# Production release fa453350 (FM-650 Cancel Project while holding for release, Node), November 30, 2026

Production runs `fa4533507f5740604439019ec7e66f97eaa04068` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `4b8795ab23361bc5be57dc33e6dd3dc266b8d625` (FM-649 fast path; its Node code is `1156cd53`'s),
recorded on FM-650 before activation.

## What changed

FM-650 ("Project cancellation error", follow-up to FM-649). The plan branch
`claude/fm-650-project-cancellation-error-prod` is one commit on production-live `5e1d72e8` (the record of
`4b8795ab`), so it was released as is. `fa453350` equals dev platform commit `4c2c55e6` line for line (verified on dev
in `platform-20261130232920-e34b34be`).

FM-649 changed only the PHP handler and the button, but the editor sends Cancel Project to Node
(`POST /v1/internal/legacy-action`, served by compatibility's Node). Node still refused every completed project with
"Only active projects can be cancelled".

- `public/v1/internal/api.ts`: `handleCancelProjectLegacyAction` also accepts a completed project whose release hold
  is active (`projectReleaseHoldActive`: hold `holding` with its release time still ahead, the same rule as PHP). Such a
  cancel ends the hold (`delivery_hold_status` and `delivery.release_hold.status` become `cancelled`, with
  `cancelled_at`/`cancelled_by`) and sends `__allow_terminal_status_transition`, so the status really becomes
  `cancelled` and the scheduled `report.release` skips it. A released project, or a hold past its release time, is
  still refused.
- Test: `public/v1/tests/cancel-project-legacy.test.ts` (held, released, past-due cases).

No database, data, environment, flag, NGINX or config-library change. The config library gate was settled on 11/02
(production's configuration documents are empty) and this release does not touch the snapshot.

## Rollout (full path)

Node code changed, so this release took the full path. Scripts: `/srv/agents/work/fm-650-prodrun-scripts` on
fm-agents-1. They are FM-647's folder (the last full run) adapted with one id pass through placeholders: base
4b8795ab, previous channel archive FM-649's `628dc236…`. The rollback set is in `rollback/`: FM-647's rollback
scripts re-pointed (3819af56 → 4b8795ab, 1156cd53 → fa453350), repinned 3819af56 → 4b8795ab, plus the FM-647 and
FM-649 assert blocks; archive hard-linked from FM-649's run.

- Built on the dev worker (`build.sh`, 293 s). Archive sha256:
  `09114a69725da8858d75d6268e6fb3487a429a30eb14397219e21cc78380db35`.
- `repin.py` (1156cd53 → fa453350) found no pins to change. FM-649 and FM-650 blocks were added to
  `web_activate.py`: FM-649's `portalProjectReleaseHoldActive`/`projectModalCanCancel`, and FM-650's compiled
  `dist/internal/api.js` (`projectReleaseHoldActive`, the new refusal text, the terminal-transition flag and the
  cancelled hold).
  - New archive tree: 169/169 asserts pass.
  - Rollback asserts on the old (4b8795ab) tree: 168/168 pass.
- Order: worker, web channel, web nodes, with compatibility's gate waiting from the start.
  - The worker activated at 23:41:50 UTC (no running jobs).
  - The web channel was published at 23:42.
  - The web nodes rolled one at a time from 23:42:56 to 23:56:35. Every node passed the asserts and came back behind
    the LB.
  - Compatibility's gate (legacy-action under 420/min and load under 10) waited at 665-777/min, then opened at
    23:53:46 (360/min, load 1.9). It activated by rolling replace (both slots ready in ~24 s, complete in 48.6 s), with
    0 Node 500s and 0 worker exits in the first 20 s; COMPAT_DONE 23:55:01.

## Checks

- `current` was fa453350 on all 8 hosts, and each host's own `/v1/health/ready` reported fa453350.
- `https://app.1m8.ai/v1/health/ready` returned ok on fa453350 10 out of 10 times (23:57 UTC).
- Plan check: `grep -c "still holding for release" /opt/firstmeasure/current/public/v1/dist/internal/api.js` returned 1
  on each of the 8 hosts.
- `public/v1/tests/cancel-project-legacy.test.ts` passed on fa453350 (fm-agents-1).
- The worker environment is unchanged: 8 job workers, heartbeat disabled, production, outbound email on.
- Compatibility watch from 23:57 to 00:13 (`compat_watch.sh`, 2-minute polls): 0 watchdog kills, 0 OOM, MainPID
  unchanged, available memory 2.33 → 2.12 GB, legacy-action 283-641/min.
- Compatibility had two short stalls that hit both HTTP workers at once and every route, including `/v1/internal/me`:
  - 00:00:01-00:00:50, 7 pool-timeout 500s ("timeout exceeded when trying to connect": 4 legacy-action, `me`, a user
    read and a tutorial artifact). It began one second after the daily `logrotate` (PHP-FPM and nginx reopen their
    logs at 00:00:00). Pool-timeout bursts on compatibility predate this release (FM-334, 11/04-11/05).
  - 00:09:20-00:11:30, slow but no errors. It began 4 s after this run's own ssh session started a long `journalctl`
    scan on compatibility (load 7.97 while it ran). Lesson: on compatibility (2 vCPU), query only the last few
    minutes of the journal.
  - The web nodes' own database routes stayed fast in both windows. Only requests forwarded to compatibility were
    slow. The release changed only the cancel handler. Between and after the stalls, legacy-action p95 was
    410-907 ms, against 450-1,250 ms before activation.
- Web 5xx from 23:42:56: 0.03-0.08 % per node, against 0.04-0.06 % in the 30 minutes before; every 5xx but two
  `editor.php` was `top_view_reroll_proxy.php`, which fails like this before every release. Compatibility 5xx: 0.87 %
  against 0.83 % before, the same route.
- Worker from activation: 0 failed, 0 retried, 0 browser-closed, 0 pool timeouts, 0 heartbeat failures; jobs complete
  (`pdf.sync`, `imagery.process`, `report.delivery`, `report.release`). The queued `report.release` jobs are
  timers for later.
- Read-only: the reporter's project `3f6b31c0…` was still `completed`, hold `holding`, release at
  2026-12-01 01:29:31 UTC. It is cancelled only when someone presses Cancel Project again; nothing was changed by hand.

## Rollback

`cd /srv/agents/work/fm-650-prodrun-scripts/rollback`, then run these in order:

1. `bash release.sh install`
2. `bash release.sh worker`
3. `bash release.sh publish`. It republishes the channel with 4b8795ab's archive, PREVSHA = this release's archive.
4. `bash web_rollout.sh`, detached.
5. `bash release.sh compat`, at a calm minute.

Projects cancelled while this release was live keep their cancelled status and ended hold; a rollback does not
change them.
