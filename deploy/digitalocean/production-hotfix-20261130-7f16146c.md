# Production release 7f16146c (FM-643 help card links), November 30, 2026

Production runs `7f16146c1e822b62098c8648f37d0b0ed15c1442` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `31c8dcc6146034b7a4021af914ba22c972878f1a` (FM-641/FM-642), recorded on FM-643 before activation.

## What changed

FM-643 (Jack: "Help menu links"). The plan branch `claude/fm-643-help-menu-links-prod` (`37d6ec0f9`) was cut from
`50ba292b`; FM-642 released `31c8dcc6` since, so the plan commit was cherry-picked onto production-live `bd80e657`
(the record of `31c8dcc6`) as `7f16146c` on `claude/fm-643-prod-release`. Its diff is identical to the plan commit,
which is a cherry-pick of canonical `e081d6a47`, verified on dev in `platform-20261130042845-48a1dd58`.

- `public/libraries/apps/help/app.js`: the customer portal's help card (question mark in the left column) lists
  Help Center (https://1m8.ai/help-center/, new tab), Free live classes (https://1m8.ai/classes/, new tab) and
  support@1m8.ai (mail link), laid out like Jack's mock-up.
- `public/libraries/platform-language/catalogs/help.15cb757506c7090c.json` (new) and `manifest.json` (only the `help`
  line), `public/v1/platform/localization/catalog-source.json` and the 15 `packs/*.json`: the two new `help` keys
  (`m_e787c575fd450b` Help Center, `m_3943a4539c22f1` Free live classes) in every language.
- `public/v1/tests/support-entry-browser.test.mjs`: the guard.

No database, data, environment, flag, NGINX or config-library change.

## Rollout (full path)

Node reads `libraries/platform-language/catalogs/` (`platform/localization/server.ts`), so the full recipe. Scripts:
`/srv/agents/work/fm-643-prodrun-scripts` on fm-agents-1 (FM-642's folder, one id pass through placeholders,
base = 31c8dcc6, previous channel archive = FM-642's `91aaf27a…`; rollback set in `rollback/`).

- Built on the dev worker (`build.sh`, 362 s, type check included), archive sha256
  `79a15c04cf2970c7e6b3919c608cbfc6e753fbb22ae44bfa480498dd33e0829d`. `web_activate.py` repinned by `repin.py`
  (catalog `manifest.json` `807dc35f…` → `e3c84246…`) plus an FM-643 block (both URLs once, two `target="_blank"`,
  both keys in app.js; manifest names the new catalog, 17 locales, English labels; both files served as released):
  160/160 on the new archive tree, fails on the old one; rollback asserts 157/157 on the old archive tree.
- Worker activated 05:20:49 UTC (no running jobs); web channel published; web rolled one node at a time
  05:21:43-05:34:48, every node passing the asserts and back behind the LB. Compatibility's gate opened at once
  (legacy-action 72/min, load 0.38) and it activated at 05:34:54 (rolling replace), 0 Node 500s and 0 worker exits
  in the first 20 s.

## Checks

- `current` = 7f16146c on all 8 hosts; `https://app.1m8.ai/v1/health/ready` 10/10 ok on 7f16146c (05:36 UTC).
- `https://app.1m8.ai/libraries/apps/help/app.js` contains `1m8.ai/classes/`; the served catalog manifest names
  `help.15cb757506c7090c.json`, which returns 200.
- Proof: production-served `help/app.js` and `portal/scripts/core.js` (web node 1) in a detached worktree at
  7f16146c (`git status` clean, byte-identical): `support-entry-browser.test.mjs` 4/4; control with 31c8dcc6's
  help card 1/4.
- Worker since activation (to 05:52): 19 `pdf.sync`, 7 `report.delivery`, 18 `report.release`, 10 `imagery.process`
  completed, 0 failed, 0 error-level log lines; queued `report.release` are scheduled for later (0 overdue). 72 h
  baseline: 0 `pdf.sync` failures, 2 `report.delivery` email failures (11/29 19:00).
- Web 5xx 05:36:30-05:47: 0.00-0.16 % per node (0-3 requests: `legacy-action`, `internal/users`,
  `top_view_reroll_proxy.php`, one `crm/referrals/acquisition/export`) vs 0.00-0.04 % in the 30 min before.
  Compatibility 0.23 % vs 0.30 % before, all `top_view_reroll_proxy.php`.
- Compatibility 05:34-05:52: 0 OOM, 0 Node 500s, 0 pool timeouts, MainPID unchanged, load 0.6-1.8. One watchdog kill
  at ~05:43 (slot 2; none in the journal since 11/28 08:24): the killed worker's only unfinished request was
  `GET /v1/internal/crm/referrals/acquisition/export`, the staff CRM export that stalls the event loop on the
  synchronous referrals database (seen in FM-634's run). This release changes no server code on that path (only a
  browser file and the `help` catalog), so it was not rolled back.
