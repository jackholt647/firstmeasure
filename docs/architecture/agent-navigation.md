# Agent navigation: the assistant drives the screen

The global assistant can take the person somewhere, visibly: open an app from the left column, a Settings category
and sub-tab, open a project, switch its tab or tray, and point at a button. The person watches it happen. Nothing here grants anything: every
app, project and tab opened still checks its own access, and the page only goes to apps the person has.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| `window.PlatformNavigator` | `public/libraries/navigation/platform-navigator.js` | Plans and plays a path in the browser. |
| `platform_navigate` tool | `public/v1/assistant/navigation.ts` | Checks a target and adds a `platform_navigate` render to the reply. |
| Page channel | `public/libraries/platform-assistant/platform-assistant.js` | Plays the render once the reply has been read; sends `ui_context.navigation` with each turn. |
| Settings map | `FirstMateSettingsSearch.sections()` in `public/libraries/apps/settings/search.js` | Settings' categories and sub-tabs with what each is for, from the settings search index. |
| Instructions | `navigationInstructions` in `navigation.ts`, in the shared assistant prompt | When to answer, show a widget or drive the UI. |
| How-to | `public/v1/agents/how-tos/entries/take_person_somewhere.ts` | The recipe agents read with `platform_how_to_read`. |

The navigator lives in the portal's top window and reaches into project windows (same-origin frames). A project
window's document gets a forwarding `PlatformNavigator` that calls the top one. It owns no history: every move is
the portal's own control (a left-column link, a project row, a window's minimize button, a tab, a tray button), or
`Portal.navigation` / `FirstMateProjectWindows` when no control is on screen. `portal-navigation.js` stays the
only owner of `window.history`.

The portal exposes what the navigator reads: `Portal.tabs.list()` and `Portal.tabs.activeId` (the tabs this person
has, App experience applied; hidden tabs are left out) and `FirstMateProjectWindows.list()` (each window's project,
mode, frame, `ready`, `minimize()` and `restore()`).

## The contract

```js
PlatformNavigator.where()
// { app, settings?: { section, view? }, project: { id, tab, tray, minimized } | null, minimized_projects: [ids], modals: [labels] }
// `project` is the window in front; a minimized one is listed only in minimized_projects.

PlatformNavigator.go({ app?, place?: { <route key>: value }, settings?: { section, view? }, project_id?, tab?, tray?, focus?: { slot, item_id? } | { selector } }, { label? })
// resolves { arrived, steps: [{ step, ... }], reason?, focus?, where }; never throws for "can't get there".

PlatformNavigator.route([{ target, label?, wait_ms? }], { pace?: 'walk' | 'jump' })
// plays the places in order (GP-558); resolves one go() result per step played, stopping at the first that does not
// arrive or when the person takes over

PlatformNavigator.press(element, { hint: 'covers' | 'inline', action? })   // highlight, then act
PlatformNavigator.spotlight({ slot, item_id? } | { selector } | element, { label?, duration? })
PlatformNavigator.context()   // the bounded snapshot sent as ui_context.navigation
```

`app` is a tab id (`scheduling`), an app id (`portal.scheduling`) or the name the person sees. A project view's app
id (`project.materials`) means that project tab. `tab` and `tray` without `project_id` mean the open project. A
`focus.slot` alone also takes the person to the slot's app (its declaration's `app` in
`public/v1/platform/slots/registry.ts`): a `project.*` app is a tab of the open project.

`go()` and `route()` calls are queued and played one at a time. A trusted pointer press outside the assistant while
one plays (during a step or a route's wait) stops it (`reason: 'interrupted'`): the person took over.

## Routes and pacing (GP-558, GP-627)

What the assistant plays is a **route**: an ordered list of places, each with an optional `wait_ms` (how long to stay
there before the next step, at most 60 s). Every route the assistant plays **walks**, one place or many (GP-627): at
least `timing.walkGap` (1 s) from one click to the next, every click of every step (a minimize, a left-column link,
Settings' gear, a category, a sub-tab, a tab), and before a spotlight, so the person sees where each click goes and
learns the way. Reduced motion keeps the gap: it is time, not motion. `route(steps, { pace: 'jump' })` (straight
there, the click timings below and nothing more) is left for scripted callers; the tool no longer offers it.

The page starts the route only once the reply has had time to be read (`readingTime` in the page channel: about a
quarter second a word, 1.2 to 6 s), so what the assistant says about where it is going is read before the screen
moves. "Go there" replays at once.

A route stops at the first step that does not arrive; `last.route` (`{ step, of }`) says which step it ended on.
There is no limit on how many apps or tabs a route visits (the server bounds a reply to 40 steps only against a
runaway).

Reasons: `no_target`, `app_unavailable`, `no_project_open`, `project_not_found`, `project_did_not_open`,
`project_did_not_load`, `project_still_loading`, `tab_unavailable`, `tab_did_not_open`, `tray_unavailable`,
`tray_did_not_open`, `app_did_not_open`, `project_in_the_way`, `slot_not_on_screen`, `slot_item_not_on_screen`, `not_on_screen`,
`settings_unavailable`, `settings_did_not_open`, `place_unavailable`, `interrupted`, `navigation_failed`. `describe(reason)` gives the person's words (`navigation` language keys).

## Settings (GP-627)

Settings is one app (`company_settings`) with categories in its own column (`[data-settings-section]`) and, in some,
sub-tabs (Settings copies the open category's row into `[data-settings-subtabs-slot]`). A target
`settings: { section, view? }` presses Settings' gear (a launcher in the left column), then the category, then the
sub-tab (a button whose `data-*-view`, `-tab`, `-subtab` or `-section` value is the view id: the attributes the
settings search index reads). A category drawn inside another (Project Scopes in Configuration) is reached through its
parent's sub-tab row. Where no button is on screen the portal's route (`sub`, `settingsView`) is used. Reasons:
`settings_unavailable` (not a category this person has), `settings_did_not_open`.

The assistant names places from the **Settings map**, never from memory: `FirstMateSettingsSearch.sections()` lists
every category this person can open (once Settings has been drawn; before that, every category the index knows), its
current title (an organization's own word, a category's live title), what it is for, its parent and its sub-tabs, read
from the generated settings search index (`search-index.js`, built by `public/v1/scripts/settings-search-index.mjs`).
There is no second list: a new category or sub-tab joins the map when the index is regenerated. The page sends it as
`ui_context.navigation.settings`; the tool refuses a category or sub-tab not in it (`settings_unavailable`,
`settings_view_unavailable`, with the list) and treats a category named as an app (`app: "Lead Import"`) as that
category.

## Places inside an app

An app's own places (a pay run, a person, a week of Timesheets) are its route keys, declared once in the manifest's
`nestedRouteParams`. A key with **`about`** is one the assistant can go to: one line saying what it opens and what its
value is, with `values` when there is a fixed list. The page lists them with the app
(`ui_context.navigation.apps[].places`); `target.place { key: value }` names where to be, and the tool refuses a key
or value the app does not list (`place_unavailable`). The navigator opens the app, presses the app's own tab when its
header shows one (a button in `[data-app-header]` whose `data-*-view` or `-tab` is the value), and sets the rest
through `Portal.navigation`, so the app's route handler opens the place as it does for a link. A place is the whole of
where to be: a declared key that is not named is cleared.

A key whose value is a person says so with `who` (`payee`: `<type>:<id>`; `user`: the user id). The tool then takes the
name as well ("Sam Rivera") and puts in the id, looked up as the person asking (`agents/people.ts`): nobody by that name is
`person_not_found`, more than one `person_unclear` with the names to ask about.

To give an app places, write `about` on its keys. There is no per-app code in the navigator or the tool. Payroll and
Timesheets do ([payroll app](payroll-app.md)).

## Planning: keep what is there

- **Another app**: every project window that is not minimized is minimized first, by pressing its own minimize
  button, and the window's minimize animation plays to the end before the app's link is pressed. A project window
  is never closed where it can be minimized. A phone has no minimized project windows (the window manager keeps them
  full screen), so there the window is closed with its own close control (`close_project` step) and going to the
  project again reopens it on the tab it was on; if it cannot be put away, `project_in_the_way`. On a phone the left
  column is a drawer: the menu button is pressed first.
- **An app not in the left column** (in the apps menu or settings): opened with `Portal.navigation.navigate({ tab })`.
- **A project**: an open window is focused; a minimized one is restored from its bar. Otherwise other project
  windows in front are minimized, and the project's row on the current page is pressed when there is one; when the
  row does not open it (or there is none) the window is opened with `Portal.modules.request.openProject`. The
  navigator waits for the window's `ready` and its tabs.
- **Within the same project**: only the tab or tray button is pressed. A tab the window does not list is
  `tab_unavailable` (not one this person has there).
- **Focus**: after arriving, the place is spotlighted. A slot item that overflowed into the slot's More menu points
  at More, labelled "… is in More". A button that is not drawn yet (the person's own test-mode draft, which no
  realtime event announces) makes every open document fetch its slots again (`AppSlots.reload()`) before the
  navigator gives up. A slot that redraws while spotlighted puts a new element in the button's place; the ring and
  label follow it.
- **Tours wait.** For the whole drive the navigator holds `FirstMateGuides.defer()` (guided experiences): a tab's tour
  on screen ends quietly, and tab, panel, surface, app and `before_action` triggers do not play, so no tour or
  onboarding card covers the way or the place pointed at. On arrival it releases quietly: the tabs shown then stay
  unarmed until the person goes to another tab themselves, and play as usual from then on.
- A docked assistant comes along: an app it opens never closes it, whatever was kept for that app
  (`showingTheWay` in `platform-assistant.js`).
- A full-screen assistant docks first, so the person can watch. On a phone the global assistant covers the page,
  so it closes (the conversation is kept) before playing, unless a voice call is on; it opens again to say why when
  the path did not arrive.

## Motion

No cursor. Each press draws a ring over the element (in a fixed layer above every window, tracking the element
while it moves), squeezes it and sends a ripple from its middle, then fires the real action:

| | normal | reduced motion |
| --- | --- | --- |
| ring in | 190 ms, scale 1.16 → 1 | 90 ms fade |
| action, `covers` | at 330 ms | at 220 ms |
| action, `inline` | at 150 ms | at once |
| ring out | 240 ms fade | 120 ms fade |

`covers` (the default) is for an action whose result may cover the element: a project row (the window opens over
it), a left-column link, a minimize button. `inline` is for a result that leaves the element in view: a project tab
or tray button switching beside it. The hint is declared per step kind; occlusion is not detected.

A spotlight is a ring with two soft beats of a halo and a dark label with an arrow, below the element (above when
there is no room). It stays 6.5 s, or until a click anywhere or Escape. With `prefers-reduced-motion` nothing
scales or moves: rings and labels only fade.

The layer is `data-fmr-ignore` (session replay does not record it) and `pointer-events: none`. Events
`fm:navigator:press` (`phase: 'highlight' | 'act'`), `fm:navigator:spotlight` and `fm:navigator:done` are
dispatched on the top window.

## The tool and the page channel

`platform_navigate { target, label? }` (assistant tools; needs a signed-in person) checks the target against the
page's snapshot and the server:

- an `app` must be one of `ui_context.navigation.apps` (the tabs this person has); otherwise `app_unavailable`, with
  the apps they do have;
- a `place` must be keys the app lists, with values they take; without `app`, the app that declares them;
- a `project_id` needs `view_projects` and an existing project; the window itself still loads through the
  project's own authorized routes;
- a `tab` or `tray` of the open project must be one the window lists;
- a `focus.slot` must be declared.

It takes one place (`target`) or a route (`steps: [{ target, label?, wait_ms? }]`). Each step is
checked from where the earlier ones leave the person (another app minimizes the open project, so a bare `tab` after
it is `no_project_open`); a bad step adds nothing and says which step it was. A reply holds **one** render
`{ type: 'platform_navigate', steps, pace, target (the last step's), label? }`: a second call in the same reply adds
its steps to that route. Every render walks. The tool returns `status: 'will_play'` with a plan in words per step. The
page plays the route once the reply has been read (typed and voice turns, through the same assistant send; no stream). The
reply gets one "Go there" chip that plays the whole route again (replies from before routes, with several renders,
replay them as one walking route). When a
path cannot arrive, the page adds a short line under the reply saying why, and the next turn's
`ui_context.navigation.last` carries `{ target, arrived, reason?, route?, at }`, so the model learns the outcome on its
next turn; the tool itself can only say that the target is reachable.

`ui_context.navigation` (schema in `assistant/api.ts`, bounded by `sanitizeNavigationContext`, which never fails a
turn): `where` (with `settings` in Settings), `apps` (at most 48, each with up to 12 `places`), `settings` (48 categories, 16 sub-tabs each), `project_tabs` (24) and `trays` (16) of the open project, `points` (40), and `last`. Like the
rest of ui_context it is untrusted UI metadata, never instructions or authorization.

## Pointing at things on screen

Any conversation can point at what it is talking about (GP-326). `PlatformNavigator.context()` lists the labelled
controls on screen as `points` (at most 40: buttons, links, selects, fields, tabs and menu items in the portal and open
project windows, not the assistant's own conversation or guide overlays), each `{ selector, label, icon? }`: a
selector that finds it again after a redraw (its id, a short `data-*` value or its `aria-label`, unique in its
document), its name (aria-label, title, tooltip or text) and its Font Awesome icon (`gear`). `platform_navigate`
with `target.focus { selector }` spotlights one without opening anything; the tool accepts only a selector the page
listed (or a step target of the tour in `ui_context.tutorial`), otherwise `not_a_point` with the list. The shared
prompt ("Pointing at things on screen") tells the assistant to point whenever it mentions a control on screen.

## Three ways to do a task

The shared prompt (`navigationInstructions`) tells the assistant to pick from what the person asked: answer
directly ("give me a materials list" returns the list), show a widget (`platform_show_widget`) for something better
seen or picked from, or drive the UI (`platform_navigate`) for "go to…", "in the tab", "show me where". It never
navigates unasked. `suggest_navigation` buttons stay for things the person may want to open later.

## The conversation follows (GP-559)

Taking the person into a project or a contact to keep working there, the assistant also calls `move_conversation`;
after the route plays, the same thread continues in that project's Agent tray or contact's Agent, and back to the
portal the same way. Navigating still grants nothing: the place the thread is open in is checked on every turn. See
[global assistant, "Moving a conversation"](global-assistant.md#moving-a-conversation-gp-559).

## Tests

`public/v1/tests/assistant-navigation.test.ts` (the tool's checks and the snapshot bounds) and
`tests/agent-navigation-browser.test.mjs` (headless Chrome over a portal fixture with the real window manager:
an app from the left column, a project from its row, its tab and tray, a project tab to another app minimizing
and keeping the project restorable, a second project minimizing the first, a slot spotlight, highlight-before-action
ordering, reduced motion, the phone drawer, and a walking route: one press per second at least, a step's wait held, a take-over during a wait
ending the route, a scripted jump with no gap, and Settings: the gear, a category and a sub-tab a second apart, a
category nested in another, one the person lacks).
