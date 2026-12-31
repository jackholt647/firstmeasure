# Dashboards

A dashboard is a list of widgets drawn on a 12-column grid. There is **one renderer**,
`public/libraries/platform-dashboard/dashboard.js` (`window.FirstMateDashboard`), and every dashboard in the
platform uses it: the CRM overview ([crm-overview.md](crm-overview.md)) and Stats. Every **kind** (what a widget
draws) is in one shared pool and may sit on every dashboard (below, "The pool and scope"); a host declares the scope it
provides and owns its data and its saving; the library owns the layout, the height, minimize, the
⋯ menu, the settings panel, edit mode and the widget library. Do not write a second layout engine, grid, drag code
or widget menu in an app: add a kind, or extend the library.

[Platform widgets](platform-widgets.md) are a different thing: versioned content units with their own catalog,
publication data and agent display (`platform_show_widget`). The `platform_widget` kind mounts one on a dashboard
(below); the dashboard does not replace that runtime.

## The pool and scope

**One pool.** `public/libraries/platform-dashboard/pool.json` declares every kind once: its family's files, its picker
group and its scope. The browser's `FirstMateDashboard.pool` and the assistant's tools (`v1/platform/dashboards/pool.ts`,
which refuses to start on a malformed declaration) read the same file. A kind's file registers its drawing with
`FirstMateDashboard.pool.register(kind, def)`; a dashboard that draws a widget whose kind is not registered yet loads
its family's files (through the apps runtime on the portal: content versions, language namespace) and shows
"Loading…" until it registers. Kind ids are platform-wide. Families today: `crm` (pipeline, schedule, summary, list,
automations, map, tiles, board, attention, lead_sources, lead_funnel, workload), `stats` (kpi, progress, line, area, bar, stacked_bar, donut, table, leaderboard, funnel, heatmap),
`platform` (`platform_widget`, in dashboard.js), `feed` (photos, activity, team_posts: [feed views](feed-views.md#widgets))
and `presentations` (what presentations did: [presentation visuals](presentation-visuals.md#what-is-recorded)).

**Scope** is declared, never inferred from tags. The vocabulary (`FirstMateDashboard.SCOPES`, pool.json `scopes`; extend
it only by adding to it):

| scope | value |
|---|---|
| `organization` | the organization id; every dashboard provides it and every widget gets it |
| `branch` | a branch id |
| `period` | a period preset (`this_month`, `last_12_months`…) or `{ from, through }` (`YYYY-MM-DD`); a day is a range of one day |
| `project` | a project id |
| `contact` | a contact id |
| `assignee` | a user, crew or company id (who the work is assigned to) |
| `crm_view` | a saved CRM view id |

- A **dashboard** provides scope: `mount(el, { scope: () => ({ organization, crm_view }) })` (values; `provides: [...]`
  when a scope is provided but may be empty). CRM overview: organization, crm_view. Stats: organization, period.
- A kind whose numbers are a published read names it in pool.json (`read: "crm.attention"`): `dashboard_show_widget`
  then returns those figures with the widget, so the assistant never counts for itself.
- A **kind** declares in pool.json what it `takes` from the dashboard, what it `needs` (cannot draw without), and `own`:
  where a widget carries its own value instead (`{ "crm_view": "options.view_id" }`, `{ "period": "time_preset" }`).
- **Resolving** (`FirstMateDashboard.resolveScope(decl, widget, hostScope)`, the same in `pool.ts`): organization,
  then the host's values for what the kind takes, then the widget's own values; the widget's options win. ctx gets
  `scope`, `scopeFrom` (`host` or `own` per scope), `scopeMissing` and `hostScope`. A widget missing something it
  needs shows the standard "Not connected yet" placeholder with its settings, unless its `unbound` says otherwise.
  Stats' rule is this rule: a chart without `time_preset` follows the dashboard's period, one with it keeps its own.
- **The picker** (Add widgets) offers a kind only when it takes at least one scope the dashboard provides
  (organization does not count) and needs nothing the dashboard lacks (`FirstMateDashboard.offers`). Groups (Sales,
  Production, Money, Charts, Content; keys `dash_group_<id>`) only arrange the cards. A host's explicit `library` list
  overrides the filter; hosts on the pool do not pass one.
- **Host-bound kinds.** A kind that draws with something only certain hosts give it beyond scope (the day window's
  numbers need the schedule it has loaded) lists them: `hosts: ['schedule_day']` in pool.json. Only a dashboard
  mounted with one of those `host` ids offers it; elsewhere it is still legal and draws its own placeholder. Host ids
  today: `crm` (CRM overview), `stats` (Stats), `schedule_day` (the day window); the assistant's hosts use the same.
  A kind about the whole company (Payroll's next pay run, Financials' Owed to us) lists the hosts it belongs on; they
  offer it whether or not they give what else it can take (a branch), as long as they give what it `needs`.
- **Not for this person.** A registered kind's `available()` returning false leaves it out of the picker (its app is off
  or not theirs). A tile already placed still draws, and says so itself; a host whose layouts many people open (a CRM
  view) passes `sharedLayout: true`, and then the tile is left out for that person and kept in what is saved.
- **Placement**: any kind is legal on any dashboard. The library draws, moves, resizes and removes a kind the picker
  would not have offered exactly like any other; the hosts' saves keep it (a CRM view keeps a stats chart's fields, a
  Stats view keeps a pipeline's options).
- **Away from its own host** a kind gets its own data: a Stats chart queries its metric with the scope's period (a
  range works) and branch (a `branch_id` filter); a CRM kind reads the view it names (`viewSource` in overview.js).
- A kind's own labels use its `L` when it gives one (`def.L`, e.g. the CRM's `crm` namespace); the library's own
  (`dash_*`) stay the host's.

**Adding a kind**: add it (and its family's files if new) to pool.json with `family, group, title, takes, needs, own,
about` (`about` is the assistant's line), then `pool.register` its drawing in that file. **Adding a host**: provide
`scope`, and give the assistant's tools an adapter (`DashboardHost` in `v1/platform/dashboards/tools.ts`: provides,
list, read, write through the host's own save path, who may).

**`platform_widget`** mounts a [platform widget](platform-widgets.md) by `options.widget` (`"id@version"`) and
`options.config`. Its target is its scope: the project when it has one (the dashboard's, or its own
`options.project_id`) and the catalog entry takes projects, else the organization. A catalog entry's `scopeConfig`
fills configuration from the dashboard's scope, `{ <config key>: "<scope>" | "period.day" | "period.from" |
"period.through" }` (`period.day` only when the period is one day); the widget's own `options.config` wins, and a value
the scope cannot give shows "Not connected yet". A path ending in `?` (`"period.from?"`) is optional: used when the
dashboard has it, and nothing is missing without it. It mounts with the host's context (`ctx.hostContext`, what the host
has loaded) under `surface: 'dashboard'`; when only its configuration changes (the day window moves to another day) it
is updated in place (`configure`, then `refresh` with the new context), never mounted again. Its settings list catalog
entries whose `surfaces` include `dashboard`, whose `targets` fit what the dashboard gives, whose `scopeConfig` the
scope fills and, when they list `hosts`, that include this dashboard's.

An entry people should find by its name asks for a card of its own in "Add widgets": `"dashboard": { "group": "production",
"span"?: 12 }` (a group of pool.json). It is offered where it fits, unless the dashboard has a kind of that title; the rest are
chosen in the general Widget card.

Three more catalog fields make a platform widget a full tile, with no kind of its own:
- **Size.** The widget's context has `onSize({ preferred, min })`. A widget that calls it with what its content can use
  and the least it needs (from its content alone, never from the height it was given) is sized by that, and the
  dashboard lays out again only when the values change. One that never calls it keeps the kind's height; an entry with
  `sizing.mode: "content"` is a natural-height row.
- **Menu.** `"menu": [{ id, label, labelKey?, icon }]` adds items to the tile's ⋯ menu. They are data: running one
  calls the renderer's `action(id, { anchor })` (the runtime handle's `action`).
- **Settings.** `"settings": [{ key, type: "multi" | "select" | "text", label, labelKey?, choicesFrom?, choices? }]` adds fields
  that write `options.config.<key>`. `choicesFrom` names a value or function in the host's context (`"day.statChoices"`)
  that gives `[{ value | id, label }]`; without it, the choices are the `configSchema` enum.

The tile's title and icon are the entry's `title` and `icon`.

## The definition

```js
{ widgets: [{ id, kind, span, style, minimized, title, options, ...hostFields }] }
```

- `id` stable for the life of the widget (the library makes one for a widget it adds; `newId(list)` overrides).
  Changing a widget's kind or style keeps its id.
- `span` columns, 1..12. `"full"` and `"half"` (views saved before columns) are read as 12 and 6
  (`FirstMateDashboard.span(value)`). Stats' sizes are sm 3, md 6, lg 12, xl 12 (`stats/layout.ts` `SIZE_SPANS`; lg always drew full width).
- `style` one of the kind's styles; unknown falls back to the kind's default.
- `minimized` the header bar only, with the kind's key number and a restore chevron.
- `title` optional; shown instead of the kind's title.
- `options` and any other field belong to the host (`metric`, `metrics`, `time_preset`, `format`, `goal`...). The
  library never drops or changes a field it does not know: every change hands back the whole widget.

Layout is the order of the list plus each widget's `span` and `minimized`.

## Kinds

```js
FirstMateDashboard.pool.register('summary', {   // declared in pool.json first
  L,                        // optional: the kind's own text function (its language namespace)
  title, icon,              // a string or (L) => string; a Font Awesome class
  description,              // a line on the library card
  thumbnail,                // an SVG string, or (style, L) => SVG string, for the library card
  styles: [{ id, label }], defaultStyle,
  span: 6, minSpan: 3,      // the width a new one gets; the narrowest it may be
  height: { grow: 1, min: 120 }, // none: natural height. grow: shares the height by this weight above min
  key: (ctx) => '12 in this view',          // shown when minimized
  settings,                 // fields (below), or (widget, ctx) => fields, or { render(el, widget, apply) }
  unbound: (widget, ctx) => null | { icon, title, text, action: { label, icon, run } },
  create: ({ kind, style }) => ({ ...extra fields for a new widget }),
  mount(host, ctx) { ...; return handle; }
});
pool.onChange(fn); pool.get(kind); pool.list(); pool.load(kinds); pool.offered(provides); pool.declaration(kind);
```

`FirstMateDashboard.registry()` still makes a private registry with the same API, for the library's own tests.

A kind registered after the dashboard is drawn (a lazily loaded file) is picked up: its tiles show "Loading…"
until then.

**mount(host, ctx)** draws into `host` (the tile body) and returns a handle:

| handle | called when |
|---|---|
| `update(ctx)` | the dashboard is drawn again with the widget still there (new data, a setting changed). Patch, never redraw: same layout must not recreate DOM ([incremental refresh](incremental-refresh.md)). |
| `resize({ width, height })` | the body's width changed (charts drawn at a pixel width redraw here) |
| `preferredHeight()` | optional: the most height the content can use; the row gets this first |
| `minHeight()` | optional: the least its compact layout needs; raises the row's minimum |
| `destroy()` | the widget is removed, its kind or style changes, or the dashboard is destroyed |

A new style mounts the kind again; anything else goes through `update`.

**ctx**: `widget` (the whole widget), `id`, `kind`, `style`, `span` (a number), `options`, `width`, `size`,
`head` (an element in the header row, before the ⋯ menu, for the kind's own controls: a period button, a goal
chip), `L`, `esc`, `editing`, `relayout()` (the handle's wanted heights changed), `change(patch)` (merge fields
into the widget and save, for a kind's own controls), `placeholder(spec)` (draw the standard empty state), and
whatever the host's `context(widget)` returns (data, ids, callbacks).

What a widget reports through `preferredHeight`/`minHeight` must not depend on the height it was given or on its
own scrollbars, or the two chase each other. Passes asked for by widgets alone that undo each other (A, B, A within
1.5 s) are held and the root gets `data-fmd-held`.

## Settings

Fields are drawn by the library; every change is applied at once through `onChange` (the host's unsaved bar or
save takes it from there) and the panel stays open:

```js
settings: { fields: [
  { key: 'title', type: 'text', label: 'Title' },
  { key: 'format', type: 'select', label: 'Format', options: [{ value, label }] },
  { key: 'goal', type: 'number', label: 'Goal' },
  { key: 'options.compare', type: 'toggle', label: 'Compare with last period' },
  { key: 'options.stats', type: 'list', label: 'Show', choices: [{ value, label, default }] } // pick and order
] }
```

`key` is a path into the widget. A `list` stores the chosen values in order (unchosen ones with `default: false` start
off). A kind that needs more draws its own form with `settings.render(el, widget, apply)` and calls
`apply(nextWidget)`.

## Not set up

`unbound(widget, ctx)` returning a spec makes the tile show the standard placeholder instead of mounting: an icon,
a title, a line and one button whose `run` the host supplies (Stats: "Ask the assistant to set this up", opening
the assistant prefilled with the widget id). `FirstMateDashboard.placeholder(el, spec)` draws the same anywhere, so
empty states look alike everywhere.

## Mounting

```js
const dash = FirstMateDashboard.mount(element, {
  scope: () => ({ organization: orgId, period: 'this_month' }), // what this dashboard provides (above)
  kinds,                         // optional: a private registry (the library's tests); default the shared pool
  widgets: () => view.widgets,   // read on every draw
  onChange(nextWidgets, { action }) { /* save or draft, then */ dash.update(); },
  context: (widget) => ({ data, orgId, ... }), // merged into ctx, and whole as ctx.hostContext
  frame: () => scrollingArea,    // optional: the rows share its height (below); none: natural heights
  L,                             // (key, fallback, vars) => text; new keys are dash_*
  readOnly: false,               // no menu, no edit mode
  single: false,                 // one widget as the whole page (the CRM's pipeline layout, GP-717): no card or
                                 // title, no size, minimize, move, remove or edit mode; style, choices and settings stay
  host: 'stats',                 // its id: kinds and catalog entries that list hosts are offered only on those
  library: ['kpi', 'line'],      // optional, overrides the scope filter (default: what fits the scope)
  max: 24, newId(list), className, onEdit(on)
});
dash.update();          // draw again from widgets() (data arrived, the host saved): patches, never rebuilds
dash.edit(true|false);  dash.editing();
dash.openLibrary({ index, mode: 'row' | 'beside', row });  dash.openSettings(id);
dash.tile(id);          // { el, body, handle }
dash.relayout(); dash.band(); dash.destroy();
```

`onChange` actions: `move`, `resize`, `add`, `remove`, `style`, `minimize`, `restore`, `settings`, `widget`.

**One tile on its own** (a chat message): `FirstMateDashboard.tile(element, { kind: pool.get(k), widget, scope, context, L })`
draws the same chrome with no menu or edit controls and returns `{ update(widget, context), destroy() }`.

## Rows, widths and height

- Widgets join a row while their spans fit in 12. A row whose spans add up to less is stretched in proportion, so
  a removed neighbour's room goes to the others.
- Bands follow the dashboard's own width (never the screen's): at 620 px or less every widget is full width; up
  to 900 px nothing is narrower than half.
- With a `frame`, rows share its height: a natural row (no growing kind, or every widget minimized) is its content's
  height; a growing row gets its minimum (the kind's, or the handle's `minHeight`), then what `preferredHeight` says
  it can use, then the rest by weight. When the minimums do not fit, or the panel is stacked, heights are natural
  and the page scrolls. While a drag or resize is in progress the rows keep their heights.
- Not filling, a growing widget that shares its row has its own height (`--fmd-h`, at least 176 px or the kind's
  min) and scrolls inside, so a neighbour never stretches it.

## Edit mode

`edit(true)` (or "Edit layout" in a widget's menu) outlines the widgets and shows a bar with Add widget and Done.

- **Move**: drag the grip; the others ease into place (FLIP) and a dashed box shows where it lands. Arrow keys on
  the grip move it one place.
- **Insert**: hovering between rows or beside a widget shows a line with a "+"; it opens the library for that place.
  Beside a widget, the row's widths make room; a new row of several shares it equally.
- **Resize**: drag a widget's right edge; it snaps to 3, 4, 6, 8, 9 and 12 when near, shows "n / 12", and the row's
  neighbour (the right one, else the left) gives or takes the difference. Left and right arrows on the edge step
  between those stops.
- **Remove**: the × on the tile. **Done** or Escape ends it.

The **widget library** shows a card per kind with its thumbnail, description and styles (choosing a style picks
the card and updates its thumbnail). Several can be picked and added at once; new widgets animate in.

The ⋯ menu offers Style, Size, Minimize/Restore, Settings…, Move up/down, Edit layout and Remove, in and out of
edit mode. A kind adds its own items with `menu` (a list, or `menu(widget, ctx)` returning one) of
`{ icon, label, run(anchor, ctx) }`, shown after Settings…; `run` gets the ⋯ button to open a popover from (the
CRM pipeline's Legend). A kind's own one-of-a-few choice is a section of the menu like Style and Size, not a
Settings… field: `choices` (a list, or `choices(widget, ctx)`) of `{ key, label, default, options: [{ value, label,
hint }] }`; picking one writes the widget's `key` at once (the CRM pipeline's Open hand-offs, whose Auto carries a
dim "now: …" hint). Settings… shows only for a kind that still has `settings`.

Motion respects `prefers-reduced-motion`. Colours are the `--fm-*` tokens with the light colour as fallback; the
accent is `--primary-readable`.

## Menus, drop-downs and hover cards

A tile clips what it holds (it must, so rows can share the height), so nothing a widget opens is drawn inside its
tile. Every menu, drop-down, picker and hover card goes through the **popover layer**:

```js
const pop = FirstMateDashboard.popover(anchor, el, {
  placement: 'below',   // 'below' | 'above' | 'left' | 'right': preferred side; flips when the other has more room
  align: 'start',       // 'start' | 'center' | 'end' along the anchor
  width: 280,           // optional, px (at most the window less 16 px)
  from: hostElement,    // whose custom properties (the host's tokens, e.g. --crm-*) it carries; default the anchor
  scroll: 'close',      // or 'follow' for a panel the person works in (it moves with its anchor)
  leave: true,          // it goes the way it came, animated, instead of at once
  onClose(reason) {}    // 'outside' | 'escape' | 'scroll' | 'resize' | 'close'
});
pop.place(); pop.close(); pop.open;
```

It draws `el` in one fixed layer on the page (`.fmd-layer`, above every tile and below full-screen windows), next to
its anchor and inside the window; when neither side has room it scrolls inside. A press outside it and its anchor,
Escape (the newest popover first), a scroll outside it and a window resize close it, unless `dismiss: false`. Since
the element is no longer inside the widget, its clicks and keys do not bubble to the widget: listen on the element.
Its own CSS must not depend on an ancestor (use the carried tokens with a fallback). The library's ⋯ menu and
settings panel, the CRM pipeline's stage, edge and Lost cards and its exits menu all use it.

A popover passes `tray: true` (or a function) to dock as a bottom tray, the way a phone shows a sheet; decide it from
the container's width, never the screen's. A dashboard narrower than 480 px opens its own ⋯ menu and panels as trays.

One thing at a time: a hover card passes `hover: true`. Opening any other popover (a menu, a panel) closes the open
hover cards, and a hover card does not open while one is open (it closes at once with reason `'suppressed'`), unless
its anchor is inside that popover (a card for an item of its own menu).

## The assistant

One tool family works on every dashboard (`v1/platform/dashboards/tools.ts`), and the assistant sees the whole pool
whatever a picker offers:

- `dashboard_kinds`: every kind with its scope (takes, needs, own) and what each host's picker offers.
- `dashboard_list`, `dashboard_read`: the dashboards the person can open (CRM views, Stats views), and one's widgets
  with where each widget's scope comes from and what it still needs.
- `dashboard_add_widget`, `dashboard_update_widget`, `dashboard_remove_widget`: through each host's own save path and
  permission checks (a CRM view through `saveView`: its owner, or who manages shared views; a Stats view through the
  Stats save path under `manage_stats`, with the run's baseline so a failed run puts it back).
- `dashboard_show_widget`: any kind once in the conversation. A stats chart is drawn as `render_widget` draws it and
  its numbers come back; any other kind is the platform widget `dashboard.widget` (catalog.json), which draws the kind
  with `FirstMateDashboard.tile` and its own data (the renderer is in `platform-widgets/extended-widgets.js`).

The CRM's `crm_show_view` / `crm_save_view` and Stats' `render_widget`, `add_widget_to_view` and `update_widget` keep
working beside them and edit the same definitions: anything the editor can do, the assistant can do.

## Personal layouts

A dashboard window that has no record of its own keeps the person's layout in their preferences:
`dashboard_layouts.<key>` on `/me/preferences` is the widget list the library hands to `onChange` (`id`, `kind`,
`span`, `style`, `minimized`, `title`, `options`; at most 24 widgets and 20 keys). A patch replaces the keys it names;
`null` puts the window's default back; a stored list that no longer checks out is dropped (`platform/api.ts`).

## The day window

`libraries/day-view/day-view.js` (`FirstMateDayView.open({ orgId, date, host, onClose, onDate, opener })`) draws one
day of the schedule on this renderer. Scheduling opens it from the button that fades in after a day's title or
number while the pointer is over that day's column or cell (month, week, 4-day and day views; the schedule view's
`onDayOpen` option, always reachable with Tab) and from a month's date number. Its route is `day=YYYY-MM-DD`; the old
day list (`openDayListModal`) shows only if the window cannot load.

The window's dashboard (host `schedule_day`) provides the scope `{ organization, period: { from: day, through: day } }`,
so its picker offers every kind that takes a period (the Stats charts draw that day). Its own tiles are
[platform widgets](platform-widgets.md) on the `platform_widget` kind; each entry's `scopeConfig` fills `date` from the
one-day period, and `hosts: ["schedule_day"]` keeps the numbers, which draw the schedule's loaded day, to this window:

| Platform widget | Draws |
|---|---|
| `schedule.view` | the schedule on that day ([widgets](schedule-views.md#widgets)), without its own title or Previous/Next; an item opens its editor. A window saved with the older `schedule.day_timeline` opens with this one |
| `schedule.day_availability` | who is on, on for part of the day, or off ([assignee base](assignee-base.md#availability)); Block opens a popover (All day, or Start and End with the shared time picker, either left open) that saves one block of that day, and a person with one shows Blocked and edits or removes it there; someone off for another reason shows Unblock, which gives them the day; a name opens that person's availability, the ⋯ menu's Set availability (its catalog `menu`) opens the window for any target |
| `schedule.day_stats` | the day's numbers: the ones Settings picks (its catalog `settings`, choices from the host's `statChoices`), else the schedule's own; the standard placeholder when the schedule has none |

The host (Scheduling) supplies what it has loaded: `items(date)`, `openItem(item)`, `stats(date)`,
`statChoices()` and `subscribe(fn)`; a refresh that changes nothing on the day draws nothing. Moving to another day
refreshes each widget in place (the runtime's `refresh`, the date in its context); nothing is mounted again. Each
widget reports through `onSize` what its content can use and the least it needs from the content alone (the hours its items span
plus the all-day list; the chips plus one row per person), never from the height it was given, and the rows share
the window: the frame has no padding of its own (the dashboard root carries it), so the widgets fit with no outer
scroll. The layout is the
person's (`dashboard_layouts["schedule_day"]`), default the timeline (7 columns) beside Who's on (5) and the numbers
below. The window has no assistant button of its own. It fades and rises in and goes the same way, and the next day
comes from the side it lies on (`motion` in `schedule-views/core.js`).

## Loading

`libraries/platform-dashboard/dashboard.js` is a bundle: an app that draws a dashboard lists it first in its manifest
`bundles` ([lazy apps](lazy-apps.md)); the `dashboard.widget` renderer loads it for a chat. It reads `pool.json` beside
itself when it loads (`pool.ready`; a page may set `window.__FM_DASHBOARD_POOL` first instead).

## Tests

`tests/dashboard-pool.test.ts` (pool.json, the scope resolver, the picker filter, the agent tools and the hosts' saves
of foreign kinds), `public/v1/tests/platform-dashboard-browser.test.mjs` (the library on its own: rows, fill, no remount, move,
insert from the library, resize with snap, remove, settings, minimize, read-only, a standalone tile, bands, no
loops, popovers above tiles) and each host's own browser tests (`tests/crm-overview-browser.test.mjs`; the day window's
`tests/day-view-browser.test.mjs` flips through ten days and checks the heights hold). `DASH_SCREENSHOTS=<dir>` saves
pictures.
