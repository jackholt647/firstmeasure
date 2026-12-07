# FirstMate windows

Load `window-manager.js` before an app that uses windows. It exposes
`window.FirstMateWindows.attach(options)` and has no Channels dependency.
The portal and app manifest load it before Channels and Assistant. Conversations,
calls, and the global assistant use the same controller.

The manager owns geometry, pointer and keyboard resizing on all eight handles,
dragging, focus stacking, four title-bar controls, a title menu, pin state,
minimization/restoration, maximization, and coordinated side, corner, top and bottom docks. Apps own
their content, routing, and what Close means. Maximization fills the host's
available workspace; it does not invoke the browser's native fullscreen API.

## Tray headers and tabs

Load `window-shell.js` after `window-manager.js`. `FirstMateWindowShell.trayWindow`
gives docked trays the same title-bar sizing, tab navigation, and content-panel
contract. Pass its returned `body` to `FirstMateWindows.attach`; the shell moves
each supplied element into a retained panel. One tab hides the tab bar; adding a
second tab shows it. Arrow, Home, and End keys move between tabs.

```js
const tray = FirstMateWindowShell.trayWindow({
  element: frame, header, title, body,
  tabs: [{id:'main', label:'Main', element:body}],
  onSelect: id => showView(id)
});
const windowController = FirstMateWindows.attach({
  element:frame, header, title, body:tray.body, host, name:'example'
});
const historyPanel = tray.register({id:'history', label:'History'});
historyPanel.append(historyView);
tray.select('history');
```

`panel(id)` returns a panel for additional trusted app content;
`unregister(id)` removes a tab. Selection hides inactive panels without
recreating their nodes, so drafts and media can survive a tab switch. The app
still owns its data loading, permissions, and lifecycle.

```js
const windowController = FirstMateWindows.attach({
  element: frame,                 // Existing frame, already mounted in host
  header, title, body,             // Existing title bar, title node, content node
  host: document.querySelector('main.main'),
  contentTarget: document.getElementById('mainPanels'),
  name: 'inspector',               // Accessible control labels
  label: 'Inspector window',
  mode: 'floating',                // floating | docked | full | minimized
  width: 640, height: 520, dockWidth: 420,
  mobileFullscreen: true,           // Default: phone viewport is full-screen, Close only
  minWidth: 320, minHeight: 280,
  topInset: () => document.getElementById('platformTopbar')?.offsetHeight || 0,
  onChange: ({mode, pinned, reason}) => {
    // Register route keys/handlers in the app. Use Portal.navigation.replace
    // for these adjustments, suppressing writes during history restoration.
  },
  onClose: () => {
    // Close the app's routed surface, finish its session, or destroy the window.
  }
});
```

`setMode(mode, {silent:true})` and `setPinned(value, {silent:true})` restore app
state without emitting `onChange`. `restore()` returns a minimized window to
its previous mode. Floating dimensions and position survive minimize, dock,
and maximize transitions. The maximize control becomes Float when maximized.

Clicking a minimized title bar, pressing Enter or Space on its title, or using
Restore returns to the previous mode, including its saved floating geometry or
dock width. Right-click and Alt+Space still open the placement menu.

On phone viewports (outer portal width at most 760px), all placements become full-screen
with only a padded Close control. Menus, move/resize gestures and minimize/maximize
are disabled. Set `mobileFullscreen: false` to explicitly opt out for a specialized
window. Narrow desktop iframes keep desktop controls.

`narrowWidth: 760` (the project window, GP-525) marks a desktop window that is at most that wide with
`data-window-narrow="true"` on the window and its header, from a ResizeObserver on the window's width. It keeps
every desktop control and placement; it only lets the window's content take the phone's layout (the project
window's tabs that name themselves, its trays as a footer bar and bottom sheets, its details tray as a sheet). A
phone is never narrow, and a minimized window keeps the value it had. Camera, touch and photo behaviour stay keyed
on `data-window-mobile`.

`mobileSheet: true` makes that phone placement a bottom sheet instead (the phone tray, FM-538): it slides up
over the page from the bottom, leaving the top of the page dimmed in view, and has a grab handle. Dragging its
header down (far or fast enough) or tapping the dimmed page puts it away: minimized to a full-width bar above
the bottom edge when `sheetMinimize()` returns true (a call in progress; tapping the bar brings the sheet back),
otherwise closed exactly as Close would (`onClose`). A short drag snaps back. Desktop widths are unchanged.

The desktop right-side controls are:

| Current mode | Controls, left to right |
| --- | --- |
| Floating | Dock, Minimize, Maximize, Close |
| Docked | Dock opposite side, Minimize, Maximize, Close |
| Maximized | Dock, Float, Minimize, Close |
| Minimized | Float, Restore, Maximize, Close |

Click an open window's title, right-click the title, or press Alt+Space for the window menu, including
Pin/Unpin. Pin state is exposed to the app; Channels uses it to keep a maximized
conversation open across app switches. The manager never silently closes windows
when another app activates. Floating windows stack above docks; minimized windows
remain available above both. Transient menus/dialogs stay above the window layers.

`setVisible(false)` hides a reusable window and releases its reserved space.
Header trays opt into `resetOnHide: true`: closing resets their original size
and right-docked placement while retaining content. Minimize and restore keep
the current placement until the tray is closed.
`rehost(host, contentTarget)` moves a live window without recreating its content.
`focus()` brings it forward; `refresh()` recomputes its host layout.
`destroy()` removes the frame, controls and listeners and releases reservations.
An omitted `onClose` hides the window. Applications can await asynchronous cleanup
inside `onClose`; the X is disabled until it settles.

## Newest on top: one modal stack per document

`Portal.modals` (public/portal/scripts/core.js) is the one stack of what is open over a page; a project
window's frame has its own. Whatever registers last is on top. The stack sets each entry's z-index from
the order, never lower than the entry's own CSS, and an overlay registered while a native modal dialog is
open joins the browser's top layer after it (a transparent host `<dialog class="fm-modal-layer">`), going
back where it was when it unregisters. Register every overlay, sheet and picker when it opens and
unregister it when it goes; never raise a z-index to beat another overlay (GP-580). Run
`tests/modal-stack-topmost-browser.test.mjs` for changes here.

## Modal backdrops

The window library owns one backdrop policy across modal windows, `Portal.modals`
overlays, legacy translucent viewport overlays and native `dialog.showModal()`.
Windows without an application-owned `stackElement` receive a backdrop from the
manager. Floating, docked, maximized-in-workspace, minimized and hidden windows
release it. Apps retain content and dismissal ownership.

Only the foremost viewport overlay in each document draws a backdrop. Opening a
native dialog clears lower overlays and styles its `::backdrop`; closing it
restores the previous overlay. Small menus/popovers are excluded. Same-origin
iframe workspaces retain the owner's page blur and draw the same effect over
their own content when a child modal opens, keeping the child sharp.

Blur is 8px with the same 58% dark tint as dim-only. Dim-only is the fallback for unsupported CSS,
reduced-transparency preferences, refused major-caveat-free WebGL contexts or
known software renderers. WebGL is a conservative performance hint, not proof
of CSS acceleration. The probe runs once on first use and releases its context.
`FirstMateWindows.backdrops.setEffect('auto' | 'blur' | 'dim')` provides a persisted
browser override and updates embedded workspaces. Explicit blur still respects
CSS support and reduced transparency. There is no per-project visual policy.

Run `node --test tests/modal-backdrops-browser.test.mjs
tests/window-manager-browser.test.mjs` from `public/v1`.

## Opening before loading

`FirstMateWindows.opening` owns the shared loading lifecycle. The embeddable app
runtime uses it by default before loading bundles, dependencies and mounting an
app. A visible document gets a real paint opportunity before work starts; hidden
documents complete that yield in the background. Existing caller-level waits
before requesting a modal/tab transition still need to be migrated separately.

```js
const operation = FirstMateWindows.opening.openModal({
  title: 'Example',
  load: ({signal}) => fetchExample({signal}),
  render: (data, {target, isCurrent}) => {
    if (isCurrent()) target.replaceChildren(renderExample(data));
  }
});
const result = await operation.ready; // status: ready | cancelled | error
```

`openModal` immediately shows an animated native dialog with a Close control and
loading status. It joins `Portal.modals` when available so Escape dismisses the
child rather than its parent. `run(target, options)` applies the same load/render
contract to an existing connected panel. Both offer Retry on error, restore
`aria-busy`, and discard cancelled or superseded results. `begin(target)` supplies
`painted`, `signal`, `isCurrent`, `complete`, `cancel` and `fail` for integrations
that own their own render lifecycle. `afterPaint` is shared across these consumers.
`wait(work, signal)` cancels a consumer's wait without stopping shared downloads.

Async app renderers receive `context.signal` and `context.isCurrent` and must
check them before their own delayed DOM writes. Aborted mounting cannot publish
a late app handle; successful handles retain their context until destruction.
These lifecycle fields grant no additional access. Reduced motion disables the
opening and spinner animations. Run `tests/opening-lifecycle-browser.test.mjs`
alongside the window and backdrop browser regressions.

Multiple docks share a width budget that leaves page content available. The
manager restores the content target's original inline width and margin when no
docks remain, and observes host resizing (including a locked sidebar changing
width). Add `data-window-secondary` to app toolbars that should hide on minimize.
Use `data-theme="dark"` on a frame for the call theme.

## Channels lifecycle

A call opened from a floating/docked conversation lives directly under the main
workspace. A call opened in full Channels can remain inside that surface. Moving
or closing its conversation detaches the live call without stopping media.
Closing the conversation preserves its instance while that call is active;
closing/leaving the call stops media and releases that hidden instance.

Browser regressions live in `public/v1/scripts/channels-workspace-e2e.mjs`.
`CHANNELS_LAYOUT_ONLY=1` runs focused window/profile checks, including eight
handles, restore from all three modes, shared dock bounds, independent call
dragging, and conversation-close versus call-close API behavior. Running without
that flag also tests media, effects, clips and two real WebRTC peers using test
devices and isolated API fixtures.

## Dock placement and motion

Click Dock to start on the right; subsequent clicks alternate left and right.
Right-click Dock for Left, Right, a separator, and the four corner placements.
`dock(side)` also accepts `top` and `bottom`; `state.dockSide` reports placement.
Dragging a floating header to a workspace edge previews the coordinated layout;
release commits it, moving away or pointer cancellation discards the preview.
Top/bottom edge centers produce horizontal docks; corners produce quarter docks.
Double-click the inward divider to swap adjacent docks, or exchange the dock with
the main workspace's remaining space and width. Divider arrows resize the dock.

Geometry and main content reservations transition together over 320 ms. Direct
pointer dragging/resizing follows the pointer without interpolation. Reduced
motion preferences disable animation. Project windows set `allowFullscreen:false`
to remove and reject the entire-screen mode while retaining workspace maximize.

Dragging a docked header detaches to its saved floating size after the pointer
moves, preserving the grab position and continuing the same gesture. Header
clicks and divider resizing do not detach. Initial floating sizes are bounded
to 72% of workspace width and 60% of usable height (subject to minimum sizes).
Near-workspace-sized saved floats are reduced on return; other user sizing is
preserved.

## Opening a project window

A project window is a frame holding its own portal document (`?projectWindow=`).
`project-windows.js` paints the opening header (identity, stage pills, tabs,
"Opening project…") from the record it was given and reads the project while the
frame boots; that header is the window's only loading state. The project app
calls `setVisible(true)` once the project has loaded, so a window never shows a
second "Loading project…" screen (FM-542).

So that opening does not wait for a whole portal to boot, the portal keeps one
spare frame: booted once the portal is idle, hidden (`.fm-project-spare`), and
taken by the next `open()` frame and all (moving an iframe reloads it). Another
is booted after that window has loaded. A spare is never added before the
page's load event (a frame would hold it back) nor beside the portal's own boot
or a window that is still loading: booting two portals at once slows both (a
project link took twice as long). A link or reload that names a project boots
its first spare once that project's window has loaded. The project is kept on the device
for offline use once its window has loaded, so those downloads never compete
with opening it. A spare is renewed after 30 minutes, is
never used for another organization or once its document has changed, and is
not kept on devices reporting under 4 GB of memory, with Save-Data, or offline.
