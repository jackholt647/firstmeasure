# Stats API (`/v1/stats`)

The Stats tab's backend: a per-organization **fact warehouse** in SQLite
(`storage/platform/stats.sqlite`) plus a safe **metric DSL** that compiles to
indexed SQL, a version-keyed **query cache**, dashboard **views**, and the stats tools of the
global assistant (`assistant.ts`, GP-312: stats is part of the one assistant,
see docs/architecture/global-assistant.md, "Stats").

## Why a warehouse

Project documents live in the unindexed JSON platform store, so any aggregate
over them is a full scan — untenable at 100k+ projects. Instead the stats
module maintains:

- `stats_projects` — one compact row per project: dimensions (status, stage,
  template/project type, source, branch, owner) + money measures in integer
  cents (contract, collected, outstanding, expenses, profit) + custom fields
  (`attrs_json`). Heavily indexed per org.
- `stats_events` — a slim mirror of `work_events` for activity metrics,
  joinable to project dimensions.
- `stats_records` (GP-538) — every other store the stats read, one row per
  record in generic columns: schedule events, assignments (each crew, person,
  outside company and piece of equipment on each event, to-do and work order;
  a crew's members credited too), payments, invoices, expenses, documents,
  labor, materials, time clock, payroll, to-dos, pipeline stages, calls,
  messages, photos, contacts, reviews and checklist items. `record-kinds.ts`
  says what each column holds per kind (that catalog is the DSL's whitelist for
  the kind's `source`); `records.ts` has one adapter per kind, reading the
  kind's own store. Adding a kind is a catalog entry plus an adapter, never a
  new table or query path. Every record source also has every project field as
  `project_<key>`.

Freshness (see `sync.ts`):
1. **Backfill** once per org on first use (chunked).
2. **Incremental**: tail `work_events` by rowid cursor → mark dirty project
   ids → rebuild only those rows. Runs inline on reads (debounced to 5s) and
   from a 15s scheduler (`STATS_SCHEDULER_DISABLED=1` to turn off).
3. **Rolling reconcile**: rebuild the stalest rows every ~5 minutes to heal
   drift the event tail can't see (e.g. payment edits) and remove deleted
   projects.
4. **Records** (GP-538): every record kind is rebuilt every 2 minutes (20 s
   while the event tail moves) and written only when its digest changed; the
   same pass adds projects that have no row (written without a work event:
   imports, demo data). See docs/optimization-backlog.md, "Stats record kinds
   are rebuilt from whole stores".

Every successful sync bumps the org's `data_version`. Query-cache keys embed
that version plus concretely-resolved time ranges, so cache entries
self-invalidate — no explicit invalidation anywhere.

## The metric DSL (`metrics.ts`)

Specs are JSON; fields validate against a whitelist and compile to
parameterized SQL. No caller-supplied SQL ever runs.

```json
{
  "source": "projects",
  "agg": "sum",
  "measure": "contract_cents",
  "filters": [{ "field": "sold_at", "op": "is_set" }],
  "group_by": "primary_user_id",
  "time": { "field": "sold_at", "preset": "this_month", "bucket": "week" }
}
```

- Sources: `projects`, `events` and every record kind (`schedule`,
  `assignments`, `payments`, `invoices`, `expenses`, `documents`, `labor`,
  `materials`, `time_entries`, `payroll`, `tasks`, `stages`, `calls`,
  `messages`, `photos`, `contacts`, `reviews`, `checklist_items`).
- Aggregations: `count`, `count_distinct`, `sum`, `avg`, `min`, `max`,
  `median`, `percentile` (with `percentile: 90`).
- Breakdowns: `group_by` a dimension or a date part (`created_at:day_of_week`,
  `:hour_of_day` in the company's time zone, `:month_of_year`, ...), and a
  second one, `split_by`. `having` keeps the groups whose value passes.
- Periods: any `last_N_days|weeks|months|quarters|years`, `next_N_...`,
  `*_to_date`, `next_week`..., or `from`/`through`; `time.offset`
  (`previous_period`, `previous_year`, `-17d`) shifts the period and, with a
  bucket, draws the shifted series on the period's own buckets.
- Transforms over the rows: `cumulative`, `rolling` (+ `rolling_agg`),
  `share`; `rollup` (the groups as one number per bucket); `order_by`
  (groups ordered by a field, with `limit`).
- Filters on a date part (`created_at:day_of_week` in [6, 7]); formulas take
  `max`, `min`, `abs`, `round`, `floor`, `ceil`.
- Project milestones read from the project's records (`metrics.ts`,
  `projectMilestoneFields`): first contact, first appointment, proposal sent,
  signed, work started, paid in full, the cycle times between them, and
  per-project counts of calls, messages, photos, documents, visits and touches.
- Custom project fields: `attr:<name>` (from `data.custom_fields`).
- Formula metrics: `{ "formula": "sold / leads * 100", "inputs": { ... } }` —
  inputs must share `group_by`/`bucket`; combined per group+bucket with a
  safe arithmetic evaluator.
- Time presets resolve relative ranges (`this_month`, `last_30_days`, …) to
  concrete dates before hashing, so equivalent requests share cache entries.

## Dashboard layout (`layout.ts`)

A view's `widgets` array is its dashboard, in order, on the shared 12-column
grid (docs/architecture/dashboards.md). Each widget has `span` (1–12 columns)
and, when folded to its title bar, `minimized: true`. Views saved before the
grid have `size`: it is still read (sm → 3, md → 6, lg and xl → 12, as they
drew), and every save writes `span` and drops `size` (normalized in
`storage.ts` on read and write, so every path — the HTTP API, the assistant's
tools, presets — sees spans).

A widget may be **unbound**: a type with no `metric`/`metrics` yet, as when
someone adds a table from the widget library by hand. It saves, draws as "not
set up", and the assistant binds it in place with `update_widget` ("I just
added a table, make it show X"). The Stats page conversation's prompt lists
each widget with its type, columns, minimized and NOT SET UP state.
`update_widget` also resizes (`span`), minimizes and moves widgets
(`before_widget_id`, `after_widget_id`, `position`), keeping every field it
is not given; a new metric is run against the warehouse before it is saved.

## Endpoints

- `GET  /organizations/:orgId/schema` — field catalog, templates, users,
  sources, stages, presets (feeds the UI and the agent).
- `POST /organizations/:orgId/query` — `{queries: {name: spec}}`, batched +
  cached.
- `GET/POST/PUT/DELETE /organizations/:orgId/views[/:viewId]` — dashboard
  views (`presets.ts` ships ready-made ones; two are seeded on first list).
- `GET  /organizations/:orgId/presets`, `GET/POST .../sync`.
- `POST /organizations/:orgId/conversation` — `{view_id}` → `{thread, subject}`:
  the person's global assistant conversation for that view (`stats:<viewId>`,
  or `stats` with none), whose prompt carries the stats analyst's role, the
  view in focus, sync state and the manifest.
- `GET/POST /organizations/:orgId/agent/threads[...]` — the old stats agent
  (`stats_thread_*` conversations, kept until the Stats tab has moved onto the
  assistant; same tools as the assistant, `{widget, data}` renders; failed runs
  revert view edits).

Reads need `view_projects|manage_projects|manage_company_settings`; writes
need `manage_projects|manage_company_settings`. Org gate: capability
`apps.stats` (registered in `platform/capability_defs.ts`).

## Frontend

- `public/libraries/stats-api/stats-api.js` — `window.StatsAPI`.
- `public/libraries/apps/stats/app.js` — the portal tab (`portal.stats`):
  view picker, period, and the open view drawn by the shared dashboard
  renderer (`public/libraries/platform-dashboard/dashboard.js`,
  docs/architecture/dashboards.md), as the CRM overview is. Stats registers
  one dashboard kind per widget type (kpi/progress/line/area/bar/stacked_bar/
  donut/table/leaderboard/funnel/heatmap) with its library thumbnail, default
  width, settings (title, chart type, format, period, goal, unit), the number
  shown when minimized, and the "not set up" state of an unbound widget, whose
  button opens the assistant with the widget's id in the composer (and as
  `highlighted_widgets`). The bodies are Stats' own hand-rolled SVG renderers,
  drawn at the tile's width (tables pivot on `split_by`, a kpi with `compare`
  shows the change, `goal` a progress bar or target line); the widget's period
  button sits in its header. "Edit layout" (beside the view gear) turns on the
  library's edit mode: move, insert from the widget library, resize on the 12
  columns, minimize and remove; every change is saved through the view (the
  widget's `type` is the library's `kind`). The assistant chat drawer renders
  the agent's inline widgets as assistant panels.

## Tests

`tests/platform-stats-dsl.test.ts` covers the GP-538 DSL (record sources,
rolling windows, offsets, date parts, pivots, medians, transforms) on SQLite and,
with `TEST_POSTGRES_URL`, PostgreSQL.
`npm run test:stats` (see `tests/stats-api.test.ts`; the agent turn is tested
with a scripted OpenAI mock). `npm run test:stats:frontend` syntax-checks the
browser bundles. `tests/stats-dashboard-browser.test.mjs` draws the Stats tab
on the dashboard renderer against a stubbed API (spans, renderers, the period
in the header, not set up, Edit layout: add a table, minimize, change a type,
each saved through the view; a narrow panel stacks).
