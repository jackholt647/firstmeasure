# The docked assistant (GP-338)

The top bar's assistant can be the classic **tray** (a window at the top right) or
**docked**: a column of the page itself, on the left or the right. Which one is the
organization setting `platform.assistant_side` (`platform/capability_defs.ts`, a select:
`tray`, the default and first option, `left`, `right`). Set it with
`node tools/feature-flags/cli.mjs` like any value capability, or ask the assistant:
`platform_move_assistant` (`assistant/placement.ts`) moves a docked assistant between
left and right for the company (needs `manage_company_settings`; it does not turn the
tray into a dock). The system prompt says where the assistant is. The tool saves through
`saveCapabilityValues` and adds an `assistant_side` render; the page plays it as the reply
arrives, and the column, the content and the top bar button slide across.

## How a docked assistant sits on a page

`public/libraries/platform-assistant/platform-assistant.js` (`createDockWindow`, the
`PlatformAssistant.dock` API). Desktop only (wider than 900px, top window); phones keep
the phone agent bar.

- The column starts under the open app's header (`[data-app-header]`, the same marker the
  app header slot uses) and runs to the bottom. The header stays where it is: everything
  after it, at every level up to the tab panel, gets a margin on the docked side (a panel
  with no header gets padding). Apps change nothing for this.
- No edge: the column takes the background it covers (grey or white), with a resize bar
  that shows on hover in the gap. Over a map, an element marked
  `data-fma-dock-edge="fade"` (the projects map does), the column fades into it over 40px
  instead.
- Over a map with a tray of its own (the projects map, the CRM's map, Canvassing), the root element is marked
  `data-fma-dock-edge="float"` and its tray `data-fma-dock-match`: the column is then a rounded, see-through panel
  beside the tray, as tall as it, and pushes nothing. The assistant sets `--fma-dock-inset-left` and
  `--fma-dock-inset-right` on the root; the app adds them to whatever sits on that side (tray, buttons, panels, bars)
  and to how much of the map it counts as covered. A root narrower than the column plus 420px is pushed as usual.
- Whether it opens with an app: closed unless the app says
  `PlatformAssistant.dock.setDefault(tabId, true)`; a person's own open or close is kept
  per app (`fma:dock:open:<tab>` in local storage). Feedback does (GP-727,
  `libraries/apps/feedback/app.js`). An app whose code loads when it is first opened may
  say so after its tab shows; the assistant opens then.
- The same default opens the classic tray (`tray`) on a desktop: the tray window opens
  with the app until the person closes it there with the top bar button (kept the same
  way), and leaving the app closes a tray it opened. A tray the person opened elsewhere is
  never touched. `tests/assistant-open-by-default-browser.test.mjs` covers both.
- An app whose views decide for themselves (CRM views' `assistant_open`, GP-732) says which view is open with
  `PlatformAssistant.dock.setView(tabId, viewId, open)`. A view that opens it opens it in the column, or in the classic
  tray on a desktop, and a person's open or close there is kept for that view (`fma:dock:open:<tab>:<view>`). Going on to
  a view that does not closes an assistant the view opened and nobody used; one the person opened or used stays.
- An app that draws the assistant in its own workspace registers as a host,
  `PlatformAssistant.dock.host(element, { isOpen, toggle, setSide })`. While it is open the
  top bar button opens and closes that conversation and the column stays out of the way.
  Stats does this: under a docked setting it has no toggle of its own, its conversation goes
  on the docked side, and it opens with Stats until the person closes it. A host that is the
  page's only assistant whatever the setting passes `tray: true`: the top bar button is then
  its toggle with the assistant in its window too. The price book's dock does this (GP-596,
  `libraries/pricebook/pricebook-agent.js`): the button opens and folds the conversation on the
  price book's right, and never opens a second assistant beside it. The form builder does too
  (GP-599, [forms](forms.md)): its agent is the page's assistant while a form is open.
- A host that is the page itself (the CRM's assistant view, GP-770) also passes `focus()`: `dock.focusPage()` takes the
  person to it at any width, so a phone's assistant button never opens a second one over it.
- The top bar button (`portal/scripts/topbar.js`, `placeAssistantButton`): docked left it
  sits just right of the app's title, and the other icons stay on the right.

## In its own window (GP-678)

**Full Screen** takes the page's docked assistant out of its column into a window of the shared window manager
(`attachLargeWindow` in `platform-assistant.js`, the large view of [global assistant](global-assistant.md)). Its controls,
top right, are the ones every window has:

- **Modal**: full screen over the page, the form it opens in (`modalInset`, a 16px margin). Escape docks it.
- **Float**: a window to move and resize; the app behind it can be used and other apps open under it.
- **Dock**: back to the column in the open app, never an edge of the page (`onDock`, a window manager option: no edge
  docks, no placement menu, no edge preview while dragging).
- **Fill workspace**: the content area, leaving the left column and the top bar. Opening an app gives it the area: the
  assistant docks beside it, or minimizes when a workflow open in it has unsaved changes.
- **Minimize**: the shared bar at the bottom. Opening the assistant again (top bar button, `open()`) docks it in its
  usual place.
- **Close**: closes the assistant; the conversation is there when it opens again.

While it is in the window its column is gone and the app has its room back. `PlatformAssistant.largeMode()` is the
window's mode ('' when docked); `isCovering()` says it hides the app, and the navigator then calls `dockIfFull()` before
it moves the person. An agent inside a project or contact window keeps the plain modal, whose X returns it to its tab.
Run `tests/assistant-window-controls-browser.test.mjs` in `public/v1` for changes here.

## Project and contact windows

With the assistant docked, a window's agent opens inside the open tab instead of the tray beside the window
(`PlatformAssistant.dock.inline`, the same engine as the page's column). It is always on the right, where its button
is: the column sits under the tab's own header (`[data-app-header]`) and the rest of the tab moves over; a tab without
one (Operations) moves over as a whole. The project window does it in `project-trays.js` (the agent tray, beside the
active `.r-preview-panel` of the main pane); the contact window through the window shell's `trayHost`, whose tray
definitions may return `inline(context) -> {host, panel(), bounds()}` (contacts/modal.js, beside `.fm-contact-right`).
`platform.assistant_window_tray` (off by default) keeps the old tray. A tab that draws the agent in its own workspace (the agentic document
viewer, GP-577) registers it with `PlatformAssistant.dock.host`; while it is in the open tab the window's Agent button
opens and closes that conversation (`dock.hostIn`, project-trays.js) and the window's own agent stays shut. Phones keep the agent bar. A guided setup's
agentic workspace keeps its own side. A dialog the open app shows over its tab (`role="dialog"` with `aria-modal="true"`) is above the column: the
column steps out of its way while one is open and comes back when it closes (GP-607); an app's in-tab dialog needs only
that markup.

## Comparing them live

The dev console's **Assistant** section sets a preview in this browser only (`PlatformAssistant.dock.preview`, local
storage `fma:dock:preview`): Tray, Docked left or Docked right, and in windows inside the tab or the old tray. It
applies at once: the page's assistant moves between the tray and the column, and an open window agent moves between
the tab and the tray (both listen for `fm:assistant:dock`). The organization's values stay as they are.

In a window, a tab's header is its `[data-app-header]`, else the row at the top holding its title (a heading, the app
header slot, or a box named a title, head or toolbar) that starts at the tab's left edge; with neither, the whole tab
moves over. The column takes the background of the box the moved content sits in, skipping see-through colours.

Run `tests/assistant-placement.test.ts` for changes here.
