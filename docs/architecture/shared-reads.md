# Shared reads: fewer requests for the same answers

A portal page asked the server about 37 things when it started, many of them twice or three times, and its
spare project window asked again. This is how those reads are shared without changing what any caller gets. The
rule for everything here: **the answer a caller receives is exactly the one its own request would have received.**

## 1. Identical reads in the air are one request

`PlatformAPI.request` (`public/libraries/platform-api/platform-api.js`) sends one request for identical GETs that
are in flight at the same moment: same URL and query, same headers, same cache and credentials mode. Each caller
gets its own copy (the text is parsed once per caller, so nobody shares an object), and a failure or refusal
reaches every waiter as its own error.
A file (an image, sound, video, font, PDF, zip or other bytes) is handed over byte for byte, never read as text.

- Nothing is kept after the answer arrives. A read that starts later asks the server again. There is no
  time-based cache; a caller that wants one keeps it itself (as `auth.session()` does).
- Only plain GETs of this site's `/v1/` are shared. A change (any non-GET) is never shared, and neither is a
  request with a `signal`, a response hook, a `Range`, an event stream, or any other fetch option.
- A read never joins a request that was sent before a change this page made: saving and then reading always
  gets the server's answer from after the save.

Libraries that send their own requests use `PlatformAPI.fetch(url, init)` in place of `fetch` (comms, forms,
FirstMeasure, guided experiences, setup workflows, statsig bootstrap, tab promos, the dev console). It returns an
ordinary `Response`, shares reads the same way and lets the layer see the library's changes. Write
`(globalThis.PlatformAPI?.fetch || fetch)(...)` so the library still works on a page without the client. Do not
wrap the global `fetch`.

## 2. Several reads in one request

`GET /v1/platform/reads?paths=[...]` (`public/v1/platform/reads.ts`) answers up to 40 GET paths at once. Each part
is made by calling that path's own route inside the server with the caller's own credentials, so:

- a part's body, status and content type are what the route returns to that caller;
- each route's own authorization applies; a part the caller may not read comes back as that route's refusal;
- a route under a covered prefix (request security) is reached with `serviceInject` as the caller's own principal.

Only the routes in `READ_ROUTES` are answered. Add a route there only when it is a plain JSON GET that a page asks
for many of at once: never a stream, a file, a list that can be large, or anything under `/auth/`. A part that
fails (5xx), sets a cookie or is not JSON is left out (`skipped`), and the page asks for it itself.

In the browser, `PlatformAPI.readTogether(paths)` sends the combined request. The caller then makes its reads the
ordinary way: a read of one of those paths waits for the combined answer and takes its part. A part nobody was
waiting for answers the next read of that path, once, within 15 seconds. A path with no part, a combined request
that fails or takes more than 8 seconds, and any read made after a change, fall back to the ordinary request.
Call sites do not change, and a path is written exactly as the page will ask for it (same query).

Two things use it:

- **Page start.** `portal/index.php` sets `__APP.portalBootstrap`; the client then asks for
  `bootstrap.portalPaths(org, branch)` as soon as it loads. Keep that list to what every portal document really
  reads at start: a part nobody reads is work the server did for nothing. `PlatformAPI.bootstrap.stats()` lists
  unread parts in `unused`.
- **Project cards.** The portal's project list reads one FirstMeasure summary per project the batched list left
  out (`readFirstMeasureSummary` in `portal/scripts/core.js`). It announces them 20 at a time, so 70 cards are 4
  requests.

## Offline

The service worker treats a combined read as its parts (`combinedRead` in
`public/libraries/platform-offline/offline-core.js`): each part is saved under its own URL, shown with the queued
changes that affect it, and answered from its own saved copy when the server cannot be reached. The combined
answer itself is never saved. A first page load on a device warms each part as its own read.

## Measuring

`public/v1/scripts/measure-page-start.ts` boots the real server on temporary storage, serves the real portal page
through PHP, opens it in Chromium and prints every `/v1/` request by endpoint with counts and bytes, plus each
document's `bootstrap.stats()`. Run it before and after changing what a page start asks for:

```
cd public/v1
node --experimental-sqlite --import tsx scripts/measure-page-start.ts [--projects 30] [--plain] [--out file.json]
```

Measured 2026-12-04 (expanded organization, 30 projects, page plus its spare project window): 74 requests
(1,713,887 bytes, 23 endpoints asked more than once) before; 39 requests (1,711,017 bytes, 11 asked more than once)
after, with no unread parts. An organization without the platform apps: 28 requests after.

## Tests

- `public/v1/tests/platform-api-shared-reads.test.mjs`: sharing, copies, errors, changes, `PlatformAPI.fetch`,
  combined reads in the browser client.
- `public/v1/tests/platform-reads.test.ts`: every start-up part equals its own route for an owner, a viewer, an
  organization without the platform apps and another organization; the route list; project cards and their
  per-project access.
- `tests/offline-core.test.mjs` (the last four tests): the service worker saves, overlays and answers parts.
