# Production release c9e07330 (FM-655 new-order name box translated), December 8, 2026

Production runs `c9e07330f4c0b3d9eab8c9a893b20d9bba93acd6` on all 8 hosts (compatibility, worker, 6 web nodes).
Rollback target: `fa4533507f5740604439019ec7e66f97eaa04068` (FM-650), recorded on FM-655 before activation.

## What changed

FM-655 ("Untranslated name field"). The plan branch `claude/fm-655-untranslated-name-field-prod` is one commit on
production-live `0422dd14` (the record of `fa453350`), so it was released as is. Verified on dev in
`platform-20261208191543-daf717c5` (same key and translations).

The first box of the new-order window's contact row (`createContactCard`) showed the placeholder "Name"
(`m_8cf345002184e5`). German has the same word, so it looked untranslated. Dev already reads "Full name" there
(GP-199), under a key no language pack had.

- `public/libraries/apps/project-request/app.js`: the placeholder is `m_38ccbd6c134964` "Full name", with
  `autocomplete="name"`. This is the one line GP-199 changed on dev.
- `public/v1/platform/localization/catalog-source.json` and the 15 packs: `project-request.m_38ccbd6c134964`
  (German "Vollständiger Name", French "Nom complet", Spanish "Nombre completo", ...; en-GB falls back to en-US).
- `public/libraries/platform-language/catalogs/project-request.3797668cc726a402.json` (new) and its `manifest.json`
  line. It differs from `project-request.d78d9d03ae985fa3.json` only by this key. No other namespace changed.

No server code, database, data, environment, flag, NGINX or config-library change. `public/v1/dist` is byte-identical
to fa453350's.

## Rollout (full path)

`release-node-fingerprint.py compare` exited 3 (on the `git archive` trees and on the archives): `public/libraries/**`
and the localization sources count as Node's files. Server and dependencies were the same. The full procedure ran.
Scripts are in `/srv/agents/work/fm-655-prodrun-scripts` on fm-agents-1. They are FM-650's folder (the last full run)
with one id pass through placeholders: base fa453350, PREVSHA = FM-650's archive `09114a69…`.

- Built on the dev worker (`build.sh`, 364 s). Archive sha256:
  `1e363dadbef79b2d91f7483983cd895b7444a7b866edde4b33c69c167d104d77`.
- `repin.py` (fa453350 → c9e07330) repinned `project-request/app.js` (FM-324/FM-563 pins) and the catalog
  `manifest.json`. An FM-655 block was added to `web_activate.py`: the placeholder key, the served app.js, the served
  manifest entry and catalog, and translations in every pack (de-DE "Vollständiger Name").
  - New archive tree: 172/172 asserts pass.
  - Rollback asserts on the old (fa453350) tree: 169/169 pass.
- Install on compatibility and the worker, then:
  - The worker activated at 19:37:29 UTC (no running jobs).
  - The web channel was published at 19:37.
  - Compatibility's gate opened at once (356/min, load 1.95). It activated by rolling replace (slots ready in 22 s and
    18 s, complete in 39.8 s), with 0 Node 500s and 0 worker exits in the first 20 s; COMPAT_DONE 19:39:10.
  - The web nodes rolled one at a time from 19:38:27 to 19:51:04. Every node passed the asserts and came back behind
    the LB.

## Checks

- `current` was c9e07330 on all 8 hosts, and each web node's and compatibility's own `/v1/health/ready` reported it.
- `https://app.1m8.ai/v1/health/ready` returned ok on c9e07330 10 out of 10 times (19:52 UTC).
- Plan checks over HTTPS, 12 requests each:
  - The catalog manifest's `project-request` entry was `project-request.3797668cc726a402.json` 12/12.
  - That file's `de-DE.m_38ccbd6c134964` was "Vollständiger Name" 12/12.
  - `project-request/app.js` held `m_38ccbd6c134964` once, with the same sha256 (`12caa1eda2e1…`), 12/12.
- The worker environment is unchanged: 8 job workers, heartbeat disabled, production, outbound email on.
- 5xx rates against the 30 minutes before:
  - Web nodes from 19:40:30: 0.04-0.06 % against 0.05-0.10 %.
  - Compatibility from 19:39:10: 0.92 % against 0.84 %.
  - Every 5xx was `top_view_reroll_proxy.php`, which fails like this before every release.
- Compatibility watch from 19:39 to 20:04 (`compat_watch.sh`, 2-minute polls): 0 watchdog kills, 0 OOM, 0 Node 500s,
  0 pool timeouts. MainPID was unchanged (the primary is not restarted by a rolling replace). Legacy-action ran at
  313-829/min and load stayed between 0.8 and 2.4. Available memory went from 2.6 to 1.8 GB while the two new HTTP
  workers warmed up (RSS 0.96 and 0.64 GB at +28 min) and held at 1.82 GB over the last three polls. The server code
  is identical to fa453350's.
- Worker from activation to 20:04 (`worker_watch.sh`): 0 failed or retried jobs, 0 browser-closed, 0 pool timeouts,
  0 heartbeat failures. Jobs completed: 151 `pdf.sync`, 47 `imagery.process`, 45 `report.delivery`,
  39 `report.release`. The queued `report.release` jobs are timers for later.
- Not checked: a signed-in customer page in German on production (no production test login). The served files above
  are what that page loads; dev showed the box reading "Vollständiger Name" in German.

## Rollback

`cd /srv/agents/work/fm-655-prodrun-scripts/rollback`, then run these in order:

1. `bash release.sh install`
2. `bash release.sh worker`
3. `bash release.sh publish`. It republishes the channel with fa453350's archive, PREVSHA = this release's archive.
4. `bash web_rollout.sh`, detached.
5. `bash release.sh compat`, at a calm minute.

The old catalog `project-request.d78d9d03ae985fa3.json` stays in fa453350's tree. Nothing has to be undone in data.
