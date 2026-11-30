# Production release 31c8dcc6 (FM-641 exterior PDF elevation pages per structure), November 30, 2026

Production runs `31c8dcc6146034b7a4021af914ba22c972878f1a` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `48f370b5730d79785466ff3b687aa3c0df3dda0c` (FM-640), recorded on FM-642 before activation.

## What changed

FM-642 (Ben: "Push FM 641 to prod"). Branch `claude/fm-642-fm-641-deployment-prod`, one commit `31c8dcc6` on
production-live `50ba292b` (the record of `48f370b5`), a clean cherry-pick of the measure-internal lane commit
`cecaf9008` (FM-641; its `+/-` lines are identical), verified on dev in `measure-internal-20261130035719-58fc56f5`.
Released as is. Editor only:

- `public/measure/internal/editor_scripts/pdf.js`: new `exteriorReportForPdf(state)` hands each roof structure
  (merges applied, Structure Breakdown numbering) to `drawExteriorReportPages` as outlines in the wall plan; used at
  the two existing call sites.
- `public/measure/internal/editor_scripts/exterior_pdf.js`: `structureParts` gives every face to the nearest
  structure; each structure gets its own Front/Back/Left/Right elevation pages ("Structure 2 – Front Elevation") and
  its own Hidden Wall Faces page, drawing and counting only its faces; the header key shows the whole footprint pale
  with this structure marked. Single-structure reports render as before; every other page still shows the whole house.
- `dev/exterior-pdf-layout.test.cjs` (multi-structure test), `dev/EXTERIOR_REPORT.md`.

No database, data, environment, flag, NGINX or config-library change.

## Rollout (full path)

`release-node-fingerprint.py compare` on the `git archive` trees of 48f370b5 and 31c8dcc6: 4 changed Node-read files
(the Node PDF runtime reads pdf.js and exterior_pdf.js), so the full recipe, not the fast path. Scripts:
`/srv/agents/work/fm-642-prodrun-scripts` on fm-agents-1 (FM-640's full-path folder, one id pass through
placeholders, base = 48f370b5, previous channel archive = FM-640's `931a67dc…`; rollback set in `rollback/`).

- Built on the dev worker (`build.sh`, 325 s, type check included), archive sha256
  `91aaf27a98c328d1ced961336b529e4f1d44e773f5580d319a8f2465b322b940`. `web_activate.py` repinned by `repin.py`
  (exterior_pdf.js `144d1029…` → `fb5b9a42…`, pdf.js ×2 `269b384b…` → `635acf05…`) plus an FM-641 block
  (`structureParts` 1, `exteriorReportForPdf` 1, `exteriorReportForPdf(state)` 3): 157/157 on the new archive tree,
  fails on the old one; rollback asserts 155/155 on the old archive tree.
- Worker activated 04:37:19 UTC (no running jobs); web channel published; web rolled one node at a time
  04:38:19-04:51:21, every node passing the asserts and back behind the LB. Compatibility's gate opened at once
  (legacy-action 120/min, load 0.08) and it activated at 04:51:32 (rolling replace), 0 Node 500s and 0 worker exits
  in the first 20 s.

## Checks

- `current` = 31c8dcc6 on all 8 hosts; `https://app.1m8.ai/v1/health/ready` 10/10 ok on 31c8dcc6 (04:52 and 05:09 UTC).
- Served `editor_scripts/exterior_pdf.js` sha256 `fb5b9a4288ac32711771811dd5d690fdd6194e5d5dabc7f945852e8e524a3867`
  and `pdf.js` `635acf05f714c45d8ee96e1a24b8872fc9af3efc64eacf28142c8239c444e9e1`; `/v1/firstmeasure/pdf-runtime/assets/pdf`
  on two web nodes = the new pdf.js; the worker's and compatibility's release files have the same digests.
- Proof: the files app.1m8.ai serves, in a detached worktree at 31c8dcc6: `dev/exterior-pdf-layout.test.cjs` 34/34,
  `dev/exterior-report.test.cjs` 10/10; control with 48f370b5's two files 33/34 (the FM-641 test fails).
- Worker since activation (to 05:08): 13 `pdf.sync`, 3 `report.delivery`, 12 `report.release` completed, 0 failed,
  0 error-level log lines. 72 h baseline: 0 `pdf.sync` failures, 2 `report.delivery` email failures (11/29 19:00).
- Compatibility 04:51-05:09: 0 watchdog kills (0 in the 24 h before), load 0.27; 5xx 0.15 % vs 0.71 % in the 30 min
  before, all `top_view_reroll_proxy.php`. Web 5xx 04:52:30-05:09: 0.00-0.03 % per node vs 0.00-0.07 % before.
