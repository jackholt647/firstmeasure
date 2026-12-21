# Dashboards

A dashboard is a list of widgets drawn on a 12-column grid. There is **one renderer**,
`public/libraries/platform-dashboard/dashboard.js` (`window.FirstMateDashboard`), and every dashboard in the
platform uses it: the CRM overview ([crm-overview.md](crm-overview.md)) and Stats. A host supplies the **kinds**
(what a widget draws) and owns the data and the saving; the library owns the layout, the height, minimize, the
⋯ menu, the settings panel, edit mode and the widget library. Do not write a second layout engine, grid, drag code
or widget menu in an app: add a kind, or extend the library.

[Platform widgets](platform-widgets.md) are a different thing: versioned content units with their own catalog,
publication data and agent display (`platform_show_widget`). A dashboard kind may mount a platform widget inside
itself; the dashboard does not replace that runtime.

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
const kinds = FirstMateDashboard.registry();
kinds.register('summary', {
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
kinds.onChange(fn); kinds.get(kind); kinds.list();
```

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
  kinds,                         // the registry
  widgets: () => view.widgets,   // read on every draw
  onChange(nextWidgets, { action }) { /* save or draft, then */ dash.update(); },
  context: (widget) => ({ data, orgId, ... }), // merged into ctx
  frame: () => scrollingArea,    // optional: the rows share its height (below); none: natural heights
  L,                             // (key, fallback, vars) => text; new keys are dash_*
  readOnly: false,               // no menu, no edit mode
  library: ['kpi', 'line'],      // or () => ids: which kinds the library offers (default all)
  max: 24, newId(list), className, onEdit(on)
});
dash.update();          // draw again from widgets() (data arrived, the host saved): patches, never rebuilds
dash.edit(true|false);  dash.editing();
dash.openLibrary({ index, mode: 'row' | 'beside', row });  dash.openSettings(id);
dash.tile(id);          // { el, body, handle }
dash.relayout(); dash.band(); dash.destroy();
```

`onChange` actions: `move`, `resize`, `add`, `remove`, `style`, `minimize`, `restore`, `settings`, `widget`.

**One tile on its own** (a chat message): `FirstMateDashboard.tile(element, { kind: kinds.get(k), widget, context, L })`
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

A host's agent tools edit the same definition the editor writes (the CRM's `crm_update_view`, Stats'
`update_widget`): anything the editor can do, the assistant can do by writing `widgets`.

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

Each kind mounts a [platform widget](platform-widgets.md) with a `date` in its configuration:

| Kind | Platform widget | Draws |
|---|---|---|
| `day.timeline` | `schedule.day_timeline` | everything on the day by time, all-day items above; an item opens its editor |
| `day.availability` | `schedule.day_availability` | who is on, on for part of the day, or off ([assignee base](assignee-base.md#availability)); Block/Unblock flips the day, a name opens that person's availability, the ⋯ menu's Set availability opens the window for any target |
| `day.stats` | `schedule.day_stats` | the day's numbers, Sales by default; Settings picks which |

The host (Scheduling) supplies what it has loaded: `items(date)`, `openItem(item)`, `stats(date)`,
`statChoices()` and `subscribe(fn)`; a refresh that changes nothing on the day draws nothing. The layout is the
person's (`dashboard_layouts.schedule_day`), default the timeline (7 columns) beside Who's on (5) and the numbers
below. **Agent** docks the shared assistant on the left inside the window (`PlatformAssistant.workspace`) with
`surface: 'schedule_day'` and the date as its context.

## Loading

`libraries/platform-dashboard/dashboard.js` has a tag in `portal/index.php` and waits ([lazy apps](lazy-apps.md));
an app that draws a dashboard lists it first in its manifest `bundles`.

## Tests

`public/v1/tests/platform-dashboard-browser.test.mjs` (the library on its own: rows, fill, no remount, move,
insert from the library, resize with snap, remove, settings, minimize, read-only, a standalone tile, bands, no
loops, popovers above tiles) and each host's own browser tests (`tests/crm-overview-browser.test.mjs`). `DASH_SCREENSHOTS=<dir>` saves
pictures.
