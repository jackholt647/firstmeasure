# Frontend performance: keep phones fast

GP-412. On a phone everything the portal does runs on **one main thread**: the portal page, every project window
frame and the warm spare frame are same-origin documents in one renderer, so a frame's work delays the page's
input and the page's work delays the frame's. A drag that waits 100 ms for the thread feels broken, and a
mid-range Android phone is about four times slower than an agent machine. The rules below come from measuring the
portal on dev with a phone viewport and the CPU throttled 4x (GP-412 and its sub-issues GP-437 to GP-450); each
names what breaking it cost.

## Budgets

Phone viewport, CPU throttled 4x, measured with `tools/frontend-perf/` (below):

| What | Budget | GP-412 before | after |
|---|---|---|---|
| Finger move to handler during a drag (`swipe.mjs`) | under 40 ms average | 107 ms (and the browser cancelled the swipe) | 32 ms |
| Main thread busy while nobody touches a settled page (`idle.mjs`) | under 5 %, no task over 50 ms | 4.3 %, 85-103 ms tasks | 1.9 %, none |
| Tap to `getUserMedia` / to live camera preview (`boot.mjs CAMERA=1`) | same task / under 1.5 s | 1.0 s / 2.7 s | 18 ms / 1.2 s |
| A swipe's style time against the no-`:has()` floor (`swipe.mjs VARIANTS=base,nohas`) | within 15 % | 11x the floor | at the floor |

## The rules

1. **Gestures belong to you, not the browser.** An element that handles a sideways drag sets `touch-action: pan-y`
   on itself *and on every scroll container inside it*: a scroller (`overflow: auto|scroll`) turns panning back on
   for everything in it, and the browser then cancels your pointers after two moves (`pointercancel`). Test a drag
   over a real row and assert no `pointercancel` (GP-437, `materials-phone-operations-browser.test.mjs`).
2. **Move the element, not an inherited variable.** During a drag or animation write `translate`/`transform` on
   the element that moves. Never write a custom property on a container per frame: custom properties inherit, so
   every descendant is restyled each frame (GP-437: 135 to 68 ms per move on its own).
3. **Read layout once; write per frame.** Measure sizes and positions when a gesture starts (pointerdown) or on
   resize, never in pointermove/scroll after a write. Batch writes to one per frame with `requestAnimationFrame`.
   Reading `offsetLeft`, `scrollWidth`, `getBoundingClientRect()` or `getComputedStyle()` after a DOM or style
   write forces a synchronous style recalculation and layout. Do all reads, then all writes, and write an
   attribute only when its value changes.
4. **No broad `:has()`.** A descendant argument (`X:has(.y)`) or an anchor on a big container (`html`, `body`,
   `.r-overlay`, `#rOverlay`, `.r-tab-content`, `*`, nothing) makes Chromium restyle whole subtrees on unrelated
   changes: the project window's 155 such rules made every style change about ten times as expensive. The JS that
   draws the state sets a class or attribute; otherwise use a fixed child chain `:has(> a > b)` checked against the
   renderer, wrapping each middle level in its own `:where()` to keep specificity
   (`:has(>:where(.a)>:where(.b)>.c)`, never a path inside one `:where()`). `tests/css-has-guard.test.mjs`
   enforces it; a broad one that must stay goes in `tests/css-has-allowlist.json` with its reason (GP-440).
5. **Observers stay narrow and cheap.** A MutationObserver watches the smallest root that can change, filters
   attributes, and filters records down to what can matter: no `querySelectorAll` per record, no work for inline
   `style` changes on unrelated elements, no write-then-read loop in its callback. A document-wide observer
   connects only while what it watches exists. A ResizeObserver ignores the size its own pass produced (GP-438,
   `window-manager-backdrop-perf-browser.test.mjs`; GP-439).
6. **Measure passes are idempotent.** A fit or layout pass compares its inputs (room, element identity and order,
   widths) with what the last pass left and returns before writing when nothing changed; when something did, it
   measures in a fixed number of layouts, never one per item. Never remove and re-add an element, or redraw a row,
   to reset state before measuring (GP-439, `docs/architecture/slots.md` "A fit measures once"). Keep a mounted
   widget mounted and update it rather than mounting a new one per interaction.
7. **Unseen documents do nothing.** The spare frame, a minimized window, a window behind a modal or full-screen
   one, a hidden tab and a portal covered by a full-screen window run no polls. Never poll with `setInterval`: use
   `PlatformAttention.every(ms, fn, { onShow })` (`platform-api.js`), which waits while nobody sees the document
   and catches up once when it is seen; `tests/hidden-documents-polls.test.mjs` ratchets raw `setInterval`. A new
   kind of hidden frame marks its iframe `data-fm-unseen="true"`, a cover calls `PlatformAttention.cover(key, on)`,
   and both call the child's `PlatformAttention.update()`. A hidden frame disconnects its observers and catches up
   when shown. Offline replay timers are the exception: they must run unseen (GP-441).
8. **Background work starts when the thread is quiet.** Start things like the spare frame with `whenSettled`
   (`project-windows.js`: idle callbacks with no long task for a second), never on a fixed timer after load.
9. **A document loads what it shows.** A project window (`?projectWindow=` / `?projectPane=`) loads only what a
   project tab, tray or kept library uses; new portal-only scripts go in `PORTAL_PROJECT_DOCUMENT_SKIPS`
   (`portal/project-document.php`) after checking what they register, and code that needs one loads it with
   `FirstMateProjectDocument.load()`. Keep `tests/project-window-load-budget-browser.test.mjs` green; raise its
   budget only for a script every project window needs (GP-442, `window-shell.md` "What a project document
   loads"). The number of CSS rules is not what makes style slow: Chromium files each rule under its rightmost
   id, class or tag and checks only rules whose key an element has, so a quarter of the rules removed saved under
   15 % (GP-450). What is slow is rules that are expensive to match or invalidate: `:has()`, a universal or
   tag-only rightmost selector (`*`, `div`), long descendant chains on common classes, and custom properties set
   on big subtrees. Do not split stylesheets for speed; key selectors on a specific class or id.
   The portal page itself leaves out files only an app needs until that app is opened
   ([lazy apps](lazy-apps.md)); a new script tag in `index.php` is for something the shell needs at start.
10. **Versioned files come from the device.** Load portal browser files with `?v=<?= portalAssetVersion('…') ?>`
    (the content hash), never a hand-written `?v=`, and add no other parameter: the service worker serves only a
    content-hash `?v=` cache-first, after checking it against the stored copy's `X-FM-Sha`. Bypass it with
    `cache: 'reload'`/`'no-cache'` or the live layer (GP-443, `offline.md`). Files an app's manifest entry lists are
    asked for at the server's content version too ([lazy apps](lazy-apps.md), "Content versions").
11. **Start the slow thing first; never poll for readiness.** A tap that opens the camera calls
    `FirstMateCamera.prestart()` synchronously before any tab switch, window open or markup. Wait for a tab or
    element with its mount promise or a ready event and one timeout, never a `setTimeout` poll. On the way to
    something, draw nothing it will cover and load nothing it does not need yet (GP-444,
    `camera-fast-open-browser.test.mjs`).
12. **Background refreshes patch, never redraw** ([incremental refresh](incremental-refresh.md)). A loader,
    spinner or skeleton animates only while its work is actually running (a flag the worker sets, never "no result
    yet") and the element is seen; hidden or collapsed containers (`.r-preview-panel:not(.active)`, `[inert]`, a
    collapsed tray) pause theirs (GP-449).
13. **A script runs once per document.** Decide "already loaded" by the path without `?v=` (`bundleKey` in the
    embeddable-apps runtime), and wait for a deferred tag the page already has instead of adding another
    (GP-449, `tests/script-runs-once-browser.test.mjs`). A slot whose items change with what is on screen is
    mounted once and updated with `update()`.
14. **Boot data is small, shared and not copied.** A library cache hands out frozen shared data or shallow
    copies, never a `structuredClone` per call (clone only for a caller that mutates deeply). A list endpoint
    returns what its picker shows (id, name, type), never each row's access profile or other documents: check
    `JSON.stringify(row).length` per row when adding fields. A read several boot steps need (the session) is
    shared while pending and briefly after, and a document that shows nothing yet (the spare) reads nothing it
    will read again (GP-448: 75 MB of API responses per boot became 5.5 MB;
    `public/v1/tests/custom-fields-ui-contract.test.mjs`, `public/v1/tests/platform-api-session-reuse.test.mjs`).
15. **No blur behind what covers the screen.** `backdrop-filter` is a GPU pass over everything behind it, every
    frame: none behind something that covers the viewport, none at phone widths, none on large animated areas
    (GP-438: full-screen windows and phones dim).
16. **Do not ask for what will be refused.** A read the person's permissions do not allow is a wasted round trip
    on a phone. Check `Portal.util.mayUse(permission)` (the route's own permission, with branch and department
    grants as the server counts them; `null` until the session is read, so code that runs at start waits for
    `fm:platform-session:updated`) and skip the request only when it says `false`. It never decides anything: the
    server still checks every request. Reads ahead for offline remember a 403 for a day instead
    ([offline](offline.md)). (A field role's project window sent nine refused reads; `tests/portal-may-use.test.mjs`.)

## Measuring

`tools/frontend-perf/` (README there): Playwright on dev.1m8.ai with a phone viewport, CDP CPU throttling and
Chrome traces, signed in with `fm-dev-login`'s storageState.

- `swipe.mjs`: the phone Ops swipe with timed CDP touches; prints the finger-to-handler delay and the task, style,
  layout and script time per swipe, and cancelled swipes. `VARIANTS=base,nohas` compares with every `:has()` rule
  deleted in the page (the style floor); `TRACE=` adds why each style recalculation happened and which code
  forced it.
- `boot.mjs`: a trace from navigation (busy ms per second, long tasks) and, with `CAMERA=1`, tap-to-preview.
- `idle.mjs`: per document, live intervals, document-wide observers, running animations, scripts and CSS rules;
  then the idle cost once settled.
- `trace-summary.mjs <trace.json>`: the same summary for any trace.

Headless Chromium has no GPU (no blur, software raster), so these measure main-thread cost, not paint. A release
landing during a run, or other agents measuring on the same machine, moves the numbers: compare arms in one
session. Same-origin frames share the thread, so trace the page, not the frame. Use `getAnimations()` and the
trace's `FireAnimationFrame` entries to find loops that never stop.

## Not built

- A project window still loads every project tab's app at boot
  ([optimization backlog](../optimization-backlog.md#a-project-window-loads-every-project-tabs-app-at-boot)).
- Every project window re-reads organization data its portal already has
  ([optimization backlog](../optimization-backlog.md#every-project-window-re-reads-organization-data-the-portal-has)).
