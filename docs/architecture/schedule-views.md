# Schedule views

The Scheduling app shows one schedule in several ways. The calendar (Day, 4 Day, Week, Month) is
`public/libraries/platform-schedule-view/`. Every other way of looking at it is a **view** in
`public/libraries/schedule-views/`:

| id | shown as | file |
| --- | --- | --- |
| `team` | Team: a row per person, crew or company | `team.js`, `team.css` |
| `jobs` | Timeline: a row per job | `jobs.js`, `jobs.css` |

A view draws and handles gestures. It does not read an API, keep records or save: it asks its **source**. That is why the
same view works in the Scheduling tab, on a dashboard, beside the assistant and as a saved view.

## The host

`core.js` defines `window.FirstMateScheduleViews`.

```js
const view = FirstMateScheduleViews.mount('team', element, {
  source, date, range: 'day', state: {}, phone: false,
  onChange({ date, range, state }) {},   // the person moved in time or changed how it is drawn
  onHeader() {}                          // ask header() again
});
view.set({ date, range, state }); view.step(1); view.update('events'); view.header(); view.destroy();
```

`load(id)` fetches a view's files the first time it is opened. The Scheduling app draws the header from `title()`,
`ranges()` and `header()`; a view never draws a header, a title or Previous/Next itself.

## The header

One header for every view (`platform-schedule-view/schedule-header.js`), drawn by its host from plain options. What gives
way first in a narrow one is worked out from what it holds (`foldClass`): words become icons, then the ranges and views
become one menu. It never wraps, scrolls or changes height, and below a phone's width the phone toolbar takes over.

**Show** is the only menu of what is on screen: the open view's own options (`header().options`) are its first sections,
marked `own`, then the departments and layers, which its button counts ("Show · 3/4"). A view's `header().actions` are
buttons beside it. A phone's bottom trays (`sheetHtml`, the calendar's event tray) follow a finger pulling them down
(`followFinger`); a new one needs no code of its own if it has the class.

## The calendar

- **Colour**: every event has one (`PlatformScheduling.eventPresentation`): its own, its appointment type's, its
  department's, else its kind's. A chip takes it as `--prs-c`; dashed is not certain yet (a delivery not ordered, a visit
  not confirmed).
- **Narrow visits** say less instead of shrinking their type: the first name, then initials (container `prs-chip`).
- **What is wrong** looks the same in every view: a red triangle is somebody in two places at once, an amber one is
  something missing.
- **Movement**: a draw with the same period patches. What moved glides there, what is new fades in, what went leaves a
  fading copy (`moveEventChips`); the event just dropped by hand stays where it was let go. Nothing moves with reduced
  motion, on a hidden page or with more than 160 events.

## Writing a view

```js
FirstMateScheduleViews.define('team', {
  ranges: ['day', 'week'], defaultRange: 'day', defaults: { map: true },
  mount(element, ctx) {
    return {
      update({ reason, moved, direction }) {},          // patch what changed; never redraw the whole view
      header: () => ({ actions: [], options: [] }),     // buttons and menu items for the app's header
      resize(width) {},
      target(point, item, show) {},                      // where a dragged item would land: { start, end, all_day, assignee }
      clearTarget() {}, reveal(id) {}, destroy() {}
    };
  }
});
```

`ctx` has `source`, `date()`, `range()`, `period()`, `state()`, `set(patch)`, `headerChanged()`, `phone()`, `T` and `esc`.
Mark an item with `data-item="<id>"`, a lane with `data-lane="<key>"`, and anything that moves with a stable `data-key`.

- **Time** goes through `FirstMateScheduleViews.days`, which works in the company's time zone. Never use local `Date` getters.
- **Dragging** goes through `drag()`: a mouse drags at once, a finger after a hold, Escape cancels, the edges scroll.
- **Motion** goes through `motion` (`enter`, `leave`, `height`, `flip`), both ways, and is still under reduced motion.
- **Size** comes from the element (container query `fsv`), never the window: a view may be 320 px wide on a desktop.
- **Colours** are the `--fm-*` tokens ([colour scheme](color-scheme.md)).

## The source

`scheduleSource` in `apps/scheduling/app.js` is the office's source (`window.FirstMateScheduling.source`). A widget brings
its own with the same shape.

| Read | Gives |
| --- | --- |
| `items({ from, until })` | dated items under the header's filters |
| `item(id)`, `projectItems(projectId)`, `project(id)` | one item, a job's items, a job |
| `lanes({ equipment })` | who can hold work: `{ key, kind, name, photo, color, icon, works, member_ids }` |
| `availability(key, day)` | whether a lane works that day, and when |
| `waiting()`, `placing()` | work with no date, and the piece picked to place |
| `warnings(item)`, `doubleBooked(items)` | what to flag |
| `forecast(place, day)` | that day's weather where a job is, or `null`; `null` always while the `weather.forecast` flag is off |
| `subscribe(listener)` | called with a reason when any of this changes |

An item is `{ id, kind, span, title, project_id, address, place, start, end, all_day, minutes, parent_id, depends_on,
assignees, equipment, color, icon, locked, done, cancelled, warnings, raw }`; `kind` is `job`, `visit`, `delivery`,
`equipment` or `other`. `span` marks a job that other items sit under. Lane keys are `<assignee kind>:<id>`.

`actions` are the only way a view changes anything: `move`, `moveAll`, `place`, `select`, `cancelPlacing`, `unschedule`,
`link`, `lock`, `toggleAvailability`, `create`, `open`, `openAssignees`, `openProject`, `openDay`. Each goes through the
ordinary [event writers](schedule-events.md), says what happened, and can be undone.

## Undo

A change made by dragging or placing saves at once and is undone from its toast or with Ctrl+Z, through the shared
`PlatformUndo`. `withScheduleUndo(label, ids, task)` compares the items before and after, so an undo puts back exactly what
the change touched, linked work included. Wrap any new change to scheduled items in it. Undo waits for a change that is
still being saved and takes that one back, and a message stops offering Undo when another change starts.

## Adding a view

Add its files to `FILES` in `core.js`, its entry to `LIBRARY_VIEWS` in the Scheduling app, and its id to `scheduleView` in
`apps/firstmate-apps-manifest.js`, in **both** the scheduling and the crew entry: a URL parameter has one list of values,
and the last one read wins.
