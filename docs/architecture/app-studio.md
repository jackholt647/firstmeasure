# App Studio: an organization's own apps

Built 2026-11-24. App Studio lets an organization write and run its own apps inside FirstMate: real code, kept in a
small repository per app, written mostly by an AI coding assistant, and shown beside FirstMate's own apps. This is the
implementation guide. Read it before changing anything under `public/v1/app-studio/`, `public/libraries/app-host/`,
`public/libraries/apps/app-studio/` or `public/app-kit/`.

The organization switch is `apps.studio` (off unless an organization turns it on; it needs expanded access). The
permissions are `build_custom_apps` (make and change apps, run their development versions) and `manage_custom_apps`
(publish, choose who has an app, give its permissions).

## The rules everything else follows

1. **An app only ever acts as the person using it.** Never as whoever wrote or published it. Their permissions decide
   every read and action, exactly as in the rest of FirstMate.
2. **An app can only ask for what it declared.** Its manifest lists every published data export and action it uses;
   anything else is refused before any permission is looked at.
3. **Nobody publishes what they could not do themselves.** Publishing is refused for every declared operation the
   publisher could not use. A published version stops answering for an operation its publisher can no longer use,
   until someone who can publishes it again. (Working out another person's access costs seconds on a cold process, so
   `currentAuthOf` keeps it for 30 seconds. The publisher check, which can only take away, may answer from what was
   known up to ten minutes ago while it fetches the new answer; a check that adds access, rule 4, always waits for
   an answer under 30 seconds old. When the person using the app is its publisher nothing is looked up.)
4. **Extra access is given, never implied.** A person can be given one of the permissions an app needs *in that app
   only*, by someone who holds it. It is off until given and lasts only while the giver still holds it.
5. **The gate is outside the app.** App code runs where it has no session, no storage and no network, so nothing in
   it can reach around the gate. The checks are on the server and in FirstMate's own page, never in app code.
6. **People decide what agents cannot.** Publishing, who has an app, and giving permissions are human actions. No
   assistant or outside agent has a tool for them.

## The pieces

| Piece | Where | What it is |
|---|---|---|
| Contracts | `app-studio/contracts.ts` | The manifest (`app.json`), paths, limits, the terms. |
| Store | `app-studio/storage.ts` | One SQL store, `app_studio`, every table keyed by organization first. |
| Repository | `app-studio/repository.ts` | Blobs, commits (each holds its whole tree), diff, restore. |
| Build | `app-studio/bundle.ts` | Files to one script, one stylesheet and pictures. Never runs app code. |
| Apps and versions | `app-studio/apps.ts` | Create, publish, take down; published apps as App experience definitions. |
| Permissions | `app-studio/permissions.ts` | What a manifest needs, the publisher check, per-app grants. |
| Gateway | `app-studio/gateway.ts` | Answers a running app, as the signed-in person. |
| Frame, kit | `public/app-kit/v1/` | The sandboxed document, the SDK (`fm`), UI builders (`ui`), styles, and the documents models read. |
| Host | `public/libraries/app-host/app-host.js` | Runs a frame in the portal and relays its requests; adds custom apps to menus, windows and the top bar. |
| Studio | `public/libraries/apps/app-studio/` | The desktop app where apps are built. |
| Assistant | `app-studio/assistant.ts`, `tools.ts` | A coding agent on the shared runtime; one tool set for it and for outside agents. |
| Outside agents | `app-studio/remote.ts` | Per-app access keys, plain HTTP and MCP. |
| Preview | `app-studio/preview.ts` | Runs the development version in headless Chrome on the server. |
| Routes | `app-studio/api.ts`, `extensions.ts` | `/v1/app-studio`. |

## The frame

A custom app is other people's code, so it never runs in the portal page. `app-host.js` creates an
`<iframe sandbox="allow-scripts">`: with no `allow-same-origin` the document has no origin, so it has no cookies, no
storage, no service worker and no way into the page around it. Its document is the kit's `shell.html` (the page's
own copy as `srcdoc`, or the same file from [the content host](#the-content-host) when that is turned on), whose policy
allows no network of any kind (`default-src 'none'`, `connect-src 'none'`, no outside scripts, styles, fonts,
pictures or frames, no forms, no `eval`). Both locks hold on their own; `tests/app-host-browser.test.ts` has a
hostile app try every way out in real Chrome and asserts that no request leaves.

**The guard.** Those two locks do not stop a document from loading another address into its own frame
(`location.href = …`, a clicked link, a refresh tag, the Navigation API): the sandbox allows a frame to navigate
itself, and no policy a document carries can forbid it. The browser checks such a load against the policy of the
document *around* the frame. So `shell.html` is a guard and nothing else. It never holds or runs app code. It
carries the app's real document in a `<template>`, loads that as `srcdoc` into a second
`<iframe sandbox="allow-scripts">` it creates, and passes the host's port straight in. The kit and the app run in
that inner frame:

    portal page  >  frame made by app-host.js: the guard (shell.html)  >  frame made by the guard: kit + app

- A load of any address into the app's frame is checked against the guard's `frame-src 'none'` and refused before a
  request is sent. That covers every address: another site, the content host, FirstMate's own site, `data:` and
  `blob:`. `srcdoc` itself is not an address, so the guard's own frame loads under that policy.
- The app's frame cannot touch the guard. It is sandboxed again, so it has an origin of its own (reading
  `window.parent.document` throws), and a sandboxed frame may not navigate a frame around it, so it cannot make the
  guard load anything either. If it could, that load would be checked against the portal page, which has no such
  policy: this is why the inner frame must keep its own `sandbox` attribute and must never get
  `allow-top-navigation` or `allow-same-origin`.
- The app's document repeats the same policy in its own `<meta>`, so it is locked by itself as well, and a frame an
  app makes inside itself is refused the same way.
- When the app's frame loads a second time, the document the guard made is gone (the browser left its own
  "blocked" page there, or the app reloaded or blanked itself). The guard removes the frame and shows one plain
  line, "This app stopped because it tried to load another page in its place…". A server preview reports that line
  as what is on screen. The guard has no port (it gave it away), so the host is not told; opening the app again
  starts it fresh.

The second isolation test in `tests/app-host-browser.test.ts` tries 38 ways of navigating, each in a fresh frame
after a real click and carrying the organization's name, for both sources, and asserts that no request leaves, the
portal page is not moved and no other document appears in the app's place (`FM_TEST_VERBOSE=1` prints what Chrome
says it refused for each). `tests/app-kit.test.mjs` pins the guard's shape. This is verified in Chrome only: that a
frame's navigation is checked against the policy of the document around it is how Chrome enforces `frame-src`, and
Firefox and Safari have not been tested.

Never move app code into the guard's document, never have the guard read the port or anything the app's frame
posts at it, and never give the page's frame or the guard's frame a `src` the app can influence.

The app's frame gets one `MessagePort`: the page hands it to the guard when the guard loads, and the guard hands it
on, keeping nothing. The host sends the kit, the app's built code and the
context over it; after that every `fm.*` call is a message on that port. The host passes data requests to the gateway
with the app id it mounted (the frame cannot name another) and does the page's own work itself (FirstMate's toasts
and dialogs, opening a project or contact, handing a permitted picture in as a blob). A message that did not come
over the port does nothing. The host runs at most 8 requests at a time per frame and queues 200.

Fonts are handed in as bytes and registered with `FontFace`, so the frame needs no font address. Icons are Font
Awesome 6.0.0's stylesheet with its `@font-face` rules removed.


## The content host

`1m8usercontent.com` (registered 2026-11-24, DNS at Cloudflare) is a separate site whose only job is to serve the
frame's document, so that a custom app's frame is not a document of FirstMate's own site at all. It is a second
layer. Nothing above depends on it: the frame is sandboxed without an origin wherever its document comes from, and
`tests/app-host-browser.test.ts` runs the whole isolation test once for each source.

**What it serves.** One address, `GET /frame/v<N>/shell.html`: the kit version's `shell.html`, unchanged, with the
frame's policy as response headers (`FRAME_POLICY` in `app-studio/kit.ts`: the shell's own policy plus `sandbox
allow-scripts`, which only a header can set), `nosniff`, `no-referrer` and no cookie. A frozen kit version is kept
by browsers for a year (`immutable`: its bytes never change); a draft for five minutes. Everything else on that
name is 404. The web server block (`deploy/digitalocean/nginx-development-usercontent.conf`) passes that one path
to Node's `/v1/app-studio/frame/v<N>/shell.html` (`frameDocument`), sends Node no cookie, no `Authorization` and no
body, drops any `Set-Cookie`, and reaches no other route. Never serve anything else from the content host, never
give it a cookie or a sign-in, and never put a second address on it without the same care: its whole value is that
there is nothing there.

**The setting.** `APP_STUDIO_CONTENT_ORIGIN` on the web servers (for example `https://1m8usercontent.com`). Unset,
which is the default everywhere, frames run from `srcdoc` exactly as before. It must be a bare `https` origin;
anything else counts as unset (`contentOrigin`). The runtime session route adds it to its answer as `frame_origin`.
It is added in the route and not in `runtimeSession`, so a server preview, which has no network, never gets it.

**In the page** (`app-host.js`, `frameAddress` and `open` inside `start`). With a `frame_origin`, and when
`navigator.onLine` is not false, the frame is created with `src` on the content host; `sandbox="allow-scripts"`, the
permissions it is denied and the single `MessagePort` are the same code for both sources. The frame is marked
`data-fm-frame="host"` or `"inline"`. The page falls back to `srcdoc` when:

- the setting is empty, is the page's own origin, or is not a bare origin;
- the page is offline (the content host is not asked at all, so opening an app offline costs nothing extra);
- the content host does not answer with the shell: no load within 6 seconds, or a load (an error page, a captive
  portal, a certificate the browser refuses) that does not answer `ready` on the port within 2.5 seconds. That
  origin is then left alone for a minute, or until the browser reports the connection back, so one outage costs one
  wait and not one per frame.

**Message origins.** A sandboxed frame has no origin from either source (`self.origin` is `"null"`), so the page
cannot address its first message to an origin and does not try: `postMessage({ fm: 'init' }, '*', [port])` carries
one end of a new channel and nothing else. Nothing is sent on the channel until the shell answers `ready` on it
(the guard passes the port to the app's document, which answers), the guard and the app's document each take that
message only from their own `window.parent`, and the page never reads a `message` event on its window:
what a frame posts at the page arrives with origin `"null"` and is ignored. A document that is not the shell gets an
empty channel and the page falls back. What the content host is trusted with is exactly what the page's own copy
of the shell is trusted with: after `ready` it is handed the kit, the app's code and the context, so the content
host must be ours, served over TLS, and serve those bytes.

**On development.** Dev's web node serves the content host (site file and installer under `deploy/digitalocean/`,
record in `usercontent-host-20261124.md`). The setting is not turned on there yet: TLS for dev ends at
the load balancer, whose certificate names only `dev.1m8.ai`, so a browser refuses `https://1m8usercontent.com`
until that certificate exists. The record has the two ways to get one and the steps to turn the setting on.

**Pointing production at it later** (none of this is done; each step needs Jack's authorization):

1. Decide the names. The apex and `*` point at the development load balancer today. Production should take the
   apex (`1m8usercontent.com`); development then moves to its own name (`dev.1m8usercontent.com`, already answered
   by dev's site file) by changing its setting. The two never need to share a name: the shell is the same file,
   but dev serves draft kits.
2. A certificate for the name where production's TLS ends (the production load balancer), by whichever way dev's
   was done.
3. The same site file on every production web node, in the release tooling that installs `nginx-web.conf.template`
   (not by hand: nodes are replaced), with the production upstream name. Keep it from becoming the default
   server: on dev a site file that sorted first answered the load balancer's health check with 404 and took the
   node out of rotation.
4. DNS for the name to the production load balancer, then `curl -sI https://<name>/frame/v<N>/shell.html` must
   show the policy header and every other path 404.
5. Freeze the kit version first (`node tools/app-kit/freeze.mjs <N>`), so the document is cached for good.
6. Set `APP_STUDIO_CONTENT_ORIGIN` in production's environment and restart the web service. Turning it off again is
   removing the value: pages fall back to `srcdoc` with no other change.

## The kit

`public/app-kit/v<N>/` is what apps run on: `shell.html`, `kit.js` (the SDK and UI builders), `kit.css` (tokens and
components), `kit.json` (fonts and icons) and `docs/`. An app names the kit version it was written against
(`"kit": "1"`) and keeps getting exactly those files, so changing FirstMate's own libraries never changes a custom
app. `public/app-kit/versions.json` lists the versions; a **frozen** version carries the hash of every file and
`tests/app-kit.test.mjs` fails if one changes. To change the kit, copy the folder to the next number and edit the
copy. `node tools/app-kit/freeze.mjs <N>` freezes a version. Version 1 is a draft until it is frozen: freeze it
before any customer's app depends on it.

Styles are enforced by the cascade, not by trust. `kit.css` declares `@layer app, kit;` and puts its rules in `kit`;
the build wraps an app's stylesheets in `@layer app`. A later layer wins, so an app can style its own classes but
cannot restyle a kit component. The build also refuses `@import`, `@font-face`, `font-family`, `!important` (which
would reverse the layer order), `@layer`, redefining a `--fm-` token, and any `url()` that is not one of the app's
own pictures. The organization's colours are set on the document by the kit from what the host sends.

The kit's copy (a few words such as "Loading") is English only and frozen with the version.

## The repository and the build

An app's files are content-addressed blobs (per organization: a hash from one organization never reads another's
file) and a line of commits. Each commit holds its whole tree, so any commit can be read, built or restored without
walking history. Nothing is rewritten: restoring is a new commit whose tree is an earlier one. A save names the head
it saw (`expected_head`) and is refused if someone else saved first. Every change by the assistant or an outside
agent is its own commit, tagged with the conversation and turn, which is what "Undo these changes" restores to.

`buildApp` compiles each script on its own (TypeScript's `transpileModule`, to CommonJS) and links modules by path.
An import is the kit (`"firstmate"`), one of the app's own files, or a build error: there are no packages and no
addresses. It never executes app code. Errors carry the file and line, mapped back through the compiler's source
map. A build is a pure function of the files, so it is cached by commit. `typescript` is a runtime dependency for
this reason.

A **version** is a commit's build, frozen with its manifest and what it requires. Publishing again from an earlier
commit is how an app goes back; versions are never edited.

## Permissions

`manifestRequirements` turns a manifest into the operations it declares and the permission keys those need.

- **Publishing** (`publishApp`): the build must pass; every declared operation must exist, be open to apps and be
  usable by the publisher (`publisherIssues`). Some actions are closed to every app whoever publishes
  (`BLOCKED_ACTIONS`: setup and sandbox seeding, adding people, connecting accounts, refunds, agent tools).
- **A call** (`gateway.ts`, `operationContext`): the person has the app (App experience) or is building it; the
  operation is declared by the running version; for a published version its publisher could still use it today; then
  the publication layer is asked with `appPublicationContext`.
- **The publication layer** (`platform/publication/context.ts`): `ExecutionKind` gains `app`. A context of that kind
  must carry an app grant issued by `appPublicationContext` (it cannot be built from JSON) and `authorizePublication`
  refuses any operation the grant does not list, then applies every ordinary check as the person. An app runs the
  actions a person can run through the API and nothing that is agent-, work- or module-only. What an app changes is
  recorded in history as a module, with the app named as the tool.
- **Grants in one app** (`setGrant`, `viewerGrants`, `authForOperation`): a row gives a platform permission to a
  person or a role in one app. It can only be made by someone who holds the permission and `manage_custom_apps`, only
  for a permission one of the app's operations needs, and it counts only while that giver still holds both. For a
  call, the person's authority is widened by the granted keys *that operation* needs and they lack, for that call
  only. An organization outside expanded access never gets anything added.
- **The app's own permissions**: switches a manifest declares, given the same way, read with
  `fm.permissions.has(key)`. They are enforced by app code, so they shape behaviour and never guard FirstMate's data.

The organization is always the session's; a request that names one is refused.

## App experience

Published apps join App experience per organization through `registerOrganizationAppSource`
(`platform/app-experience/registry.ts`). They are not in `appDefinitions()`, which stays the platform's own apps,
the same for everyone and pinned by tests. Each place an app appears is one definition with an id no platform app
can have, `custom.<app id>.<tab|project|contact|tray>`, resolved through the same layers as any app (default, roles,
groups and departments, the person). `tray` is a new surface. An app's `visibility` (`everyone` or `selected`) is its
`default_visible`. Nothing is read unless the switch is on, and the list is cached for 15 seconds per organization.

In the browser, `app-host.js` asks `GET runtime/apps` for the person's apps and registers each place: a portal tab
(apps menu, pinnable to the left column, marked Custom), a project view, a contact view
(`Portal.modules.contacts.registerView`, added for this) and a top bar tray. It asks again when a publish or
take-down is announced.

## Live refresh, development and published versions

Saving changes the **development version** (the newest commit). Only people with `build_custom_apps` can run it, as
themselves; it has its own `fm.storage`. Everyone else runs the **published version**.

App Studio tells pages what changed as platform events on the one stream (ids only, never code or data):
`app-studio.app.<id>.head`, `.published`, `.console`, and `app-studio.turn.<thread>` to the person who started a
turn. A development frame reloads itself when the head moves; a published frame offers "A new version is ready" and
never reloads by itself. A builder can open the development version where the app lives ("Open in FirstMate"): it
says so at the top, with a way back.

## The assistant and outside agents

The assistant is the agent `app_studio` on the shared runtime (`agents/runtime.ts`), with no platform tools. Its
tools (`app-studio/tools.ts`) read and change one app's files, check the build, search and describe the published
catalog, read real data and dry-run actions through the gateway on the development channel, render a server preview,
and read history. A turn runs in the background and reports its steps as events; a conversation is an agent thread
whose subject is the app. The model is chosen per conversation from `APP_STUDIO_MODELS` (first is the default).

The shared runtime gained four small things for this, all optional for other agents: `model(run)`,
`loop.maxToolCalls`, `onProgress`, a `signal` on a turn, and pictures a tool returns for the model to look at
(`model_images`).

An **outside agent** uses the same tools with an access key (`fmak_…`) a builder made for one app: plain HTTP at
`/v1/app-studio/remote` and MCP at `/v1/app-studio/remote/mcp`. A key is its creator, on that app, as they are now:
revoking it or taking away their access stops the agent at its next call. Only its hash is stored. Its changes are
commits named for the key.

A **preview** (`preview.ts`) loads the real host library, kit and frame in headless Chrome; the page around them is a
stand-in whose requests are answered in-process as the person the run is for. Reads are real; every action and
stored value is a dry run. It returns a picture, the words on screen, what the app asked for, console lines and the
result of scripted steps.

## What models are told

Models never see FirstMate's source. They get:

- **The kit's documents** (`public/app-kit/v1/docs/`: guide, sdk, ui, style, data, examples), frozen with the kit and
  written for models. `tests/app-host-browser.test.ts` fails if they miss or misname a kit function;
  `tests/app-studio.test.ts` builds every example against today's catalog.
- **The catalog, live.** `find_operations` and `describe_operation` read the publication registries at call time, so
  what a model is told about data and actions is always what is published now, with nothing to keep in step.

## Packages

`package.ts` exports an app as one JSON document: its details and the files of one commit, with a digest. No grants,
stored data, keys, conversations or history. Importing makes a new, unpublished app whose people review and publish
it under their own permissions. This is the unit a marketplace would list; nothing else about a marketplace is built.

## Offline

The kit's files are in the offline set (`/app-kit/**`), and what the runtime reads are GETs, which the service
worker keeps like any other read. So an app a person has opened opens again offline, with the reads it made before.
Actions and `fm.storage` writes need a connection and fail with `offline`: there is no offline contract for an
app's writes. This path has not been exercised end to end on a device.

## Not built, and known limits

- The content host serves on development but has no certificate yet, so the setting is off everywhere and every
  frame still runs from `srcdoc` ([the content host](#the-content-host)).
- The guard ([the frame](#the-frame)) is verified in Chrome only. An app that navigates its frame (even a plain
  link to another site) stops with the guard's line; the kit has no call for opening an outside address yet.
- Offline writes from apps; app-side code that runs on the server; a marketplace; billing; connecting a person's own
  model subscription.
- Kit version 1 is not frozen yet.
- App Studio's own page copy is plain English, not in the language catalogs.
- A turn runs in the web process that started it: a restart ends it (the conversation says so), and Stop only
  reaches a turn on the same process. See the [optimization backlog](../optimization-backlog.md) for this and the other shortcuts.

## Tests

`tests/app-studio.test.ts` (the permission rules through the real routes, the build, the repository, the example
apps, the content host setting), `tests/app-host-browser.test.ts` (the sandbox for both frame sources, every way of
navigating out for both, the fallback to `srcdoc`, live refresh, the documents), `tests/app-studio-browser.test.ts`
(the Studio end to end with a scripted model, and an outside agent over MCP), `tests/app-studio-stress.test.ts`
(many callers at once) and, at the repository root, `tests/app-kit.test.mjs` (frozen versions, the shell's policy).
