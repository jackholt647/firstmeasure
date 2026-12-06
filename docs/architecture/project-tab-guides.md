# Project tab guides: pills, order and first-open tutorials

What a project window's tab strip shows beside App experience
([app experience](app-experience.md)). App experience decides whether someone
has a tab; nothing here hides or shows one.

## Organization data: order and pills

`project_tabs` in the organization's global data, returned with the app-flag
state (`GET /organizations/:org/app-flags`, `project_tabs`) and written by an
operator with `PUT /organizations/:org/app-flags { project_tabs }`
(`normalizeProjectTabsInput` in `platform/app_flags.ts`). Like `app_placements`
it is not writable through `/global`.

```json
{ "order": ["project.map", "project.measurements", "project.photos"],
  "pills": { "project.photos": "new", "project.docs": "coming_soon" } }
```

- `order`: project tab app ids. Listed tabs keep that order; a tab the list does
  not name (one a role adds, like the field app's tabs) keeps its default place
  among them: right after the listed tab it follows by default, or first when
  none comes before it. This orders tabs within their
  use: tabs in use come first, then tabs with "Setup required", then tabs not
  started yet ("New"), then "Coming soon" (a pill here or a tab-promos
  `promoBadge`), on desktop and phone alike (FM-502; the left column does the
  same since FM-479). A "New" tab moves to its place once the person opens it.
  This is the order a person's window first shows; from then on the person's
  own order ([window view editor](window-view-editor.md), GP-336) holds, so a
  tab started later keeps its place.
- `pills`: `new` shows "New" until the person first opens the tab;
  `coming_soon` always shows "Coming soon". The tab-promos replacements
  (`apps/tab-promos/project.js`) keep their own `promoBadge`.

Two pills come from state, not from this list: an offered app always shows
"New", and an app whose required setup is unfinished shows "Setup required"
(kind `setup`) once the person has launched it, on project tabs and left-column
links alike ([app experience](app-experience.md#offered-apps)). Until then (an
app switched on without an offer, as in an instant full org) it shows "New"
(FM-469). Get Started on its welcome (`launch(appId, setupKey)`) or opening it
launches it.

Whether a view is a tab at all is App experience (the "Project window tab"
option, `show_as_tab`), under the person's own pins from the
[window view editor](window-view-editor.md) (the `+` at the end of the tabs). The window opens on the first tab in this order unless
Overview is a tab or the person has a default home view.

A configuration sets it as data (`settings.project_tabs`); see
the `sandbox_configuration` library entry `swf_mvp_platform`.

## Personal: what a person has opened

`seen_tabs` on `/me/preferences`: app ids whose "New" pill the person cleared
by opening the tab. Only tabs carrying a `new` pill are recorded, so a pill
added later still shows to everyone. Launching an app with an unfinished
required setup records its id and `setup:<switch>`, so every app waiting on the
same setup (Money's tab and Financials) says "Setup required" together.

## Browser

`public/libraries/tab-guides/tab-guides.js` (`window.FirstMateTabGuides`,
loaded by `portal/index.php`): `order(apps)`, `pill(appId)` and
`opened({ appId, tabId, container, isActive })`, which the project window
(`apps/project-request/app.js`, `syncProjectModalAppActivation`) calls when a
tab becomes active; it returns true when a pill cleared so the host redraws its
tabs. `ProjectViewer.renderTabs` (`portal/scripts/project_viewer.js`) draws a
tab's `badge` with `badgeKind` (`pv-tab-badge--new`, `--coming_soon`); on
icon-only tabs and phone tab strips the pill becomes a round badge on the
icon's corner: a star for New, "!" for Setup required (the words stay in the
button's `aria-label`).

A tab's label is terminology: the Project tab is `scope.project_tab`, renamed
per organization in the `variable_mappings` branch module
(`labels.scope.project_tab`).

## First-open tutorials (minimal hook, to be replaced)

A separate guided-experience library will replace this. Everything
tutorial-specific is listed here so it can absorb or remove it:

- In `tab-guides.js`: `registerTutorial`, `tutorialFor`, `play`, `replay`,
  `hasSeenTutorial`, `tutorials`, the internal `normalizeTutorial`, `engine`,
  `syncHelp` (the `.fm-tab-help` replay button) and the tutorial branch of
  `opened`.
- The `seen_tutorials` preference (`/me/preferences`, `SEEN_ID_PATTERN` in
  `platform/api.ts`, shared with `seen_tabs`).
- `Tutorial.run(steps, { onEnd })` and the step tooltip in
  `apps/tutorial/app.js` (z-index above the project window, `data-fmr-ignore`).
- A tab may also declare `tutorial` on its app entry.

Format: `{ id, tab: <app id>, steps: [{ target, title, text, placement }] }`.
It plays the first time the person opens the tab, is remembered by `id` once a
step has shown (change the id to play it again for everyone), and the help
button replays it. No tab ships a tutorial.

## Tests

`tests/tab-guides-browser.test.mjs`, the app-flag and preference cases in
`tests/capabilities.test.ts`, and `tests/signup-sandbox-mvp-platform.test.ts`.
