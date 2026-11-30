# Production release 5052481d (FM-645 linear trim measurements), November 30, 2026

Production runs `5052481d757ed0eb27345c7fe7e7212f31c1cbce` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `7f16146c1e822b62098c8648f37d0b0ed15c1442` (FM-643), recorded on FM-645 before activation.

## What changed

FM-645 (Ben: "Linear trim measurements", follow-up to FM-644). The plan branch
`claude/fm-645-linear-trim-measurements-prod` is one commit on production-live `7061fbcb` (the record of `7f16146c`),
so it was released as is. Its diff is identical to dev lane commit `e610dcf43`, verified on dev in
`measure-internal-20261130161906-4723bb53`.

- `public/measure/internal/editor_scripts/exterior_report_model.js`: each Horizontal/Vertical trim wall face gets
  `trimRuns` (length along each strip's run from the editor's `trimData` pair, and its slope).
- `public/measure/internal/editor_scripts/exterior_pdf.js`: the Exterior Quantities Trim table buckets wall trim runs
  by slope (within 5 degrees of level is Horizontal, within 5 degrees of plumb is Vertical, the rest goes in the new
  **Angled wall trim** row). Window, door and garage door trim are measured along the inside edge (`p0-p1`). The
  Measured lengths and Trim headers say "Linear feet" / "Linear meters" (other languages keep their translated
  "Feet"), and the Opening Schedule note says "inside edge". Snapshots saved before this change have no `trimRuns`
  and are measured as a band from their outline.
- `public/measure/internal/editor_scripts/exterior_geometry.js`: new `stripRun()` helper.
- `dev/exterior-pdf-layout.test.cjs`: regression cases.

No database, data, environment, flag, NGINX or config-library change. Saved orders are not rewritten; a PDF
rendered after the release (including a re-render from an older saved snapshot) prints the new Trim table.

## Rollout (full path)

`release-node-fingerprint.py compare` exited 3: server and dependencies were unchanged, but the Node PDF runtime reads
`exterior_pdf.js` and `exterior_geometry.js` from its release. Scripts: `/srv/agents/work/fm-645-prodrun-scripts` on
fm-agents-1 (FM-643's folder, one id pass through placeholders, base = 7f16146c, previous channel archive = FM-643's
`79a15c04…`; rollback set in `rollback/`).

- Built on the dev worker (`build.sh`, 305 s, type check included), archive sha256
  `07fecdb07ad7bbe9f13b3fc466b147bc570aab3657fbf78402f89bf7b905ee36`. `repin.py` updated 4 digest pins in
  `web_activate.py` (`exterior_pdf.js`, `exterior_geometry.js`, `exterior_report_model.js` ×2). An FM-645 block was
  added to it: angled bucket, tolerance, inside-edge spans, note, Linear feet, `trimRuns` and `stripRun`. Results:
  164/164 on the new archive tree, and it fails on the old one. The rollback asserts pass 160/160 on the old tree.
- Order per the plan: compatibility, then the web nodes, then the worker.
  - Compatibility's gate opened at once (legacy-action 250/min, load 4.3). It activated at 16:32:25 UTC by rolling
    replace, with 0 Node 500s and 0 worker exits in the first 20 s.
  - The web channel was published. The web nodes were rolled one at a time from 16:34:49 to 16:47:43. Every node
    passed the asserts and came back behind the LB.
  - The worker activated at 16:48:51 (no running jobs).

## Checks

- `current` = 5052481d on all 8 hosts. Both compatibility HTTP workers report `RELEASE_ID` 5052481d.
  `https://app.1m8.ai/v1/health/ready` returned ok on 5052481d 10/10 times (16:49 UTC). The worker environment is
  unchanged (8 job workers, heartbeat disabled, production, outbound email on).
- Served files: `exterior_pdf.js`, `exterior_report_model.js` and `exterior_geometry.js` from
  `https://app.1m8.ai/measure/internal/editor_scripts/` each matched the commit's sha256 in 12 of 12 requests.
- Plan render check, a synthetic W07 wall with no customer data (`fm-645-prodrun-harness/pdf.cjs` against
  app.1m8.ai's served scripts):
  - Before (control): header Feet, Window trim 12.7, Horizontal 20.3, no Angled row, Total 33.0, "outside edge".
  - After: Linear feet, Window trim 10.0, Horizontal 20.2, Angled 22.6, Total 52.9, "inside edge".
  - The Measured lengths values did not change.
- Production's served editor files in a detached worktree at 5052481d (`git status` clean, byte-identical) passed
  `dev/exterior-pdf-layout.test.cjs` 35/35. The control with 7f16146c's three files passed 33/35.
- Worker since activation: to 17:14, 234 `pdf.sync`, 71 `report.delivery`, 57 `imagery.process` and 18 `report.release`
    completed. 0 failed, 0 retried, 0 error-level journal lines, 0 browser-closed and 0 pool timeouts. The queued
    `report.release` jobs are scheduled for later (0 overdue).
  - 72 h baseline: 0 `pdf.sync` failures and 2 `report.delivery` email failures (11/29 19:00).
- Web 5xx from 16:34 to 17:03: 0.05-0.10 % per node, against 0.04-0.10 % in the 30 minutes before. Every 5xx was
  `top_view_reroll_proxy.php`, which fails like this before every release.
- Compatibility 5xx: 0.78 % against 0.63 % before, again all `top_view_reroll_proxy.php`.
- Compatibility watch from 16:33 to 17:09: 0 watchdog kills, 0 OOM, 0 Node 500s and 0 pool timeouts. MainPID
  was unchanged, legacy-action ran 190-425/min and load 0.2-4.6. Available memory went from 2.4 GB to about 1.15 GB at
  17:05 and then held: the usual growth of fresh workers, as after FM-623.
