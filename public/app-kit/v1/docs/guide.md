# FirstMate app kit v1: guide

Reference for coding agents building a custom app. Exact, not introductory. Other topics: `sdk` (every `fm.*`), `ui` (every `ui.*`, class, token), `style` (how a FirstMate app looks and reads), `data` (finding and using data and actions), `examples` (complete apps).

## What an app is

- A custom app is one organization's own code. It is a small repository of files, built into one script and one stylesheet, and run inside FirstMate.
- It runs in a sandboxed frame. The frame has **no network, no cookies, no browser storage, no packages, no access to the page around it**. `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie`, `eval`, `new Function`, `alert`/`confirm`/`prompt`, `window.parent`, `window.open`, external `<script>`/`<link>`/`<img src="http…">`/`<iframe>` all fail. Do not use them.
- The app cannot leave its frame. Anything that loads another page in its place is refused and **stops the app** (the person sees "This app stopped…" until they open it again): `location.href = …`, `location.assign`/`replace`/`reload`, `window.open(…, "_self")`, `<a href="https://…">` or any link to an address, `<meta http-equiv="refresh">`. A `<form>` that submits is refused too. So never give an `<a>` an `href` at all, not even `href="#"` or `href="#section"` (in this frame those are addresses too, and a click on one stops the app); for something clickable use `ui.button` or an element with an `onClick`, and to move between views redraw with `ui.render`. Show an outside address as plain text the person can copy.
- Everything goes through the kit: `fm` (data, actions, storage, platform UI) and `ui` (DOM builders). `import { fm, ui } from "firstmate"`.
- It always acts as **the person looking at it**, with that person's permissions and never more. Different people see different data in the same app.
- It can only use the data sources and actions listed in its `app.json`. Anything else is refused by the server.

## Files

```
app.json            required. The manifest.
src/**/*.js|.mjs|.ts  code. ES modules. TypeScript syntax is allowed (types are stripped; nothing is type-checked).
styles/**/*.css     stylesheets.
assets/**           pictures: .png .jpg .jpeg .webp .gif .svg
*.json              data files, importable.
*.md, *.txt         notes. Not shipped to the app.
```

Rules: paths use `/`, letters, digits, `.`, `_`, `-`; at most 8 folders deep and 160 characters; no hidden or `..` segments. Limits: 300 files, 400,000 bytes per text file, 600,000 per picture, 6,000,000 for all files, 4,000,000 for the built app. No HTML files: the page is the kit's.

## app.json

```json
{
  "manifest": 1,
  "kit": "1",
  "surfaces": {
    "portal_tab":   { "entry": "src/main.js",    "title": "Job board", "icon": "fa-table-columns" },
    "project_view": { "entry": "src/project.js", "title": "Punch list", "icon": "fa-list-check" },
    "contact_view": { "entry": "src/contact.js" },
    "tray":         { "entry": "src/tray.js", "width": 380 }
  },
  "data": ["projects.record", "contacts.records"],
  "actions": ["work.todos.create"],
  "permissions": [
    { "key": "approve", "label": "Approve jobs", "description": "Mark a job approved.", "default": false }
  ],
  "styles": ["styles/app.css"],
  "media": false
}
```

| Field | Rule |
|---|---|
| `manifest` | Always `1`. |
| `kit` | Always `"1"` for this kit. Never change it on an existing app. |
| `surfaces` | At least one. Keys: `portal_tab`, `project_view`, `contact_view`, `tray`. Each needs `entry` (a script path in the app). `title` (≤40) and `icon` default to the app's own. `tray.width` 280–720. |
| `data` | Published data ids the app reads, each written `provider.export`. A read of an id not listed fails with `app_operation_undeclared`. Max 80. |
| `actions` | Published action ids the app runs. Not listed = refused. Max 80. |
| `permissions` | The app's own on/off permissions, checked with `fm.permissions.has(key)`. `key` is lowercase letters, digits, `_`. An administrator turns them on or off per person or role. Sensitive ones must be `"default": false`. Max 24. |
| `styles` | Stylesheets in the order they apply. Omitted = every `.css` file in path order. |
| `media` | `true` if the app shows FirstMate pictures through `fm.media.url`. |

No other keys. Unknown keys are an error.

## The four places (surfaces)

| Key | What it is | Size | Use |
|---|---|---|---|
| `portal_tab` | A full page, opened from the apps menu or the left column. | Whole content area, roughly 1100–1600 wide on a desktop, 390 on a phone. | `ui.page({ title, actions, body })` |
| `project_view` | A tab inside one project's window. | 400–1100 wide. | `fm.context.project.id` is the project. Start with `ui.section`. |
| `contact_view` | A tab inside one contact's window. | 350–800 wide. | `fm.context.contact.id` is the contact. Start with `ui.section`. |
| `tray` | A narrow panel opened from a top bar button. Stays open beside other apps. | `width` (default 380) × window height. | Short lists, quick actions. `fm.ui.setBadge(n)`, `fm.ui.close()`. |

One app can declare several. They share files but each has its own entry and its own running frame. A frame is recreated when its tab or tray is opened again: keep nothing important only in memory (use `fm.storage`).

## An entry file

```js
import { fm, ui } from "firstmate";

export default async function start({ fm, ui, root, surface, context }) {
  // root: the element to put the screen in (fills the frame).
  // surface: "portal_tab" | "project_view" | "contact_view" | "tray".
  // context: same object as fm.context.
  root.append(ui.loading());
  try {
    const profile = await fm.data.read("company-profile.profile");
    ui.render(root, ui.page({ title: "Hello", body: ui.card({ title: profile.name, body: "…" }) }));
  } catch (error) {
    ui.render(root, ui.notice({ tone: "danger", title: "Could not load.", text: error.message }));
  }
}
```

- The default export is called once when the frame starts. It may be `async`. If it throws, the person sees "This app could not start." (the builder sees the message).
- `await` at the top level of a file is not supported. Put it inside a function.
- Importing: `"firstmate"`, or your own files by relative path (`./views/board.js`, `../lib/format.js`; the extension may be omitted). `import data from "./data.json"` gives the parsed JSON. `import logo from "../assets/logo.png"` gives a URL string for an `<img>`. Anything else (a package name, a URL) is a build error.

## fm.context

```
{
  surface: "portal_tab",
  channel: "published" | "development",
  app: { id, title, description, icon, color, version },
  viewer: { id, name, email, branch_id },
  organization: { id, name },
  project: { id } | null,       // project_view only
  contact: { id } | null,       // contact_view only
  device: { type: "desktop" | "mobile" },
  theme: { primary, primaryRgb, primaryDark, primaryReadable, onPrimary, secondary },
  locale: "en-US",
  operations: [{ id, kind: "data" | "action", effect, allowed }],
  permissions: { approve: false },
  online: true,
  params: {}
}
```

Only ids are given for a project or contact. Read what you need about it with `fm.data` (and declare it).

`fm.on("context", fn)` fires when the theme, device type or connection changes. `fm.on("visible", ({ visible }) => …)` fires when a tray is shown or hidden.

## Permissions, in one place

1. Every `fm.data` and `fm.actions` call is checked on the server as the viewer. If they may not, a read throws `FmError` with `code: "denied"`.
2. `fm.can("contacts.records")` says, before calling, whether this viewer can use a declared id. Use it to leave out parts of the screen, not to show an error.
3. An app can be published only by someone who could use everything it declares. Do not declare ids "just in case".
4. An administrator can give a person one of the platform permissions the app needs **inside this app only**. To the app this just looks like `fm.can(id) === true`.
5. `fm.permissions.has("approve")` is for the app's own permissions from `app.json`. They are enforced by your code, so use them for behaviour (showing an Approve button), never as the only guard on data.

## Building: what the errors mean

`check_app` builds the app and returns problems as `{ severity, file, line, code, message }`.

| code | Meaning and fix |
|---|---|
| `manifest_missing`, `manifest_json`, `manifest_invalid` | `app.json` is absent, not JSON, or has a wrong or unknown field. The message names the field. |
| `kit_unknown` | `kit` is not `"1"`. |
| `entry_missing`, `style_missing` | A path in `app.json` is not a file in the app. |
| `import_unresolved` | An import is a package, a URL, outside the app, or a file that does not exist. |
| `import_type` | The imported file is not code, JSON or a picture. |
| `syntax`, `json_invalid` | The file does not parse. |
| `style_import`, `style_font_face`, `style_font_family`, `style_important`, `style_token_override`, `style_layer`, `style_url`, `style_script`, `style_braces` | A stylesheet rule that is not allowed (see `style`). |
| `operation_unknown` | An id in `data` or `actions` is not published. Look it up; do not guess. |
| `operation_blocked`, `operation_unavailable` | The action exists but apps may not run it (setup, sandbox seeding, adding people, connecting accounts, refunds, agent-only tools). |
| `publisher_lacks_operation` | The person you are working for cannot use this id themself, so they could not publish the app. Tell them; do not work around it. |
| `bundle_too_large` | The built app is over 4,000,000 bytes. Remove or shrink pictures. |
| warnings `app_network`, `app_browser_storage`, `app_parent`, `app_eval`, `app_dialog` | The code uses something the frame blocks. It builds, but that line will fail. Replace it with the kit call the message names. |

## Runtime errors

Every `fm.*` call returns a promise. A failure rejects with an `FmError`: `{ name: "FmError", code, message, status, details }`.

| code | When |
|---|---|
| `denied` | The viewer may not read this. Show less; do not treat as a crash. |
| `app_operation_undeclared` | The id is not in `app.json`. A bug in the app. |
| `app_publisher_lapsed` | Whoever published the app can no longer use this id. It works again when someone who can republishes. Show a short notice. |
| `offline` | No connection and nothing saved for this read, or a change that needs a connection. Reads the person has made before still answer offline; changes do not. |
| `app_rate_limited`, `busy` | Too many calls at once. Ask for less; do not retry in a loop. |
| `app_storage_full`, `app_storage_value_too_large` | `fm.storage` limits: 64,000 bytes per value, 500 keys and 1,500,000 bytes per person or per organization. |
| `validation_error` | The call's arguments are wrong. `message` says which. |
| anything else | From the data source or action itself. Show `error.message`. |

## Development and published versions

- Saving a file changes the **development version**. Only people who build apps see it. It reloads by itself when a file changes.
- A person **publishes** a version in App Studio. Everyone else runs the published version; an open app offers "A new version is ready" and never reloads by itself.
- The development version has its own `fm.storage`, separate from the published app's.
- An agent cannot publish, change who has the app, or give permissions.
