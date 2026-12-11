# CRM overview

Every CRM view can be shown as a **list**, a **board** or an **overview**. An
overview is a small dashboard of widgets about the view's rows: the pipeline they
move through, what is scheduled for them, a summary and the rows themselves. It
adds no record and no lead type: it reads the view's rows, the scope templates
(pipelines), the automations inventory and the view's scheduled actions.

Status: contract 2026-12-10 (coordinator session, branch `claude/crm-overview-20261210`).
Built by three sessions (see *Who owns what*).

## Words

| Word | Meaning |
|---|---|
| **view** | A saved CRM view (`crm/views.ts`). Its layout is `list`, `board`, `calendar` (appointments) or `overview`. |
| **overview** | A layout: widgets in rows, stored on the view as `definition.overview`. |
| **widget** | One tile of an overview: a `kind` and a `style`. Every widget has a three-dot menu (style, size, remove, move). |
| **pipeline** | What a view's rows move through. For projects, a scope template with stages. For contacts, a select field on the contact whose options are the stages (see *Contact boards*). |
| **stage transition** | An automation that moves a row from one stage to another, to another pipeline, or out (won, lost). Detected from the declaration, never a category someone picks. |
| **scheduled action** | A list action (text, email, to-do, tag, …) set to run on a view's rows at a date and time, once or every year. |

## The view definition

`viewDefinitionSchema` gains:

```ts
layout: "list" | "board" | "calendar" | "overview"   // a new view defaults to "overview"
overview: {
  widgets: Array<{
    id: string;                     // stable within the view, e.g. "w1"
    kind: "pipeline" | "schedule" | "summary" | "list" | "automations";
    style: string;                  // per kind, see below; "" = the kind's default
    span: "full" | "half";          // full = the whole width, half = half of a row
    options?: Record<string, unknown>; // per kind (e.g. list: columns; summary: stat keys)
  }>                                // max 12
} // default { widgets: [] } = the default arrangement below
```

An empty `widgets` means the **default arrangement** (computed in the browser and by the
agent from the same constant, never stored until someone changes it):

1. `pipeline`, `board` style, full
2. `schedule`, `timeline` style, full
3. `summary`, half · `list`, half (summary on the left)

Styles: `pipeline`: `board` (default) or `flowchart`; `schedule`: `timeline` (default) or
`agenda`; `summary`: `stats`; `list`: `compact`; `automations`: `words`. Unknown styles fall
back to the default. Changing a widget is an ordinary unsaved view change (Save for everyone /
Save as new view / Discard), like changing a filter.

Base and preset views keep the layout they have. `blankDraft` (New view) starts on `overview`.
The agent (`crm/assistant.ts`) documents and validates `layout: "overview"` and
`overview.widgets` in `crm_show` / `crm_save_view`, so "show this as a flowchart" works.

## Layout of the overview

Widgets fill rows: a full widget takes a row, two halves share one. The overview must work
in a narrow panel (the docked assistant open on the left): it follows the panel's own width
with container queries, and below ~620 px every widget is
full width. Heights: pipeline ~ 220–320 px, schedule ~ 180–240 px, half widgets ~ 280 px with
their own scroll. Our styled controls only.

## Pipeline widget

Reads `POST /v1/crm/organizations/:orgId/map` with the draft view
(`{ collection, definition, search }`, same body and permission as `/query`):

```ts
{
  ok: true,
  pipelines: Array<{
    id: string;               // "pipeline:<template id>" or "field:<collection>:<field key>"
    kind: "scope" | "field";
    label: string;
    template_id?: string; field_key?: string;
    stages: Array<{
      id: string;             // the group value rows carry (opportunities: "<template id>:<stage id>"; field: the option value)
      title: string; color: string;
      column: number;         // 0-based position left to right; stages in the same column stack
      count: number; value_cents: number; avg_days_in_stage: number | null;  // over the view's rows
      automations: { total: number; by_topic: Record<string, number> };
      depends_on: string[];   // stage ids this one follows (the template's own order)
    }>;
    edges: Array<{ from: string; to: string; kind: "order" | "automatic"; refs: string[]; label: string }>;
    exits: Array<{ from: string; to: { kind: "won" | "lost" | "pipeline" | "new_leads" | "field"; id?: string; label: string }; refs: string[]; label: string }>;
    entry?: { count: number; automations: number; label: string }; // new leads before any stage, opportunities only
  }>;
  automations_visible: boolean;  // false: counts only, the caller cannot open the inventory
}
```

- **Which pipelines.** Opportunities: the scope templates of the rows' plans; if the rows are in
  none, the organization's sales pipelines. A view filtered to one pipeline shows one. Contacts:
  the field the view groups by when it is a select field, else none (the widget offers "Group by
  a field to see a pipeline"). Several pipelines: the widget shows one with a switcher (‹ name ›).
- **Columns.** From the stages' `depends_on` as the engine readies them (a stage with none
  follows the stage before it in the template's order, unless the template says they run
  together). Stages in the same column are parallel.
- **Order edges** are the template's own order; **automatic edges** come from stage transitions.
- **Counts** of automations are per stage from the inventory (`group.stage_id`), for anyone who
  can query the view; the entries themselves (hover detail) come from
  `GET /v1/automations/organizations/:orgId/inventory?template_id&stage` and only when
  `automations_visible`.

**Board style** (default): each stage is a full-height rounded column styled like a board column
(coloured top border, `--stage-color`, the `fm-stage-*` look) with no cards: title, count, value,
days in stage, and a row of small automation chips (count by topic). Stages in the same column
stack vertically with a gutter, so earlier stages are taller. Automatic edges are drawn as thin
arrows over the gaps; exits (won/lost/another pipeline) as end caps on the right.

**Flowchart style**: equal nodes joined by arrows, branching like a tree.

**Hover / focus** on a stage: a card with count, value, average days, and its automations in plain
English (title or `words.summary`, transitions first, each with its ref on hover), "Open in
Automations" (`FirstMateCrmAutomations.open({ template_id, stage_id })`) and "Show these rows"
(filters the list widget / switches the view to the stage). Hover on an edge: the automations that
make it. Keyboard reachable; works with touch (tap opens the card).

## Stage transitions (inventory)

Each inventory entry gains a derived, optional `moves`:

```ts
moves?: Array<{ from_stage_id?: string; to: { kind: "stage" | "next_stage" | "won" | "lost" | "pipeline" | "new_leads" | "field";
  template_id?: string; stage_id?: string; field_key?: string; value?: string; label: string } }>
```

Derived from the declaration alone (`automations/inventory.ts`, one rule per kind):
- a `scope_trigger` (or binding) that completes a stage node, or a node whose completion completes
  its stage → `next_stage` (the map resolves it to the following stage or stages);
- `sales.markWon.v1` / `sales.markLost.v1` → `won` / `lost`;
- `scopes.activateTemplate.v1` → `pipeline` (its template); `contacts.startLead.v1` → `new_leads`;
- `contacts.setField.v1` on a field → `field` with the value it sets.

A declaration may also carry an explicit `moves_to: { template_id?, stage_id?, field_key?, value? }`
(for custom code the inventory cannot read); the inventory honours it. Nothing else marks an
automation as a transition, and nothing is a separate category: the Automations app may filter on
`moves` but lists them as before.

## Contact boards

A board of contacts (realtors and other referral partners, past customers) is a contacts view grouped
by a **select field on the contact**. Nothing new is stored: the field is an ordinary contact custom
field (Settings › Fields, entity `contact`).

- The `contacts` collection lists the organization's contact custom fields in its field catalog
  (select fields groupable and `writable`), so views filter, group and show them.
- Dragging a card on such a board writes the field through the contacts writer, with the contact's
  revision.
- **Automatic moves**: contact automations gain an action *Set a contact field*
  (`contacts.setField.v1`, catalog category `pipeline`, input `{ field, value }`), so a rule like
  "when tag Referral partner is added, set Partner stage to New partner" or "when Partner stage
  changes to Introduced, text them a week later" is a transition the map draws.
- What kind of contact a board is for is the view's filter (a tag such as *Referral partner*, a
  field), never a contact type built into the platform.

**Preset** (roofing and exteriors, and the base pack where it fits): contact field *Partner stage*
(New partner, Introduced, Referring, Top partner, Dormant), a contacts view **Referral partners**
(tag *Referral partner*, grouped by Partner stage, layout `overview`, pinned) and two or three
contact automations with titles and descriptions. Presets only add. The fully set up demo roofing
company (Signup Suite master, preset `demo_roofing_company`) gets them, with a few sample partners.

## Schedule widget and scheduled actions

A scheduled action runs one list action on a view's rows at a time:

```ts
{ id, view_id, action_id, input, label,                   // label: "Merry Christmas text"
  when: { at: string /* ISO */ } | { yearly: { month: 1..12, day: 1..31, time: "HH:MM" } },
  time_zone: string,                                        // the organization's by default
  enabled: boolean, created_by: string, revision: number,
  last_run?: { at, done, failed, skipped }, next_run_at: string }
```

- Stored in the CRM SQL store (new table, bump the store's `schemaVersion`). Routes under
  `/v1/crm/organizations/:orgId/views/:viewId/scheduled-actions` (GET list, POST, PATCH with
  `expected_revision`, DELETE), declared in the CRM access table; creating one needs what running
  the action by hand needs plus `manage_company_settings` for a shared view.
- It runs on the platform worker at `next_run_at`, as its creator with **fresh authorization**
  (the creator's current access, the rows the view gives them then), through the list action's
  unattended handler, with the same caps, opt-outs and quiet hours as a clicked run. A view or
  action that no longer exists, or a creator who lost access, skips the run and says why.
- The automations inventory lists each one (source `scheduled_action`, group = the view), with
  title, description and words like any other entry.
- **Schedule widget**: a horizontal time axis (now → the next ~90 days, scrollable; `agenda` style
  is a list by date) with the view's scheduled actions as markers, the count of rows each would
  reach today, and contact date automations that fall in range (birthdays) as light markers.
  "Schedule an action" opens the list action picker for this view plus a date/time and once/yearly.

## Summary, list and automations widgets

- **summary** (`stats`): rows in the view, value, new in the last 30 days, won/lost in the last 30
  days (opportunities), average days in stage, and the view's automation count. Reads `/query`
  (the same result the list uses) and the map; no new endpoint.
- **list** (`compact`): the view's rows with its columns, clicking a row opens the drawer.
- **automations** (`words`): every automation that touches the view's pipeline(s) and its scheduled
  actions, in plain English, grouped by stage; opens the Automations app on a row.

## Who owns what (2026-12-10 build)

| Session | Owns |
|---|---|
| **overview-server** | `views.ts` schema (layout, `overview`), the `/map` route and its builder (`crm/map.ts`), inventory `moves` and `moves_to`, the contacts collection's custom fields, `contacts.setField.v1` and the contact rule action (server and the CRM settings editor row), the agent's view format, the Referral partners preset and demo data, `crm.md` updates. |
| **overview-ui** | The Overview layout in `apps/crm/app.js` (layout button, New view default, the widget grid, menus, the shared widget registry `window.FirstMateCrmOverview`), the pipeline, summary, list and automations widgets (`apps/crm/overview*.js`, `overview.css`), contact board drag, language keys, browser test. |
| **overview-schedule** | Scheduled actions: store, routes, worker run, inventory source, and the schedule widget (`apps/crm/overview-schedule.js`) registered through `FirstMateCrmOverview.registerWidget`. |

Widget registry (overview-ui defines it first, in its skeleton commit):

```js
window.FirstMateCrmOverview.registerWidget(kind, {
  title: (L) => string, icon: 'fa-…', styles: [{ id, label }], defaultStyle,
  mount(host, ctx) { return { update(ctx), destroy() } }
});
// ctx: { orgId, view /* the draft */, result /* last /query result */, map /* last /map result or null */,
//        style, span, size: { width, height }, api, L, esc, openDrawer(rowId), openAutomations(scope),
//        listActions /* FirstMateListActions */, showRows(filterPatch), refresh() }
```

Each session commits on its own branch from `claude/crm-overview-20261210`, rebases on
`devpush/codex/consolidated-firstmeasure-20260923`, runs the tests its change touches, ships to dev
itself with `tools/dev-push/submit.mjs --wait` and reports the release id. The browser must
tolerate the server pieces not being live yet (a 404 from `/map` or the scheduled actions routes
shows the widget's empty state, never an error).

Tests: `tests/crm-views.test.ts`, `tests/crm-app-browser.test.mjs`, `tests/route-access.test.ts`
(new routes), and new `tests/crm-map.test.ts`, `tests/crm-scheduled-actions.test.ts`,
`tests/crm-overview-browser.test.mjs`.

