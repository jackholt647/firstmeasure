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

`scheduleSource` in `apps/scheduling/app.js` is the office's source (`window.FirstMateScheduling.source`). Everywhere else
`source.js` is: `FirstMateScheduleViews.source({ orgId, ... })` reads the published schedule and saves through its actions,
so a page needs none of the Scheduling app. One source is shared by every widget with the same filters.

| Read | Gives |
| --- | --- |
| `items({ from, until })` | dated items under the header's filters; without a range, those read so far, so a view that scrolls also asks for the days it shows |
| `item(id)`, `projectItems(projectId)`, `project(id)` | one item, a job's items, a job |
| `lanes({ equipment })` | who can hold work: `{ key, kind, name, photo, color, icon, works, member_ids }` |
| `availability(key, day)` | whether a lane works that day, and when |
| `waiting()`, `placing()` | work with no date, and the piece picked to place |
| `warnings(item)`, `doubleBooked(items)` | what to flag |
| `forecast(place, day)` | that day's weather where a job is, or `null`; `null` always while the `weather.forecast` flag is off |
| `subscribe(listener)` | called with a reason when any of this changes |

An item is `{ id, kind, span, title, project_id, address, place, start, end, all_day, minutes, parent_id, depends_on,
assignees, equipment, color, icon, locked, done, cancelled, warnings, raw }`; `kind` is `job`, `visit`, `delivery`,
`equipment` or `other`. `span` marks a job that other items sit under. Lane keys are `<assignee kind>:<id>`. A lane's `color` is
always filled: both sources pass their lanes through `FirstMateScheduleViews.colored`, so a person or crew has one colour in
every view. Draw a lane with `lane.color`; never make a colour of your own from its name or key.

`actions` are the only way a view changes anything: `move`, `moveAll`, `place`, `select`, `cancelPlacing`, `unschedule`,
`link`, `lock`, `toggleAvailability`, `create`, `open`, `openAssignees`, `openProject`, `openDay`. Each goes through the
ordinary [event writers](schedule-events.md), says what happened, and can be undone.

## Team

A row per person, crew or company of the departments switched on in Show, whether they have work or not (the option Free
people leaves the others out). What has no assignee is the first row, **Unassigned**, so an empty row never hides it. A row
with nothing on it is one thin line.

- **Day** is to scale. Visits are numbered in the order they are driven, with the drive before each when it is known; one
  that cannot be reached in time after the one before is marked, and its tooltip has the minutes short. Hours nobody works
  are shaded. An all-day job is a strip that leaves the hours usable. The map beside the rows has a pin a stop, in the lane's
  colour and number; it is one saved setting (`state.map`), and pins and rows light each other up.
- **Week** and **2 Weeks** draw everything as bars on its days, with a meter a day under the name.
- **Narrow** (under 560 px, or a phone) is one person at a time: a swipe or a face changes who. A held finger drags a visit
  between stops or onto a face, and the button on a visit opens a tray with its time and who could take it.
- While something is dragged, the place it would land says when, and shows a double booking or time off. A drop is
  `actions.move` with only what changed: another person at the same time sends no times.

### Plan route

Plan route changes **who** goes, never **when**: the times were promised. `POST /routing/preview` (`previewDayRoutes`,
`public/v1/routing/service.ts`) only reads. It answers `ready`, `no_change`, `no_visits` or `no_travel_times`; with no known
drive between any two visits it proposes nothing.

- Everything a person holds blocks their time: visits without an address, jobs their crew is on, all-day events.
- Working hours count for part of a day. Locked visits, days off, departments, branches and the event type's assignment
  policy are respected. What could not take part is in `left_out` with a reason.
- A change must save more than five minutes of driving, or seat a visit nobody had, before anyone is told of it.

The view draws the answer as ghosts in place (`routes.preview`), and drops it when one of its visits changes meanwhile.
`routes.apply` refuses a plan that no longer matches the schedule, saves the rest through the ordinary writers, each person
free before they are given something at that time, and is one undo. `GET /routing/travel` gives the drives between a day's visits.

## Undo

A change made by dragging or placing saves at once and is undone from its toast or with Ctrl+Z, through the shared
`PlatformUndo`. `withScheduleUndo(label, ids, task)` compares the items before and after, so an undo puts back exactly what
the change touched, linked work included. Wrap any new change to scheduled items in it.

## The published schedule

One server function answers what is on the schedule: `readSchedule` in `public/v1/scheduling/schedule.ts`. The widgets, a
saved view, the assistant and the API all go through it, as the person asking.

| Published read (`provider: "schedule"`) | Gives |
| --- | --- |
| `items` | what is on between two company days, with filters (`who`, `project_id`, `kinds`, `text`), counts, and on request the lanes, what waits and the departments |
| `waiting` | what is sold or made and has no date, or a date and nobody on it |
| `attention` | what needs a look in a range: double booked, nobody on it, someone off, staffing not met, and what waits |
| `free_time` | when someone is free, or who is free then |

`who` takes names, `me`, or lane keys; a person's own schedule includes their crews'. `can_edit` says whether this person
may change what is dated (`manage_schedule`), so a page never offers a drag that would be refused.

## Changing the published schedule

`schedule.changes.preview` works a list of changes out and saves nothing; `schedule.changes.apply` saves them;
`schedule.changes.undo` takes one save back. A change is a move, a new time, who is on it, a place for something waiting,
back to waiting, a link, a lock, or a new item (`scheduling/changes.ts`). Each goes through the ordinary
[event writers](schedule-events.md) as the person, so what sits under an item and what is linked to it moves too, and a
person or company set to refuse double booking refuses it. The answer says what else moved and what to warn about.
`schedule.route.preview` plans who takes which visit on a day; it changes who goes, never when.

## The assistant

`public/v1/assistant/agent/schedule-tools.ts` puts names in front of those reads and actions. `schedule_change` shows what
would change; `schedule_save` saves exactly that, on the person's yes. That is the one question it asks: the same change
worked out again after they answered is still the plan they were asked about. Someone marked off is asked about together with
who takes over what they had. An undo is offered under the answer and in the page. It takes a person to a view and a date with
[`platform_navigate`](agent-navigation.md), or shows a widget when a picture answers better.

Suggested questions are the `guided_tab_faqs` entry `portal.scheduling`. Those about something wrong show only while it is
(`scheduling/schedule-facts.ts`: a double booking tomorrow, a visit with nobody, jobs waiting), read as the person.

## Widgets

`widgets.js` puts a view in a [platform widget](platform-widgets.md): on a dashboard, in a chat, beside the assistant.
`platform-widgets/schedule-widgets.js` loads it when the first one is shown.

| Widget | Config |
| --- | --- |
| `schedule.view` | `layout` (`calendar`, `team`, `timeline`), `range`, `date`, `who`, `kinds`, `project_id` |
| `schedule.today` | `who` (default: whoever looks): the next visits of the coming two weeks, with directions |
| `schedule.waiting` | `project_id`: what waits; dragged onto a schedule on the same page, or picked and tapped into place |
| `schedule.day_availability` | `date`: who is on, on for part of the day, or off ([the day window](dashboards.md#the-day-window)) |
| `schedule.day_stats` | the day's numbers; the day window's only, which has them loaded |

A person who may change the schedule drags, places and opens in a widget as in the tab; anyone else sees it without
handles. The header folds to icons and then one menu from the widget's own width. "Today" is the company's.

## A schedule view

`schedule` is a [kind of view](crm.md#kinds) (`crm/kinds/schedule.ts`, drawn by `view-kind.js`): the calendar, Team or the
Timeline under a saved filter, or a plain list. Its filters are the one condition contract over the rows `readSchedule`
gives. `options.range` is the period it opens with; moving in time is not a change to the view. The defaults (Schedule,
Sales today, Production next two weeks, Unassigned) are `crm_view_default` entries.

## Adding a view

Add its files to `FILES` in `core.js`, its entry to `LIBRARY_VIEWS` in the Scheduling app, and its id to `scheduleView` in
`apps/firstmate-apps-manifest.js`, in **both** the scheduling and the crew entry: a URL parameter has one list of values,
and the last one read wins.

## Tests

`tests/schedule-views.test.mjs` holds the contract, `tests/schedule-team-browser.test.mjs` and
`tests/schedule-timeline-browser.test.mjs` (with `CHROME_PATH`) use the views on a made-up source, and in `public/v1`
`tests/routing-day.test.ts`, `tests/routing-optimizer.test.ts` and `tests/routing-travel-legs.test.ts` cover Plan route. `tests/schedule-changes.test.ts` covers
the published schedule and its changes, `tests/schedule-widgets-browser.test.mjs` the widgets.
