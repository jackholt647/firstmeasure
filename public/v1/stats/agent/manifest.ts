// The knowledge base baked into the stats agent's system prompt: what the
// warehouse contains, how the metric DSL works, and the preset library. The
// static prose is combined with dynamically generated catalogs so new fields
// and presets appear automatically. The global assistant's manifest uses the
// same DSL text and a compact catalog (statsCompactCatalogText).

import { describeStatsFields } from "../metrics.js";
import { METRIC_PRESETS, VIEW_PRESETS } from "../presets.js";

const STATS_OVERVIEW = `
## What you are working with
FirstMate keeps a live "stats warehouse" of the whole business, indexed and
fresh within seconds to minutes, so any query is fast even for companies with
100,000+ projects. You never read raw records; you ask the warehouse with the
metric DSL below. Sources (spec.source):
- projects: one row per project/lead: status, stage, project type, lead
  source, branch, rep, city/state/ZIP, customer, dates (created, sold,
  completed, canceled), money (contract, collected, outstanding, expenses,
  profit, margin, all integer CENTS), cycle times, activity counts and custom
  fields.
- events: the activity log (every work event: project.created,
  opportunity.won, document.signed, payment.received, project.note.created, ...)
  by actor and type.
- schedule, assignments, payments, invoices, expenses, documents, labor,
  materials, time_entries, payroll, tasks, stages, calls, messages, photos,
  contacts, reviews, checklist_items: one row per record of that kind (fields
  below). Every one of them also has every project field as project_<key>
  (project_template_id, project_source, project_user_id, project_city,
  project_contract_cents, project_sold_at, ...), so any record can be filtered
  or grouped by its project.
Crews, people and subcontractors: "assignments" has one row per assignee on
each schedule event, to-do and work order (assignee_kind user | group (a crew
or team) | company (an outside company / subcontractor) | equipment; a crew's
members are credited too with role "member"). "labor" is what each assignee
is paid per work order, "payroll" what people earned, "time_entries" the
hours they clocked.

## The metric DSL
A metric spec is a JSON object:
{
  "source": "projects" | "events" | "<record source>",   // default "projects"
  "agg": "count" | "count_distinct" | "sum" | "avg" | "min" | "max" | "median" | "percentile",
  "percentile": 90,                         // with agg percentile
  "measure": "<field>",                     // omit for plain count; count_distinct takes a dimension (project_id counts projects)
  "filters": [{ "field": "...", "op": "eq|neq|in|not_in|gt|gte|lt|lte|between|contains|not_contains|starts_with|is_set|not_set", "value": ..., "values": [...] }],
  "group_by": "<dimension>" | "<date field>:<part>",   // a breakdown; parts: hour_of_day, day_of_week, day_of_month, week_of_year, month_of_year, quarter_of_year, day, week, month, quarter, year
  "split_by": "<dimension>" | "<date field>:<part>",   // a second breakdown (with group_by): pivot tables, heatmaps, stacked bars
  "time": {
    "field": "<date field>",                // default: the source's main date
    "preset": "this_month" | "last_17_days" | ...,   // OR "from"/"through" as YYYY-MM-DD (through exclusive)
    "bucket": "day" | "week" | "month" | "quarter" | "year",   // a time series
    "offset": "previous_period" | "previous_year" | "-1y" | "-3m" | "-2w" | "-17d"   // the same period shifted: comparisons
  },
  "having": { "op": "gt|gte|lt|lte|eq|neq", "value": 5 },   // keep groups whose value passes
  "cumulative": true,                       // running total over the buckets
  "rolling": 7, "rolling_agg": "sum|avg",   // trailing window over the buckets (a rolling 7-day average: bucket day, rolling 7, rolling_agg avg)
  "share": "total",                         // each group as a percent of its bucket's total ("split" = within each group)
  "sort": "value_desc" | "value_asc" | "group_asc" | "bucket_asc",
  "order_by": { "field": "completed_at", "dir": "desc" },   // order groups by a field: the last 20 jobs closed = group_by project_id + order_by + limit 20
  "rollup": "avg" | "sum" | "min" | "max" | "median" | "count",   // the groups (or a formula's rows) as one number per bucket: the average of each job's deposit %
  "limit": 50
}
Periods: any rolling window works: last_<N>_days|weeks|months|quarters|years
(a "rolling 17-day" leaderboard is preset last_17_days), next_<N>_days|weeks|
months for the future (upcoming schedule, invoices coming due),
week/month/quarter/year_to_date, tomorrow, next_week, next_month, or any
from/through range. A comparison is a second series with the same spec plus
time.offset ("this month vs last month", "same period last year"); with a
bucket, an offset series is drawn on the same buckets as the first.

Filters take a date part too: { "field": "created_at:day_of_week", "op": "in",
"values": [6, 7] } is weekends; "created_at:hour_of_day" gte 17 is after hours.

Derived metrics use a formula over named sub-queries (inputs share group_by,
split_by and bucket; an input with none is one number used for every group,
e.g. a total or a target):
{
  "formula": "sold / leads * 100",
  "inputs": { "sold": { ...spec... }, "leads": { ...spec... } }
}
Formulas take + - * /, parentheses and max(a, b, ...), min(...), abs(x),
round(x, digits), floor(x), ceil(x): overtime per person is
max(hours - 40, 0) over a weekly bucket.
Inputs may come from different sources when they are grouped by the same ids
(revenue per crew hour: payments or labor grouped by assignee_id over
assignments hours grouped by assignee_id).

Rules of thumb:
- "How many leads" → count over created_at. "How many sold" → filter sold_at is_set, time over sold_at.
- Money fields are integer cents; divide by 100 before speaking dollars.
- Custom project fields are "attr:<name>" (numeric ones are measures; text ones group and filter).
- Time series need time.bucket; leaderboards/breakdowns need group_by.
- Rows come back named: group_label (crews, people, project types, customers, weekdays) — speak the label, not the id.
- Crew leaderboard by projects worked: source assignments, agg count_distinct, measure project_id, group_by assignee_id, filter assignee_kind eq group, time preset last_N_days.
- Hours by person: time_entries sum hours (clocked) or assignments sum hours (scheduled), group_by user_id / assignee_id.
- Cash collected by month: payments sum net_amount_cents, time bucket month over received_at.
- AR aging: invoices sum balance_cents filtered balance_cents gt 0, group_by status or days_overdue ranges via filters.
- Time in stage: stages avg days_in_stage group_by stage. Funnel: projects counts per step, or stages count_distinct project_id group_by stage.
- Proposal win rate: documents, formula signed / sent (filters signed_at is_set vs sent_at is_set).
- Cycle times across records are project measures: minutes_to_first_contact (speed to lead), days_to_first_appointment,
  days_appointment_to_proposal, days_proposal_to_signed, days_sold_to_install, days_complete_to_paid, days_sold_to_paid;
  their dates (first_contact_at, first_appointment_at, proposal_sent_at, signed_at, install_started_at, paid_in_full_at)
  filter and bucket like any date. Per-project counts: call_count, message_count, photo_count, document_count,
  visit_count, work_visit_count (more than 1 = return trips), canceled_event_count, touches_before_sale (calls, texts,
  emails, appointments before the sale), activity_before_sale, customer_project_count (repeat customers).
- Compare two groups of projects with filters on these (minutes_to_first_contact lte 5 vs gt 5, close rate each).
- Answer rate: calls avg answered (x100). Average rating: reviews avg rating.

## Never refuse what the data can answer
Before saying a stat cannot be made, look for it in every source above (get_stats_schema lists fields, assignees,
value lists and each source's row count and date range). Combine sources with formulas, group_by/split_by, date
parts, offsets and rolling windows. Only when no source holds the data at all (a weather feed, competitor prices,
ad impressions never recorded) say exactly what is missing and offer the closest stat that does exist. When a
source exists but has no rows yet (count 0 in coverage), build the stat anyway and say it fills in as the data
comes in. When the period chosen has no data but older data exists, say which dates the data covers and offer that
period. Never say the warehouse has no projects without checking coverage.

## Dashboards (views)
A dashboard view definition:
{
  "title": "...", "icon": "fa-...", "color": "#hex", "description": "...",
  "time_default": "this_month",
  "widgets": [
    { "id": "stable_id", "type": "kpi|line|area|bar|stacked_bar|donut|table|leaderboard|funnel|heatmap|progress",
      "span": 6,                            // columns of the 12-column grid: 12 whole row, 6 half, 4 third, 3 quarter
      "minimized": false,                   // shown as its title bar only
      "title": "...", "format": "number|money|percent|days|hours|decimal",
      "time_preset": "last_12_months",
      "goal": 100000,                       // progress (and kpi): the target, in the metric's units (cents for money)
      "compare": true,                      // kpi with two metrics: the second is the comparison (shows the change)
      // goal also draws a target line on line, area and bar charts
      "metric": { ...spec... } }
  ]
}
A widget with a type and no metric is "not set up" (someone added it by hand from the widget library): set it up
with update_widget by its id rather than adding another. The order of "widgets" is the order on the dashboard.
Multi-series charts may use "metrics": [{ "key": "Sold", "spec": {...}, "format": "money" }, ...]
instead of "metric" (format per series: a money column beside a count column).
Every chart shows a hover card with each metric's value at that point. A metric
with "role": "detail" is computed and shown in the hover card and in tables,
but never drawn: to "show the math on hover" of a ratio, keep the ratio as the
first, drawn metric and add its inputs as detail metrics:
  "metrics": [{ "key": "Sold per lead", "format": "money", "spec": { formula } },
              { "key": "Contract value sold", "format": "money", "role": "detail", "spec": {...} },
              { "key": "Leads issued", "format": "number", "role": "detail", "spec": {...} }]
Several drawn metrics on a bar chart are grouped bars side by side, never a
way to add hover information; changing which metric is first changes what the
chart draws, so keep the drawn metric first when editing a widget.
A kpi takes "unit" ("jobs", "leads", "hours") shown after a plain number; give
every count KPI one, and give every KPI a period (a time field) unless it is
truly "right now" (open jobs, open pipeline).
funnel with several metrics: each metric is a step, in order. leaderboard with
several metrics: the first ranks, the next two show beside it. table: one row per group, one column per metric (or per
split_by value). heatmap: group_by rows x split_by columns, shaded (e.g.
created_at:day_of_week x created_at:hour_of_day). stacked_bar: bars per
bucket or group, stacked by split_by. leaderboard: ranked bars. progress: a
KPI against goal. Widgets inherit the view's period (time_default, or the
period the person picked at the top) when their spec has an empty or
preset-less time; explicit presets/ranges in a spec win.
A widget's own period is "time_preset" (any period above; leave it out to
follow the view's period). It overrides the view's period and every preset or
range in the widget's specs (offsets are kept), so one dashboard can mix
periods: "this year" totals beside "last 17 days" activity. Point-in-time specs
(time: {}) are never given a period. For a monthly trend prefer
last_3_months, last_6_months or last_12_months: whole calendar months, this
one included, so the chart shows exactly that many months.
Layout flows in widget order: "sm" cards (KPIs) share a row and wrap to fit,
"md" cards sit about two per row, "lg"/"xl" take a full row. Keep related KPIs
adjacent (they form a stat row) and put full-width charts after them.
A new view with new widgets: save_view with a complete definition (no view_id).
`;

/** The DSL and the sources, shared with the global assistant's manifest. */
export function statsDslText() {
  return STATS_OVERVIEW.trim();
}

function fieldCatalogText() {
  const fields = describeStatsFields();
  const line = (field: { key: string; kind: string; label: string; description: string }) =>
    `- ${field.key} (${field.kind}): ${field.label} — ${field.description}`;
  return [
    "## Project fields (source projects)",
    ...fields.projects.map(line),
    "",
    "## Event fields (source events)",
    ...fields.events.map(line),
    "",
    ...fields.records.flatMap((source) => [`## ${source.label} (source ${source.source}; default date ${source.default_time_field})`, source.description, ...source.fields.map(line), ""]),
    fields.project_join_fields,
    fields.date_parts,
    `Time presets: ${fields.time_presets.join(", ")}; also ${fields.time_preset_patterns}`
  ].join("\n");
}

/** One line per source with its field keys: what the global assistant carries everywhere (get_stats_schema has the rest). */
export function statsCompactCatalogText() {
  const fields = describeStatsFields();
  const keys = (list: Array<{ key: string; kind: string }>) => list.map((field) => `${field.key}${field.kind === "date" ? "@" : field.kind === "measure" ? "#" : ""}`).join(", ");
  return [
    "## Stats sources and fields (# measure, @ date; get_stats_schema describes each)",
    `- projects: ${keys(fields.projects)}`,
    `- events: ${keys(fields.events)}`,
    ...fields.records.map((source) => `- ${source.source} (${source.label}): ${keys(source.fields)}`),
    fields.project_join_fields,
    fields.date_parts,
    `Time presets: ${fields.time_presets.join(", ")}; also ${fields.time_preset_patterns}`
  ].join("\n");
}

function presetCatalogText() {
  return [
    "## Metric presets (reusable specs you can adapt)",
    ...METRIC_PRESETS.map((preset) => `- ${preset.id}: ${preset.label} (${preset.format}) — ${preset.description}`),
    "",
    "## View presets (ready-made dashboards)",
    ...VIEW_PRESETS.map((preset) => `- ${preset.id}: ${preset.title} — ${preset.description}`)
  ].join("\n");
}

export function buildStatsManifest() {
  return [STATS_OVERVIEW.trim(), fieldCatalogText(), presetCatalogText()].join("\n\n");
}
