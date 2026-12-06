# Project overview

The project window's Overview tab (GP-503): where the job is, at a glance, beside the details tray (which already
shows the contact, the address and the measurements, so the Overview never repeats them). App `project.overview`,
package `public/libraries/apps/project-overview/`.

## What it shows

- **The header**: the journey (Lead, Sold, In progress, Done; the current step lit, done steps filled, later ones
  grey) and, on the same row, the one thing that happens next with the one button that does it. It is the tab's
  `[data-app-header]`, so the project's agent, when docked, opens under it inside the overview, on the overview's own
  background ([assistant dock](../../public/libraries/platform-assistant/platform-assistant.js), `dock.inline`).
- **Tiles from a layout**: a grid of 4 columns whose rows share the tab's height. On a desktop the tab never scrolls:
  rows have a minimum height, photos give way first, and rows that still do not fit wait behind "Show N more". On a
  phone the tiles are two columns and the tab scrolls.
- Colours are the organization's brand (`--primary` and shades of it). Stages differ by state, never by hue; green,
  amber and red are only small status marks.

## The layout is data

A layout is `{ version: 1, tiles: [{ key, tile, w, h, stages?, config? }] }`: the tile kind, the columns it spans
(1-4; a row's spare columns go to its tiles), its share of the height (1-4), and the stages it shows at (`lead`,
`sold`, `work`, `done`, `lost`; left out, the kind's own). Tile kinds are code (`platform/overview/layout.ts` on the
server, renderers in the app): `schedule`, `proposal`, `money`, `materials`, `checklists`, `photos`, `stat` (a Stats
metric for this project only; the Overview adds the project filter itself) and `widget` (any platform widget with the
`project` surface, drawn by `<fm-platform-widget>`). A layout never carries markup or script.

- **Default**: config library kind `project_overview_layout`, entry `default` (browser-readable). Change it with the
  config library CLI, never in code.
- **The person's own**: `overview_layouts.project` in their preferences (`/me/preferences`). Personal: it changes
  nobody else's Overview.
- **Published**: `project-overview.layout` (the layout the person sees, the default and the tile catalog),
  `overview.layout.save` and `overview.layout.reset`. They need no permission because they only touch the caller's
  own preferences; the agent uses them through `platform_invoke` (how-to `arrange_project_overview`). A save tells
  the person's open Overview tabs on the realtime topic `overview.layout`, and they redraw at once.

Checks (`platform/overview/checks.ts`) run on every save, in the config library and in `/me/preferences`: unique keys,
known kinds and stages, a stat's metric through Stats' own validation, a widget that exists and shows on a project.

## The crew job view

The job an assignee opens in the field app (the crew Visit tab, `project.crew_overview`) is the same kind of layout on a
second surface, `crew_job`: tiles stacked in one column on a phone, two on a wider panel (container query), `w` 1 or 2,
no height share. Its stages are the visit's: `scheduled`, `en_route`, `on_site`, `completed` (from the event's
`visit_state`). Tile kinds (`CREW_JOB_TILE_KINDS` in `platform/overview/layout.ts`, drawn by
`apps/crew/job-layout.js`): `job_header` (customer, short address, time window, status), `actions` (Directions in the
phone's maps app, Call through the FirstMate phone `data-fm-customer-call`, Text, time on this job from the visit timer
with the arrive step as its start, Complete visit through the visit action writer; each only when it applies;
`config.buttons` picks and orders them), `arrival` (drive time from `routing/travel_legs.ts`, scheduled and promised
arrival), `visit` (the board's visit workflow: `FMFieldVisit` mounted embedded, one fetch shared with the other tiles),
`todos`, `pinned`, `checklists`, `materials`, `photos`, `widget` (any platform widget with the `project` surface). The old `notes` (Instructions) kind is retired (`RETIRED_CREW_JOB_TILES`): a stored layout that still names it draws its other tiles.

- **Keyed by board.** A layout is for a scope template id or `default`. A visit's keys, most specific first: its
  event's board, the project's boards (production before sales, newest first), the library boards they were copied from
  (`library_template_id`), then `default`. At each key: one set for that person, then the organization's, then the platform's
  (`resolveCrewJobLayout` in `platform/overview/crew-job.ts`). So the organization's roof layout beats anyone's general
  one, and a board copied from the roofing library board gets the roofing layout.
- **Platform**: config library kind `crew_job_layout`, entries `default`, `roof_replacement`, `gutters`. Data, never code.
- **Organization**: branch module `crew_job_layouts` on the default branch, `{ layouts: { key: layout } }`. Written by
  `job-view.layout.save` / `.reset`, which need `manage_company_settings` (policy, permission bundle and a check in the
  writer); app visibility never decides it.
- **One person's**: the same module, `{ people: { userId: { key: layout } } }`, by `job-view.layout.save` / `.reset` with
  `person`. Only an administrator sets one: an assignee never changes what they see, and nobody has one unless it was
  set. Saves for one person tell only that person's open job views.
- **Reading**: `job-view.layout` (organization or project target): the layout a job shows with its source and keys, the
  organization's, this person's, who has their own (`people`), the platform's, the boards, the tile kinds,
  `can_edit_organization`. The field app reads `GET /crew/projects/:id/job-layout` (resolved layout, stages, `arrival`).
  How-to `arrange_crew_job`.
- **One screen, to-dos first.** The home fits a phone screen without scrolling (375x812 and up): a short header (street,
  which opens the phone's maps app, and the phone number, call or text; the customer's name is in the window title),
  then the assignee's open to-dos on this job, then the tiles the layout names, in order, each cut to what fits. What
  does not fit is one tap away (its tab).
- **To-dos for whoever is on the job.** A board's own binding on `project.event_scheduled` (`work_plan.automation_bindings`,
  conditions `payload.event_kind` = `project_work` and no `payload.parent_event_id`) runs `work.createTodo.v1` with
  `assign_to_event_assignees` and a `key`: each crew visit gets the to-do once, however many boards on the job carry
  it or how often the visit is moved, with no pipeline step needed (the library boards and the demo company's boards
  all do it this way). A to-do a visit already got from an older schedule step (same binding id, same visit)
  counts, so pushing the binding to a job and then moving that visit gives nothing twice. It goes to the people and groups on that scheduled event
  and is tied to it (`metadata.event_id`, and `metadata.event_assignees`: who it got from the event). When the event's
  people change, the schedule writer calls `syncEventTodoAssignees` (`work/event-todos.ts`): each open to-do tied to it
  swaps the assignees it got from the event for the new ones and keeps anyone given it otherwise; a done to-do is left
  as it is. The field app also shows such a to-do to whoever is on the event now.
  `metadata.frontend_action { kind: "open_checklist", checklist_key }` links a checklist.
- **Pinned for the crew.** What the crew must know about a job is a project note the office pinned: pinning is how a
  note reaches the job home. `pinned` reads them without creating or joining the project's thread
  (`GET /channels/organizations/:org/projects/:id/pinned-notes`, `projectPinnedNotes`), so it shows only the pinned notes this person may
  read, with the text, who wrote it and when; a note longer than three lines has Show all, and All notes opens the Notes
  tray. Pinning a project note (`setPinned`, or `pin` when posting) needs `manage_projects`
  (`PIN_PROJECT_NOTE_PERMISSION` in `channels/service.ts`), which office and supervisor roles hold and field roles do
  not; each note carries `can_pin` and the directory `can_pin_notes`, and the Notes tray offers "Pin for the crew" only
  then. The note's own audience still decides who reads it.
- **Checklists.** `checklists` is a carousel: one slide per checklist (native scroll snap, dots that name each list),
  each with its name, its progress and Open, which opens the Checklists tab at that list (`fm:crew:checklist-focus`,
  which `crew/app.js` scrolls to). A plain item is ticked in place and only that row, count and bar change; one that
  needs a photo, a rating or a note opens the tab at its list. On a phone the tile takes the height the other tiles
  leave and its items scroll inside it with a fade at the cut edge, so the page never scrolls. Its smallest is a
  slide's name and its first two rows: below that the one-screen pass takes room for it, measuring after each step,
  from the tiles after it (their extra rows, then the whole tile), then the extra rows of the tiles before it, then
  pinned notes cut to two lines and then one (Show all still opens them). Only when a slide's name and two rows still
  do not fit does the tile fold, and everything it took comes back.
- **Arrival.** `arrival` has the window (`arrival_window_start_at`/`_end_at`, else the start), and, until the person
  arrives, the drive (`routing/travel_legs.ts`) from their latest tracked point when location tracking is on for them
  (`source: "live"`), else from today's previous timed stop when it ends; `eta_at` and `status` (`early`, `on_time`,
  `late`, with `minutes_off`). **Known gap:** a day's first job with no live point has no estimate, because there is no
  start address to drive from: branches carry no address (`workforce/branch-publication.ts`), and the organization's
  business address (`company_address`) is not where work starts. When branches get an address (the yard), use the
  person's branch address as the first stop's origin in `jobArrival` (`workforce/crew_api.ts`).
- **I've arrived** is the visit's `arrived` action: it records the arrival on the visit and this person's visit timer
  (assignee tracking), and, with Today's `time_clock` and `clock_in_on_arrival` options on, clocks them in through the
  time clock's own writer when they are not clocked in.
- Every save runs `overviewLayoutProblems(layout, "crew_job")` and publishes realtime topic `overview.layout` with
  `payload.surface = "crew_job"` (organization-wide for an organization save); open job views redraw at once. Without a
  layout from the server the Visit tab falls back to the visit page, then the plain project page.
- The crew job window's tabs are labelled on phones (`mobileTabs: 'labels'`) and its title is the customer and the
  street line of the address.

Run `tests/crew-job-layout.test.ts` with the Overview tests for changes here.

## The old Overview

`project.map` (`apps/project-map/app.js`) is no longer a tab unless someone pins it ("Project window tab" option off
by default); the window still uses its map for a report order's pins, and the order's Report tab is unchanged. Its tab
label is "Map" once the Overview app exists.

Run `tests/project-overview-layout.test.ts`, `tests/app-experience.test.ts`,
`tests/app-experience-registry.test.ts` and `tests/agent-how-to-index.test.ts` in `public/v1` for changes here.
