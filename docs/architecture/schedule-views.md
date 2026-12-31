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
- **What is wrong** looks the same in every view, the event editor and its menus: a red triangle is somebody in two places at once, an amber one is
  something missing.
- **Movement**: a draw with the same period patches. What moved glides there, what is new fades in, what went leaves a
  fading copy (`moveEventChips`); the event just dropped by hand stays where it was let go. Nothing moves with reduced
  motion, on a hidden page or with more than 160 events.

A view never scrolls sideways by a sliver. Its grid is as wide as its room, and a least width counts only when the room is
well under it (`--prs-fit`; `size()` in Team). Nothing may stand past the last day's edge, hidden or not. Headless Chrome
hides scrollbars, so check with `ignoreDefaultArgs: ['--hide-scrollbars']` (`tests/schedule-sliver-scroll-browser.test.mjs`).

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
| `sky` | the forecast, below; every answer is `null` or `''` while the company's `weather.forecast` switch is off |
| `subscribe(listener)` | called with a reason when any of this changes |

An item is `{ id, kind, span, title, project_id, address, place, start, end, all_day, minutes, parent_id, depends_on,
assignees, equipment, color, icon, locked, done, finished, cancelled, warnings, raw }`; `kind` is `job`, `visit`, `delivery`,
`equipment` or `other`. `span` marks a job that other items sit under. Lane keys are `<assignee kind>:<id>`. A lane's `color` is
always filled: both sources pass their lanes through `FirstMateScheduleViews.colored`, so a person or crew has one colour in
every view. Draw a lane with `lane.color`; never make a colour of your own from its name or key.

`actions` are the only way a view changes anything: `move`, `moveAll`, `place`, `select`, `cancelPlacing`, `unschedule`,
`link`, `lock`, `toggleAvailability`, `create`, `open`, `openAssignees`, `openProject`, `openDay`. Each goes through the
ordinary [event writers](schedule-events.md), says what happened, and can be undone. `toggleAvailability(lane, day)` gives a person,
crew or company a day off, or takes it back, through `FirstMateAvailability.flipDay`; Team's Day has the button beside each name.

## Finished

Once an item's time is over the platform marks it completed by itself (`completed_emitted_at`), so an item's `done` means "over",
not "finished". `finished` is what a person said: `true`, `false`, or `null` when nobody has
(`PlatformScheduling.eventFinished`). `actions.finish(ids, on)` says it; it writes `completed_at` and the status. It pays nobody and
closes nothing: that is a labor list being finalized ([closeout](closeout.md)). Work moved to end later than now is not finished.
A source without `finish` leaves the buttons for it out.

## Timeline

`jobs.js`: one row per project that has work, deliveries or equipment in the days shown (visits alone are no job, unless visits are
all the filters leave). The row holds the job's bars, on tracks when they overlap, and its deliveries and visits as marks; it opens
into its parts, with the links between them. `state` is `{ sort: start|finish|crew, group: ''|department|stage, open: [row keys] }`.

- **Name:** the project's name. A project named by its address is called by its work (the one bar's title), and the address is the
  small line; the crew is the small line where there is no address.
- **Colour:** one given to the work itself, else its project's stage, else its kind of work's. A stage without a colour is given one, the same for every job in it. Red is
  kept for trouble. A crew has its lane's `color`, as in Team.
- **When the last day has passed**, `standing(job)`:
  - *late* (red, with its days): some of its work is known to be left, a part without a date or one said not to be finished;
  - *ask* (not red): it ended in the last 7 days and nobody said. The row offers Finished and Extend (its last bar runs to today);
  - *done*: somebody said so, its project is closed, or a week passed and nobody objected, which is what the platform assumes too.
  Late and asked rows stay on the page when their bar is no longer in the days shown.
- **Row height** is shared out when the jobs are few, by how many there are, so opening a row resizes none.
- **Only the rows on screen are in the page**, in the order they are seen; days are placed by CSS from two numbers, so a new scale
  touches no bar.
- **Narrow** (under 560 px, `over`): no column, the name stands over its bar. The browser gives a finger to the nearest button, so
  a press goes by where the finger is (`pressed`), and nothing that changes a job stands close to a bar: the ticks have the right edge.
- A bar listens for `touchmove` itself: it is drawn again as a drag begins, and a touch keeps talking to the node it began on. Any
  view that redraws what is held needs the same.

A source with `single` (a project's id) shows that project with its parts open and no sorting: the project window's Timeline
(`apps/project-schedule/panel.js`). Equipment's timeline is a row per unit, not per job; it still uses `renderGanttScheduler`.

Run `tests/schedule-timeline-browser.test.mjs` (with `CHROME_PATH`) for changes here.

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

## The forecast

`source.sky` comes from `Views.sky({ orgId, changed })` (`forecast.js`, loaded only for a company with `weather.forecast` on).
Weather reads and draws ([weather](weather.md)); this asks once for every place a view shows, asks again for places that were
still being read, and keeps an answer for half an hour. Work limits changed in Settings are read again at once.

| Ask | Gives |
| --- | --- |
| `sky.at(item, 'YYYY-MM-DD')` | that day where the item is, or `null` (past, more than 14 days ahead, not read yet) |
| `sky.day(items, day)` | one day for a column: where most of its work is, and by name the work elsewhere that the weather stops |
| `sky.html(day, 'icon' \| 'chip' \| 'row')` | weather's own piece as markup |
| `sky.stops(item)` | the item's days that reach a work limit (never a visit's: limits are about work): `[{ key, day, reasons, says, icon }]` |
| `sky.warning(item)` | the amber mark on an item with a day that reaches a work limit: which day, and why |

It stands on day headers and on the work itself. It never moves, blocks or hides anything.

## Undo

A change made by dragging or placing saves at once and is undone from its toast or with Ctrl+Z, through the shared
`PlatformUndo`. `withScheduleUndo(label, ids, task)` compares the items before and after, so an undo puts back exactly what
the change touched, linked work included. Wrap any new change to scheduled items in it. Undo waits for a change that is
still being saved and takes that one back, and a message stops offering Undo when another change starts.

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
| `schedule.waiting` | `project_id`: what waits; dragged onto a schedule on the same page, or picked and tapped into place: work on the day, a visit at the time |
| `schedule.day_availability` | `date`: who is on, on for part of the day, or off ([the day window](dashboards.md#the-day-window)) |
| `schedule.day_stats` | the day's numbers; the day window's only, which has them loaded |

A person who may change the schedule drags, places and opens in a widget as in the tab; anyone else sees it without
handles. The header folds to icons and then one menu from the widget's own width. "Today" is the company's.

## A schedule view

`schedule` is a [kind of view](crm.md#kinds) (`crm/kinds/schedule.ts`, drawn by `view-kind.js`): the calendar, Team or the
Timeline under a saved filter, or a plain list. Its filters are the one condition contract over the rows `readSchedule`
gives. `options.range` is the period it opens with; moving in time is not a change to the view. A list and the count
read the next 90 days, or with `options.within` only that period (a view named for its days). The defaults (Schedule,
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
