# Apps that load when they are opened

The portal page used to run every app's code at page start: about 250 script files and 23.7 MB of JavaScript,
whether or not the person ever opened those apps. A file that only an app needs now waits until that app's tab,
tray or project view is first opened. This is the record of how that works, what still loads at start and why, and
how to move more over.

Related: [frontend performance](frontend-performance.md) rules 9, 10 and 13, [window shell](window-shell.md)
("What a project document loads"), [offline](offline.md), [live layer](live-layer.md).

## How it works

- **`public/portal/index.php` keeps one script tag per file**, as before. The tags are the record of the order
  files run in. Do not delete a tag to make a file wait.
- **`public/libraries/app-runtime/lazy-files.json` is the list** of files that wait (`lazy`). It is data; nothing
  in PHP or the browser decides what may wait.
- **`public/portal/lazy-files.php`** is an output filter on index.php. It takes the plain tags of the listed files
  out of the page that is sent and puts one small script first in `<head>`: `window.__FM_APP_FILES` with
  - `lazy`: each waiting file and the exact address its tag had (content version included), in page order;
  - `needs`: which waiting files a file refers to;
  - `provides`: global name to waiting file, for `need()`;
  - `versions`: the content version of every other file an app declares in the apps manifest.
  A project window or pane goes through this filter and then the project-document filter.
- **The apps runtime** (`libraries/app-runtime/firstmate-embeddable-apps.js`) is the one loader. An app already
  declares its files once, as `bundles` in `libraries/apps/firstmate-apps-manifest.js`. On the first open
  (`mount`, or `prepare`) the runtime loads, once, the waiting files those bundles lead to (through `needs`), in
  the page's order, then the app's other files. Opens asked for together share one load. A file the page already
  has is never loaded again (rule 13). A file that fails to load shows "Could not load. Please try again." with
  Retry in the place the app would have been, and the retry loads it.
- **Loading state** is the existing opening state (`FirstMateWindows.opening`): "Loading…" in the tab or tray.
- **Ahead of time.** Hovering or focusing a tab for 120 ms prepares its app (`tabPrepareSoon` in
  `portal/scripts/core.js`). When the page is idle the files of the person's visible tabs are fetched without
  being run (`fetchAhead`, `<link rel="prefetch">`), unless the device asks to save data or the service worker
  already holds the files.
- **`FirstMateEmbeddableApps.need('FirstMateX')`** is for code that runs at page start and must reach something a
  waiting file defines: it loads that file and resolves with the global. Such a use is listed under `routed` in
  the JSON. One does: `apps/payroll/journey-map-timesheets.js` reaches the journey map viewer this way.
- **Switch.** `FIRSTMATE_LAZY_APPS=0` in the PHP environment sends the page as it was, every file at start. A
  page with no `__FM_APP_FILES` (anything but the portal) loads bundles exactly as the manifest writes them.
- **Offline.** The offline copy is selected by directory (`v1/platform/offline/assets.ts`), not from the page's
  tags, so waiting files are still in it; `tests/lazy-apps.test.mjs` checks every declared and waiting file.

## What may wait, and the check

A file's tag can only be taken out if nothing that runs at page start refers to what it defines. Files talk
through globals (`window.FirstMateCrm = …`) and properties of a few shared objects (`Portal.x`,
`FirstMatePeople.x`). `tools/lazy-apps/graph.mjs` reads every file the page and the manifest name, finds who
defines and who mentions each name, and refuses a list where a start file mentions a name only waiting files
define, a listed file does not exist or has no tag, or a waiting file is reached by no app.

```
node tools/lazy-apps/report.mjs               # check; exit 1 and the reasons when the list is unsafe
node tools/lazy-apps/report.mjs --write       # rewrite the generated parts (needs, provides, files)
node tools/lazy-apps/report.mjs --propose     # files that could wait by this check
node tools/lazy-apps/report.mjs --why <file>  # who mentions a file's names
```

The check sees names. It does not see what a file does when it runs. Before adding a file to `lazy`, read it for:

1. **Fields the shell calls before the app is opened.** `visible()`, `enabled()`, `panelHtml()` and similar on
   `registerApp`. The manifest's `initialAppDefinitions` can carry a plain value; a function cannot be declared
   there today. The harness's shell snapshot shows this: a tab that disappears, or an app whose definition differs.
   A file that registers its own tab (`Portal.apps.registerPortalApp`) leaves no tab while it waits unless the
   manifest declares that tab in `initialAppDefinitions`; the check refuses it (GP-555).
2. **Registries filled at load.** Widget kinds, document widget kinds, banner sources, left column groups.
3. **Things started at load.** Polling an unread count, applying the theme, binding into another app's page.
4. **Events it listens for at load** that something else sends before the app is opened (`fm:modal:open`).

Then measure with and without (below) and compare the snapshots: the tabs, the shell's elements and every app
definition must be the same, and each tab must open and show the same thing.

## What waits (17 files, 3.0 MB)

stats-api, doc-agent, training-api, doc-editor, visual-editor, the presentation editor (2 files), the workflow
editor, `apps/documents/project.js` and `studio.js`, and the apps invoices, stats, training, training studio,
equipment and web editor, and the Timesheets journey map viewer (`apps/payroll/journey-map.js`). Canvassing waits too (GP-642): the manifest declares its tab in `initialAppDefinitions`, so it is listed (and
offered) before `apps/canvassing/app.js` and `canvassing-api.js` load on the first open. Payroll draws
Timesheets from a start file, so opening it loads no bundle: the small `journey-map-timesheets.js` stays at start,
fills Timesheets' extension hook and loads the viewer with `need()` when a map opens. Eight manifest entries got plain initial values
(`visible`, `fullBleed`, `order`, `tabId`, the Documents project tab's `panelHtml`) so their tabs list before
their code loads.

## What was looked at and stays at start, and why

The reason for each file is in `lazy-files.json` under `start`. In groups:

| Stays at start | Size | Why |
| --- | --- | --- |
| contacts, scheduling | 1,000 KB | each registers its own tab when it runs, only when the organization has it on, which an initial value cannot say; waiting, the tab was gone (GP-555) |
| materials and money project tabs | 1,049 KB | a project window calls their `enabled()` and `panelHtml()` before the tab is opened |
| People (24 files) | 791 KB | binds itself into Settings at page start (`people-settings.js`) |
| livekit client | 446 KB | calling uses it by a global of its own that the check cannot see |
| doc-workflow | 406 KB | materials, money and signatures tabs, which load at start, use it |
| checklists, signatures, crew, sales | 476 KB | a project window calls `panelHtml()` before the tab is opened |
| payroll, my pay, payroll settings, payroll widgets | 390 KB | payroll widgets register at load and call the app |
| FirstMeasure order (exteriors) | 266 KB | part of ordering from a project; no app declares it |
| financials, receipts, proposals | 253 KB | the shell calls `visible()` or `enabled()` before the tab is opened; financials registers a left column group |
| chat | 99 KB | keeps the Communications unread count current from page start |
| web, portal and project widgets | 86 KB | register widget kinds at load; a widget may be drawn anywhere |
| promo, referrals | 44 KB | register a banner source; add themselves to modals others open |
| five small API and helper libraries | 21 KB | used by files above |

Everything not named in the JSON is the shell and shared libraries (platform-api, platform-ui, window manager,
the apps runtime and manifest, language, realtime, offline, guided experiences, navigation, widgets runtime) and
apps the shell calls by name: the project viewer, project request (1 MB), the contacts modal, the photos feed and
`settings/company.js` (applies the theme at page start).

**Next, in order of size:** let the manifest declare `enabled`, `visible` and `panelHtml` for the nine project and
portal apps above (about 2.2 MB more can then wait); split what People binds into Settings from the People app;
split the theme out of `settings/company.js`.

## Measured (local, 2026-12-04, organization with every app, 30 projects)

`public/v1/scripts/measure-page-start.ts` runs the real Node app, PHP and Chromium:
`--files` counts files by kind and document, `--open a,b` / `--open-all` opens tabs, `--snapshot file` writes the
shell snapshot, `--eager` sets `FIRSTMATE_LAZY_APPS=0`. Run it outside the heavy lock; it is light.

| | Before | After |
| --- | --- | --- |
| Scripts run at page start, portal page | 250 files, 23.65 MB | 231 files, 19.75 MB |
| Scripts run at page start, a project window | 172 files | 163 files, 1.9 MB less |
| All files fetched by the page, idle fetch-ahead included | 352 files, 29.66 MB | 342 files, 26.44 MB |
| Script elements on the page | 259 | 241 |
| Plain organization, scripts at start | 160 | 158 |
| Page errors | 0 | 0 |

Opening an app: CRM, channels, chat, partners and payroll fetch the same files as before (their code still loads
at start or was already on demand). Stats now fetches 5 files (572 KB) on first open instead of 3 (473 KB),
Training 4 (476 KB) instead of 2 (376 KB), Training Studio 2 (333 KB) instead of 1 (220 KB). All ten visible tabs
opened and showed the same text before and after. Time to interactive was not distinguishable locally: `php -S`
serves one request at a time and run-to-run differences were larger than the change. Measure it on dev.

Known difference: `FirstMateSelectMenu` has three copies in the code; the contacts modal's copy is now the global
at page start instead of the Documents project tab's. They differ only in the language namespace of the "Find"
placeholder.

## Content versions (`?v=`)

- Every script and stylesheet tag in `portal/index.php` now takes its `?v=` from `portalAssetVersion` (the last
  four hand-written ones were the partners dialogs and the date-time picker). `/fonts.css` has no version.
- Files an app loads from the manifest are asked for at the server's content version (`versions` above), not the
  manifest's release string. The strings in the manifest are now only what a page without the table uses.
- **Still hand-written, and why:**
  - About 165 `?v=` in 74 browser files that load other files themselves (38 in `flows/blocks/module.js`; 4 to 7
    each in `settings/company.js`, `platform-widgets/runtime.js`, `project-request/app.js`,
    `materials/project.js`, `channels-ui.js`, `invoices/app.js`, `platform-api.js`). They have no server beside
    them to ask. The way out is one table: PHP sends the content version of every file under `/libraries`
    (a stat per file with the existing cache), and one helper (`PlatformAssets.url(path)`) that these loaders call.
    Not done here: 74 files across every app, each a behaviour change to review.
  - Pages other than the portal: `portal/login.php`, `portal/signup-suite`, `portal/signup-sandbox`,
    `sites/index.php`, `customer_portal/*`. They can call `portalAssetVersion` the same way; left because they
    are outside this change and have their own caching (public pages, the customer portal).
  - Static HTML pages (`session-replay/viewer.html`, the `dev-*.html` editors, `apps/smoke`): no PHP runs.

### The nginx change (not applied; for the host owner)

Today `conf.d/firstmeasure-static.conf` gives any request with `?v=` `public, max-age=3600,
stale-while-revalidate=86400`, and files named by content hash a year, immutable. The change is to treat a
16-hex `?v=` the same as a hashed name, and leave every other `?v=` at one hour:

```nginx
# http context (conf.d/firstmeasure-static.conf), beside the existing map or `if` on $arg_v
map $arg_v $fm_versioned_cache_control {
    default              "public, max-age=3600, stale-while-revalidate=86400";
    "~^[0-9a-f]{16}$"    "public, max-age=31536000, immutable";
}
# where the one-hour header for ?v= is set today, replace its value:
add_header Cache-Control $fm_versioned_cache_control always;
```

Safe for: `/libraries/**` and `/portal/scripts/**` (`.js`, `.css`, `.json`) asked for with a
16-hex `?v=`. Only `portalAssetVersion` writes 16 lowercase hex characters; the hand-written values are dates and
words (`20261026-live-layer`) and stay at one hour, as does a loader that copies its own `?v=` onto another file
only when that value is hand-written. Not safe for anything under `/v1`, `/measure/internal`, uploads or pages.

Two conditions before applying it, both from `docs/scaling/dev-edge-visibility-20261204.md`:

1. **A node must not answer a `?v=` it does not have with other bytes.** During a release a new page can ask a
   node still on the old release for the new version and be given the old file; `immutable` would pin it for a
   year. Either answer 404 (or `no-store`) when the 16-hex `?v=` is not the file's own hash (a small PHP or njs
   check using the versions file `portalAssetVersion` already writes), or finish draining the old node before the
   new page is served. The service worker already checks `X-FM-Sha` for its own cache; plain browser cache has no
   such check.
2. **Loaders that copy a 16-hex `?v=` onto another file** (brand-kit.css, project_resources.css were named) would
   then pin that other file under the wrong hash. Fix those two to ask for their own version first.

The live layer is unaffected: a live file is served with its own no-cache headers and the page's `?v=` for it
changes when the release does.

## A build step for what loads at start: proposal, not built

**Numbers.** 222 script files run at page start after this change: 19.75 MB raw, 4.78 MB gzipped as separate
files. As one file they gzip to 4.64 MB (3 % smaller) and brotli to 3.99 MB. So concatenation saves almost no
bytes; what it saves is about 220 requests per document. Language catalogs are a further 93 JSON files, 5.0 MB
raw, per document (`PlatformLanguage.ensureAll()`).

**Why it is not built.** The live layer and the frontend bridge both work by path: a saved file replaces the
file at the same address, and the page swaps or reloads that one file. A concatenated core has no address for
`libraries/platform-ui/platform-ui.js`, so a save would not reach the page unless the build also (a) kept every
file addressable and (b) knew, per request, that a live or bridged file must be served separately and removed
from the bundle. That is a rebuild or a split per save, on the server that serves the page, and a second code
path for the order files run in. It is not compatible as a simple step, so it stays a proposal.

**What would be compatible, in order of value:**

1. **HTTP/2 at the load balancer** (console change, recorded in the edge document). It removes most of the cost
   of many small files without touching the code or the live layer. Do this first and measure again.
2. **Language catalogs as one file per locale and page kind**, written by the existing builder
   (`public/v1/scripts/localization-catalogs.mjs`) beside the per-namespace files, which stay for apps opened
   later and for the live layer. 93 requests become 1; nothing about scripts changes.
3. **A bundle only where there is no live layer:** production, behind a flag, built at release from the page's
   own tag order (the tags stay the source), with the page falling back to tags when the bundle is missing. Dev
   keeps separate files. This is the only form of script bundling that does not fight the live layer, and it
   means dev and production run differently shaped pages, which is its cost.

## An app's stylesheets (GP-675)

An app that adds its stylesheet as a `<link>` (Doc Studio's `documents.css`, the CRM's `crm.css`) used to draw at
once, so its raw HTML showed until the file arrived. `mount()` now covers the app's root with a spinner
(`data-fm-styles-pending`, `.fm-styles-wait`; the content is drawn underneath at opacity 0) while any of this site's
stylesheets added before or during the mount is still loading, and uncovers it when each has loaded or failed, or
after 10 seconds at the most. Apps need do nothing. Code outside a mount that adds a stylesheet waits for it with
`await FirstMateEmbeddableApps.stylesheet(url, { id })` (added once, found again by id or address). Inline `<style>`
needs neither. Test: `tests/app-stylesheet-gate-browser.test.mjs`.

## Tests

- `tests/lazy-apps.test.mjs`: the list is safe; every manifest app declares files that exist; every waiting file
  keeps one plain tag and is reached by an app; the offline copy has every one; the PHP filter (tags removed, the
  table, versions are 16 hex, switch off, both filters for a project document).
- `tests/lazy-apps-loader-browser.test.mjs`: the real runtime in Chrome: nothing waiting runs at start, each file
  once under concurrent opens, page order for dependent files, content versions asked for, failure with Retry,
  `need()`, fetch-ahead.
- `tests/project-window-load-budget-browser.test.mjs` and `tests/script-runs-once-browser.test.mjs` cover the
  neighbouring rules.
- `tests/app-stylesheet-gate-browser.test.mjs`: an app's root stays covered until the stylesheets it added have
  loaded or failed; `stylesheet()`.
