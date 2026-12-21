# Window view editor

How a person arranges an entity window (the project window, the contact window, a People window): which of its apps are tabs, and
which buttons show in its top right (GP-336). One library, `public/libraries/window-view-editor/window-view-editor.js`
(`window.FirstMateWindowViewEditor`, loaded by `portal/index.php`), draws it for every window; a window only says
which apps and buttons it has. It is never an access decision: a window lists only the apps the person has
([app experience](app-experience.md)).

## What the person sees

- A thin `+` tab at the end of the tab strip, its name only in its tooltip ("Edit view"). It is never drawn for
  someone who does not arrange their own apps (App experience's `arrange_apps`, off for crew roles, GP-563,
  [app experience](app-experience.md#experience-options)). Otherwise it shows whenever the window has apps or buttons
  to arrange, so a pin, the order or a button can always be changed back; a dot on it
  says something is not shown yet (an app that is not a tab, unpinned or offered and not started, or a button that
  is off).
- Choosing it opens the editor over the open tab, under a grey translucent scrim, as the portal's More apps does.
  The tab stays where it was. Escape, the close button or a click on the scrim closes it; Escape never closes the
  window.
- **Apps**: one tile per app of the window, in the person's tab order. Dragging a tile moves it; letting go saves
  the order and the tabs follow at once. A tile's pin makes the app a tab or takes it off the strip. Choosing a tile opens the app: an unpinned app shows
  as a tab while it is open; an offered app shows its welcome, whose Get Started starts it and its setup, as on its
  tab ([app experience](app-experience.md#offered-apps)). Pills are the tabs' own ("New", "Setup required",
  [project tab guides](project-tab-guides.md)).
- **Top right**: the window's header buttons, each with a switch. The project window's are its trays (Notes, To
  Do, Messages, Activity, Agent, ...), all on by default. A button turned off is not drawn; its tray still opens
  when something asks for it (the agent, a tour). The contact window has the Agent (GP-339), off by default: the person's
  assistant with the open contact as its context (`surface: 'contact'`, `contactId`), in the person's main
  conversation.
- While it is open the tabs themselves move too (GP-387): drag a tab along the strip and let go; the order is
  saved the same way and the tiles follow. Apps that are not tabs keep their places in the order.
- While it is open each tab carries a pin as well, and the window's left column (the project details tray, the
  contact's details) closes for the width; it opens again when the editor closes, if it was open.

## The tab order

The order is the person's. The first time a window is drawn for someone with no order, the order it showed (the
organization's, tabs in use before "New" ones, [project tab guides](project-tab-guides.md)) becomes theirs, so an app
started later keeps its place instead of moving up when it stops being "New". An app the order does not list (new,
or new to this person, as when a role adds the crew tabs) takes its default place among the apps around it: right after
the listed app it follows by default, or first when none comes before it (`sortByOrder`). Only the person changes it, by dragging a tile in the editor or a tab while the editor is open.

## Where the choices live

Personal, in the person's preferences: `window_views` on `/v1/platform/me/preferences`,
`{ project: { pinned, unpinned, header_on, header_off, order }, contact: { ... }, person: { ... }, group: { ... },
company: { ... } }`, lists of ids (a kind the server does not list is refused: add it to `WINDOW_VIEW_KINDS` and
`windowViewsSchema` in `platform/api.ts` first). Pins and buttons
keep only differences from the window's defaults: an app's default is App experience's "Project window tab" option (`show_as_tab`;
every other app is a tab), a button's default is the window's (project trays on unless App experience's `project_button_<id>` option says
otherwise, `headerDefault`; the contact Agent off).
A PATCH replaces only the lists it names. The editor shows a choice at once, saves it, and puts it back if the save
fails; other frames (the project window is its own frame) hear it on the `fm-window-views` broadcast channel and
redraw.

## A window's part

`FirstMateWindowViewEditor.create({ kind, strip, cover, apps, header, onOpenApp, onChange, onToggle, title })`:
`strip()` is the tab strip (tabs are `[data-tab]` buttons), `cover()` the content the editor covers, `apps()` and
`header()` the lists, `onToggle(open)` closes and reopens the left column. The window asks
`FirstMateWindowViewEditor.pinned(kind, appId, default)` when it draws its tabs and calls `sync()` after drawing them
(the project window through `ProjectViewer`'s `onRender`). Project: `projectModalAppIsTab` and
`syncProjectViewEditor` in `apps/project-request/app.js`, buttons in `project-trays/project-trays.js` `renderTabs`.
Contact: `contactViewPinned` and `ensureContactViewEditor` in `apps/contacts/modal.js`.
People (GP-703): `FirstMatePeople.entityModal.open({ viewKind })` in `apps/people/entity-modal.js` (`syncViewTabs`,
`ensureViewEditor`); a person window is kind `person` (`users-page.js`), a group or crew `group` (`groups-page.js`), an
outside company `company` (`companies-page.js`), app ids `<kind>.<tab id>`, every tab pinned by default and no top-right
buttons. Roles and departments pass no `viewKind` and keep fixed tabs. Tabs stay what their `needs` gates allow.

Run `node --test tests/window-view-editor.test.mjs` and the `window view editor` test in
`public/v1/tests/capabilities.test.ts` for changes here.
