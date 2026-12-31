# Offline: code, saved data and queued changes on the device

Status: agreed design (2026-11-10), being built on `claude/offline-platform-20261110`.
Development (dev.1m8.ai) only until a production release is authorized.

Read this before changing the service worker, anything in
`public/libraries/platform-offline/`, `public/v1/platform/offline/`, an offline
contract, or how the native hosts store files and upload in the background.

## What it does

1. **The app's code is on the device.** Every browser file the portal needs is
   downloaded as one consistent set per release and served from the device
   when there is no connection. With a connection, pages load from the server
   exactly as before, so they always run the newest release (and, on dev, the
   live layer). A new set downloads in the background and is used from the
   next load; nothing reloads a page by itself.
2. **Data that was seen is saved.** Every JSON read is kept on the device and
   served when the server cannot be reached. A project can be made available
   offline, which downloads everything its apps read.
3. **Changes made without a connection are queued** and sent, in order, when
   the connection returns. A change is sent at most once in effect
   (idempotency keys), survives closing the page, and is shown in the app
   while it waits.
4. **Photos and files** are kept in private app storage (never the camera roll
   unless the person turns that on), queued, uploaded, and then removed. A
   rolling cache keeps thumbnails.
5. **The same engine runs in a browser and in the native app.** The native
   hosts add what only an app can do: uploads that finish after the app is
   closed, and saving a copy to the camera roll.

## Rules

- **One interception point: the service worker.** Twenty-four `*-api`
  libraries and many apps call `fetch` themselves, so no page library sees
  every request. Offline behaviour is added in the service worker and in
  contracts, never by wrapping `fetch` in an app or adding a second cache.
- **A write is queued only if a contract says how.** A contract names the
  route, what the app gets back while it waits, what the queued change does to
  saved reads, and what happens on a conflict. A write without a contract
  fails offline with the error `offline_unavailable`; it is never silently
  dropped and never reported as saved.
- **Ids are made on the device.** A record created offline uses the id the
  client generated (almost every create route already accepts one). Do not add
  a create route that only the server can name.
- **A queued change is replayed with its idempotency key** and the server
  answers a repeat with the first answer (`platform/offline/idempotency.ts`).
  Do not add per-route duplicate checks for the queue's sake.
- **Nothing is recorded as saved until the server said so.** The app shows a
  queued change as waiting; the queue entry is removed only on a 2xx answer.
- **Offline data belongs to one person in one organization.** Saved reads,
  the queue and files are keyed by user and organization, are never shown to
  or replayed for another identity, and saved reads are removed at sign-out.
- **Online behaviour does not change.** With a connection the service worker
  passes requests through; it only answers from the device when the network
  failed or did not answer in time. The realtime stream is never intercepted.
- **No page reloads by itself** (the Refresh pill rule applies to new code
  sets too).
- An optimization of the engine must return exactly the same results; record
  known shortcuts in [the optimization backlog](../optimization-backlog.md).

## Parts

| Part | Where | Runs in |
|---|---|---|
| Service worker | `public/portal/sw.js` (scope `/portal/`) | worker |
| Engine (store, contracts, queue, overlays, replay, merge) | `public/libraries/platform-offline/offline-core.js` | worker and page (classic script, no imports, attaches `FMOffline`) |
| Contracts | `public/libraries/platform-offline/contracts/*.js`, listed in `contracts/index.js` | worker and page |
| Page API | `public/libraries/platform-offline/platform-offline.js` (`window.PlatformOffline`) | page |
| UI (indicator, sync tray, conflicts, settings) | `public/libraries/platform-offline/offline-ui.js` | page |
| Native hand-off (durable files, background upload) | `public/libraries/platform-offline/native-uploads.js` + bridge methods in `phone-features.js` | page |
| Server | `public/v1/platform/offline/` (`idempotency.ts`, `assets.ts`, `api.ts`) | Node |
| Native hosts | `native/firstmate/android`, `native/firstmate/ios` | app |

The service worker loads the engine and contracts with `importScripts`, and
the registration uses `updateViaCache: 'none'` so a changed engine or contract
file is picked up at the next update check. `contracts/index.js` sets
`self.FM_OFFLINE_CONTRACTS`, the contract file names in load order. The
engine and every listed contract are part of the worker: when one cannot be
loaded the worker script throws, so the install fails and the browser keeps
the worker it had (or none) and tries again at its next update check. (Found
on dev: a worker that installed without its engine stayed that way for good,
because no later update check saw a changed file.)

Only the top-level page registers the worker and replays the queue; project
window frames use the same `PlatformOffline` and the same worker. The
top-level page loads the engine and the contracts itself, when it first
replays, with `fetch(..., { cache: 'no-cache' })` so it runs the server's
current copy (the set's copy without a connection). The worker reports the
engine's `FMOffline.version`; a page whose copy differs loads it again and
does not replay until they match.

## Code on the device

### Asset manifest

`GET /v1/platform/offline/assets` (public: a list of static file paths and
hashes) answers

```json
{ "enabled": true, "release": "<release id>", "generated_at": "...",
  "files": { "/libraries/platform-api/platform-api.js": ["<sha256>", 12345], "...": ["...", 0] },
  "shells": ["/portal/"],
  "external": ["https://cdnjs.cloudflare.com/.../all.min.css"],
  "loose": ["/measure/internal/editor_scripts/exterior_geometry.js"] }
```

- `release` is the name of the release the web node is serving (the same value
  as `servedRelease()` in `platform/live_assets.ts`); a browser-only release
  that keeps the Node process changes it. The files are read through the same
  `current` link NGINX serves from, never from the release Node started in,
  so the list and the files always belong together; a production release that
  skips the Node restart is picked up the same way
  (`release-node-fingerprint.py` lists the reader, with nothing for Node to
  keep). While a rollout moves from one web
  node to the next, two nodes can name different releases for a moment; each
  file's hash is still checked by the device.
- `files` is every browser file an offline portal can need, as
  `[sha256, bytes]`, chosen by `ASSET_RULES` in `platform/offline/assets.ts`
  (the include and exclude lists are data, in that one place):

  | In the set | |
  |---|---|
  | `/libraries/**` | every library and app bundle |
  | `/portal/scripts/**`, `/portal/mobile/**` | the portal's own scripts and the mobile shell's script and style |
  | `/portal/landing/shared/**` | the signup widget the portal page loads |
  | `/portal/signup-sandbox/**`, `/portal/media/**`, `/portal/manifest.webmanifest` | sandbox bar, sample images, the web app manifest |
  | `/fonts.css`, `/fonts/**`, `/images/**`, `/favicon.ico` | fonts and images |

  | Left out | Why | Size on 2026-11-10 |
  |---|---|---|
  | language catalogs the catalog manifest no longer names | older hashed files stay on disk; only `manifest.json` and the files it names are current | 406 files, 77.2 MB |
  | `/libraries/calls-runtime/effects/**` | call background effects (WASM and models); a call needs a connection | 12 files, 34.5 MB |
  | `*-sample.json` under `/libraries` | the report settings preview's sample report | 3.2 MB |
  | `.php` | server pages; a person's shell is saved by the service worker | |
  | `.md`, `.txt`, licences, `.map`, `package.json`, `package-lock.json` | not browser files | 0.5 MB |
  | `.html`, `/libraries/apps/smoke/**` | development previews, embed pages and smoke pages; no portal page needs one offline | 0.3 MB |
  | `.eot` | a font format no supported browser asks for | |
  | everything else under `/portal/` (landing and marketing pages, samples), `/measure/`, `/v1/` | not included in the first place | |

  Measured on 2026-11-10: **547 files, 40.2 MB** (42,112,314 bytes); the
  manifest itself is 68 KB. The budget is 60 MB (`ASSET_BUDGET_BYTES`):
  `tests/offline-assets.test.ts` fails over it, and the route logs a warning
  and still answers. A file left out is not broken online: the worker does not
  answer for it, so it loads from the network as before.
- `shells` is `["/portal/"]`.
- `external` is the other-origin stylesheets and scripts
  `public/portal/index.php` needs to render: the Font Awesome stylesheet, the
  four font files it loads (and their folder as a prefix, `.../webfonts/*`,
  for any other format a browser asks for), three.js, OrbitControls and
  geotiff. Analytics,
  pixels and Google Maps are never listed (`externalLeftOut`). The test fails
  when the page gains an outside file that is in neither list.
  An entry that ends with `*` is a prefix: files under it are cached when
  first used. External files are best effort and never hold a set back.
- `loose` is files of this site that a portal page loads but that are not in
  the release's set, because another release lane ships them: the report
  window's 3D model is built by eight of the measure editor's own scripts
  (`roof-viewer.js`, `editorScripts`). They are not hashed, since their lane
  may change them between two platform releases. The worker keeps each one
  when a set becomes active and whenever it is served, asks the network
  first, falls back to its copy, and matches without the `?v=`. The test
  fails when the viewer names a script that is not listed.
- The list is computed once per release per process (hashing the set takes
  about a third of a second; see
  [the backlog](../optimization-backlog.md#the-offline-asset-manifest-hashes-every-file-once-per-release-in-every-process))
  and answered with a weak `ETag` and `Cache-Control: private, no-cache`, so a
  check that finds nothing new is a `304` with no body. A checkout without a
  release link (a developer's machine) is checked by file size and time on
  every request instead, because its files change in place.
- `enabled: false` is the kill switch: the service worker removes its caches
  (`fm-*`) and saved reads and unregisters, and pages stop registering it.
  Queued changes are never removed by it. The top-level page reads the
  manifest itself on every load and check: it registers the worker only when
  the manifest names a release, and on `enabled: false` it unregisters the
  worker and deletes the caches from the page, so the switch works even when
  the worker cannot run. When the manifest cannot be reached an installed
  worker stays as it is. Two switches, either of which turns it off
  (`platform/offline/switch.ts`):
  - `OFFLINE_ENABLED=0` on a host: off for everyone that host serves.
  - the `platform.offline` [flag](feature-flags.md), an organization switch
    like any other: the flag console turns it on or off for one organization,
    by percentage, or **Off for everyone**, which every web process reads
    within 15 seconds and needs no release. Its default is data
    (`capability_defaults/platform` in the config library) and is off until
    that entry names it: development's entry gets `"platform.offline": true`
    once this is released there (`tools/config-library/cli.mjs`: `get`, add
    the value, `put`), production's does not name it. It does not
    need expanded access: offline is how the app runs, not an app, so an
    account that only orders reports gets it too.

  The route is public; when the request carries a session, `enabled` is that
  person's organization's flag. A request without a session (a device whose
  session ran out still checks for updates) is answered `true` unless the
  flag is Off for everyone, so that device keeps its code and its queued
  changes until someone signs in. The `ETag` covers `enabled`, so a device
  holding an old tag still hears a switch.

### Sets

A **set** is one release's files plus the person's shells, in the cache
`fm-set-<release>`. The service worker:

1. fetches the manifest when a page loads, when a page asks
   (`PlatformOffline.checkForUpdate()`, also called on the dev `release`
   realtime event) and every 30 minutes while a page is open;
2. for a new release, creates the new cache, copies every file whose hash is
   unchanged from the active set and downloads the rest (`cache: 'no-store'`,
   six at a time), checking each body's sha256 against the manifest. A file
   whose bytes differ is retried once; a response marked `X-FirstMate-Live: 1`
   (the dev live layer) is accepted as served;
3. fetches each shell with the person's session and stores the HTML;
4. only when every file and shell is stored, records the set as active in the
   `meta` store and deletes sets other than the active and the previous one.

A set that cannot be completed (connection lost, session expired) leaves the
active set as it is and is resumed at the next check. Requests match set
entries by path: the same file is requested under several `?v=` values. Only
a versioned request (below) also compares the stored bytes' hash.

- The page fetches the manifest and hands it to the worker with the check;
  the worker fetches it itself when it is given none. Checks run one after
  another, so a later manifest is never answered by an earlier check.
- Each stored file carries the sha256 of its bytes. Resuming skips every file
  the new cache already holds with the listed hash; three network failures
  in a row end the attempt until the next check.
- A shell belongs to one person: the worker stores a page as a shell only
  when it is a 200 HTML answer with `X-FirstMate-Identity` (whose page it is)
  and, where `X-FirstMate-Release` is sent, the set's release. A login
  redirect or an error page never qualifies, so a set does not become active
  without a signed-in session. At a check of the active set the worker
  fetches any shell the person signed in now does not have yet.
- Sets a page still runs from (offline mode, below) are kept beside the
  active and the previous one.

### Serving

| Request | With a connection | Without |
|---|---|---|
| Navigation to a shell (`/portal/`, `/portal/index.php`, with any query) | network; the answer replaces the stored shell when it is a 200 for the release of the active set (`X-FirstMate-Release` header) | the stored shell, when someone is signed in on this device; otherwise the built-in "connect once" page |
| File in the set, versioned (`?v=<sha256 prefix>` alone, or a content-hashed name) | the set, without the network, when a set holds exactly those bytes; otherwise as below | the set first, then the network |
| File in the set, any other URL | network, falling back to the set if the request fails | the set first, then the network |
| Listed external file (fonts, icon CSS) | cache, refreshed in the background | cache |
| Loose file (another lane's script a portal page loads) | network, kept as served | its copy |
| Anything else | not answered by the worker | - |

A navigation waits for the network 8 seconds (3.5 seconds when the last
request failed) before the stored shell is used; with nothing stored it keeps
waiting for the network. Any HTTP answer is an answer: a 503 from the server
is shown, not replaced. A page that was served from the set is in **offline
mode** for its lifetime: its files come from the set without waiting for the
network. Which pages are in offline mode is kept in the `meta` store by
client id, so it survives the worker being stopped; a frame opened by such a
page (a project window) is served from the same set.

**Versioned files come from the set** (GP-443). `portalAssetVersion` writes
`?v=` as the first 16 hex of the file's sha256, and each stored file carries
the sha256 of its bytes (`X-FM-Sha`), so a request whose only parameter is a
hex `v` is answered from the active or previous set when the stored hash
starts with it (header `X-FM-Cache: set`), with no request to the server. That
proves the bytes: a new `?v=` (a release whose set is still downloading) or a
hand-written one (`?v=20261201-fix`) misses and goes to the network as
before. A language catalog's name carries its hash
(`<name>.<16 hex>.json`) and is served the same way. These always go to the
network:

- a request past the cache (`cache: 'reload'`, `'no-cache'`, `'no-store'`):
  the live layer refetches changed files that way;
- a file the dev [live layer](live-layer.md) serves now, whose bytes differ
  from the release's under the same `?v=`. The worker learns it from an
  answer with `X-FirstMate-Live: 1` and from `live-assets.js`, which sends the
  layer's list (`{ type: 'live', paths }`) on every `hello` and `changed`;
  only that list takes a file off again. The list is kept in `meta` (`live`).

`index.php` and `mobile/index.php` send two headers (`portal/offline-shell.php`)
and load `platform-offline.js` first, right after `window.__APP`:

- `X-FirstMate-Release`: the release the page was rendered from, the name the
  manifest reports. While a release is being switched a page still rendered
  by the previous release names that one. Not sent from a local checkout.
- `X-FirstMate-Identity`: `<user id>/<organization id>`, each URL-encoded.

The shell is the server-rendered page as that person last received it, so its
user data, feature gates and script list are theirs. There is one shell per
path and person: PHP renders the same page for `?projectWindow=`, `?tab=` and
every query the browser code reads. A navigation whose query changes what PHP
renders (`project`, `projectTab`, `photoScope`, `onboarding`, `paid`,
`tutorial`) is served but does not replace the shell.

The built-in "connect once" page (status 503) uses the language keys
`platform-offline.connect_once_title`, `_body` and `_retry`, which the page
sends the worker once the catalog is loaded; its button is the only reload,
and a person presses it.

## Saved reads

A combined read (`GET /v1/platform/reads`, [shared reads](shared-reads.md)) is
never saved as itself: the worker treats it as the reads it carries. Each part
is saved under its own URL, shown with the queued changes that affect it, and
answered from its own saved copy when the server cannot be reached
(`combinedRead` in `offline-core.js`). So everything below holds per part.

Every same-origin `GET` under `/v1/` that answers JSON is saved, unless a
contract's deny list names it (`FMOffline.contracts.deny`: auth, the realtime
stream and poll, everything under `/v1/payments`, session replay, assistant
streams). The one exception to a deny is a crew member's receipt upload, a
write (see [Receipt photos](#receipt-photos)); no payments read is saved. A read made with `POST` is saved only when a contract
declares it (`reads`: `portal-action` read actions, the FirstMeasure order
list, publication `data/read`, `data/list`, `widgets/resolve`, assignable
subjects, feed sources, a project's requirements, a document's resolve),
keyed by the body fields the contract names. Each such route was read in the
server to change nothing; `tests/offline-contracts.test.ts` keeps the list
and fails on a route outside it. Portal actions that write when they are
read (`portal_bonus_upfront_match_status`, `portal_customer_referral_status`)
and `auth_status` are not declared.

- **The session read** (`GET /v1/platform/auth/session`) is on the deny list
  and is never saved. Without a connection `PlatformAPI.auth.session()`
  falls back to the person's saved profile (`GET /v1/platform/me`, the same
  fields), so a page that runs from the device shows the apps and
  permissions they last had. Any HTTP answer is still final.

- **Whose read it is.** A request is saved, answered or queued under the
  identity its own page declared (the worker keeps identity per client id).
  A request from a page that has not said who is signed in is not answered
  by the worker at all.
- **Network first.** The saved answer is used only when the request fails or
  does not answer within 8 seconds (1.5 seconds when the last request
  failed); the network answer still updates the saved copy when it arrives.
  Any answer restores the long wait. An answer served from the device has
  `X-FM-Offline: saved` and `X-FM-Saved-At`. Only a 200 JSON answer of at
  most 20 MB is saved; requests with `Accept: text/event-stream` or a `Range`
  header are not answered.
- **Key.** `METHOD path?query`: the origin is dropped, cache-buster
  parameters (`_`, `_t`, `_ts`, `_cb`, `cb`, `cachebust`, `cache_bust`,
  `nocache`) are removed, and the rest are sorted by name, values of one name
  keeping their order. A declared `POST` read adds the read's id and the
  contract's `key(ctx)` as JSON with sorted keys.
- **Store.** IndexedDB database `fm-offline-v1`, store `responses`, key
  `[user, org, key]`, with size and last-used time. Default budget 150 MB,
  least recently used first; a pinned project's reads and the boot reads
  (routes a contract lists under `boot`) are never evicted. The budget is
  checked after each megabyte written and eviction stops at 90% of it; last
  use is recorded at most once an hour per read.
- **Media files** (`/media/:id/file?variant=`) are kept in the cache
  `fm-media-v1` and served from it first (a variant never changes; a markup
  variant carries its revision). Thumbnails (a variant that starts with
  `thumb`) are always kept; other variants only up to 8 MB each: a file that
  announces a larger length is not copied, and one of unknown length is read
  only up to the limit. Files are kept per person (cache key
  `/.fm-media/<user>/<org>/...`, index in the `media` store). Default budget
  300 MB, least recently used first, pinned projects exempt. The server says how long each answer may be kept
  (`mediaFileCaching` in `platform/media_variants.ts`), always `private`,
  always with an `ETag`, and only after the same access checks as before
  (a `304` is never sent to someone who may not read the file):

  | Request | `Cache-Control` |
  |---|---|
  | a rendition (`thumb_320`, `display_2400`, ...): made once, at upload | `private, max-age=31536000, immutable` |
  | a markup thumbnail with its revision in the URL (`thumb_320_markup&v=<markup revision>`) | the same |
  | a markup thumbnail without `v`, or with any other value (the photo feed sends a timestamp) | `private, no-cache` |
  | the original (`variant=original` or none) | `private, no-cache` |
  | any variant of a slot record (a logo, an avatar: `replace_slot` makes the id from the slot) | `private, no-cache` |
  | a receipt | `private, no-store`, as before |

  `no-cache` answers are asked about every time and cost a `304` when
  nothing changed; the tag follows the bytes (a new upload under the id, a
  markup thumbnail rendered again), not a rename or a tag. The original is
  never `immutable` because a later upload naming the same id replaces the
  record. That also replaces its renditions, which a browser that already
  kept them will not ask about again: nothing does this today (an upload
  makes a new id, a slot upload is never kept, and an offline retry sends the
  same file), and a feature that replaces a picture in place must give it a
  new id. An error answer carries neither header. So the worker serves from
  its media cache first only what was answered `immutable`; anything answered
  `no-cache` (an avatar, a logo, an original) goes to the network first and
  falls back to the cache. On the Postgres store a markup thumbnail is not
  rendered (the plain thumbnail is served in its place), so it is always
  `no-cache` there.
  `FMOffline.media.put(identity, url, blob, { fixed })` keeps a file the
  device made under a media URL (the small copy of a queued photo): served
  from the device first like a rendition, or with `fixed: false` only when
  the server cannot be reached.
- **Pinned projects.** `PlatformOffline.pinProject(org, project)` runs every
  contract's `prefetch` for that project (the project, its lists, its
  documents, its thumbnails) and repeats it when the connection returns and
  every 15 minutes while a page is open. The ten most recently opened
  projects are pinned automatically (setting `autoPinRecent`): the app calls
  `pinProject(org, project, { auto: true })` when a project is opened (once
  its window has loaded, so the downloads never compete with it), and
  the oldest automatic pins beyond ten are let go. A pin the person made is
  never dropped for them. A read ahead the server refuses (403: the person
  may not make it) is remembered for the person in the organization, by route
  with the project as a placeholder, and not asked for again on any project
  for a day (`limits.refusedForMs`). A read that cannot be fetched during a refresh
  stays pinned from the last time.
- **Budgets** are the device settings `readsBudgetMb` and `mediaBudgetMb`.

There is no change feed yet: a refresh re-reads the pinned set
(see [the backlog](../optimization-backlog.md#pinned-offline-projects-are-refreshed-by-reading-everything-again)).

### The first load on a device

A page that loads before the worker controls it (the first visit on a device,
or a hard reload) makes its start-up reads where the worker cannot see them,
so none of that load would be saved, and the portal would not start without a
connection until it had been opened a second time. (Found on dev with a
reports-only account: one visit, then no connection, gave "Billing settings
could not be loaded".)

- On such a load `platform-offline.js`, which the portal pages load first,
  notes the `/v1/` requests the page makes with `fetch` and `XMLHttpRequest`:
  method, URL, and for a `POST` its text or its form's text fields (up to
  64 KB, 300 requests). It changes nothing about a request. Routes under
  `auth`, `payments`, `payment-browser` and `platform-billing` are never
  noted. When the worker is in charge and knows who is signed in, the page
  has its own functions back and the list goes to the worker once (`warm`).
- `FMOffline.reads.warm(identity, requests)` asks again for what is a read
  and is not on the device yet: a `GET` that is not on the deny list and is
  not a media file, and a `POST` that a contract declares as a read (the same
  `when` and `key` as a page's own request, so the saved answer is the one
  that request gets). Any other `POST` is a change and is never sent again.
  Four at a time; an answer is saved by the rules of any other read.
- This is the only place a page's `fetch` is touched, and only to take
  notes, on a load the worker does not control. Apps still never wrap
  `fetch`: the worker stays the one place requests are answered.

## Queued changes

### Contracts

A contract file registers what an app can do offline:

```js
FMOffline.contracts.add({
  id: 'project.notes',
  deny: [],                                   // routes the worker never saves, answers or queues
  allow: [],                                  // exceptions to a deny: one method and one route each (core.js only)
  boot: [],                                   // GET patterns of boot reads, never evicted
  reads: [ /* POST reads: { id, match, when(ctx), key(ctx) } */ ],
  prefetch: [ /* (ctx:{org,project,user}) => urls, or { url, each(json, ctx) => urls } */ ],
  startup: [ /* the same entries, with no project: downloaded when a page of the person loads */ ],
  writes: [{
    id: 'notes.post',
    match: 'POST /v1/channels/organizations/:org/channels/:channel/messages',
    when: (ctx) => true,                      // optional: for routes that carry several actions
    kind: 'create',                           // create | action | patch | upload | delete
    scope: (ctx) => `project:${ctx.body.project_id}`,   // entries of one scope replay in order
    label: (ctx) => ({ title: 'Note', detail: ctx.body.text.slice(0, 80) }),
    records: (ctx) => [ctx.body.client_msg_id],         // ids apps can ask "is this waiting?"
    prepare: (ctx) => ctx.body,               // optional: fill device-made ids before sending
    respond: (ctx) => ({ ok: true, message: { /* what the route would answer */ } }),
    effects: (ctx) => [{ match: 'GET /v1/channels/organizations/:org/channels/:channel/messages',
                         when: (m) => m.channel === ctx.params.channel,
                         apply: (json) => ({ ...json, messages: [...json.messages, ctx.response.message] }) },
                       // a read nothing was saved for: what a record made on this device answers
                       { match: 'GET /v1/things/:id', when: (m) => m.id === ctx.body.id, seed: () => ({ ok: true, thing: ctx.response.thing }) }],
    // optional: a refusal that means the server already has this change (answer is { status, code, body })
    duplicate: (ctx, answer) => answer.status === 409 && answer.code === 'thing_exists',
    // optional: the ids of earlier entries this change stands in for, once it is sent or queued
    replaces: async (ctx) => (await ctx.queued(ctx.params.id)).filter((entry) => entry.state === 'failed').map((entry) => entry.id),
    // optional: a refusal in words a person can act on (a label, shown in the tray as the reason)
    explain: (ctx, answer) => answer.code === 'thing_taken' ? FMOffline.label('fail_thing_taken', 'Not saved: …') : null,
    // kind 'upload' only, optional: which media ids the form's files stand for
    media: (ctx) => [{ id: ctx.body.id, field: 'file' }],
    // kind 'patch' only:
    conflict: { current: (ctx) => url, pick: (json) => ({ doc, revision }),
                fields: (ctx) => ['title', 'address'], send: (ctx, merged, revision, theirs) => body,
                // optional: the record as it is now, where its own read was never saved
                base: (ctx) => ({ doc, revision }) }
  }]
});
```

`ctx` is `{ method, url, params, query, body, headers, user, org, now, id,
response, base, saved(url), find(pattern), queued(record) }`: `url` is the
path and query, `body` is the parsed JSON or the form fields (files as
`{ name, type, size, blob }`), `headers` has lower-case names, `id` is the
entry's idempotency key, `response` is what `respond` returned, `saved(url)`
resolves the saved answer of a `GET` as the person would see it (earlier
queued changes applied) or `null`. Contract functions are pure and may be
async; they run in the worker, and in the top-level page when it replays.

- `base` is, for a queued `patch`, the record as it was when the change was
  made (what `conflict.pick` gave), else `null`. An effect uses it to merge
  the change over a newer answer instead of replacing whole lists.
- `find(pattern)` resolves every saved `GET` of a route as
  `[{ url, query, params, json }]`, for a record that is only known from
  lists, whatever their filters were (a to-do).
- `queued(record)` resolves the earlier changes still on the device that name
  a record, as `[{ id, contract, write, kind, scope, state, response }]`. A
  change to a record that was made on this device takes the scope of the
  change that made it, so it is sent after it. `response` is what that change
  answered the page: the record it made, for a change that carries it on (a
  note shows the attachment its waiting upload answered).
- **Seeds.** An effect may carry `seed` (a value or a function) instead of, or
  beside, `apply`. A read that has no saved answer is then answered from the
  first queued change that seeds it, with later changes applied on top
  (`X-FM-Offline: queued`). The same happens when the server answers `404`
  while that change still waits. This is how a project made without a
  connection opens: nothing was ever saved for its reads. A seeded answer is
  never stored as a saved read.
- **Duplicates.** `duplicate(ctx, answer)` names the refusal that means the
  server already has the change (`project_exists`, `contact_exists` for an
  id the device made: the first try arrived and its answer was lost). The
  entry is then done, as after a 2xx, and `synced` has `response: null`.
- **POST reads of a pinned project.** A `prefetch` entry may name a read made
  with `POST` as `{ url, body }`. It is sent only when a contract declares
  that route and body as a read, with the CSRF token, and saved under that
  read's key. In the worker the token comes from the Cookie Store API; where
  that is missing these reads are saved when the tab is first opened instead.
- `conflict.pick(json, ctx)` also gets `ctx`, for a record that is one item
  of a larger answer (one event of a project).
- `conflict.send(ctx, merged, revision, theirs)` also gets the server's
  document as it is when the change is sent. `merged` holds only the fields
  that differ from it, which is what a route that merges wants; a route that
  replaces the whole record (a calendar event's `PUT`) sends `theirs` with
  `merged` over it, so nothing the server had is lost.
- **Replaced changes.** `replaces(ctx)` names earlier entries (from
  `ctx.queued(record)`) that this change stands in for. They are discarded
  when the server takes this change (with a connection) or when it is queued,
  and pages hear `discarded` for each. Two uses: a save that carries the
  whole record replaces a save of that record the server refused, so a
  person who corrects a refused change is not left with it in the tray and
  its effects no longer show over the newer answer; a delete replaces every
  change to its record still on the device, and is itself always sent,
  because an earlier save may have arrived without its answer.
- **A refusal in a person's words.** `explain(ctx, answer)` returns a label
  (`FMOffline.label(key, english, detail)`) for a refusal it knows
  (`answer` is `{ status, code, body }`), or nothing. It is kept as
  `entry.error.label` beside the server's own `message`, and the tray shows
  it as the reason (with the detail in brackets) in place of "The server
  refused this change".
- **A read that names more reads.** What `each` returns may again be
  `{ url, each }`: that read is fetched and its `each` followed, three deep
  (`limits.prefetchDepth`). A channel's newest page of messages names the
  page before it this way, with the address the list itself asks for when it
  is scrolled up.
- **Start-up reads.** `startup` takes the same entries as `prefetch`; `ctx`
  has no project. `FMOffline.startup.run(identity)` downloads them when a
  page of the person loads (the worker's `identity` message) and after each
  refresh of the kept projects, at most every ten minutes
  (`limits.startupEveryMs`; `{ force: true }` skips the wait). The answers
  are ordinary saved reads: within the budget, least recently used first,
  unless a `boot` pattern names them. A media file or declared file is never
  downloaded this way, a denied route is never asked for, and a run that got
  no answer at all is tried again at the next page load. Sign-out forgets
  when it last ran.

- **Patterns** are `[METHOD ]/path`: `:name` and `*` match one segment, `**`
  any number. A `deny` pattern without a method covers every method;
  `FMOffline.contracts.deny(...patterns)` adds some outside a contract. An
  `allow` pattern lifts a deny for exactly one method and route (no `*` or
  `**`, a method required: `contracts.add` refuses anything wider). The only
  one is the crew receipt upload in `contracts/core.js`, and
  `tests/offline-contracts.test.ts` fails on any other.
- The first write whose route and `when(ctx)` match is used, then the first
  read. An effect's `when(m, read)` gets the read's route parameters and
  `read = { method, path, url, query, body, key }`.
- Without `scope` the scope is `default`. Without `media`, an `upload`'s
  first file stands for `records(ctx)[0]`. Without `conflict.fields`, the
  body's keys; `conflict.mine(ctx, base)` may build the person's document
  when the body is not a plain set of fields.
- `quiet` (a boolean or `quiet(ctx)`) marks the second half of a change a
  person made once, like a photo's place in the project's list behind its
  upload. A quiet entry is sent like any other; it is left out of the number
  people are told (`state().shown`) and of the tray's waiting list while a
  change that is not quiet waits, and shows like any other when it is the
  only thing waiting, fails or conflicts.
- A contract function that throws while a request is handled makes that
  request behave as if there were no contract. An effect that throws is
  skipped; it never breaks a read.

A contract's routes are checked against the server's registered routes by
`tests/offline-contracts.test.ts`.

### Queueing

For a request that matches a write contract the service worker

1. adds `Idempotency-Key: fmo1-<uuid>` and `X-FM-Offline-User`,
   `X-FM-Offline-Org`;
2. sends it, unless the device is known to be offline or the same scope
   already has entries waiting (order is kept);
3. on a network failure (no answer; an HTTP error is an answer) stores the
   entry in the `outbox` store with its body (form files in the `blobs`
   store) and answers the page with `respond(ctx)`, status 200, header
   `X-FM-Offline-Queued: <id>`.

A write that matches no contract and fails on the network is answered
`503 { ok: false, error: "offline_unavailable" }`.

- "Known to be offline" is `navigator.onLine === false`. A scope has entries
  waiting while one of its entries is `waiting` or `delegated`, or is a
  failed or parked `create`.
- An `Idempotency-Key` the app sent is kept when it starts with `fmo1-`.
- An entry keeps the request's headers except cookies, the CSRF token and
  the multipart boundary; those are set again when it is sent.
- An entry is `waiting`, `delegated`, `failed`, `parked` or `conflict`.
- A change that cannot be stored is answered `507 offline_storage_full`
  (no room) or `503 offline_unavailable`; an answer the worker made itself
  has `X-FM-Offline` (`saved`, `queued`, `set`, `shell`, `unavailable`,
  `storage-full`, `connect-once`).
- A page aborting its request is never a reason to queue it.

### Replay

`FMOffline.replay.run()` sends entries oldest first per scope, scopes in
parallel (three at a time). It runs in the top-level page under the Web Lock
`fm-offline-replay` (one tab at a time), started when the connection returns,
when an entry is queued while online, and every 20 seconds while entries
wait; the worker also runs it on a Background Sync event where the browser
has one. Replayed requests carry `X-FM-Offline-Replay: 1` and are passed
through by the worker.

| Answer | What happens |
|---|---|
| 2xx | entry removed, its effects dropped, the reads it affected re-read, `synced` event with the real answer |
| no answer | stays queued; retried after 2 s, 5 s, 15 s, 1 min, then every 5 min |
| 401, or 403 `csrf_required` after one retry with a fresh token | the queue pauses (`blocked: sign-in`) until the same person signs in |
| 409 `offline_identity_mismatch` | parked; never sent under another identity |
| 409 `idempotency_in_progress` | retried after 2 s |
| 409 on a `patch` entry | three-way merge (below); unresolved → `conflict` |
| a refusal the contract names as a duplicate (`duplicate`) | done: the server already has it |
| a refusal the contract answers with another body (`resend`) | sent again once under a new key |
| other 4xx | `failed`, waits for the person (retry or discard) |
| 5xx | retried like no answer, eight times, then `failed` |

A failed `create` holds the rest of its scope (later entries need the record);
other failures do not.

**Order between scopes.** Scopes are sent side by side, so a change that
depends on another scope's change is ordered by what it names, with nothing
for a contract to declare. When a change is made, the engine looks for the
`create` and `upload` entries of other scopes still on the device whose
record ids (`records`) appear in the change's URL or in the text of its
body, and stores their entry ids as `after`. Such a change is queued even
with a connection, and it is not sent while any entry in `after` is still
on the device, in any state: once that entry is sent, the held change goes
in a further pass of the same run; if it failed, both wait for the person;
if it is discarded, the held change is sent and the server answers for it.
Examples: a photo paired with a project made on the device (`media.assign`
in `user:<id>`, the project in `project:<id>`), a new contact linked to a
project (`contact.create` in `contact:<id>`, the link in `project:<id>`).
For this to work a record a contract makes on the device must be in that
write's `records`, and its id must be at least 8 characters (a shorter id
is never taken as naming a record). `after` only ever names older entries,
so the order has no circle. The native uploader keeps the same rule
(`native-uploads.js`).

- **The lock** is held for one run: until no entry is due. Entries in
  backoff wait for a later run and the lock is free in between, so another
  tab can take over when this one closes. A browser without Web Locks runs
  without one; the idempotency keys keep that safe.
- **No answer stops the run**: what was not already on its way is not sent
  into a dead connection. `PlatformOffline.syncNow()` and the browser's
  `online` event send entries that wait in backoff at once; `syncNow()` also
  lifts a sign-in pause. A sync that was asked for runs after one already on
  its way, never instead of it.
- **CSRF.** The token is never stored with an entry. A page reads the
  readable cookie when a run starts, and again for the one retry after
  `csrf_required`. For Background Sync the page tells the worker the cookie's
  name with its identity and the worker reads it with the Cookie Store API;
  where that API is missing the worker does not replay and the queue waits
  for a page.
- **Keys.** An entry is sent under the key it was queued with. Three cases
  get a new `fmo1-` key, because the server keeps the first answer for a key
  and a body: a merged `patch` body the server has not seen, a retry by the
  person after a 4xx, a parked entry when it is sent again, and a 401 or
  `csrf_required` that came back as a stored answer
  (`Idempotency-Replayed`). In each the first request did not run. The
  server should not store 401 or `csrf_required` answers as receipts.
- **Sign-in pause and parked entries** are lifted when a page of the same
  person loads (its identity message): PHP rendered it, so they are signed
  in.
- **Re-reads.** After a 2xx the saved reads the entry's effects match are
  read again, at most 25 per entry; the rest are refreshed the next time
  they are read online.
- A `patch` whose merge leaves nothing to change (the first send arrived but
  its answer was lost) is removed without a request; `synced` then has
  `response: null`. After three repeated merges a 409 waits like no answer.
- **Native hand-off.** `FMOffline.queue.delegate(id, info)` marks an entry
  `delegated`; its scope waits. `FMOffline.replay.report(id, response)`
  applies the host's answer (a `Response`, or `null` for none) by the table
  above. `FMOffline.configure({ external: (entry) => boolean })` names
  waiting entries something else will send (the app's uploader, before it
  has marked them): replay never sends one, and its scope waits. See
  [Native hand-off](#native-hand-off).

### Overlays

While an entry is waiting, failed or in conflict, its `effects` are applied to
every matching read the worker answers, saved or fresh, so a queued note is in
the notes list on every load until the server has it.

### Conflicts

A `patch` entry keeps the document as it was when the change was made
(`base`). On replay the engine reads the current document and merges field by
field (`FMOffline.merge3(base, mine, theirs)`): a field only one side changed
takes that side; objects merge by key; arrays whose items have ids merge by
id; anything else changed on both sides differently is a conflict. A clean
merge is sent with `expected_revision`; a 409 repeats the merge (three
times). A conflict waits in the sync tray, where the person keeps theirs or
the server's value per field. Additive changes (`create`, `action`, `upload`)
never conflict.

- `merge3` returns `{ value, conflicts: [{ path, base, mine, theirs }] }`.
  Paths look like `title`, `address.city` and `items.#12.qty` (`#12` is the
  item with id 12); two different reorders of one list conflict at
  `items.#order`. Until it is settled a conflict's `value` is mine.
- `PlatformOffline.resolve(id, choices)` takes `{ '<path>': 'mine' |
  'theirs' }` for every path the conflict lists; the entry is then merged
  with the server's document as it is at that moment and sent.
- `base` is what `conflict.pick` returns for `ctx.saved(conflict.current)`
  when the change is made, so a second offline edit of a record starts from
  the first. Where the record was never saved there is no base: the person's
  values are sent with the server's current revision.
- `conflict.base(ctx)` is asked when that read was never saved: it resolves
  `{ doc, revision }` from what the device does hold. A photo is mostly known
  from lists (a project's media, the Feed's catalog), not from its own read,
  so its rename starts from the list's copy and a change the server also made
  to the same field is still noticed.

## Photos and files

A photo taken or chosen without a connection is kept in the device's private storage (the `blobs` store; in the
app, also the host's private folder), shown in the project at once, uploaded when a connection returns, and then
removed from the device. A small copy stays in the rolling media cache. The contract is
`contracts/media.js`; the page side is `media.upload` and `projectMedia.uploadMedia` in `platform-api.js`, the
project Photos tab (`apps/photos/project.js`), the Feed (`apps/photos/feed.js`) and the camera
(`camera-capture/camera-capture.js`).

### What is queued

| Change | Route | Kind | Scope |
|---|---|---|---|
| a project's photo or video | `POST .../media` (owner `project`, slot `photos`, with the id the device made) | `upload` | `project:<id>` |
| a photo with no project yet (the Feed camera) | the same route, owner `organization`, slot `photos` | `upload` | `user:<id>` |
| the project's photo list: add, trash, restore, remove | `POST .../projects/:project/photos` | `patch` | `project:<id>` |
| pairing photos with a project | `POST .../media/assign` | `action` | `user:<id>` |
| a photo's or file's name and tags | `PATCH .../media/:id` | `patch` | `media:<id>` |
| a contact's picture, media and documents | `POST .../media` (owner `contact`) | `upload` | `contact:<id>` |
| a file added to a project's documents list | `POST .../projects/:project/documents` | `upload` | `project:<id>` |
| a photo or file added to a checklist item | `POST /v1/workforce/.../checklists/:checklist/items/:item/attachments` | `upload` | `project:<id>` |
| a note's file (`notes.js`) | `POST /v1/channels/.../uploads` | `upload` | `attachment:<id>` |

- A project photo is two entries, the upload and then the list save. Both are in the project's scope, so they
  follow the project's own create when that still waits. A photo with no project and its pairing are in the
  person's scope, so the pairing follows the upload. Pairing with a project that itself still waits to be created
  is refused by the server (404) and waits for the person to send it again.
- A video, a PDF or another file in a project's `photos` slot is queued like a photo, within the limits below.
- **Not queued**, answered `offline_unavailable` and shown as "needs a connection":
  - **an upload that replaces a slot** (a company logo, a person's avatar: `org_upload_logo_my` and
    `org_users_upload_avatar_my` through `portal-action`, where the server sets `replace_slot`). A slot holds one
    picture under one id, so a replay hours later would put the old picture over one chosen since, and there is
    no revision to tell which is newer. A contact's picture is not such a slot: each upload makes its own
    record and the contact names the one it shows, so it is queued;
  - **receipts other than the crew Receipts tab's** (a project's receipts, the office's Financials uploads, a
    crew receipt sent without its details). Every route under `/v1/payments` is on the worker's deny list, and
    only the crew tab's upload is an exception ([Receipt photos](#receipt-photos)). `payments-api.js` says
    "Payments and money figures need a connection. They are not kept on this device.";
  - **voice notes and audio evidence that is transcribed** (the server transcribes while it stores), **replies**,
    and a note's file on a project made on this device (its channel does not exist yet);
  - **the uploads of apps without a contract**: message attachments in Channels, feed posts, equipment, document
    templates and the document media library, training, the web editor, SMS pictures, FirstMeasure order
    reference photos.

### Receipt photos

The one payments write a device keeps (Jack, 2026-12-05: "Yes, queue them."). A crew member photographs a receipt
at the supply counter or on a roof, often with no signal; if the photo could not be kept it would be lost, and
with it the record of what they spent. So the crew Receipts tab's upload is queued, and nothing else of payments:

- **What is kept.** Only `POST /v1/payments/organizations/:org/receipts`, the `allow` in `contracts/core.js`, and
  only when the crew contract's `crew.receipt.upload` matches it: one file, owned by the signed-in person
  (`owner` is them), from the crew Receipts tab (`metadata.source` `crew_receipts_app`), carrying its details
  (`reimbursement`: how it was paid, the project, the note). The queue keeps that request and its photo, as any
  upload. No payments read is saved (the receipts list, a receipt, its file, reimbursements), and no card, bank
  or processor data is ever on the device: the form has none. Every other payments route, and any other upload to
  this one, is still refused offline with `offline_unavailable`.
- **One request, with its details.** Online the tab starts the upload while the person answers how it was paid,
  then sends the details to `/receipts/:id/reimbursement-request`. That second write needs the receipt id the
  server makes, so it cannot wait on a device. Offline (or when the connection goes before the upload is sent)
  the tab waits for the answers and sends them with the file in the `reimbursement` field; the upload route makes
  the reimbursement request itself once the receipt is read (`reimbursementWithUpload` in `payments/api.ts`), and
  only when the receipt has none yet. A request the receipt cannot take (own money whose total could not be read)
  leaves the receipt and answers `reimbursement_error`; the office settles it, as online.
- **Once.** The queue sends it with its `fmo1-` key. The receipts route makes the receipt id from that key and
  answers a repeat with the receipt it made (`createReceiptFromUpload`), and the idempotency receipts answer a
  repeat before the route runs, so a send whose answer was lost makes one receipt with one request.
- **Read when it lands.** The route reads the receipt (its total, vendor, lines) as part of the upload, so a
  queued receipt is read when the connection returns, not before.
- **What the person sees.** The tray lists it as "Receipt photo" with the file name, in its own scope (one the
  server refuses holds nothing else; 403 says receipts are no longer on for them). Recent shows it as "New
  receipt · Waiting to upload" with the offline mark (`waitingBadge`) until its `synced` event, when that row
  becomes the server's receipt. After a reload a waiting receipt is drawn from `PlatformOffline.pending()` with
  the file's icon: the photo stays with the queued upload and is not answered as a file. Recent itself needs a
  connection, as every payments read does.

### Renaming and tagging

`PATCH .../media/:id` replaces the whole name or the whole tag list and has no revision. So the change is a
`patch` in the scope `media:<id>` and is merged when it is sent:

- **The record it starts from** is the photo as the device shows it, with the changes queued before this one
  (`knownMedia`: its own read, else the media lists and the Feed's catalog that show it). Two offline edits of one
  photo therefore start one from the other and never conflict with each other.
- **When it is sent** the record is read again and merged per field: a name only this change set is sent, a name
  the server also changed is a conflict in the sync list, and a change the server already has is not sent again.
  **Tags merge tag by tag**: a tag added here and another added in the office both stay, and a tag taken off
  here stays off. Tags never conflict.
- **A photo that still waits to upload** is renamed and tagged like any other. The upload's effects answer the
  record's own read (`seed`), and the request's URL names the photo, so the engine sends the edit after that
  upload, whatever scope the upload is in (`after`). Throwing the upload away throws its edits away with it
  (`feed.js`).
- **While it waits** the change is applied to every read that lists the record (`GET .../media/:id`,
  `GET .../media`, the Feed's catalog), so every gallery shows the new name and tags on any later load, with the
  waiting mark on the tile. Deleting a photo that only has an edit waiting moves it to the trash like any other;
  only a photo whose upload itself still waits is taken back instead (`uploadsWaiting` in `feed.js`).

### Uploads of other apps

Each of these names its file on the device, so the file is shown from the device while it waits (its media URL
is answered from the stored file) and a repeat replaces the same record:

| Upload | Id the device makes | What follows it | Where it shows while it waits |
|---|---|---|---|
| a contact's picture (slot `profile`), media and documents (`contacts/modal.js`) | the media id (`media.upload`) | for the picture, the contact's own save (`contact.patch` or `contact.create`), in the same scope and so after it | the picture tile, the contact's gallery and Docs list (`GET .../media?contact_id=`) |
| a file in a project's documents list (`projectDocuments.upload`) | the media id, sent as `id` | nothing: the route stores the file and writes the list in one request (the Docs tab's whole-project save is the project's own contract) | the Docs tab (`GET .../projects/:id/documents`), the project's `documents` |
| checklist evidence (`CrewAPI.projects.attachChecklistEvidence`) | the media id, sent as `media_id` | nothing: the route puts the file on the item in one request | the item's evidence in the Checklists tab and the crew app (`GET .../crew/projects/:id/checklists`); a photo is also among the project's media |
| a note's file (`ChannelsAPI.uploads.send` with `deviceIds`) | the attachment id and the media id, sent as `attachment_id` and `media_id` | the note (`note.post`), which names the attachment | the composer and the note in the Notes tray |

- **A note and its file.** The file is in a scope of its own (`attachment:<id>`) and the note names the
  attachment in its body, so the engine holds the note until the file has arrived (`after`): a file the server
  refuses waits for the person together with its note, instead of the note arriving without it. A note whose
  file the device does not hold (it was uploaded with a connection that then dropped) is not queued. The photo
  of a note is added to the project's photos by the server when the file arrives, not before.
- **A picture the server would refuse** (a contact's picture that is not a JPEG, PNG, WebP or GIF under 10 MB)
  is not kept to be refused later.
- **Checklist evidence is queued in the checklist's scope**, so an item that requires a photo can have its photo
  taken and be completed offline; the completion (`contracts/checklists.js`) is sent after the upload.
- **The server** checks each device-made id (below, "Server"): an id that belongs to something else is refused
  (`media_id_taken`, `attachment_id_taken`), never overwritten.
- These browser files and their server routes go out in one release. A page that names a note's attachment while
  the server still names it itself would send the note without its file.

### Ids and the time a photo was taken

- `media.upload` sends an `id` it makes (`media_` and 16 hex digits, the server's own format) unless the upload
  replaces a slot. The id belongs to the file and its owner: the same file sent again to the same owner (a
  retry) carries the same id and the server replaces the record instead of adding one; the same file sent to
  another owner gets another id, because the server refuses an id that another owner holds (`409
  media_id_taken`). A caller's own `id` is sent as given.
- A picture or video carries `metadata.taken_at`: the camera's shot time, or the file's own time
  (`lastModified`) for a chosen file. `metadata.uploaded_at` is when the app sent it to be uploaded and the
  record's `created_at` is when it arrived. The server stores `taken_at` as sent; the project's photo list entry
  carries it too.
- Lists sort and show by when the photo was added, never by `taken_at` (GP-499: pictures chosen from a
  computer carry their own, often years-old, dates): `metadata.uploaded_at` first, so a photo that waited on the
  device is listed when it was taken there, then `created_at` (`photoUploadedAt` in `feed.js`, `uploader().at`
  in `firstmate-markup.js`). `taken_at` shows only in the viewer's details panel (the (i) beside the uploader,
  `uploader().takenAt`) and in the markup timestamp stamp.

### While a photo waits

- The worker answers the record the route would answer for a new upload (`respond`): the same fields, with the
  variants the server will make. The worker reads the picture's size to know them (thumbnails only for a
  picture of 1024 px or more); where it cannot decode the file it takes a photo to be large.
- The worker answers that media id's file URLs (any variant, and `Range` requests) from the stored file. A
  thumbnail URL is answered from the small copy (below) once it is there, so a grid of waiting photos does not
  decode full-size files.
- Its effects put the record into the media lists (`GET .../media`, by the read's own filters) and the Feed's
  catalog, and the list save's effects put the photo into the project (`GET .../projects/:id` and the project
  in `GET .../projects`), so a page opened later without a connection shows it.
- `PlatformOffline.isPending(<media id>)` is true while the upload or the list save that added it waits. A
  gallery tile of such a photo has a slot (`data-offline-wait="<media id>"`) that is filled with
  `PlatformOfflineUI.waitingBadge({ record })`, or with a plain mark where the offline UI is not loaded.

### The list save is merged when it is sent

The page sends the whole photo list as it has it. Sent hours later as it was, that copy would undo what someone
else did to another photo meanwhile. So the list save is a `patch`: when it is sent, the list is merged photo by
photo with the server's list as it is then (`merge3`, by photo identity). What only this change touched is
applied, what only the server changed is kept, a photo is removed only when this change removed it and nobody
changed it since, and the same field of the same photo changed on both sides is a conflict in the sync list. A
save the server already has is not sent again. Each list save reads the project once before it is sent
([backlog](../optimization-backlog.md#each-waiting-photo-reads-the-project-again-before-its-list-save-is-sent)).

A replayed list save (`X-FM-Offline-Replay: 1`) never adds a photo whose media record does not exist
(`mergeProjectPhotos`, `uploadedOnly`): an upload that was refused or discarded on the device does not leave an
entry without a file.

### After it is uploaded

- The entry and its file are removed from the device.
- **The small copy.** When an upload is queued, the page makes a JPEG of at most 640 px on its longer side
  (`PlatformAPI.media.smallImageCopy`, drawn with the picture's EXIF orientation) and keeps it under the
  thumbnail URLs browser code asks for, `thumb_320` and `thumb_640`
  (`PlatformOffline.media.put(url, blob)`, which is `FMOffline.media.put` in the top-level page; a frame asks
  its top-level page). After the upload those URLs are answered from the device, so the picture is not
  downloaded again. The copy is a media cache file like any other: least recently used copies go when the
  budget (`mediaBudgetMb`) is reached.
- A picture the server makes no thumbnails for (under 1024 px, a GIF, an SVG) is shown from its original, so
  the file itself is kept (up to 8 MB) under `variant=original`, with `fixed: false`: asked from the server
  when there is a connection, answered from the device when there is not.
- A video has no small copy.

### In the apps

- **Photos tab.** A photo added without a connection replaces its placeholder with the record under its own
  id, drawn from the stored file. When the upload arrives the record takes the server's values and the tile
  keeps its picture: nothing is drawn again unless the tile would ask for a different file. There is no
  "local preview" that never uploads: a refused upload is removed and the person is told why. Deleting a
  waiting photo discards its upload and its list save (`PlatformOffline.discard`) instead of moving a record
  the server never had to the trash; an upload discarded from the sync list leaves the gallery and the list.
  The whole-project save that follows an upload is skipped while its photos wait.
- **Camera.** An entry is `pending`, `uploading`, `waiting` (kept on the device: a cloud mark, no Retry),
  `done` or `failed`. The queue is the one record of a waiting photo; its tile follows the queue's `synced`,
  `failed` and `discarded` events. Retry is shown only for a refused photo: `PlatformOffline.retry` for one the
  queue holds, a new upload of the same file (the same id) for one that never got there. Done never waits
  (FM-473): the camera closes at once, photos still encoding or uploading finish behind it, and the caller is
  told when each has an outcome (`entry.settled`); nothing calls a photo saved before then.
- **Feed.** The phone camera's photos wait with no project and are listed under Unassigned; the "Add to a
  project?" step works with their ids, and its pairing waits behind them.

### Free space

Free space is checked before a file is queued (`navigator.storage`): the browser must report room for the files
plus 10 MB. With less the write is answered `507 { ok: false, error: "offline_storage_full" }` and nothing is
queued; `media.upload` then rejects with `code: 'offline_storage_full'` and words a person can act on (connect so
the waiting photos can upload, or lower the picture storage in the offline settings). A change without a file is
always queued.

### Limits

- One file has to fit in what the browser still allows the site, less 10 MB (`state().storage`: `quota` and
  `usage`). There is no limit on how many wait; each waiting project photo is two entries.
- The server takes an upload of at most 128 MB (`fileSize` in `src/app.ts`; NGINX allows 256 MB), and the app's
  host takes a file of at most 150 MB and 2,000 jobs. So the largest photo or video that can wait and then
  arrive is 128 MB.
- A failed upload starts again from the beginning. A large video on a slow connection may not finish in the
  time the system gives the app in the background (about ten minutes at a time on Android) and then needs the
  app open.
- In the app a waiting file is on the device twice until it is uploaded: in the web view's store, which shows
  it, and in the host's folder, which uploads it.

### Camera roll

Capture never writes to the camera roll. The device setting `saveToCameraRoll` (off by default) is passed to
the host as `saveToPhotos` when an upload is handed over, where the app reports `photoLibrarySave`; the host
then saves one add-only copy when it creates the job. A browser cannot write to the camera roll, so there the
setting does nothing and is shown only in the app.

### Native hand-off

Where the bridge reports `offlineUploads`, `platform-offline.js` loads `native-uploads.js` in the top-level page
(`window.PlatformOfflineNativeUploads`) and the app's host sends queued uploads: it keeps each file in private
app storage and uploads it with the web view's session cookies in the background (WorkManager on Android, a
background `URLSession` on iOS), also after the app is closed. The queue stays the one record of what waits.

1. A waiting `upload` entry of the signed-in person is marked `delegated`
   (`FMOffline.queue.delegate`), before anything is handed over.
2. Its file goes to the host (`offlineUploads.putBlob`), or the host takes a native camera capture by its token
   (`PlatformOfflineNativeUploads.useCameraToken(mediaId, capture)`; no platform app uses the native camera for
   photos today, the photo apps use the web camera).
3. `offlineUploads.enqueue` gets the entry's URL, text fields, file field, the entry's idempotency key, the
   identity headers, the CSRF cookie's name and `saveToPhotos`. The job's id is the entry's id.
4. `offlineUploads.status` is polled every five seconds while entries are delegated and the page is visible,
   and when the app returns to the front, a change is queued or the connection returns.
5. The host's answer is applied with `FMOffline.replay.report`, then acknowledged (`offlineUploads.ack`).

| The host says | What happens |
|---|---|
| `done` (2xx) | the answer is reported (the entry is removed, `synced`), then acknowledged |
| `needs_sign_in` | the queue pauses for a sign-in once (reported as a 401); the host queues the job again by itself |
| `failed` with a 4xx | reported: the entry is `failed` and waits for the person. Retry queues the same job again with the entry's new key; Discard cancels it |
| `failed`, `retries_exhausted` (5xx, 408, 425, 429, 3xx) | reported as that answer: one server error, tried again after the queue's backoff |
| `failed`, `redirected` (no status) | reported as no answer, tried again after the backoff |
| `failed`, `file_missing` | the job is cancelled and the stored file is handed over again |
| `failed`, `untrusted_url`; or the host cannot take the file or the request (`file_too_large`, `queue_full`, ...) | the entry goes back to `waiting` and this page sends it itself |
| no such job | handed over again (the page was closed before the job was queued, or the app's data was cleared) |

- **Never both.** The page's replay does not send an upload the host will take
  (`FMOffline.configure({ external })`), and never a delegated one. An entry left to the page is sent by the
  page only.
- **Order.** An upload is handed over when nothing before it in its scope has to reach the server first: it
  waits behind the project's own create, not behind an earlier photo's list save, so all the photos of a
  project can be with the host at once. The list saves are sent by the page when it is open again.
- **Closing the page between steps.** Every step can be repeated. At the next start the host's status decides:
  no job means the file is handed over again, a finished job is reported and acknowledged, an answer whose
  entry is already gone is acknowledged.
- A job that has not arrived is never cancelled because its entry is missing. It is cancelled only when the
  person discards the entry. An upload already in flight may still arrive.

## Report files

A FirstMeasure order's report PDFs, its model file and its picture are files,
not JSON, so they are not saved reads. `contracts/reports.js` declares their
routes in `files`, and a declared file is kept like a picture:

- **`files` in a contract** is a list of `GET` routes. A request for one from
  a page is answered by the network when there is one, and the answer is
  kept (up to 40 MB a file, within the picture budget, least recently used
  first); without a connection the device's copy answers, also for a part of
  the file (`Range`, as a PDF viewer asks). An answer the device already has
  (same `ETag`, or same date and length) is not written again.
- **The order's picture** (`/thumbnail`) is an image in a page, so it is kept
  this way as it is shown: My Projects shows its tiles without a connection
  for the orders a person has looked at.
- **A report shown in a frame is not a request the worker sees**: a frame's
  own page belongs to the worker only when its address is under `/portal/`.
  So the Measurements app (`apps/measurements/project.js`) does two things.
  With a connection it names the project's report files
  (`PlatformOffline.keepFiles(org, project, urls)`), and the worker downloads
  them for a project that is kept on the device, again at every refresh, and
  lets them go with the project (`FMOffline.pins.files`; only media files
  and declared file routes are accepted, 40 a project). Without a connection
  it fetches the device's copy and shows it in the frame from memory, or
  says the report is not saved on this device.
  The summary's "Open" links open a new tab, which is not the worker's to
  answer either: without a connection they show the report in the window's
  own report tab, and a file with no tab (the XML model) is saved from the
  device's copy.
- The same holds for any app that shows a file in a frame or opens it in a
  new tab: declare the route, name the file for the kept project, and show
  the copy from memory when offline.

## Identity and privacy

- The worker knows whose page a portal page is from the answer to its
  navigation (`X-FirstMate-Identity`, or the owner of the stored shell it
  served), so the page's first requests are already saved and answered as
  theirs; the page then says the same itself (`identity` message from
  `window.__APP`: user, organization). A page that is nobody's saves and
  queues nothing, and each page's requests are kept under its own identity.
  The last identity a page declared is the person "signed in on this
  device", whose shell an offline navigation gets. (Found on dev: without
  the navigation step the reads a page makes while it boots were neither
  saved nor answered offline.)
- **Sign-out** is the navigation to `/portal/logout.php`, which the worker
  sees (`logout.php` itself needs no code), or `PlatformOffline.signedOut()`,
  which the account switcher calls because its sign-outs go to the login
  page directly. It removes that person's
  shells, saved reads, media files and pinned downloads from the device, in
  every organization, also when the server cannot be reached.
  `PlatformOffline.signedOut({ all: true })` (Sign out of all accounts) does
  the same for everyone who has saved data or a shell on the device. The list of
  pinned projects stays and is downloaded again after sign-in. Queued
  changes stay and are sent only after the same person signs in again; the
  sign-out flow warns when changes are waiting.
- Replayed requests carry the identity they were queued under and the server
  refuses a mismatch (`offline_identity_mismatch`); the header grants
  nothing. A run sends only the entries of the person it runs for; another
  person's entries are not sent, shown or counted.
- The device's own storage encryption protects the data at rest; the engine
  adds none.
- Storage is requested to be persistent (`navigator.storage.persist()`) when
  the first change is queued. Safari in a browser tab may clear a site's
  storage after seven days without a visit; the tray says so while changes
  wait in a browser that did not grant persistence. The native app is not
  affected.
- Sessions end seven days after sign-in whether or not the device was
  online; queued changes then wait for a sign-in.

## Server

- **Idempotency receipts** (`platform/offline/idempotency.ts`): a root hook
  for every mutating request (`POST`, `PUT`, `PATCH`, `DELETE`) that carries
  `Idempotency-Key: fmo1-<uuid>` and a session. The first request runs and
  its status and JSON body are stored (key, user, organization, method, path,
  body hash for JSON bodies) for 30 days in the SQL store
  `offline_idempotency`; a repeat answers the stored response with
  `Idempotency-Replayed: true` and the handler does not run. A repeat while
  the first is still running answers `409 idempotency_in_progress` (with
  `Retry-After: 2`); a key reused with a different method, path or body
  answers `422 idempotency_key_reused`; a session other than
  `X-FM-Offline-User`/`-Org` answers `409 offline_identity_mismatch`. Only
  2xx and 4xx answers are stored; a 5xx or a crash frees the key. The details
  below are settled in the code and its tests.
- **Assets** (`platform/offline/assets.ts`): the manifest above.
- `POST /organizations/:org/leads` accepts a device-made `project_id`: 8 to
  80 lowercase letters, digits, `_` or `-`, starting with a letter or digit,
  used exactly as sent (`400 invalid_project_id` otherwise). A repeat with
  its receipt is the first answer. Without its receipt (the first try
  answered 5xx after the project was written) it is refused with
  `409 project_exists` before any contact is created a second time.
- `GET /v1/channels/organizations/:org/channels/project/:projectId` answers
  the project's channel for a member of it and creates nothing
  (`404 channel_not_found` otherwise; the `POST` on the same address still
  makes and joins it). `POST .../channels/project/:projectId/messages` finds
  or makes the channel and posts the message to it, with the same body and
  `client_msg_id` rule as the post by channel, and also answers `channel`.
- A photo's display rendition is encoded at the quality the app asked for:
  browser code sends `compression.quality` as a fraction (`0.88`), which is
  read as 88, not as a percentage rounded up to the lowest quality allowed.
- The media upload takes the record id a device made, keeps
  `metadata.taken_at`, and a replayed photo list save never adds a photo
  whose upload did not arrive: see [Photos and files](#photos-and-files).
- Three more upload routes take ids a device made, each checked before
  anything is stored (see "Uploads of other apps"):
  - `POST /v1/channels/.../uploads`: `attachment_id` (`att_` and 16 to 64
    lowercase letters, digits or hyphens) with `media_id` (`media_` and 16 hex
    digits), both or neither. The same person's same upload again answers the
    attachment it made; another person's id, or one that names other media,
    is `409 attachment_id_taken` or `media_id_taken`.
  - `POST /v1/workforce/.../checklists/:checklist/items/:item/attachments`:
    `media_id`. Only the same item's evidence may be stored again under it;
    the item keeps one attachment per media id.
  - `POST .../projects/:project/documents`: `id`, as before, now refused
    (`409 media_id_taken`) when it names anything but this project's own
    document.

### Receipts in detail

- **Whose keys.** Only keys that start with `fmo1-` are ours; one that does
  not continue with a UUID answers `400 idempotency_key_invalid`. Any other
  `Idempotency-Key` is passed through untouched, so routes that read the
  header themselves (payment receipts, the public FirstMeasure API) work as
  before. The worker sends the queue's own `fmo1-` key on a route a contract
  queues (the crew receipt upload included, whose route then makes its receipt
  from it) and must not replace a key the page set on any other.
- **Whose receipts.** A receipt belongs to the session's user and
  organization; the same key from another person is another change. Without
  a session nothing is claimed or replayed and the handler answers as always
  (401), so the queue waits for a sign-in. The identity headers are checked
  on every mutating request that carries one, with or without a key, and can
  only refuse.
- **One runner.** The key is claimed by inserting its row, which fails when
  the row exists; nothing reads first, and nothing is remembered in the
  process, so two web nodes never both run the handler. The hook runs at
  `preHandler`: the body is parsed, the route gate has passed, and the
  handler's own checks (CSRF, permission) have not run yet, which is safe
  because a replay only gives a person the answer they were already given.
- **The same request** means the same method, the same path with its query,
  and the same body. A parsed body (JSON, or a form's fields) is hashed with
  its keys in order, so the same content written differently still matches.
  A multipart body is a stream the handler has not read yet: it is compared
  by `Content-Length`, within 2 KB, because the page and the native uploader
  choose different boundaries for the same file and fields. A JSON body over
  8 MB is compared by length too.
- **What is kept.** The answer is captured as it is sent (before
  compression), so an answer the device never received is still the answer a
  repeat gets. An answer over 1 MB, or one that is not JSON, is kept as its
  status with `{ ok: true, replayed: true }`; an empty answer (204) stays
  empty.
- **What frees the key instead.** A 5xx or a thrown error. A 4xx that is
  about the moment and not the request: 401, 403, 408, 409, 423, 425 and 429
  (a session that ran out, a stale CSRF token, a revision that moved, a rate
  limit), so the same entry runs again after a sign-in, a fresh token or a
  merge, under the same key and, after a merge, with a new body. Any 4xx
  when the connection dropped before the request had fully arrived, because
  that error may be about half an upload. Other 4xx answers (400, 404, 422)
  are kept: sending the same change again gets the same refusal, so a manual
  retry that should run again needs a new key.
- **A request that never answers.** A running request marks its claim every
  30 seconds, so a long upload is not taken for dead; a claim not marked for
  two minutes (its process was killed) is taken over by the next repeat, and
  the first request finishing late does not overwrite the taker's answer.
- **Proxied routes.** On a web node `/v1/communications` and `/v1/internal`
  are forwarded to the compatibility host, which runs the handler and keeps
  the receipt; the web node only checks the identity headers.
- **Cleaning up.** Each web process removes expired receipts 500 at a time,
  at most every ten minutes, when a keyed request arrives
  ([backlog](../optimization-backlog.md#offline-idempotency-receipts-are-pruned-by-whichever-web-process-sees-a-keyed-request)).

## Native hosts

Bridge version stays 1; new abilities are capabilities checked before use.

| Capability | Methods | Host work |
|---|---|---|
| `offlineUploads` | `offlineUploads.put` (chunked file transfer from the page), `.enqueue`, `.status`, `.ack`, `.cancel`; the exact contract is in `native/firstmate/README.md`, "Offline" | durable private store, background uploader, results kept until read |
| `photoLibrarySave` | `photoLibrarySave` | add-only save to the camera roll |
| `offlineShell` | - | service workers enabled for the portal origin (iOS: App-Bound Domains), a native "no connection yet" screen with retry in place of the browser error page |

A native release is needed only for these; the offline code set and the
engine update with every platform release.

## Page API

```js
PlatformOffline.ready                        // resolves with state()
PlatformOffline.state()                      // { supported, controlled, online, pending, failed, conflicts, syncing, blocked,
                                             //   lastSyncAt, savedPage, code: { release, status, progress }, storage }
PlatformOffline.on(event, handler)           // 'state' | 'queued' | 'synced' | 'failed' | 'conflict' | 'discarded' | 'code'
PlatformOffline.pending({ scope, record })   // queue entries
PlatformOffline.isPending(recordId)
PlatformOffline.retry(id); PlatformOffline.discard(id); PlatformOffline.resolve(id, choices)
PlatformOffline.syncNow(); PlatformOffline.checkForUpdate()
PlatformOffline.pinProject(org, project); PlatformOffline.unpinProject(org, project); PlatformOffline.pinned()
PlatformOffline.keepFiles(org, project, urls)   // files of a kept project that only the page knows (report PDFs)
PlatformOffline.settings.get(name); PlatformOffline.settings.set(name, value)
PlatformOffline.signedOut(); PlatformOffline.removeSaved(); PlatformOffline.measure()
PlatformOffline.media.put(url, blob, { fixed })   // keeps a file under a media URL on this device
PlatformOffline.engine()                          // top-level page only: resolves FMOffline as this page runs it
```

- **`state()`** is a copy, kept current in every frame. `online` is false
  when the browser says so or the last request got no answer. `pending`
  counts entries that will be sent without the person (`waiting`,
  `delegated`), `failed` those waiting for them (`failed`, `parked`),
  `conflicts` those waiting on a choice. `shown` is `pending` as people are
  told it (quiet entries left out, see contracts); logic uses `pending`. `blocked` is `'sign-in'` while the
  queue is paused, else `null`. `code.status` is `none`, `downloading`,
  `ready` or `disabled`; while a newer set downloads, `code.release` is still
  the active one and `code.next` names the new one.
- **`state().storage`** is in bytes: `{ quota, usage, persisted, reads,
  media, queued, budgets: { reads, media } }`. `quota` and `usage` are the
  browser's estimate for the whole site, `persisted` whether it granted
  persistent storage, `reads`, `media` and `queued` what saved reads, cached
  media files and waiting changes (their bodies and files) take. It is
  measured when a page loads.
- **Events.** `on` returns a function that stops listening. `queued`,
  `failed`, `conflict` and `discarded` carry the entry; `synced` adds
  `status` and `response`, the server's real answer; `conflict` adds
  `fields`; `code` carries `state().code`. A page hears only the events of
  the person signed in on it.
- **Entries** (`pending()`, a promise, and the events) are `{ id, contract,
  write, kind, scope, label, records, state, attempts, error: { status, code,
  message }, conflict: { revision, fields }, createdAt, nextAt }`.
- `retry`, `discard`, `resolve`, the pin calls, `settings.set`, `signedOut`
  and `checkForUpdate` return promises; `settings.get` and `isPending`
  answer at once. `syncNow()` resolves `{ sent, blocked }`.
- **Settings** are per device: `saveToCameraRoll` (false), `autoPinRecent`
  (true), `readsBudgetMb` (150), `mediaBudgetMb` (300).
- `savedPage` is true on a page the worker served from the device (its
  stored shell), for that page's lifetime.
- `removeSaved()` is the removal of `signedOut()` for someone who stays
  signed in (device settings): saved reads, media and shells go, queued
  changes stay, the page says again who it is, and the shell is stored
  again at once when there is a connection. `measure()` measures
  `state().storage` again. Both resolve with `state()`.
- `pinProject(org, project, { auto: true })` marks a project as recently
  opened; `pinned()` resolves `[{ org, project, auto, at, refreshedAt, reads,
  media }]`.
- `media.put` resolves `true` when the file was kept and `false` where
  nothing could keep it (no worker, nobody signed in). It runs the engine in
  the top-level page, and a frame asks its top-level page, so it does not
  depend on which version of the worker is active. `engine()` is what
  `native-uploads.js` drives; `PlatformOffline.csrfCookie` is the name of the
  readable CSRF cookie.

## What people see

`offline-ui.js` (`window.PlatformOfflineUI`) is everything a person sees of
offline. `platform-offline.js` loads it in the page and in each frame once the
worker is in use; where the worker is not in use none of it exists. It only
reads `PlatformOffline`. Apps do not draw their own offline banners, sync
lists or "saved" marks: they call the functions below. Nothing in it loads a
page except two buttons a person presses (Load the latest, Sign in).

### The indicator

One pill, hidden while everything is normal. It says the most pressing thing:

| It says | When |
|---|---|
| "2 changes were not sent and need you." (red) | entries are `failed`, `parked` or in `conflict` |
| "Sign in again to send 3 waiting changes." (amber) | the queue is `blocked: 'sign-in'` with entries waiting |
| "Offline. Changes are saved on this device and sent when you reconnect." | `online` is false; with entries waiting it gives their count; on a page opened from the device it says "You are seeing what was saved on this device." |
| "Sending 3 changes…" | online with entries waiting |
| "All changes sent." | for four seconds after the server took the last one; never after a discard |
| "Back online. This page is the copy saved on this device." | online again on a page that was opened from the device (`state().savedPage`); the tray offers Load the latest |
| "Saving FirstMate on this device so it opens without a connection: 42%" | the first code set is downloading; a later release's set downloads without a word |
| "FirstMate is saved on this device. It now opens without a connection." | for four seconds after that first download |

Each has a full sentence, a short form ("Offline · 3 waiting") and a compact
form ("Offline · 3"); the room decides which shows. It is one element that
moves to wherever the chrome is:

| Layout | Where |
|---|---|
| Top bar on (`platform.top_bar`) | in the top bar, left of the search field: the full sentence with 540px of room, else the short form (also when an app uses the left of the top bar). Showing it never moves another control. |
| Top bar off | in the sidebar, above the account button; a compact sidebar keeps the icon |
| Phone layout | in the phone bar, beside the page's heading, compact |
| A project window | in the window's own header, after the project title (the window covers the page's chrome); on a phone the icon and a count |
| `/portal/mobile/` | first in the header's actions |
| A page with none of these | bottom left of the page |

Pressing it opens the tray. Screen readers hear a change of situation once
(not each step of a download). While the indicator says Offline and the
browser says it is online again, the top page makes one small read
(`/v1/platform/ping`) every 15 seconds and on the browser's `online` event,
because the engine learns that the connection is back only from a request it
answers for (offline's own endpoints are not among them).

### The tray

A panel under the indicator; in a narrow window a sheet from the bottom. It is
drawn by the top page, above the project window and guides and below toasts,
dialogs and the Refresh pill. It has the same sentence as the indicator, when
everything was last sent, and the entries of the queue in two groups, **Not
sent** and **Waiting to be sent**, each with its contract label (`label.key`
is read from the `platform-offline` language namespace, or `namespace/key`;
`label.title` is the fallback), when it was made and its state. A waiting
entry needs nothing from the person. A failed one says why and offers Retry
and Discard; Discard asks first and says the change was never sent and will be
lost. **Send now** is `syncNow()`. While entries wait in a browser that did
not grant persistent storage, and not in the app, a warning says the browser
may clear them (Safari after seven days without a visit). Escape closes it and
the focus goes back to where it was.

### Conflicts

An entry in `conflict` offers Review: each field both sides changed, with the
value before, **Yours** and **The server's** side by side (stacked where the
panel is narrow), as a person reads them: text, numbers, dates, yes and no,
lists as names. The person picks per field (the two values are one radio
group) or with Keep all of mine / Keep all of the server's; Send my choices is
`resolve(id, choices)` and works only when every field is chosen. The values
are marked `data-fmr-ignore`, since a field an app masks in session replay
would otherwise be recorded here as text.

### Projects

In the project window's header, after the title, a round button says whether
the project is on the device: not saved, saving, or saved with the time; its
panel offers Keep on this device, Remove from this device, and for a project
kept because it was opened recently (`auto`) says so and offers Always keep.
It uses `pinProject`, `unpinProject` and `pinned()`. In My Projects (tiles,
list and stage cards) a small mark follows the name of each project that is on
the device, only while offline.

### This device

Settings > Offline (shown where the worker is in use), and the same page
behind the phone button in the tray: space used by the app itself, saved
data, pictures and waiting changes against what the browser allows (in the
FirstMate app, `isNative()`, the line speaks of the app instead: the `_app`
variants of `set_space_used` and `set_space_unknown`); the two
limits (`readsBudgetMb`: 50, 150, 500; `mediaBudgetMb`: 100, 300, 1024) as
Less, Standard and More; Keep recently opened projects (`autoPinRecent`);
Also save photos to the camera roll (`saveToCameraRoll`), only where the
native bridge supports `photoLibrarySave`; and Remove saved data from this
device, which asks first, lets go of every kept project (they would be
downloaded again otherwise), calls `removeSaved()` and keeps waiting changes.

### Signing out

While changes wait, signing out asks first: they stay on this device and are
sent the next time the same person signs in here. Links to `logout.php` are
caught in every frame; the account switcher (Sign out, Sign out of all
accounts) and the end of an impersonated session call
`PlatformOfflineUI.confirmSignOut()`. The account switcher's sign-outs go to
the login page without visiting `logout.php`, so they call
`PlatformOffline.signedOut()` themselves.

### What other code calls

```js
PlatformOfflineUI.waitingBadge({ record, compact })   // an element for a record: hidden unless a change naming it waits, failed or is in conflict
PlatformOfflineUI.open({ record, entry, view })        // opens the tray: at a record's or an entry's change, or view: 'device'
PlatformOfflineUI.confirmSignOut()                     // resolves true when signing out may go ahead
PlatformOfflineUI.mountSettings(element)               // draws this device's settings; returns a function that stops updating
```

`waitingBadge` returns a `span` that keeps itself current and needs no
cleanup: "Waiting to send" (information only), "Not sent" or "Needs your
choice" (these two open the tray at that change when pressed). `compact` keeps
the icon. Call both with `window.PlatformOfflineUI?.…`, since the library is
absent where offline is not in use. The event `fm:offline-ui:ready` on the
window says it has loaded.

### Words

Every string is in the `STRINGS` table of `offline-ui.js` and read through
`PlatformLanguage` in the `platform-offline` namespace; the test compares the
table with the catalog source. To add or change text: put the key in
`public/v1/platform/localization/catalog-source.json` under
`platform-offline` (a message that takes values is
`{ "message": "…", "format": "icu" }`), run `npm run localization:build` in
`public/v1`, and keep only what belongs to the namespace: the block in the
catalog source, the new `catalogs/platform-offline.<hash>.json` and the
namespace's lines in `catalogs/manifest.json` (the build also rewrites
whatever else has drifted on the branch). A reworded message gets a new key
once the old one has shipped, because the catalog's English wins over the
fallback in the code.

## Adding offline support to an app

1. Reads need nothing: a JSON `GET` is saved the first time it is made. Add a
   `prefetch` entry so a pinned project downloads it, and a `reads` entry if
   the app reads with `POST`.
2. For each write the app should make offline, add a `writes` entry. Send a
   device-made id, describe the answer the route would give, and describe
   what the change does to the reads the app shows.
3. Show waiting records with `PlatformOffline.isPending(id)` and react to
   `synced` if the app keeps server-made values (timestamps, numbers).
4. Add the contract file to `contracts/index.js` and a case to the contract
   test.

## What works offline

The contracts are in `contracts/`: `portal.js` (start-up and lists),
`projects.js`, `notes.js`, `messages.js`, `todos.js`, `contacts.js`, `schedule.js`,
`checklists.js`, `crew.js`, `documents.js` (which also loads the document model into the worker), `canvassing.js`. "Reads" means: shown as it was last seen, or as downloaded for
a pinned project. A project that is opened is pinned automatically
(`project-windows.js`, `mobile.js`), so its tabs are on the device even if
they were never clicked.

| App | Reads | Adds | Edits | Not offline, and why |
|---|---|---|---|---|
| Start-up, sidebar, top bar | everything a start reads; the person's apps and permissions come from their saved profile (`GET /me`) when the session read cannot be reached | | | the account switcher's list and sign-in (always the server's); the bonus offer and referral status (reading them writes) |
| My Projects | the project list; for an account that only orders reports, its FirstMeasure orders | a project (`Portal.ProjectStore`, id made on the device); a lead with `project_id` (`PlatformAPI.leads.create`) | a project's own fields, merged per field | ordering a report (it charges, and FirstMeasure measures); order thumbnails unless the browser still holds them; an order list that carries a refresh cursor |
| Project: Overview | the project, report widgets, data sets, measurement schema, custom fields, assignable people | | contact fields and address through the project and its contacts | the map (Google), report orders |
| Project: Notes tray | notes, pins, authors | a note, with pictures and files | | replies, voice notes, editing, pinning and deleting a note; a file on a project made on this device; notes of a project whose channel is not on the device (see below) |
| Project: To Do tray, top bar To Do, to-do widget | the lists | a to-do added by hand | complete, reopen, claim, cancel; title, description, due date, priority, who it is assigned to | follow-ups (the server makes them and their outcomes) |
| Contacts | the list, a contact, a contact's projects, a contact's media and documents (for the contacts of a kept project) | a contact; a contact's picture, media and documents | a contact's fields (`expected_revision`, merged per field); which contacts a project has | merging, importing, duplicate suggestions; opening a contact's document in a new tab |
| Schedule (project tab and Scheduling) | events, calendar, resources, settings | an event on a project; an event that belongs to no project | an event's fields, its time (a move) and its status (`expected_event_revision`, merged per field); deleting an event | recurring series and their occurrences; unlocking a locked item; re-placing an event's children and checking equipment (the server does both when the save is sent). See "Schedule events" below |
| Documents | the list, a document, its preview and editor views, workflow, sent versions | a document from a template that is on the device; a file added to the project's documents list | a draft's title, data, layout, theme and contacts; values and text typed into it as sent (merged per part) | invoices, change orders and other documents the server makes; sending, signing, PDF, outputs and workflow steps: see "Documents" below; removing a file from the list |
| Operations (materials and labor) | the ledger, requirements and coverage, suppliers, price book | | | changing or generating lists, orders (the server prices and computes) |
| Financials | | | | everything, receipts included: payments data is never kept on a device. The tab says so |
| Channels, the project's Messages tray, the top bar's message list | the channel list, the directory, the top bar's list and the newest 60 messages of the 25 channels with the newest messages (downloaded at start-up); for a kept project its newest 120 messages, the threads of the newest ten that have replies, and pins; anything else as last shown | | | sending, replying, reacting, editing, deleting, pinning, marking read: see "Messages" below. Unreads, Activity, Threads and Later are as last shown |
| Communications (inbox, texts, email threads, call log) and the project's Comms tab | the inbox and its settings (start-up); for a kept project its email threads, texts, portal chat and calls; anything else as last shown | | | sending a text, an email or a chat reply; calls; call recordings and voicemail audio, which are never kept on a device; the website chat inbox unless it was opened (reading it shows visitors the person as present) |
| Checklists (project tab and the assignee's checklist tab) | every checklist of the project with its items, also for a project that was only pinned | an item; a checklist, blank or with items; a photo or file on an item | check, uncheck, rate, note and rename an item (merged per field under the item's revision); the sign-off of a finished checklist | renaming or deleting a checklist, its settings and assignment; deleting an item; sending, voice explanations, the document. See "Checklists" below |
| Activity, Feed | what was last shown | | | comments and reactions (no contract yet) |
| Photos | see [Photos and files](#photos-and-files) | photos and videos | name and tags, also of a photo still waiting to upload | markup, comments |
| Crew app (Today, Schedule, a crew project's Visit, Materials and To-dos, My timesheets) | downloaded at start for anyone today's Today answers for (`contracts/crew.js`; the start-up runs before any page has read anything, so it asks rather than looks): the time clock, my to-dos, My timesheets' shifts (the published `payroll.timesheets.me` read, the only payroll action kept), today's and tomorrow's day, the crew project list, and each project with a visit from yesterday to a week ahead (25 at most) with its visit, materials, to-dos and checklists; the nearest five, and today's and tomorrow's, also with what their project window reads when it opens (`FMOffline.projectWindowReads` from `projects.js`, no pictures), so the job opens without a connection; a pinned project gets the same | clock in | clock out and breaks; completing or reopening a crew to-do; a receipt photo with how it was paid, its project and note ([Receipt photos](#receipt-photos)) | visit step actions and adding materials (the server runs the workflow and prices them); the receipts list (no payments read is kept on a device) |
| Canvassing (GP-643) | the outcome list, the territories and every area of doors the map read (`/doors?bbox=` as it was asked), a door's own read | a knock, on a door the device knows or on a new door (it carries the place; the device calls it `door_local_<key>` until the server has it) | | promoting a door, setting an appointment (the booking dialog), editing or archiving a door, territories, settings |

How each kind of change is sent:

- **Knocks.** All of a branch's knocks are one scope (`canvassing:<branch>`), sent in the order they were made; the
  page's `idempotency_key` makes a repeat the same knock (`duplicate: true`). A knock the server refuses holds no
  other. The server ignores a `door_local_` door id and finds or makes the door from the knock's place.
- **Scopes.** A project made on the device is `project:<id>`; its notes,
  contacts, events and to-dos take that scope and are sent after it. A
  contact is `contact:<id>`. A to-do on a project the server already has is
  `todo:<id>` (so a to-do the server refuses holds nothing else), and a
  change to a to-do takes the scope of the change that made it.
- **Already there.** `project_exists` and `contact_exists` for an id the
  device made mean the first try arrived: the entry is done. A manual to-do
  and a note repeat safely by themselves (the server answers with the record
  it has). An event save is an upsert.
- **To-do ids.** The server derives a manual to-do's plan and id from the
  page's id (`work/service.ts` `stableId`), and `todos.js` derives the same,
  so completing a to-do that was made offline addresses the right record.
  A change in that derivation must be made in both places; the contract test
  compares them.
- **Notes.** A note goes to the project's channel. The channel of a project
  is made by a `POST`, which cannot be sent without a connection, so the
  page then finds the channel on the device: `GET
  /v1/channels/organizations/:org/channels/project/:project` (read-only;
  saved for pinned projects), else the channel list, which names project
  channels that have messages. A project made on the device has no channel
  yet: its notes are kept under `chan_local_<project>` and sent with `POST
  .../channels/project/:project/messages`, where the server makes the
  channel and posts. A note the server refuses does not hold the project's
  other changes.
- **Published actions.** The to-do widget changes a to-do with
  `actions/invoke`, which carries its own `idempotencyKey`. The queued action
  is sent with the key it was made with, so the server runs it once and
  answers a repeat with the first result. `action_outcome_uncertain` means
  the server started the action under that key and does not know how it
  ended; the key is then refused for good. A contract may say such an action
  can be repeated (`resend`: setting a to-do's status or fields twice changes
  nothing more); it is then sent again once under a new key. Any other
  action fails and waits for the person. Only the two to-do actions are
  queued; every other published action needs a connection.
- **Edits.** A project edit sends only the top-level fields the page changed
  (`Portal.ProjectStore` compares with what it first read). The queued edit
  keeps the project as it was, and on replay each field is merged three ways
  and sent with `expected_revision`; lists whose items have ids merge by id.
  While it waits, the same merge is shown over newer answers (`ctx.base`), so
  a reload does not put an old whole list over a newer one, and the page's
  next edit again sends only what changed. A to-do edit has no revision to
  check: it is merged per field against the to-do as it is when it is sent.
- **What a pinned project downloads** is listed in `projects.js`
  (`projectReads`, `branchReads`), `notes.js`, `contacts.js`, `schedule.js`
  and `documents.js`. The addresses and bodies there must stay the ones the
  apps ask with: a read that is asked differently is saved the first time
  the tab is opened, not by the pin.

### Schedule events

`contracts/schedule.js`. A project's event is one upsert
(`POST .../projects/:project/events`); an event with no project is a
`calendar_events` document saved whole (`PUT .../calendar_events/:id`). Both
carry an id the page makes.

| Change | Write | Kind | Scope |
|---|---|---|---|
| a new event on a project | `event.create` | `action` | `project:<id>` |
| an edit, a move, a cancel or unschedule of a project's event | `event.edit` | `patch` | `project:<id>` |
| deleting a project's event | `event.delete` | `delete` | `project:<id>` |
| a new event with no project | `calendar.create` | `action` | `event:<id>` |
| an edit or a move of one | `calendar.edit` | `patch` | `event:<id>` |
| deleting one | `calendar.delete` | `delete` | `event:<id>` |

- **An event made on this device is saved whole until the server has it.**
  The page is answered revision 1, which the server never gave. While the
  device's first save of an event still waits, or was refused, a further
  save of it is a `create` again and is sent without the revision check
  (`prepare` removes it); once the first save has arrived, a save is an
  edit under the server's revision.
- **An edit is merged per field** with the event as the server has it when
  it is sent. A calendar event's `PUT` replaces the whole event, so what is
  sent is the server's event with the merged fields.
- **A delete** shows at once, replaces every change to that event still on
  the device (`replaces`), and is always sent. The server's "not there"
  (`deleted: false` for a project's event, `404` for a calendar event) is
  done. Deleting a parent leaves its children on the project, as online.
- **Double-booking.** Only the server can say whether an assignee is free,
  and what an overlap does is the organization's setting. So:
  - *On the device, a warning.* The answer a page gets while the save waits
    carries, in `assignee_conflicts`, the overlaps that the events saved on
    this device already show (`overlapsOnDevice`: the project list, opened
    projects and the calendar, as the person sees them, queued changes
    included), in the server's shape with `offline: true` and
    `mode: 'warn'`. The schedule apps show it the way they show the
    server's. It counts one job at a time per assignee and per unit, so it
    can warn where the server, which knows the assignee's units, will not;
    it never stops a save.
  - *At sync, the server's answer.* Where the organization (or the
    assignee) blocks an overlap, the save is refused with
    `409 assignee_conflict`. The entry fails and waits in the tray with
    `fail_event_booked` and the assignee's name; the event stays on the
    calendar where the person put it. When they open it and change its
    time or assignee, that save replaces the refused one. Discard removes
    it. Equipment (`equipment_conflict`) and a locked item
    (`project_event_locked`) are explained the same way.
- **Recurring series need a connection**, and so does a save or a delete of
  one occurrence: the server makes every occurrence and its id, and records
  a changed or deleted occurrence as an exception of its series, so a
  queued change could reach an occurrence that a series edit has since made
  again or removed. They answer `offline_unavailable`.
- Children of a moved event are re-placed by the server when the move is
  sent; until then they show where they were.

### Checklists

`contracts/checklists.js`. Both checklist apps read one answer,
`GET .../crew/projects/:project/checklists`, which a pinned project
downloads.

| Change | Write | Kind |
|---|---|---|
| a checklist, blank or with items | `checklist.create` | `create` |
| an item | `checklist.item.create` | `create` |
| check, uncheck, rate, note, rename an item | `checklist.item.patch` | `patch` |
| the sign-off | `checklist.sign` | `action` |

- **Scope** is `checklist:<id>`: everything in one checklist is sent in
  order. A checklist on a project that was made on this device takes the
  project's scope.
- **Ids.** A new checklist and each of its items get an id on the device
  (`checklist_<uuid>`, `checklist_item_<uuid>`, the server's own format),
  made in the contract's `prepare` when the page sent none, so an item can
  be checked before the server has it. The routes take the id as sent
  (`400 invalid_checklist_id` for one that is not 8 to 80 lowercase
  letters, digits, `_` or `-`) and answer a repeat with
  `409 checklist_exists` / `checklist_item_exists`, which the contract
  names as done.
- **Items merge per field.** A queued item change keeps the item as it was;
  when it is sent it is merged with the item as the server has it and sent
  with `expected_revision` (a `409 checklist_revision_conflict` repeats the
  merge). Two people who check different items never meet. The same item
  checked by both is not sent again. The same field changed differently
  (two notes) asks the person.
- **What is not queued** is refused at once with `offline_unavailable`
  instead of failing later: an item the device does not have, an item of a
  checklist the server said this person may not complete (`can_complete`),
  a bad rating without its note, a change to an item's settings, a sign-off while an item
  is open, and completing an item that asks for evidence the device does
  not see on it.
- **Item photos and files.** Evidence is an upload
  (`POST .../items/:item/attachments`) and is queued by `checklist.evidence`
  in `contracts/media.js` (see "Uploads of other apps"). It takes its scope
  from `FMOffline.checklists.scopeOf(ctx, checklistId)`, names the item in
  `records`, and adds the attachment to the item's `metadata.attachments`
  in its effects. Completing the item then passes the evidence check on
  the device and is sent after the upload.
- **The sign-off's time.** `signed_at` is when the server recorded it. The
  time on the device goes with it (`device_signed_at`, added in `prepare`)
  and is kept in the signature's evidence.
- A waiting item or checklist carries `PlatformOfflineUI.waitingBadge`.
- There is no template picker in the checklist apps today: a checklist is
  added blank. The create is queued with whatever items the page sends, so
  a picker that reads templates the device has needs nothing more here.

### Messages

Messages can be read offline, and a plain channel message (text, not a
reply, no files or voice note) written offline is queued
(`contracts/messages.js`, `message.post`, scope `channel:<id>`): it shows in
its conversation with "Not sent · waiting for connection", a line above the
composer says messages will send on reconnect, and the server tells a repeat
by `client_msg_id`. When it is sent the open list is read again. A reply, a
message with files, a text, an email, reacting, editing and deleting need a
connection: the send is refused in words and its text stays in the box. A
project note is queued by `notes.js`.

- **What is downloaded.** At start-up (`startup`): the channel list, the
  directory, collaboration preferences, sidebar sections, the top bar's
  message list, the newest page (60) and the draft of each of the 25 channels
  with the newest messages that the person is in, and the Communications
  inbox and settings. For a kept project (`prefetch`): its channel, the
  newest page and the page before it (120 messages), the threads of the ten
  newest messages that have replies, pins, the draft, and its Comms tab
  (email threads and each thread, texts, portal chat, its calls). The
  addresses are the ones the apps ask with (`?limit=60`, then
  `?before=<oldest seq>&limit=60`); changing a page size in `channels-ui.js`
  must be changed in the contract too.
- **Older messages.** A page that is not on the device shows one line at
  the top of the list, "Older messages are not saved on this device."
  (`loadOlder` in `channels-ui.js`).
- **Attachments** are media files: kept as they are shown (thumbnails
  always, other variants up to 8 MB), never downloaded ahead. Channel
  attachments are asked for without a `variant` and answered `no-cache`, so
  they come from the network when there is one and from the device when not.
- **Never on a device:** call recordings, voicemail audio and transcripts
  (`/calls/:call/artifacts/**` is on the deny list), huddles, who is typing,
  and everything under payments.
- **Reads that also write on the server** are only made ahead where the page
  makes the same read by itself at start-up or on a timer: the channel list
  (makes the general channel and the assistant conversation when missing),
  scheduled messages (delivers what is due) and the Communications inbox
  (reopens a closed thread that got a new message). The website chat inbox
  and a website chat conversation are not downloaded ahead: reading them
  marks the person present and the conversation read.
- **Words.** `ChannelsAPI`, `CommsAPI` and the chat app's request turn "no
  answer" and `offline_unavailable` into a sentence a person can act on,
  with `error.offline = true` and no `status` (`unreachable(error)`): a read
  says "This is not saved on this device. Connect to the internet to see
  it.", a send "Sending needs a connection. Your message is still here; send
  it when you are back online.", any other change "This needs a connection.
  Nothing was saved." The keys are in the `shared` namespace. A list that
  was still loading shows the sentence in place of its spinner, and the
  project's Messages tray says the project's messages are not saved on this
  device when its channel is not there. Marking read, typing and draft saves
  fail silently, as they did.

### Documents

A draft can be made from a template and edited without a connection. The
contract is `contracts/documents.js`; the page side is `documents-api.js`,
the documents app (`apps/documents/project.js`), the as-sent editor and the
document renderer.

| Change | Route | Kind | Scope |
|---|---|---|---|
| a new document, in a project or with none | `POST .../projects/:project/documents`, `POST .../documents`, with the id the page made | `create` | `document:<id>` |
| title, data (`params`), layout overrides, theme, contacts, tags | `PATCH .../documents/:id` | `patch` | `document:<id>` |
| a value or a node's text typed into the document as sent | `POST .../documents/:id/as-sent` | `patch` | `document:<id>` |

A document in a project that was itself made on the device is sent after
that project (its address names it).

**Needs a connection, and says so** (`offline_unavailable`; `documents-api.js`
turns it into one plain sentence): invoices, change orders, completion
certificates and payment receipts (their numbers and amounts are worked out
when they are made); a template with custom behavior (it runs in the
server's sandbox); a create that names no template (the server picks one);
sending, presenting, signing, PDF, snapshots, voiding; outputs
(`outputs/:key` records signatures and payments); workflow step state
(`workflow/state` can make further documents); changing a document's
template, workflow, project or status; and editing a document that is no
longer a draft.

#### The document model in the worker

The contract works with `FMDocModel` (parameter defaults, overrides, binding
resolution, fingerprints), so `documents.js` loads
`/libraries/doc-model/firstmate-doc-model.js` with `importScripts` when it
runs in the worker. If that file cannot be loaded the worker still installs:
every document write then behaves as if it had no contract and reads keep
working. The top-level page already has the model (it replays the queue).

#### Making a document

- **The id is the page's.** `DocumentsAPI.documents.createForProject` and
  `createStandalone` send `id: doc_<20 hex>` (the server's own format) when
  the caller gives none, with or without a connection.
- **The create is safe to repeat** (`createDocumentInstance`,
  `options.repeatSafe`, set by the two routes). A create that names an id
  that exists is answered with the document that is there when the same
  person sent the same request (the document keeps a hash of it,
  `create_fingerprint`), and refused with `409 document_exists` otherwise;
  it is never replaced. Two tries at the same moment make one document (the
  write is create-only). The contract names `document_exists` as a
  duplicate, so either answer ends the entry. Callers inside the server that
  name an id keep their own rule.
- **What must be on the device**: the catalog (types and themes), the
  template list, the template's published version and, when the template or
  type names one, its workflow. A kept project downloads the published
  version of every active template (40 at most) and every workflow the
  catalog lists
  ([backlog](../optimization-backlog.md#a-kept-project-downloads-every-document-template-and-resolves-each-document-twice)).
  Anything missing means the create is not queued.
- **The answer** (`madeDocument`) is the document the route would make, as
  far as a device can: parameter defaults with `{{...}}` filled from the
  project, its primary contact and the organization, the template's and
  type's field definitions (a payment schedule is marked off where payments
  are off), the workflow and its first step, theme, tags and title. The
  contract test compares it with the real route's document key by key and,
  for the fields above, value by value. Three things are the server's alone
  and arrive with the sync: `create_fingerprint`, signature fields inferred
  from the layout (`output_defs`), and the defaults for how a customer is
  shown the document (`metadata.customer_presentation`).
- **Its reads are seeded**: the document, its place in the project's list,
  its workflow, empty sent versions and events, and the resolved view below.

#### Editing

- **A patch** is merged three ways when it is sent (`expected_revision`):
  `title`, `theme_ref`, `theme_overrides`, `contact_ids` and `tags` as whole
  values, `params` by key and, inside a key, by object key and by row id
  (line items have ids), `overrides` by item id.
- **Override items have ids.** `FMDocModel.withOverrideIds` names a set by
  what it sets (`doc:<prop>`, `node:<node id>:<prop>`, `page:<page id>:<prop>`)
  and any other op by its content (`op:<fingerprint>`). The server gives
  every saved item its id (`patchDocumentInstance`); the contract adds them
  before a patch is sent and when it reads a document saved before ids
  existed. The id is derived, so it is the same everywhere and old documents
  load unchanged. Two people editing different nodes both keep their edit;
  the same node's text changed on both sides asks.
- **A value typed into the document as sent** names its data by position
  (`params.scope_items.1.quantity`). When it is sent the row is found again
  by its id, so a line another person added or removed above it does not
  move the edit to another line, and the write goes to the row's place as it
  is then. What is compared is that one value; for a typed amount or unit
  price, the line's price fields (the server stores an amount as a price). A
  row that is gone, or the same value changed on both sides, asks. Rows
  without ids are trusted only while their list has the length it had. The
  as-sent editor also sends `parsed`, the value as it is stored; the server
  ignores it and the device uses it to apply plain values and to recognise
  a value the server already has.
- **A node's text** typed as sent is one override item and merges like one.

#### What the page shows

The preview and the editors render what `POST .../resolve` returns, and line
rows, totals, account figures and widget data are computed there and never
stored. So while a change waits, the resolve read is answered by
`deviceResolve`:

1. the template's published version from the device, with the document's
   overrides as the person left them;
2. the scope the server last resolved with, with the stored data laid over
   it: plain values take the stored one, rows are matched by id, the rows
   the server projects from line lists show the plain fields (quantity,
   name, description, unit) of the line they come from, and everything the
   server added (cents, totals, `account`) stays as it last was;
3. `FMDocModel.resolveBindings` over that, the same call the server makes.

Each text run then says what it is: `offline: "stale"` on a value only the
server computes (`computed.*`, an expression, a line amount) when data
changed on the device, and `offline: "pending"` on a typed value the device
does not store itself (a typed amount, shown as typed). Widgets carry
`offline: "stale"` the same way and show their last data. The renderer draws
a stale figure with a dotted underline and the title "Updates when you
reconnect"; the preview, the workflow's live preview and the editor say above
the page that it is the last calculated copy with the person's changes, and
the as-sent editor says so in its status line. Nothing on the page is a
total the device made up: a computed value is the last one the server gave
(`computed_values` of its last resolve, which the answer carries unchanged),
and a figure it never worked out for this document (the document was made
here, or its line was added here) is shown as "…". The documents app's top
bar total waits the same way on a document made here.
The answer carries `offline: { pending, made, data, layout, writes }`; the
server never sends it, and after the sync its resolve is read again and
replaces the view.

A document made on the device has no resolve to start from: its scope is its
own data, the project and its primary contact, and the organization's name.
Its line rows and totals are the server's to make, so they are empty or
marked until the sync, and the note above the page says that.

Whether a value can be typed into follows the server's last traced resolve
where there is one; on a document made on the device only plain stored
values are inputs (a line's quantity, name, description, unit; not its
amount).

However many changes wait, the view is resolved once per read, by the newest
one; earlier ones only add what changed. Without the template on the device
the last resolved copy is shown as it was, with `offline.whole`.

#### History

Each change is sent as its own request, in order, through
`saveDocumentInstance`: a document made and edited offline has one revision
trail, written when it syncs (edits one person makes close together are one
revision, as they are online). The times are those of the sync.

#### Limits

- The device does not price lines or compute totals, tax, payment schedules
  or account figures.
- Workflow steps that only change data are queued as a patch; a step that
  records an output or moves the step state needs a connection, so a
  workflow can be filled in but not advanced on the server until then.
- A layout edit made in the editor is saved as the whole override list, as
  online; it merges by item when it is sent.
- An edit to a document whose record is not on the device is not queued.

### Presentations

A project saved for offline carries its presentations. The contract is `contracts/presentations.js`; the page side is
`apps/documents/project.js`.

A draft's project saves the presentation it is shown with, the published deck behind it, its pictures and the library assets
its 3D is made of. **Get ready for offline** on the Present card does it on purpose: it works the presentation out once more,
saves the project (`PlatformOffline.pinProject`), keeps the slides' videos (`PlatformOffline.keepFiles`) and then says when it
was made ready.

| Change | Route | Kind |
|---|---|---|
| what the customer chooses | `PATCH .../presentations/:id/inputs` | `patch`; conflicts merge by input |
| slides left out for this customer | `PATCH .../presentations/:id/slides` | `patch` |
| a drawing kept as a photo | `POST .../presentations/:id/drawings` | `action` |

A choice made without a connection shows as chosen, and **the prices stay the server's last ones, marked as such**
(`prices_waiting`): a device never works out a total. They are worked out when the choice is sent. Sending a link, signing and
a showroom screen need a connection.

A file a page names itself (`keepFiles`) may be up to `limits.maxNamedBytes` (120 MB), so a video can be kept; what is saved by
itself keeps the lower limit.

## Not built yet

- A read the server answers with `404` is not saved, so an app sees "no
  connection" where it saw "does not exist" online (for example a branch
  record that was never made).
- Replies, messages with files, texts and emails are online-only (see
  "Messages"). Messages older than the two newest pages of a kept project,
  channels beyond the 25 with the newest messages, message search, and the
  Unreads, Activity, Threads and Later views are on the device only as last
  shown. A message that arrives while the device is offline is seen at the
  next refresh; there is no notice that the saved list is old beyond the
  offline indicator.
- Feed comments have no contract.
- Schedule: recurring series and their occurrences; a waiting mark on an
  event in the schedule views (the tray lists it); the roster warnings and
  equipment checks of a waiting event.
- Checklists: renaming or deleting a checklist, its settings and
  assignment, deleting an item.
- A change feed for refreshing pinned projects without re-reading them
  ([backlog](../optimization-backlog.md#pinned-offline-projects-are-refreshed-by-reading-everything-again)).
- Resumable uploads for very large files (a failed upload starts again).
- Uploads that are still online-only, and why: see
  [What is queued](#what-is-queued) (slot pictures, receipts, voice notes,
  apps without a contract).
- A contact's or a project's document opened in a new tab is not the
  worker's to answer (as for reports): show the device's copy in the page.
- Each rename or tag in the Photos tab is followed by the tab's whole-project
  save, so the sync list counts two changes for one.
- Offline sign-in (a person must have signed in on the device while online).
- Re-reading a declared `POST` read after a sync sends its text fields
  URL-encoded, also when the app sent them as a multipart form.
- The measure editor (`/measure/internal`) and pages outside `/portal/`.
- `/portal/mobile/` is not stored as a shell (the manifest's `shells` is
  `/portal/` only, which is what the app and phone browsers open): with a
  connection it saves, queues and shows the indicator like any portal page,
  but it does not open without one. Listing it would fetch a second page for
  every person at every release; store it on first visit instead when it is
  needed.

## Tests

`tests/offline-core.test.mjs` (the engine case by case, with a Map for the
store and a scripted server: `node --test tests/offline-core.test.mjs`),
`tests/offline-ui-browser.test.mjs` (the real `offline-ui.js` in headless
Chrome against a fake `PlatformOffline`: every indicator state, the tray, a
conflict, the badge, the project control, device settings and sign-out),
`tests/offline-sw-browser.test.mjs` (the real worker, engine and page API in
headless Chrome against a local server that can drop every connection:
`node --test tests/offline-sw-browser.test.mjs`, with `public/v1/node_modules`
installed and `CHROME_PATH` where Chrome is elsewhere),
`public/v1/tests/offline-idempotency.test.ts` (also on PostgreSQL:
`node tests/run-embedded-postgres.mjs tests/offline-idempotency.test.ts`),
`public/v1/tests/offline-assets.test.ts`,
`public/v1/tests/offline-routes.test.ts` (media caching, the lead route and
the receipts hook through the real app),
`public/v1/tests/media-quality.test.ts`,
`public/v1/tests/offline-contracts.test.ts` (every contract file in
`contracts/index.js` against the real app: each `match` is a registered
route, each write has `respond`, `scope` and `label`, each `POST` read is on
the checked list; then every write is made with the server unreachable, its
answer compared key by key with the real route's, and the queue replayed
against the real routes, including a lost first answer and an edit the server
also changed; events with no project, moves, deletes, the warning the
device gives and a blocked double booking; checklists added, checked, noted
and signed off, merged with another person's changes).

Messages: `tests/offline-core.test.mjs` (a read that names more reads,
start-up reads, their budget and sign-out) and
`public/v1/tests/offline-contracts.test.ts` ("messages:" cases: nothing that
sends has a contract and each such route exists, recordings and payments are
denied; then, against the real app, a kept project and a start download what
the apps ask for, all of it reads with the server unreachable, and a send,
reply, reaction, edit, delete, text and email are refused and never reach the
server).

Documents: `public/v1/tests/offline-contracts.test.ts` (a document made from
a template, edited, synced once, its create repeated, then merged with the
server's copy part by part).

Photos: `tests/offline-photos.test.mjs` (the media contract case by case, with
the real engine: photos, renaming and tagging, a contact's files, project
documents, checklist evidence, a note's file), `tests/offline-photos-browser.test.mjs` (the real worker,
engine, contract and `platform-api.js` in headless Chrome with real
pictures: queued, shown, closed and reopened, sent once, the small copy and
its eviction, a small picture, an online retry, a photo stored on its side,
a device short on space),
`tests/offline-native-uploads.test.mjs` (`native-uploads.js` against a
stand-in for the app's host: the answer table, order, and closing the page
between steps), `public/v1/tests/offline-photos.test.ts` (the device's id,
`taken_at`, a repeat that replaces, the photo list and pairing repeated, a
replayed list that names a photo which never arrived).

## Crew time clock

A tap on the time clock is stamped on the device when it is tapped (`metadata.device_occurred_at`, from
`crew-api.js`, before the location is asked for), so a tap that waits in the queue is recorded at the time
it was made. The server takes the device's time only for a replayed change (`X-FM-Offline-Replay: 1`) and
only when it can be true (`deviceClockTime` in `workforce/crew_storage.ts`): not in the future, not before
the shift's previous punch, not more than 14 days old; otherwise it records the time it received the tap
and says why in the event's metadata (`time_source`, `received_at`, `device_occurred_at`, `time_adjusted`).
Taps are one scope per person (`timeclock:<user>`) and are sent in order; clock-in is a `create`, so a
refused clock-in (already clocked in on another phone) holds the taps after it for the person to settle in
the tray. The page gets the answer the route would give, built from the saved time clock read.

