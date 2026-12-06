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
`notes`, `todos`, `checklists`, `materials`, `photos`, `widget` (any platform widget with the `project` surface).

- **Keyed by board.** A layout is for a scope template id or `default`. A visit's keys, most specific first: its
  event's board, the project's boards (production before sales, newest first), the library boards they were copied from
  (`library_template_id`), then `default`. At each key: the person's own, then the organization's, then the platform's
  (`resolveCrewJobLayout` in `platform/overview/crew-job.ts`). So the organization's roof layout beats anyone's general
  one, and a board copied from the roofing library board gets the roofing layout.
- **Platform**: config library kind `crew_job_layout`, entries `default`, `roof_replacement`, `gutters`. Data, never code.
- **Organization**: branch module `crew_job_layouts` on the default branch, `{ layouts: { key: layout } }`. Written by
  `job-view.layout.save` / `.reset`, which need `manage_company_settings` (policy, permission bundle and a check in the
  writer); app visibility never decides it.
- **The person's own**: `overview_layouts.crew_job.<key>` in their preferences, by `job-view.layout.save_own` /
  `.reset_own` (no permission; only their own view).
- **Reading**: `job-view.layout` (organization or project target): the layout a job shows with its source and keys, the
  organization's, the person's and the platform's layouts, the boards, the tile kinds, `can_edit_organization`. The
  field app reads `GET /crew/projects/:id/job-layout` (resolved layout, stages, drive time). How-to `arrange_crew_job`.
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
