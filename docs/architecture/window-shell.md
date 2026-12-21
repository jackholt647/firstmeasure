# Shared entity window layout

Project and Contact windows use `FirstMateWindows` for placement, docking,
minimization and close controls, and `FirstMateWindowShell` for their content
layout declaration and tab styling.

On mobile viewports (760px and narrower), all shared windows default to full-screen
with only a padded Close button. This covers the portal top bar. Docking, moving,
resizing, minimizing and maximizing are unavailable, including when restoring a
desktop placement. The manager uses the outer portal viewport even when the
controls live in a narrow iframe. Apps may explicitly opt out with
`mobileFullscreen: false`; omitting the option enables the mobile default.

Project headers place the title at top left and Close at top right, with multiple
tabs below. A lone tab is hidden. The legacy floating report Close is suppressed
when shared chrome owns the window. Form layout responds separately to available
content width: narrow desktop docks stack a full-width form above the map without
switching to phone ordering. Mobile location entry reserves visible map space;
later ordering steps use the form. Overview keeps one contact/address heading.

## Opening a layout

```js
await Portal.modules.request.openProject(project, {
  layout: {
    panes: [{ tab: 'map', weight: 40 }, { tab: 'photos', weight: 60 }],
    tray: 'notes',
    tabs: true,
    tabStyle: 'underline'
  }
});

await Portal.modules.contacts.open(contact, {
  layout: {
    panes: [{ tab: 'projects', weight: 35 }, { tab: 'media', weight: 65 }],
    sidebar: true,
    tray: null
  }
});
```

Pane order is left to right. Positive finite weights are normalized; omitted
weights are equal. Ratios apply to the app workspace, excluding the sidebar,
tray and dividers. Pane minimum widths can constrain ratios on narrow screens.
Users can resize dividers after opening. Contact dividers also support arrow keys.

`tray` selects one available right tray, or `null` closes it. Project tray IDs
are `notes`, `messages`, `activity` and `agent`, subject to existing capabilities
and the separate-messages setting. `tabs`
shows or hides the tab bar. `tabStyle` is `underline` (default) or `pills`.
`sidebar` shows or hides a declared persistent sidebar; it cannot create one.
Unavailable tabs/trays, duplicate tabs, invalid weights and unknown options
throw before applying the requested layout.

An existing project window accepts a layout-only `openProject` request and
retains omitted layout properties. A new entity open restores default chrome
and closes trays before applying its requested layout. Existing tab/photo open
options remain supported. Contacts also expose `await contacts.setLayout(layout)`
for changing the current window while retaining form and pane DOM state.

## Declaring a window

`FirstMateWindowShell.mount({element, header, identity, tabs, sidebar, panes,
trays, tabStyle, headerRows, sidebarToggle})` accepts application-owned DOM nodes. `tabs` and
`sidebar` can be null. The pane adapter supplies `available()` and `apply(panes)`;
the optional tray adapter supplies `available()` and `select(idOrNull)`.
The returned shell supplies `validate`, `apply` and `reset`, and `sidebarOpen`
and `setSidebarOpen(open)` for a collapsible sidebar.

`sidebarToggle: {open, onChange(open)}` makes the sidebar collapsible the way the
project window's details tray is ([project content ownership](project-content-layout.md)):
the window's title becomes a button with arrows beside it pointing the way it
will go, and opens and closes the sidebar. Open on a desktop, the sidebar starts
under the title row, 30% of the window (300 to 420px, at most half), and pushes
the tabs and the content right; closed, the tabs start at the window's left. A
phone keeps the owner's own sidebar layout and the title does nothing. `open` is
the starting state and `onChange` hears a person's toggle. The layout's
`sidebar: false` still removes the sidebar entirely, whatever its open state.

Contacts inject their details column as the persistent sidebar and use the same
two-row title and tab header as Projects. The contact's title opens and closes
that column (GP-152): a new contact opens with it, since its name is the work;
otherwise the person's last choice is kept in this browser
(`fm.contacts.detailsOpen`), and a field that needs attention opens it. Projects declare no persistent sidebar:
Overview and other apps retain their own content rails as described in
[project content ownership](project-content-layout.md). This does not restore
the removed project left-region override or module injection contracts.

Contacts declare Projects, Photos & Media, and Docs panes. Docs lists files owned
by the contact and uploads to that contact's media library.

`localPanes` retains in-document tab nodes (Contacts). Project panes retain their
existing isolated documents and share the portal's transport. Changing ratios
or order retains open panes. Project trays sit to the right of the entire
workspace, outside all split panes.

Contact pane wrappers own the content inset: 18px on desktop and 12px on mobile.
Tab renderers mount inside that wrapper without duplicating its padding. The
same inset applies to single and split layouts and subsequent contact panes.

Project-to-contact navigation goes through the retained window's validated
`openContact` bridge. The owning portal loads Contacts if needed, opens the
contact window, and then closes the source project. Split project panes forward
through their own bridge. Loading failures preserve the source project.

## People windows

A person, a group (a crew), an outside company, a role, a department and People's list windows are one window,
`FirstMatePeople.entityModal` (`apps/people/entity-modal.js`), built on the same two libraries (GP-701): FirstMateWindows
places it (modal by default, docked, floating, full screen, minimized to a bar) and FirstMateWindowShell draws the
two-row header (title, then tabs, with the window's own action buttons at the end of the tab row) and the summary as a
collapsible left column behind the title, remembered in this browser (`fm.people.summaryOpen`). A phone gets it full
screen with the summary at the top of the content, collapsed to who it is. Callers keep the `entityModal.open` contract
and name the title icon (`icon`). Every open and close dispatches `fm:people-entity-open` / `fm:people-entity-close`.
Scheduling's resource buttons open the assignee's People window through the embedded People page, which steps out
of sight once the window is open and closes with it.
A person, group or outside company window (`viewKind` `person`, `group`, `company`) has the
[window view editor](window-view-editor.md): the `+` at the end of its tabs, pins and the person's tab order (GP-703).

## What a project document loads

A project window or docked pane is `portal/index.php` in a frame (`?projectWindow=<token>`, `?projectPane=<token>`).
It shows one project, never the portal around it, so `portal/project-document.php` leaves the portal's own apps out
of it (GP-442): boards and the project list viewer, Settings, People, Scheduling, the studios, the top bar and its
search, the account switcher, onboarding, and page analytics (the Google tag and TikTok Pixel; a window is part of the
page the person opened, not a page view). That is 80 of the portal's 238 scripts and their CSS. Every project
tab app, tray, tour, setup, the navigator, edit mode, app-host, offline, the contact window and the document
widget libraries stay.

- The list is `PORTAL_PROJECT_DOCUMENT_SKIPS`. A script belongs there only if no project tab, tray or library a
  project document keeps uses it. Before adding one, check what it registers (apps, document widgets, route handlers,
  extensions) and which events it answers: the Docs tab's covers went blank when the web and portal widget libraries
  were left out, because they register document widget kinds.
- The parent portal owns what is not about the project: billing and Settings are reached through
  the window bridge (`project-request/app.js`), not loaded in the frame.
- Each left-out tag is replaced by `fmProjectDocumentScript(tag, src)`. A head script decides before any other
  script runs: in a frame the parent accepts (`FirstMateProjectWindows.accepts`, `FirstMateProjectLayout.accepts`) the
  script is only recorded; anywhere else (the URL opened by hand, a stale token) the original tag is written in place,
  in order, and the page is the whole portal again.
- Code in a project document that needs a left-out script loads it with
  `await FirstMateProjectDocument.load(paths)` (each once, by path, any `?v=`): the Reports tab's instant report
  viewer loads `projects/viewer.js` and its 3D libraries this way.
- The service worker never keeps a project document as the person's shell (`RENDER_PARAMS` in `portal/sw.js`); the
  release file set still holds every left-out file, so an offline frame (which gets the stored whole page) has them.
- The spare window (`project-windows.js`) is a project document too, so it boots faster and still opens instantly.

`tests/project-window-load-budget-browser.test.mjs` holds a project document to its script budget, checks that no
script a project tab app lists in the apps manifest is left out, and checks the head script's three cases in Chrome.

## Optional Contact trays

Contacts currently declare no domain trays. Trusted application code can add one:

```js
const unregister = await Portal.modules.contacts.registerTray({
  id: 'example',
  label: 'Example',
  available: ({ contact, orgId }) => canReadExample(contact, orgId),
  mount(node, context) {
    return mountExample(node, context); // synchronous handle with optional destroy()
  }
});
await Portal.modules.contacts.setLayout({ tray: 'example' });
```

Renderers own resource authorization and data access. Layout options grant no
permissions. Tray instances survive switching or hiding; closing or changing
contacts destroys them. `available` is reevaluated for the next contact on open
and on capability changes. Unregistering destroys that tray. AI and notes domain
integration for Contacts can use this contract when implemented.

Validation: `cd public/v1 && node --test tests/window-shell-browser.test.mjs
 tests/window-manager-browser.test.mjs tests/project-trays-browser.test.mjs`.
