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
| **widget** | One tile of an overview: a `kind` and a `style`, drawn by the shared [dashboard](dashboards.md). Every widget has a ⋯ menu (style, size, minimize, settings, move, edit layout, remove). |
| **pipeline** | What a view's rows move through. For projects, a scope template with stages. For contacts, a select field on the contact whose options are the stages (see *Contact boards*). |
| **stage transition** | An automation that moves a row from one stage to another, to another pipeline, or out (won, lost). Detected from the declaration, never a category someone picks. |
| **scheduled action** | A list action (text, email, to-do, tag, …) set to run on a view's rows at a date and time, once or every year. |

## The view definition

`viewDefinitionSchema` gains:

```ts
layout: "list" | "board" | "calendar" | "overview" | "map" | "tiles" | "pipeline"   // a new view defaults to "overview"; pipeline: GP-717 (crm.md)
pipeline?: { style: string; options?: object }       // the pipeline layout's own widget settings
overview: {
  widgets: Array<{
    id: string;                     // stable within the view, e.g. "w1"
    kind: "pipeline" | "schedule" | "summary" | "list" | "automations";
    style: string;                  // per kind, see below; "" = the kind's default
    span: number;                   // columns of 12; "full"/"half" (saved before columns) are read as 12/6
    minimized?: true;               // collapsed to its header bar (Minimize / Restore in its menu)
    options?: Record<string, unknown>; // summary: { stats: [ids in order] }; list: { parts: ["sub","stage","value"] }
  }>                                // max 12
} // default { widgets: [] } = the default arrangement below
```

An empty `widgets` means the **default arrangement** (computed in the browser and by the
agent from the same constant, never stored until someone changes it):

1. `pipeline`, `board` style, 12
2. `schedule`, `timeline` style, 12
3. `summary`, 6 · `list`, 6 (summary on the left)

Styles: `pipeline`: `board` (default) or `flowchart`; `schedule`: `timeline` (default) or
`agenda`; `summary`: `stats`; `list`: `compact`; `automations`: `words`; `map`: `tray`. Unknown styles fall
back to the default. Changing a widget is an ordinary unsaved view change (Save for everyone /
Save as new view / Discard), like changing a filter.

Base and preset views keep the layout they have. A new view opens on its kind's first usual layout.
The agent (`crm/assistant.ts`) documents and validates `layout: "overview"` and
`overview.widgets` in `crm_show` / `crm_save_view`, so "show this as a flowchart" works.

## Layout of the overview

The overview is a host of the shared dashboard ([dashboards](dashboards.md)): `overview.js` registers the CRM's kinds
into the shared pool, provides the scope `crm_view` (the view on screen), and gives the kinds the view, the result and
the map through the dashboard's `context`. A CRM kind that names another view (`options.view_id`, its "CRM view"
setting), or that sits on another dashboard, reads that view, its rows and its map itself (`viewSource` in
`overview.js`); the overview may hold any kind of the pool (a Stats chart keeps its own fields); the library draws the 12-column
grid, shares the height, minimizes, and owns the ⋯ menu, the settings panel, edit mode and the widget library. There
is no grid, menu or height code in `overview.js`. Every change the library hands back is an ordinary unsaved view
change (`definition.overview.widgets`).

Widgets fill rows while their spans fit in 12. The overview must work in a narrow panel (the docked assistant open on
the left): it follows the panel's own width, and below ~620 px every widget is full width.

**Editing the layout.** The header's **View** button (Filters, Display and, on an overview, Widgets › Edit layout and
Add widget) or a widget's ⋯ › Edit layout starts edit mode: drag to move, drag a right edge to resize (snapping to
3, 4, 6, 8, 9, 12 with the row's neighbour giving or taking the room), insert at a gap from the widget library, remove,
Done. **Settings** (⋯ › Settings…): the summary chooses which numbers it shows and their order (`options.stats`:
rows, value, new, won, lost, days, automations); the list chooses what each row shows besides its name
(`options.parts`: sub, stage, value). The assistant writes the same fields with `crm_save_view`.

**Filling the height.** The overview fills the content area under the header exactly: no page scroll, no empty band.
Rows share the height by what each widget **kind declares** in the registry (`height`), never by position:
`{ grow: weight, min: px }` takes a share of what is left by weight, and a kind with no `height` keeps its natural
height. Pipeline `{ grow: 2, min: 195 }`; summary and list `{ grow: 1, min: 110 }`; automations `{ grow: 1, min: 120 }`;
schedule natural (~170 px). A row of two halves takes the larger weight and minimum of the two. A widget's handle may
say more: `preferredHeight()` caps its growth at what its content can use (the pipeline: its levels at their natural
row height, so its columns are not stretched empty; the rest goes to the other rows), and `minHeight()` raises its
minimum to what its compact layout needs (the summary). Rows get px tracks, shared by weight between their minimum and
cap; when every growing row is capped, what is left is still shared. A widget that changes those calls
`ctx.relayout()`. The pipeline's stage rows stretch to the height they get (`--ov-fill`, at most 420 px a level).
The **summary** always shows all of its numbers by reflowing, never by scrolling inside: the tiles with icons when they
fit its height, otherwise compact stats (number over label, short money, no icon) in as few rows as its width allows
(one row of 6 or 7 on a half of a wide screen).
**Settling.** A row whose widget says what it can use (the pipeline) gets that before the others grow above their
minimum; the rest is shared by weight. What a widget reports never depends on the height it was given, its own
scrollbars (the pipeline's scroller keeps a stable gutter) or anything drawn over it (the hover card): otherwise the
two would chase each other and the overview would flicker. A pass runs only when the content area's size changes, the
widgets are drawn again, or a widget's reported heights change; if passes asked for by widgets alone would undo each
other (A→B→A), the overview keeps the layout and stops listening to widgets until the content area or the widgets
change (`data-fmd-held` marks it; the browser test fails on it). The browser test watches every tile's height for 2 s
after load, after resizes and with the pointer resting on a stage, with real scrollbars.
When the minimums do
not fit (a short window), or the panel is narrow enough that halves stack (≤ 620 px), the overview falls back to
natural heights and the page scrolls. Recomputed by a ResizeObserver on the content area; written only when it
changes.

**Minimize.** Every widget's ⋯ menu has Minimize / Restore, saved as `minimized: true` on the widget (an ordinary
unsaved view change; the agent sets it the same way). A minimized widget is its header bar only: title, its key number
(`key(ctx)` in the registry: summary "41 in this view", list "41 rows", pipeline "41 in the pipeline") and a restore
chevron; its row keeps its natural height, so its share goes to the others. Two minimized halves are two header bars
side by side. Collapse and expand fade the body (none with reduced motion). Our styled controls only.

The CRM header above it is one row: the view picker, search, View (a menu: Filters, which drops the view's conditions
down as a panel, a sheet on a phone, in the one condition contract; Display; and the overview's widgets; it carries
the number of filters on), the layout switch (Overview, List, Board), Actions, the view menu and settings. Its buttons become icons when the header's own width is under ~1100 px; when
even that does not fit, the picker takes a line of its own. Overview is the default layout of a new view.

**Overview ↔ Board transition (GP-698).** Switching a view between Overview and Board, on the same rows, animates.
The stages the two share glide from one to the other: the stage boards of the **first** pipeline widget only (others
just fade) and the board's columns, matched by the stage key (`data-ov-col` on a stage board, "<template>:<stage>" or a
field's option value, equal to the column's `data-col`). Inside each box the old contents leave first (automations
fade; cards slide out to the left, last first), the box moves to its new place and size, then the new contents flow in
from the left one after another, top down (cards on the board, automation lines on the overview). Everything else
crossfades. With no shared stage it is a plain crossfade; under reduced motion, or when the switch has to query again,
it switches at once. It lives in `app.js` ("Overview ↔ Board transition"): a copy of the old content is kept over the
new one while it is drawn underneath, and stand-in boxes in that layer do the moving, so the dashboard renderer and the
board know nothing of it. The overview keeps the last map it read (`lastMap`) so coming back draws the pipeline at once,
and its handle's `ready()` says when a map still on its way has arrived. Test: `tests/crm-app-browser.test.mjs`
(GP-698).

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
    // Only where something moves a lead ("Arrows come from what moves a lead"): an automation or a call script's
    // outcome (automatic), a movement rule (rule), or people finishing a stage's to-dos (step, `steps` names them).
    edges: Array<{ from: string; to: string; kind: "automatic" | "rule" | "step"; refs: string[]; label: string; steps?: Array<{ node_id: string; title: string }> }>;
    exits: Array<{ from: string; to: { kind: "won" | "lost" | "cancelled" | "pipeline" | "new_leads" | "field"; id?: string; label: string }; kind: "automatic" | "rule"; refs: string[]; label: string }>;
    entry?: { count: number; automations: number; label: string }; // new leads before any stage, opportunities only
    lost?: {                  // sales pipelines only (the template has the built-in `sales` category): the Lost lane
      window_days: 30;
      total: number; value_cents: number;     // sales plans of this template marked lost in the window
      by_stage: Array<{ stage_id: string | null; count: number; value_cents: number }>; // stage order, null last
      reasons: Array<{ reason: string; label: string; count: number }>;              // top 5 recorded reasons
      refs: string[];         // this pipeline's automations and rules that move to lost (empty without automations_visible)
    };
  }>;
  linked: Array<Pipeline>;     // scope pipelines the ones above hand off to (an exit { kind: "pipeline", id }), and
                               // those they hand off to in turn: breadth first, at most MAX_LINKED (6), none twice,
                               // none already among them; same shape, no entry, counts over the view's rows
  automations_visible: boolean;  // false: counts only, the caller cannot open the inventory
}
```

- **Which pipelines.** Opportunities: the scope templates of the rows' plans; if the rows are in
  none, the organization's sales pipelines. A view filtered to one pipeline shows one. Contacts:
  the field the view groups by when it is a select field, else none (the widget offers "Group by
  a field to see a pipeline"). Several pipelines: the widget shows one with a switcher (‹ name ›).
- **Columns.** From the stages' `depends_on` as the engine readies them
  (`work/service.ts` `recalculateWorkPlan`): a stage readies when every node it depends on is completed or
  skipped, and a stage with **no** `depends_on` readies as soon as its phase is active, beside every other such stage.
  So a stage's column is one more than the furthest stage it waits for (`crm/map.ts` `stageColumns`), and stages
  without `depends_on` are all in column 0. Every library sales template chains its stages with `depends_on`.
  Stages in the same column are parallel.
- **Edges** are only what moves a lead along them: see "Arrows come from what moves a lead". The template's order alone
  draws none (it still sets the columns).
- **Counts** of automations are per stage from the inventory (`group.stage_id`), for anyone who
  can query the view; the entries themselves (hover detail) come from
  `GET /v1/automations/organizations/:orgId/inventory?template_id&stage` and only when
  `automations_visible`.

Built (`crm/map.ts`, route in `crm/api.ts`). `/v1/crm` is not a prefix the route access tables cover
(`platform/security/route-access.ts`), so `/map` declares its access as `/query` does: `requirePlatformAuth` with the
CRM app, `crm.views` and the collection's permission. One collection read, one scope template read (leads) or one
contact rules read (contacts), and one inventory read (`readAutomationEntries`) per request; the full scans are in
`docs/optimization-backlog.md` ("CRM views build every row on every query"). The response also carries `collection`
and `view_id`. Details as built:

- An edge's `label` is the automation's title (else its summary) when one automation makes it, else "n automations";
  without `automations_visible` the labels are generic and `refs` empty.
- An exit `pipeline` comes from `scopes.activateTemplate.v1` (with `id`) and `scopes.activateFromProposal.v1` (no id:
  "the scopes sold on the proposal", which is how a sale reaches production).
- `next_stage` from the last stage (nothing depends on it) draws no edge: the plan simply finishes.
- **Field pipelines** (contacts grouped by a select field): stages are the options in order, `column` their index,
  `depends_on` the option before (columns only: arrows are the contact rules that set the field). `value_cents` sums the contacts' `value_won_cents`;
  `avg_days_in_stage` is always `null` (when a field changed is not kept on the row). A stage's automation count is
  the contact automations whose conditions pin the field to that value (`contact.cf.<field>` equals it).
  An automatic edge from `""` means *from no value* (a rule that sets the field on a contact without one, such as on
  tagging); `entry` counts the rows with no value and those automations, labelled "Not set".

### Lost lane

Losing a lead is a person's action from any stage of a sales pipeline (`sales.markLost.v1`, the leads list, a flow
outcome), so the map carries a `lost` lane on every scope pipeline, in `pipelines` and `linked`, whose template has the
built-in `sales` category; other pipelines and field pipelines have none (no switch). It is read, never stored
(`crm/lost.ts`):

- **Which losses.** The `opportunity.lost` work events of the last 30 days that name a plan
  (`setOpportunityOutcome` emits one per sales plan it closes), latest per plan, whose plan is still lost. A lead lost
  before it had any sales scope (no plan) is not in any pipeline and is not counted.
- **Who sees them.** Only projects among the viewer's opportunity rows (branch and department access, `rowAccess`).
  The view's own filter and search do not apply: a view usually shows open leads only.
- **Which stage.** The event does not say, so it is worked out from the plan's stage state as the loss left it: the
  plan's manual stage override when it has one (what the board showed); else the stage node the loss canceled while it
  was `active`, else one it canceled while `ready`, read from the node's transition history (`metadata.history`, the
  last entry `to: "canceled"`); else the last stage it completed or skipped (lost after the last stage). With none of
  those, or a stage the template no longer has, it counts under `stage_id: null`, "stage unknown".
- **Value** is the project's proposal value, as a stage's `value_cents`.
- **Reasons**: the event's `reason` (else the plan's `outcome_reason`); the default `"lost"` is not a reason. The label
  is the reason with `_` as spaces, capitalised. Top 5 by count.
- **Refs**: this pipeline's inventory entries with a move to `lost`. The automated `lost` exits stay in `exits` as
  before; the overview merges their refs into the lane.

One `work_events` range read (the organization's events since the window start, by `work_events_org_created_idx`)
plus one plan and one node read per lost plan, on every `/map` of an opportunities view
(`docs/optimization-backlog.md`, "CRM views build every row on every query").

### Flowchart data: stage lists, sources, outcomes

`/map` also carries what the flowchart of full-height boards draws (2026-12-14). All of it is additive: every field
above stays. Nothing is per trade or per organization; it comes from the scopes, the source catalog and routing.

- **`stages[].automation_list`**: every inventory entry acting in the stage (`group.stage_id`) as
  `{ ref, title, when, then, phase, trigger: { kind, event, label }, topic, enabled, edit }`, `when`/`then` from the
  entry's `words`. `phase` (`crm/map.ts automationPhase`): a hook on the stage node itself is `enter` when it readies
  or starts (so what entering Signed does, even marking won, is `enter`) and `exit` when it completes or is skipped; a
  sequence is `enter` (it starts with its work item); anything else that moves the lead (a stage, won, lost, a
  pipeline) is `exit`; the rest (events such as a proposal viewed, timers, replies, hooks on work inside the stage) is
  `during`. Ordered enter, during, exit, then title. Field pipelines: an entry that moves is `exit`, else `during`.
- **`sources[]`** (scope pipelines in `pipelines`; `linked` ones have none): entry boards
  `{ id, kind, label, channel, count, to, routed, refs, automation_list }` that always add up to the pipeline's open
  leads in the view (`new_lead` or `open`, in this pipeline or still new leads). A lead counts on its catalog source
  (`kind: "catalog"`, the one `receiveLead` stamped by the catalog's rules, the condition contract); with none, on a
  board named from its own data (`kind: "raw"`, `id` `raw:<lead_source.kind>`, labelled by the leads' most common
  `lead_source.label`, else the kind); with no source data at all, on "No source" (`kind: "none"`). `to` is intake
  routing run on a lead carrying the source (`scopes/router.ts matchIntakeRule`, on `{ source, lead_source }` as such a
  lead has them): the first matching rule, else routing's default (`routed: false`). A scope that is this pipeline is
  `{ kind: "stage", id: <first stage> }`, another is `{ kind: "pipeline", id }`, no scope is `{ kind: "new_leads" }`.
  `refs` are the routing entry that decides it; `automation_list` is empty (that entry is the arrow). A catalog source
  with no open leads shows only when a rule routes it into this pipeline. At most `MAX_SOURCES` (8), most leads
  first, "No source" after named boards of the same count; past that the smallest fold into one "Other" board
  (`kind: "other"`, routing's default). A display cap, not a shortcut. To attribute raw kinds to real sources, add
  catalog sources whose rules match them (Views › Settings › Lead sources, e.g. `lead_source.kind equals referral`).
- **`color` and `icon`** on every pipeline, stage and outcome. A scope pipeline's are its template's own (set in the
  scope editor; library scopes bring theirs as data); a template with none gets a colour from `MAP_PALETTE` keyed by
  its id (no red or green near Lost and won) and a generic icon. A stage uses its own (`color`/`metadata.color`,
  `icon`/`metadata.icon`), else its pipeline's. A hand-off outcome takes its pipeline's, and a fallback colour a
  sibling hand-off already has moves to the next free palette colour, so two side by side never match (an
  organization's own colours are never changed). Won, lost and cancelled carry `"won"`, `"lost"`, `"cancelled"`: the
  overview draws those meanings in its own colours. Field pipelines take the field options' colours.
- **`won_stage_id`** and **`stages[].won`**: a scope's won stage is the latest stage (by column, then template order)
  with an automation in it that moves to won (e.g. Signed, whose entering marks the sale won; `won_stage_by:
  "marks_won"`). In a sales pipeline whose sale is marked won only by hand, it is the latest stage that hands the lead to
  another pipeline (`"hands_off"`: Signed starting Roofing, Gutters or Siding). A hand-off from an earlier stage is an
  exit part-way (Appointment sending a lead to an insurance claim or a repair): an outcome with that stage in `from`,
  not the won stage, so the overview places its column after that stage. Nothing is per trade. That stage is the pipeline's won end (Jack, 2026-12-14: there is no separate won status,
  Signed is won) and carries `won: { count_30d, value_cents }`: every lead the viewer may see
  that this pipeline won in the last 30 days, as the Lost lane counts losses (a view usually shows open leads only).
- **`outcomes[]`**: the ends, `{ id, kind, label, count, value_cents, from, auto_from, from_refs, refs,
  automation_list, pipeline_id?, field_key?, window_days? }`, ordered won, cancelled, lost, pipelines, fields. An
  outcome exists only when something moves a lead there (an exit: an automation, a call script's outcome or a movement
  rule); nothing is assumed of a sales pipeline (Jack, 2026-12-21: no built-in Lost, Cancelled or Won). `from` are the
  stages its exits leave from, `auto_from` those an automation or call outcome moves from (a rule's are not), and
  `from_refs` the refs behind each one (what a click on that arrow lists). With a won stage there is no `won` outcome.
  Lost counts the Lost lane's losses less the cancelled ones. **Cancelled** counts losses that left a stage something
  moves to Cancelled from, or that carry the cancellation reason (`CANCELLED_IN_WINDOW_REASON`, what
  `cancelSaleInWindow` records). A rule or an automation into Lost or Cancelled is listed on that board
  (`automation_list`), a rule in the `enter` phase. A hand-off (`kind: "pipeline"`, the
  template's name, `from` the stages that start it, usually the won stage) counts the view's rows in that pipeline,
  like a linked pipeline. A move back to new leads is not an end and is only in `exits`. `lost` and `exits` are
  unchanged (the lane still counts every loss; the won exit stays in `exits`).
- **Projects views** (`collection: "projects"`) are drawn like leads: the scope templates in the view's filter, else
  those its rows are in (production pipelines such as Roofing, Gutters, Siding included), with project counts per
  stage, the same colours, icons and automation lists. They show where work is, not how a sale ends: no `sources`, no
  Lost lane and no won, lost or cancelled outcomes (a pipeline's last stage is just its end); hand-offs stay, and a
  sales scope keeps its `won_stage_id`. `entry` counts projects whose `phase` is `new_lead`.
- **Every automation is listed on its board, one that only moves the lead too** (Jack, 2026-12-22; this replaces "an
  arrow is not an automation" of 2026-12-14). Starting a scope, a trigger finishing the stage, marking won or lost are
  rows and count in `automations`, so a click on an arrow has a row to light where the automation lives. A row carries
  its condition (`only_if`), and the arrow's dropdown shows it: when, if, what. Hand-off outcomes list nothing (what
  happens when a lead enters that pipeline is on its first stage's `enter` rows), and a source's routing entry is its
  arrow (`refs` only).
- **A trigger is an arrow only where it takes the lead** (`automations/inventory.ts byEvent`). One that acts while the
  stage is not reached yet (`node.status` blocked or pending) moves nobody. When the event that finishes a stage also
  skips the stages after it, the arrow goes to the first stage it does not skip; when it skips them all, to the
  pipelines the stage starts as it finishes. Two triggers that want different values of one payload field (two
  results) never stand for each other's arrow.
- With the inventory hidden from the viewer (`automations_visible: false`) every `refs` and `automation_list` is
  empty; counts, routes and arrows stay.

### Leaving part-way and entering part-way

- **A result chooses an exit.** A result outcome with `action: "none"` (work configuration `follow_ups.outcomes`)
  only records; scopes act on its `crm.disposition.recorded` event. The Blue Bird and master demos give Sales two:
  "Insurance claim" and "Small repair". Appointment and Proposal each carry an external trigger that completes the
  stage the lead is in when one is recorded (`payload.outcome_id`, `node.status` ready or active), and one that skips
  the later stages (`node.status` blocked); their `onCompleted` hand-offs start the chosen pipeline on the same
  `payload.outcome_id`, which the completion carries. So the lead leaves Sales there, and `/map` draws an outcome
  column from that stage. Nothing new in the engine: the one condition contract and `scopes.activateTemplate.v1`.
- **A routing rule may name an entry stage** (`rules[].stage_id`, scopes/router.ts `enterAtStage`): the scope starts,
  then every stage the entry stage waits for is skipped with its open work (reason `intake_routing`). `/map` lands that
  source board's arrow on the stage (`sources[].to.id`). The demos route "Free inspection web form" to Appointment.
- **Where a hand-off board ends.** Each `kind: "pipeline"` outcome carries `exits[]`
  (`{to: {kind: "outcome"|"stage", id}, via: "handoff"|"lost"|"won", label, count_30d?}`, `crm/map.ts` `handOffEnds`):
  that pipeline's own ends resolved onto this map, one level. Its hand-offs land on this map's outcome for the same
  pipeline (an insurance claim's Approved on Roofing), or this pipeline's first stage when they come back; its Lost,
  cancelled or own lost column (`canceled_column`, "Denied") on this map's Lost; its won (an outcome, or a stage that
  marks won) on this map's won end. Ends that land on nothing shown are left out. `closes: true` when it has no ends
  at all (Repair just finishes).

### Routing by source

Clicking a source board opens "what happens to a new lead from this source", read and written as one automation
(`crm/source-routing.ts`). It is a view over intake routing, the rules `receiveLead` runs in order, and adds no
storage. A rule relates to a source through its `lead_source.source_id` clause (`equals`/`in`):

- **own**: it names only this source;
- **shared**: it also names other sources, or none (it applies to every source);
- **none**: it names others only.

The source's own rule with no other condition is its **default**, and rules after it never run for it.

Every source board on the map has routing (`routing_ref`), not only catalog sources. A **raw source**, a kind of lead
the catalog does not know (Referral, Door knocking: the map's `raw` boards), has the id `raw:<lead_source.kind>`
(encode it in the path). Its rules relate to it through `lead_source.kind` instead, and its own rule names the kind
and an empty `lead_source.source_id`, so a catalog source's leads of the same kind never match it. A rule naming a
catalog source, or excluding this kind, is not its. Its label is its leads' most common `lead_source.label`. Taking a
raw source out of a shared rule adds `lead_source.kind` `not_equals` the kind, which also leaves out catalog leads of
that kind. The `other` board (past the cap) has no routing of its own and lists its folded boards in `members`, each
with its `routing_ref`. "No source" has none. A source with no rule reads the organization's default ("it starts
“Sales” at “First call”"), and its first save writes its own rule.

- `GET /v1/crm/organizations/:orgId/sources/:sourceId/routing` returns `{routing}`:
  - `source`, `revision` (intake routing's), `routing_on`, `trigger`;
  - `branches[{rule_id, title, description?, enabled, when, then: {entry, template_id?, stage_id?, template_name, stage_title}, shared, other_sources?, english}]`.
    `when` is the rule's conditions without the source clause, in the one condition contract, or `null`;
    The stage is never blank: `then.entry_stage_id` and `stage_title` name where the leads land, the pipeline's first
    stage (the first that waits on no other) when the rule names none; `stage_id` stays as the rule has it, so a
    branch sent back unchanged is unchanged;
  - `default`: the source's own (`from: "source"`) or the organization's (`from: "organization"`, `shared: true`);
  - `english`;
  - `unsupported: ["assignee", "tags"]` (also `supports: {assignee: false, tags: false}`). Who a new lead is assigned
    to and its tags are organization rules on `lead.received`, not routing;
  - `rules`: those organization rules that run for this source's leads ("what happens next"). Each is the automation
    inventory's entry (`ref`, `words`, `edit`, `revision`, ...) plus `match`: `this_source` (its conditions name this
    source) or `every_source` (they name no source). Its other conditions stay in its words. They are edited through
    the existing rules route, never through source routing.
- `GET …/sources/:sourceId/fields` returns `{fields[{key, label, type, group, options?, unit?, form_id?, samples}], forms, tags, recent_leads}` (`unit` from a form number question).
  The fields come from three places:
  - a website form's questions (`form_submission.answers.<param>`), from the definitions of the forms the source
    matches by `lead_source.form_name` or `form_id`;
  - the `lead_source` and provider fields its recent leads carry;
  - their tags.
  Samples come from the 25 most recent leads.
- `PUT …/sources/:sourceId/routing {branches, default, split?, expected_revision}` (`split`: `true`, or the ids of the shared rules to split) saves through `saveIntakeRouting`,
  so it gets version history (`config/routing`). Stale → 409 `routing_changed`. Refusals carry `details` (`revision`, `rule_id`, `errors`).
  - Own rules are rewritten in the branches' order: after the kept shared rule before them, else where the source's
    first rule was.
  - Shared rules saved back unchanged stay where they are.
  - Changing or dropping a shared rule needs `split: true`, else 409 `routing_rule_shared`. The source gets its own
    copy, and the shared rule stops matching it: its source list loses this source, or a rule for every source gains
    `not_equals`.
  - A rule that matches "any" of its conditions cannot be split.
  - `when` joins the source clause with "all", so an "any" with more than one rule is refused.
  - Permission: `manage_company_settings` with `crm.sources`.
- The assistant's `source_routing_fill` (`crm/source-routing-agent.ts`) checks a draft the same way and pushes the
  render `{type: "source_routing_draft", source_id, draft, note?}`. It only works while the popover says so in
  `ui_context.source_routing.sr_source_id`, and it saves nothing.
- `/map` gives each catalog source board `routing_ref: {source_id, rule_id}` (the rule deciding its leads now; `""` is
  the default).

### Editing stages from the map

A scope pipeline's stages are the template's stage nodes; the order is their `depends_on` graph (a stage readies when
every stage it depends on is finished). `/map` gives each scope pipeline `editable` (the viewer holds
`manage_company_settings`, what the scope editor needs; field pipelines are never editable) and `revision` (the
template's version), and each stage `parallel_group`: stages that wait for the same stages share it and are drawn one
above the other in their column. A stage alone in its group is not parallel.

`POST /v1/crm/organizations/:orgId/pipelines/:templateId/stages` (`crm/pipeline-edit.ts` `applyStageEdit`) takes
`{op, stage_id, expected_revision, title?, color?, apply_to_instances?: "none"|"open", removed_work?: "keep"|"skip"}`;
`stage_id` is the map's (`<template>:<stage>`) or bare. The ops:

- `insert_after`: the new stage waits for it; what waited for it waits for the new stage (the "+" between two boards).
- `insert_before`: the new stage takes its predecessors; it waits for the new stage.
- `add_parallel`: the new stage waits for what it waits for, beside it, and what waited for it waits for both (the "+"
  under a board).
- `rename`; `remove`: see "Removing a stage" below.

A new stage has a fresh `stage_…` id, the stage `terminology_key` and no work. It saves through `saveScopeTemplate` with
the revision (409 `pipeline_changed` with the current `revision` when it moved), as the person
(`withChangeSource({ kind: "person" })`), and the inventory and `/map` show it at once. The answer is
`{ok, stage_id, revision}`, plus `instances` when pushed. Running leads keep their version unless `apply_to_instances`
is `"open"` (`scopes/instances.ts`). The client asks "Also apply to the N leads already in this pipeline?", default No,
with N from `GET …/pipelines/:templateId/instances` (`open`, plus the preview's per-lead changes).
`?count_only=1` answers `{ok, open}` from one indexed count (`work_plans_template_idx`), and `/map` gives editors each
pipeline's `open_count` and `version`.

#### Removing a stage

`GET …/pipelines/:templateId/stages/:stageId/impact` (`crm/stage-removal.ts` `stageImpact`) lists what the stage holds,
each with its options: `leads` (open leads whose stage node is ready or active; move, leave, or lost in a sales
pipeline), `automations` (its bindings, triggers and timers; move or delete), `arrows` (`into`, `out`, and what
`reconnect` would make each following stage wait for; reconnect or pick), `inbound` (anything else in the pipeline that
names it, other pipelines' automations that name it beside this template's id, intake rules entering there; retarget
or delete), `references` (views, funnel steps, scheduled actions, pay rules, pay sheets: warnings, never blocking;
views the person may edit are `fixable`), `parallel_siblings` (they stay) and `needs_choices`.

`remove` takes `choices` (`removalChoicesSchema`) and is refused with 400 `choices_required`, `{missing, impact}`, while
the impact needs one it lacks: `leads` when any are in it, `automations` when it has any, `inbound` when anything sends
leads there. `arrows` defaults to `reconnect` (what waited for it waits for its predecessors; a parallel sibling's
followers keep waiting for the sibling). Each choice uses the existing writer: leads move like a board drag
(`setManualPlanStage`, recorded in project history as `stage_moved`) or are marked lost (`setOpportunityOutcome`), on
the version they run, before the pipeline is saved once; automations move onto the chosen stage (ids kept unique,
timers with them); inbound automations are retargeted or deleted in this and other templates (`saveScopeTemplate`);
an intake rule is retargeted, or on delete keeps its match and loses its entry stage; views are rewritten through
`saveView` when `references.fix`. Leaving leads excludes them from `apply_to_instances: "open"`; moving them pushes
with `removed_work: "skip"` unless the caller says otherwise. The answer adds `leads`, `outside`, `fixed` and
`warnings`.

**In the overview** (Jack, 2026-12-15), Remove stage in the stage menu opens a panel by the menu (a tray on a phone)
that reads the impact and asks only what it needs, one section each: where the leads go (Move them to a stage, Leave
them where they are, or Mark them lost with a reason), what happens to the automations (Move them to a stage, or Delete
them), what else sends leads there (Send them to a stage, or Delete them), and the stages after it (what `reconnect`
makes them follow, chosen by default, or Choose what they follow, one select each; none is the start of the pipeline).
References are one warning, with "Update my views to the stage the leads go to" when any are `fixable`; parallel
siblings are a note. Nothing is chosen for the person except the arrows: Remove stays off until every
`needs_choices` section has an answer (lost needs its reason). A stage that holds nothing is the plain confirmation.
The running-leads question is the same checkbox as before. A `choices_required` answer redraws the panel from its
impact; other errors are said in plain words in the panel. Undo restores the version before ("Undo and redo").

#### Version history

Every save of a pipeline is a stored version (`scope_template_versions`). `GET …/pipelines/:templateId/versions`
(`crm/pipeline-history.ts`) answers `{current, versions: [{version, at, author_user_id, author_name, by, changes}]}`,
newest first, `changes` in words (stages added, removed, renamed, arrows changed, automations added or removed, name,
colour, icon; "Restored version N" when a version equals an earlier one). `POST …/pipelines/:templateId/restore
{version, expected_revision}` saves that version's definition as the newest version: history only grows, and deleted
automations come back with it. `apply_to_instances: "none"|"open"` (default `"none"`) and `removed_work` work as on the
stages route, so undo and redo reuse the edit's answer about running leads; with `"open"` the reply adds `instances`.

**In the overview** (Jack, 2026-12-15), edit mode adds **History…** to the Pipeline widget's ⋯ menu: a panel under
the ⋯ (a tray on a phone) listing the versions newest first, 30 at a time (Show older versions), each with who, when
and up to six of its changes; the current one is marked Now and every other has **Restore this version**, sent with
the current revision. After a restore the map is read again (the boards glide), a toast says "Restored version N" with
Undo, and the restore joins the undo stack. With hand-offs open, a row of pipeline names picks which history.

What a Pipeline edit can change outside the template keeps the same kind of history in `config_versions`
(`work/config-versions.ts`), recorded by each module's own writer: intake routing (`routing`), the source catalog
(`sources`) and the organization's automation rules, new-lead rules among them (`rules`). The first save records what
was there before it. `GET /v1/crm/organizations/:orgId/config/:kind/versions` and `POST …/config/:kind/restore
{version, expected_version}` (the latest history version, 409 `config_changed` otherwise) restore through that writer.

### Pipeline boards

**Board style** (default) draws each level as a flowchart of full-height boards when they fit (2026-12-15):

- **Stage boards.** One per stage, `--stage-color` on its top edge. The header holds the title, the count, days in
  stage and one ⚡ badge. Below it, the stage's `automation_list` in three groups: On entering, While here, On leaving
  (the map's `phase`). A row is one line: two marks, then only what it is by its own name (a to-do's title, a notice's
  title, a text's recipient; `FirstMateAutomationMarks.name`), "+2" when there are more actions. The trigger mark's
  tooltip says its own when ("Triggers 14 days after …"), the action mark's its own what ("Adds a to-do: …"), and the
  row's `data-fm-fulltext` (the stage board's cut-off tooltip) and label the whole in one sentence. Clicking a
  row opens it in the automation editor (read only without `editable`). Clicking a stage shows its rows in the list
  widget. Nothing pops up on hover or tap (Jack, 2026-12-15: the cards only repeated the board); hover and focus
  emphasize a board and its lines. Without `automations_visible` a board shows only "n automations". A board's list scrolls
  inside it; nothing scrolls sideways.
- **Marks** (`public/libraries/automation-marks/marks.js`, `FirstMateAutomationMarks`) are the single mapping from an
  automation to its icons, kept in one file so the Automations app can reuse it:
  - **Trigger** (outlined): entering the stage, document delivered, viewed or signed, a reply, a timer or wait (a
    timer entry, or a work item's `onTimer`/`onDue` hook), a schedule, a lead arriving, a form or flow finished
    (`outcome`), a work item completed or skipped, or leaving the stage or a move. It is read from
    `trigger.kind`/`event`, then `phase`; only what none of these is keeps "Something else happens".
  - **Action** (filled, tinted): text, email, call, scheduling work, notify, document, payment, pipeline move or
    feedback, or a list change (adding to or removing from a call list). It is read from `topic`; a message's text, email
    or call comes from its `then` words. A to-do is put on
    someone's list, never done by itself: its own mark (outlined, dashed, with a plus) and "Adds a to-do".
  - Labels are `am_*` language keys. The widget's ⋯ menu has a **Legend** (the dashboard's `menu` hook) that shows
    the marks and what the arrows mean.
- **Source boards.** The level's `sources` sit on the left as small dashed mini boards (label, channel icon, count,
  ⚡). A source routed to another pipeline says "To <name>". "New leads" is one of them when it has rows and no source
  stands for it (or a source routes to new leads). Linked levels have none. Sources are in one order in every form
  (full, one line, grouped): most leads first, ties by label, "Other" and "No source" by their count like any other;
  only "+N more" is always last (Jack, 2026-12-15). Sources never make the widget scroll
  (Jack, 2026-12-15); while they do not fit the height of the row band they sit in (the lowest board or stack drawn
  beside them, in any level of that row, never only their own level's estimate; Jack, 2026-12-15), in this order. Only
  the sources in the column count against it: a source (or a route's "+N more" group) placed by hand under a stage is
  its own slot, its route's sources follow it there, and it folds only in its own room, down to the band's bottom less
  the boards stacked under it (Jack, 2026-12-17: a placed group's sources once counted against the column and kept
  both folded):
  1. each goes to one line (icon, label, count; 28 px);
  2. the largest stay one per row at the top and the rest are grouped by where they go (same `to`, routed or by default alike) at
     the bottom, one row and one arrow each, read "+3 more → First call" (always "+N more" first, never a source's name; muted and dotted, a stacked icon, the lead total on the right);
  3. what is still left is one "+N more" row, with an arrow to each of its destinations.
  A source that lands past the first stage (a web form straight to Appointment) is always last in the column, so its
  line leaves below the others. The rows' counts always add up to the sources'. How many rows fit
  is decided from the column's height when the size or the data changes: always the most that fit, with nothing
  remembered from earlier sizes, so sources fold exactly when the full list does not fit and one size always gives one
  answer (`fitRows`; Jack, 2026-12-23: eight sources stayed unfolded in a band six rows high). The room is read from
  layout offsets, never `getBoundingClientRect`: the dashboard scales a tile that changes size, and a drawn size read
  then is not the room. Should rows ever overflow, the column starts at its top, so the first one is never cut off.
- **Outcome boards.** With a won stage (`won_stage_id`, Signed; Jack, 2026-12-15) the stages before it come first,
  then one column with the won stage over Cancelled and Lost, then a column of the hand-offs and field moves:
  - The won stage keeps its stage board (count, days, ⚡, its automations by phase) in the won tint, with "n in 30
    days" from its `won.count_30d`. There is no separate Won board, even for a "won" exit the map lists.
  - Lost's arrows come from the stages in its `from` (the bus along the bottom), never from Signed unless the data
    says so. The hand-offs' arrows come from Signed, straight across.
  - Without a won stage every outcome is in one column after the stages: those reached only from the last column
    first, those reached by the bus under them, so no riser crosses a straight line.

  Each outcome is tinted with a side stripe (green, amber, red, its pipeline's colour, grey) and shows its count,
  value and window. Lost's card is the Lost lane's (reasons, Show these rows), and in this style it replaces the lane.
  A hand-off board is only its name, count and » / × (its move is its arrow, not an automation row) and opens its
  pipeline.

**Arrows** come from `public/libraries/apps/crm/flow-router.js` (`FirstMateFlowRouter`, pure, unit-tested in
`tests/crm-flow-router.test.mjs`):

- `plan({ columns, edges })` works out lanes and gutters from the topology alone, so the widget can reserve them in
  the markup.
- `route(plan, { boxes, floor })` turns the laid-out boxes into SVG paths and arrowheads.
- An edge to the next column is a straight line, or an elbow where the boards do not overlap. Several sources into one
  stage join one spine and one head.
- Every other edge goes by **bus**: each destination owns a lane in the channel under the stages. Every board that can
  lead there drops a short in-shoot into the lane, and one trunk runs along it, up a riser in the gutter and into the
  destination, carrying the only head. Lanes are ordered by destination (lower outcomes take deeper lanes, with risers
  nearer their column), so trunks to different destinations never cross.
- **A line never passes through a board** (Jack, 2026-12-15; `tests/crm-flow-router.test.mjs` checks every segment
  against every board but its own ends, on Blue Bird's shape). A board with others below it in its column (Signed over
  Lost, a source over other sources) never drops from its bottom: its bus lines leave from its side, each in its own
  lane in the gutter right of its column (`gutter(i)` reserves them). An edge into the next column whose destination
  also has bus lines (Repair, reached from Appointment, Proposal and Signed) goes straight across into the
  destination's riser (a **join**), so the destination keeps one head. Boards in one column that are not neighbours go
  by bus. Lines may cross lines, never boards.
- Counts read "1 automation", "3 automations" (`ov_automation_one`, `ov_automation_count`).
- Colour is the destination's: the stage's own, the won stage and Won green, lost red, cancelled amber, a hand-off its
  pipeline's. Arrows a movement rule or people finishing to-dos make (`from` not in `auto_from`, edge kind `rule` or
  `step`) are dashed and lighter.
- **A click on an arrow** (Jack, 2026-12-21) drops down, animated, what makes it: each automation, call outcome or
  movement rule (its marks, title and what it does; a click opens it in the automation editor) and the to-dos people
  finish. Every arrow under the pointer counts, so a click on the shared stretch into Lost lists them all. Those rows
  light on their boards (`data-ov-refs`; a call lights for its script's outcomes too), the arrow is drawn again on
  top and the others fade; Escape or a click outside closes it. Each drawn arrow has a wide invisible twin
  (`.crm-ov-bhit`) that takes the click.
- **Colours and icons** come from /map (`color`, `icon` on pipelines, stages and outcomes): a stage board's top edge
  and title icon, a hand-off's tint and icon, an opened level's seam and its label. Won, lost and cancelled are always
  the overview's own (green, red, amber). A pipeline /map gives no colour gets one of a fixed palette (no red or green)
  by its place in the map, so no two hand-offs share one.
- **Edge lanes.** Nothing is reserved along the widget's outer edges: the last column sits flush. A line that must run
  along an outer edge (an opened hand-off going down to a level below) gets an edge lane, `edgeInset(n)` (14 px, plus
  7 per extra line), by which that level moves inward only while the line exists. `carry()` runs it in the middle of
  its lane, never on a board's border or the edge, straight down across the seam, then left along its own lane under
  the seam into the level below. The bottom bus already has its own channel (`--bd-ch`) inside the widget.
- Routing runs only when the layout or the data changes, never on hover. Hovering dims the other arrows with classes,
  and an unchanged route writes nothing.

**Widths.** `BOARD_MIN` (150 px, one constant in `overview.js`) is the narrowest any stage, outcome or pipeline board
is drawn; `SOURCE_MIN` (108 px) applies to source boards.

- A level's minimum is its boards at those widths plus the router's gutters. Boards are never narrower and never
  overlap.
- **Open hand-offs** is a section of the Pipeline widget's ⋯ menu, like Style and Size (`options.open`, saved in the
  view; the dashboard's `choices`): picking one applies it at once as an unsaved change.
  - **Auto** (the default, Jack 2026-12-15; three and more levels GP-773): side by side when the levels fit with nothing
    to scroll; otherwise as few **columns** of levels as keep each one tall enough to read. A level needs what its boards
    take, `STACK_BODY` (240 px, beside `BOARD_MIN`) at the most, so a pipeline with nothing on its stages stacks low. In
    order: all in one column (**below**); the first pipeline at full height with the ones opened from it stacked to its
    right, or another cut into two (**beside**); more columns; at the last one level each (**to the right**). Between
    cuts of as many columns, the first pipeline alone wins, then the narrower. It decides from the widget's own size
    (never the window's), only when the size, the layout or the data changes, with `STACK_HYST` (24 px) in favour of how
    the same levels last stood, so it never flips at the line. That is remembered per chain while it is open (`stood`), never
    taken from the longer or shorter chain on screen: closing the third pipeline puts the two that stay back as they were. With a level open that does not fit beside its parent it asks the dashboard for the height
    stacking needs (two levels in one column; three or more in two columns, since one column of them all is more than a
    page has), the same in every mode, so what it asks never depends on what it got; whether it gets it decides. The menu says what it is doing ("now: to
    the right" beside Auto in the menu; `data-ov-open` on the widget: `right`, `below`, `beside`). `cols` in
    `mountPipeline` is the arrangement (the level numbers of each column); everything else reads it.
  - **Always to the right** keeps the levels in one row; once they are wider than the widget, the widget's own board
    area scrolls sideways (never the page), with a soft fade at an edge that has more. Shift+wheel and trackpads scroll
    it as usual. Opening a hand-off scrolls it into view as part of the glide (all of it and as much as fits to its
    left: the seam, the last stage before it); closing scrolls back to where it was. Arrows are in the scrolled
    surface, so scrolling moves them and routes nothing.
  - **Always below** puts each opened level on a row under its parent, the levels sharing the height.
  - **The mini map** (GP-773) stands under the boards whenever they are wider than the widget, in any mode, in place of the
    scrollbar (a widget with no height to spare keeps the scrollbar): every open pipeline where it stands, named, with its stages' colours, and a frame round the part in view.
    Drag the frame, press anywhere on it, or use the arrow keys, Home and End. Scrolling only moves the frame.
  - The line of an opened hand-off to the next column goes straight across the seam; with boards to the hand-off's right
    it runs under them in a lane of its own (`FirstMateFlowRouter.across`, `UNDER_LANE`), never through them.
  - A change of mode (Auto deciding again, or a new setting) is the same glide: the level slides right or drops below.
- Below `TILES_BELOW` (480 px of widget width: a phone, where a source, one stage column and its outcomes do not fit
  at their minimum) the widget draws the compact tiles instead.

**Heights.** Each level wants the height its boards need and has a least height (`levelMinHeight`): every stacked
board at its minimum, with an outcome down to one line. The widget asks the dashboard for that least (`minHeight`).
When the levels want more than the widget has, they share it: each gives up the same share of what it has above its
least, so both levels stay in view and nothing scrolls the page. A stage board's list scrolls inside it, and outcomes
that no longer fit at full size go **slim** (icon, name and count on one line; the card has the rest), and so do
sources (label and count on one line, 28 px each), so a long list of lead sources never makes the overview scroll.

**Summary** reads Won and Lost in its window from the numbers the boards show (`/map`: the won stage's
`won.count_30d`, else the Won outcome; Lost's count), never from the view's rows, which a filter may limit to open
leads. Without `/map` it counts the rows.
- The height a level wants comes from its data (rows per board, capped at 560 px), never from the height it was given.
  Filling the overview's height, rows share it.

**Motion.** Opening, closing or swapping a hand-off is a FLIP:

- Every board already on screen glides to its new place (transforms only, 280 ms, the dashboard's easing).
- The level that opens slides out from behind its seam, from the right, or from above when it wrapped. One that closes
  slides back behind it.
- Arrows are hidden while it moves and drawn again when it settles.
- Nothing is left running afterwards, and nothing moves with reduced motion.

**Compact tiles** (the fallback, and what the board style drew before): each stage is a full-height rounded column
styled like a board column (coloured top border, `--stage-color`, the `fm-stage-*` look) with no cards. It shows the
title, count, value, days in stage and one ⚡ automations badge.

- Title, count and that footer are in normal flow, so nothing is drawn over anything else.
- A tile too narrow for its count abbreviates it ("1.2k"), one too low for its footer drops it, and a very small one is
  a single line. Sizes are measured with the layout, and classes are written only when they change.
- Stages in the same column stack vertically with a gutter, so earlier stages are taller.
- Automatic edges are drawn as thin arrows over the gaps; exits (won, lost, another pipeline) as end caps on the
  right.

**Flowchart style**: equal nodes joined by arrows, branching like a tree.

**Opening a hand-off** (both styles): an exit to a pipeline the map has (`linked`, or another of the view's
pipelines) carries an expand button (»). It draws that pipeline after this one in the same widget as a new **level**:
a thin divider with "<name> pipeline" on top, then its stages and its own exits, which open in turn, so a chain runs
Sales → Roofing → Warranty. One choice per level: opening another exit at a level closes every level after it, and
closing one closes those after it too. An exit to a pipeline already in the chain is a plain pill (no »), so a cycle
ends. Every exit stays in the list and is drawn the same
way: the open one is selected (accent border and fill) and its » becomes the close button. A stage fans out to its
exits with one solid curve and colour; only the open one carries on, dashed, from its pill across the divider into the
opened pipeline's first stages. When space is tight (a hand-off open, or a narrow widget) an exit drops "Starts" and
shows the pipeline's name; only then is the name ellipsized, and the full label stays in its aria-label and hover
card. The chain is a view-time toggle in the widget, never part of the saved view. Its stages show
counts only when the view's rows are in them, and their cards and automations work as the first pipeline's do.

**Widths of the tiles and the flowchart** (from the widget's own width, container `crm-ov-pipe`, and measured in drawArrows): over 900 px the levels
sit side by side with room; at 560–900 px the gutters and columns tighten and exits show their icon and pipeline name.
A level that does not fit beside its parent wraps below it (the divider runs across the top of its row, and the dashed
line runs from the selected pill round and down into it). At 560 px or less, or whenever one level does not fit across
even on a row of its own, the stages run down the widget as rows (name, footer, count), each level's exits fold into
one pill ("4 exits ▾") that opens a menu of them, and the Lost lane is a strip beside the rows. It goes back across
only once the width it needed fits again. With more than one row the rows get lower; the widget is capped at 460 px
and scrolls inside itself past that (two open levels fit a 1440×900 page). Sideways scrolling is the last resort.
Lines that skip a column, and fans from a stage before the last column, run under the tiles, never across them.

**Lost lane** (sales pipelines with `lost` from `/map`): a thin red-tinted strip along the bottom, open from every
stage, labelled "Lost · last 30 days" with the total; each stage's "lost from here" count sits under its column (none
where it is 0). Its height comes out of the stage columns, never added to the widget. It replaces the automated "lost"
exits as pills; their refs join the lane's in its card (count, value lost, top reasons, the automations that mark leads
lost, Show these rows = the "Lost in the last 30 days" view). The flowchart draws it as a rail under the nodes, with a
faint drop line from each stage that lost leads, the label under the entry. An opened hand-off gets its own lane only
if it has `lost` (a sales pipeline).

**Hover / focus** on a board emphasizes it and its lines. There are no hover cards. **A click on a board** (a stage, an
outcome or hand-off, a lead source), anywhere but one of its controls (an automation row, the stage menu, an edit
control, », a field), opens its **popover** beside it, on the side with more room, inside the CRM's content (never
under the side bar), a bottom tray on a phone. Outside or Escape closes it; one is open at a time; its board stays
marked and its lines forward while it is open. A redraw that replaces the board closes it. A source's popover is wider
(460 px, for the routing form) and is placed again when the form has loaded, so it stays beside the board and inside
the window, scrolling inside when it is taller than the room.

**Highlighting a board's lines.** Hovering a board (or its popover being open, or a drag) draws each of its edges, in
or out, again as a whole line with its own head in a layer above every other line, and dims the rest. The lines come
from the router's `edges` (`flow-router.js`): each edge's own path from its source to its head, cut to its part of any
shared trunk, spine or lane, with no repeated or backtracking points. The drawn trunks are never recoloured in place, so
a highlight never lights another board's line or stops where it passes under one.

An opened pipeline's own ends are the exits of its hand-off board above (Jack, 2026-12-15): hovering Insurance claim's
Roofing hand-off below also lights the Insurance claim → Roofing line above, and hovering that line's ends above marks
the Roofing outcome below (`is-echo`). They are paired from the hand-off's `/map` `exits` (`via`, `to`), never by name:
a `handoff` exit with the outcome below that starts the same pipeline, a `lost` exit with Lost (or Cancelled), a `won`
exit with the won stage or Won. Each outcome lists the lines it stands for in `data-ov-echo`; any depth of opened
pipelines pairs level by level.

**The end of the line.** A stage or outcome board that no drawn arrow leaves closes on a thick right edge in its own
colour, titled "End of the line" (Lost, the won stage, a hand-off whose pipeline finishes there, `closes`, and any stage
with nothing after it). It is read from the edges the map draws, never from names. A hand-off with no drawn exit that does
not close (its ends land on nothing shown) says "Continues in <pipeline>" instead; the opened hand-off carries on into
the next level and is neither.
- **Stage:** its automations by phase (On entering, While here, On leaving) with the marks; a click opens one in the
  automation editor (read only without edit rights); Show these rows narrows the list widget.
- **Outcome or hand-off:** where its leads come from (each stage, automatically or by hand); for a hand-off, where that
  pipeline ends on this map (`exits`, or "That pipeline finishes there" for `closes`), its automation count and Open
  <pipeline> (opens it after this one). Lost has Show these rows (the Lost view).
- **Lead source:** where its leads go, as one automation: `FirstMateAutomationEditor.mount(el, { compact: true, agent:
  false, target: { source_id }, organizationId, readOnly })` for a catalog source with `routing_ref` (the lead routing
  form, with "what happens next"); otherwise one plain sentence from `/map`.
In the flowchart style a click on a stage tile still narrows the list widget.

### Editing a pipeline

Jack, 2026-12-15. Who may change a pipeline's stages is `/map`'s `editable` on that pipeline (the server decides; the
overview never infers it). For them the Pipeline widget has an **edit mode**; its ⋯ menu has Edit pipeline / Done editing
(per widget, not saved in the view), **off until the person turns it on**. Nothing about it shows for anyone else.

In edit mode, on the boards of an editable pipeline:
- a **+ in the gap** before a stage column (or after the last one) inserts a stage there (the dashboard's
  insertion look: an accent line and a round +, shown on hover or focus);
- a **+ under a stage** adds a parallel stage beside it, in the same column (siblings share `column`; the router splits
  into and merges out of the column as for any stage with several neighbours);
- every stage board has the **one stage board header and stage menu** (`FirstMateStageBoard.headHtml` and `.menu`,
  list-actions.md "The stage menu"), as the CRM Board and My Projects' Stages do: name and count top left, the menu top
  right with Bulk actions and Lists over the stage's rows (the app's `stageMenu(stageId)`: the view's rows in that
  stage) and, in edit mode, **Rename stage** (the name becomes a field in place: Enter or leaving it saves, Escape
  keeps the name) and **Remove stage** (the confirmation beside the menu). There is no trash or toolbar on the board;
- "No automations here" and every automation list get a **+** that opens the automation editor
  (`FirstMateAutomationEditor.open`, `automation-editor.js`) for that stage; clicking an automation row opens the same
  editor on it (`target: { ref }`). Without the editor on the page, Automations opens instead.

Every stage change goes through the one stage writer, `POST …/pipelines/:templateId/stages` ("Editing stages from the
map" above; `stageWrite`): the + between boards sends `insert_after` (or `insert_before` before the first stage), the +
under a board `add_parallel`, with the pipeline's `revision` as `expected_revision` (a 409 reads the map again).

Adding is **on the board itself, never a dialog**: the + glides the neighbours apart and a **placeholder board** slides
in (dashed, the pipeline's colour, its name field focused with "Stage name", colour swatches on it). Enter or leaving
the field with a name saves; Escape, or leaving it empty, takes it away and the boards glide back. `GET …/instances`
(counted as soon as the + is pressed, kept a minute) says how many leads run the pipeline (`open`); when there are any
the board asks "Also apply to the N leads already in this pipeline?" in place, **No first**, sent as
`apply_to_instances` (`none` or `open`); with none it saves at once. While saving the board shows a quiet spinner; on
success it becomes the real board with no flash (it takes the new stage's key before the map is read again). Renaming
in place asks and saves the same way. A failed save stays on the board in plain words by the error's `code`
(`ov_err_*`: someone else changed it, not allowed, in use, the last stage, gone, or "That didn't save"), with Try again
and Cancel; the detail goes to the console, never a route or status. The automation editor asks the same question for its own saves. After any save the map is read again
(`ctx.reloadMap`) and the boards glide to their new places. On a phone (below) the +s are always shown, at the rows' edges.

#### Placing boards by hand

Jack, 2026-12-15. In edit mode, pressing and holding a board's header (about 200 ms; with a mouse, moving it 5 px
also starts) lifts the board: a copy follows the pointer and the level is drawn again with the board in the slot
under the pointer, shown faded with a dashed outline, so the other boards glide aside and the arrows re-route live (the
router's rule that no line passes through a board holds for any arrangement). The slots are above or below any board
in a column, a new column between two columns (the pointer in the gutter) or after the last; sources may go in any
column. Escape (or a cancelled pointer) puts it back; a short click is still the popover. A finger must hold before it
moves (a move first is a scroll).

The result is the Pipeline widget's own option, `options.layout[template_id] = { boardKey: { c, o } }` (column and
order of every board on that level after the drop, keys without the level prefix: `st:<stage>`, `oc:<outcome>`, a
source's key), written with the dashboard's `change` like any widget option and saved with the view (an unsaved view
change until the person saves). `graphOf` applies it before the router plans: named boards go to their column and
order, boards it does not name (added later) stay where the map puts them, and empty columns close up. **Reset layout**
in the ⋯ menu (edit mode, when there is one) forgets it for the pipelines on screen. A placement and a reset join the
undo stack as layout entries (the layout before and after; no server). The phone layout keeps the map's order.

**Hand-off exits.** A hand-off board's `exits` (where that pipeline ends on this map: Lost, another hand-off, a
stage) are drawn as arrows out of it in the destination's colour (an exit `via: "lost"` dashed, as manual moves are),
so a hand-off placed under a stage shows where its leads go next.

#### Undo and redo

Jack, 2026-12-15. **Ctrl+Z** undoes the person's own last pipeline edit made in this overview and **Ctrl+Shift+Z** (or
Ctrl+Y; Cmd on a Mac) redoes it. Each pipeline has its own stack, kept for the tab in `sessionStorage`
(`crm-ov-undo:<org>:<template>`, at most 30); the keys act on the newest edit among the pipelines on screen. An edit
is the pipeline's version before and after it (`revision`, which is the template's stored version): an insert, a
rename, a remove, and an automation editor save that changed a pipeline on screen (`onSaved`). Undo restores the
version before with `POST …/restore { version, expected_revision }` ("Version history"), redo the version after; a
restore is a new version, so the other side's revision is moved on. The leads question is not asked again: the edit's
answer is sent as `apply_to_instances` (only `"open"`; `"none"` is the default). Someone else's change
in between is a 409 `pipeline_changed`: nothing is overwritten, the stack is cleared and a plain message says it can't
be undone. A toast at the bottom says what was done, "Undone: Removed Appointment", with Redo (or Undo). The keys are
ignored while a field has focus and when the key press belongs to anything outside the overview.

### Phone layout

Jack, 2026-12-15. When the Pipeline widget itself is narrower than 560 px (its own width, measured, with 16 px of
hysteresis; never the screen's), the boards run **down the page**: nothing scrolls sideways and nothing scrolls inside
the widget, which asks the dashboard for its whole height (the page scrolls).
- **Sources** are bundled by where they go: one block per destination (GP-673, Jack 2026-12-15), every source that
  goes there in it, with no "To <stage>" title (its arrow says where it goes); a list in two columns when the block
  has its row to itself, one when it shares it. A block stands where one of its sources was placed by hand ("Placing
  boards by hand", so a source placed beside a stage takes the others that go to the same place with it); else, when
  it feeds a stage past the first column, in the column just before that stage, in line with what else feeds it;
  else in the sources row at the top. Each block is its own board (`ps:<level>:<route>`) with one arrow.
- Each **stage column** is a row; boards that stand side by side (parallel stages, Signed beside Lost, the hand-offs)
  are tiled at most three a row in as few rows as can be, as even as can be (4: 2+2; 7: 3+2+2).
- Boards with no automations (Lost, hand-offs, an empty stage outside edit mode) are **thin**: name, count and ».
- Arrows run **top to bottom**: between two rows the lines merge into one bus and split to each board below,
  arrowheads in the destination's colour; rows a set of boards was tiled onto are reached by a spine in the left
  margin. An opened hand-off's level follows below its seam (a line across the page with the pipeline's name), its
  line dashed. **No line ever crosses a board** (GP-669): when rows of its level lie below the opened hand-off, its
  line drops just under its own row, runs down the right-hand gutter (the phone's right padding; the left one holds
  the spine) and comes back in above the next level. `tests/crm-overview-browser.test.mjs` (phone layout) checks
  every phone line against every board.
- Panels (removing a stage) and the dashboard's ⋯ menu open as **bottom trays** (`FirstMateDashboard.popover`'s
  `tray`, decided from the container's width). Open hand-offs (right/below) is not offered: below is the only way.

## Arrows come from what moves a lead

Jack, 2026-12-21: every arrow on the map is there because something moves leads along it, and a click on it says
what. There are no order arrows (the template's `depends_on` still sets the columns) and no arrows drawn by hand.
An arrow comes from one of:

- **An automation** whose `moves` go there (a trigger, binding, timer, sequence, rule or routing).
- **A call script's outcome.** An automation that adds a lead to a call list carries `plays: [{ flow_id, list_key }]`
  (the list's call script, `input.list.flow_id`, else the stored list's). Each outcome of that flow with a move
  (`flow_effect` entries, `edit.flow_id`) is an arrow from the stage the automation acts in, and is listed under the
  call (`outcomes` on its row; the board shows a count, its popover the outcomes and where each goes).
- **People finishing a stage.** When nothing finishes a stage by itself, but its actionable to-dos do
  (`crm/map.ts stageFinish`, the same roll-up as the engine), it draws a `step` arrow to the stages after it, named
  for those to-dos ("When “Inspect the roof” is done"). When several triggers finish a stage only together, each is a
  reason for the arrow. A stage nothing finishes draws none.
- **A movement rule** (below).

### Movement rules

A movement rule sits on the board a lead moves **to** and says where it may come from. It runs nothing: it draws the
arrows into that board and, when `enforce` is on, refuses a move from anywhere else. Rules are data on the scope
template, `work_plan.metadata.movement_rules` (`work/movement-rules.ts`, checked by `scopes/schemas.ts`):

```ts
{ id: string; title?: string; description?: string; explainer?: string;
  to: { kind: "lost" | "cancelled" | "won" | "stage"; stage_id?: string };
  from?: { stages?: string[]; before?: string; from_stage?: string };  // none: any stage
  enforce?: boolean; enabled?: boolean }
```

`before` is every stage in an earlier column than that stage; `from_stage` that stage and every one after it; `stages`
names them. The inventory lists each rule as an entry (source `movement_rule`, trigger kind `rule`, its own mark in
`automation-marks`), with a move from each stage it allows, so it is listed, edited and shown like any automation.
Lost and Cancelled are not built in: the library sales templates bring their rules as data ("Lost before Signed",
"Cancelled once Signed"). Enforcement is in `setOpportunityOutcome` (`work/opportunities.ts`): marking lost (or
cancelling in the window, for Cancelled) is refused with `movement_refused` and the rule's words when the lead's stage
(a manual stage set, else its active stage) is not one the rule allows. A merge is never refused.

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

**How the engine really moves a lead (checked 2026-12-10, built in `automations/inventory.ts` `stageFinishing`).**
An external trigger is not a stage transition by itself: it moves one work item (`work/engine.ts`
`applyExternalTriggers` transitions the node), and the stage moves only through the roll-up. A stage completes when
its counted children are finished (`completion_mode` `all_children`: every child completed, skipped or canceled;
`any_child`: one completed or skipped; `metadata.background` children never count), and the stages that
`depends_on` it ready then. So the inventory marks a trigger `next_stage` (from its stage) only when **its event
finishes the whole stage**: the trigger is on the stage itself, or every counted child (recursively) has a trigger on
the same event with a finishing transition. Examples from the library: *Contact lead* is New lead's only child, so
booking a sales appointment moves New lead on; `proposal.sent` completes one Appointment child and skips the other, so
both triggers move Appointment on, while `project.event.completed` (one child of two) does not; in Insurance roof
sale's Claim stage, signing the contingency finishes *Sign contingency* but *File claim* waits for it with no trigger,
so signing does not move the lead. A `work.finishItem.v1` binding (as on a timer) counts the same way for the node it
sits on. Triggers act on **every open node of the project, blocked ones in later stages too**: one `proposal.signed`
can finish several stages ahead at once, and those stages roll through as soon as they ready. The map draws each as
its own `next_stage` edge.

What `moves` cannot detect: a trigger whose conditions never match (conditions are not evaluated); stages finished by
hand (the board's drag, or a person ticking tasks); a stage moved by a person's manual stage set; custom code
(`scope.code.run.v1`) unless it declares `moves_to`; organization rules (not contact automations) that act on a
project's work through other actions; and a transition that needs two different events together (each alone does
not finish the stage, so neither is marked).

## Contact boards

A board of contacts (realtors and other referral partners, past customers) is a contacts view grouped
by a **select field on the contact**. Nothing new is stored: the field is an ordinary contact custom
field (Settings › Fields, entity `contact`).

- The `contacts` collection lists the organization's contact custom fields in its field catalog
  (select fields groupable and `writable`), so views filter, group and show them.
- Dragging a card on such a board writes the field through the contacts writer, with the contact's
  revision. As built: contacts rows carry `revision`, and the organization's own contact fields are in the
  collection's field catalog as `cf.<path>` (choice fields `groupable` and `writable`; fields the viewer may not read
  are left out with their values). The write is the published action
  `POST /v1/publication/organizations/:orgId/actions/invoke` with
  `{ action: "custom-fields.contact.write", version: "1", target: { scope: "organization", organizationId, id: <contact id> },
  input: { values: { "<path>": value }, expectedRevision: row.revision }, idempotencyKey }` (needs `manage_projects`
  and the field's own write gate; a stale revision is a 409).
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
As built: `crm/presets.ts` `installReferralPartners` (see [CRM](crm.md#presets-and-size)); the tag is the default
contact tag `referral_partner` (tags are stored by id); the view's key is `referral_partner_board`, since the base
views already had `referral_partners` (everyone who sent a lead, now named *Who sent you leads* in new
organizations). The demo company adds it in `development/demo-company/crm.ts`, which changes the master's generator
version, so the next master is built with it.

## Schedule widget and scheduled actions

A scheduled action is an **action event** on the one schedule
([schedule events](schedule-events.md#action-events-and-layers)): a text, email or to-do for the
leads of a view, one lead, or a social media post, at a date and time, once or repeating. The
event types are config library data (kind `schedule_layer`); Scheduling shows them as layers.

- **Schedule widget** (`libraries/apps/crm/overview-schedule.js`): a mini week calendar, Monday to
  Sunday. Click a day (or its +) to place an action: pick what (the layers' types, each with its
  automation mark and colour), what it says, the time and how often. Drag an item to another day to
  move it (one occurrence of a repeating one); click it to change, pause or delete it. Previous and
  next week slide; a swipe or a sideways trackpad scroll pages; the range opens a date picker;
  "Repeating" in the header row plans a repeating one. Contact date automations of the view's rows
  (birthdays) are light chips. The `agenda` style lists the next four weeks.
- Actions placed here reach everyone in **this view** (its rows when it runs); a post reaches no one.
  An action for one lead is placed from the lead and sits on its project.
- Routes: `GET /v1/crm/organizations/:orgId/schedule-actions?from&until` (at most 62 days;
  `view_id` + `dates=<days>` adds contact dates), `POST`, `PATCH /:actionId` (with
  `expected_revision`; `start_at`, plus `event_id` to move one occurrence), `DELETE /:actionId`;
  `GET /schedule-layers`, `PUT /schedule-layers/:layerId` (departments; company settings).
- The automations inventory lists each one (source `scheduled_action`, group = its view, or
  "Scheduled actions" for a post), with title, description and words like any other entry.

## Summary, list and automations widgets

- **summary** (`stats`): rows in the view, value, new in the last 30 days, won/lost in the last 30
  days (opportunities), average days in stage, and the view's automation count. Reads `/query`
  (its `summary`, `groups` and `total`, never a count of the rows sent) and the map; no new endpoint.
- **list** (`compact`): the view's first 200 rows, or those of the stage it is narrowed to (`stageRows`), clicking a row
  opens the drawer.
- **automations** (`words`): every automation that touches the view's pipeline(s) and its scheduled
  actions, in plain English, grouped by stage; opens the Automations app on a row.
- **map** (`tray`, GP-700): the rows on a map with a collapsible list by stage beside it, the CRM map
  (`crm/map-widget.js`) in its widget mode; registered by `crm/layouts.js`. Projects and leads only.
- **tiles** (`cards`, GP-700): a card per row as the view's tile setting draws it (picture, pills, text; see
  [CRM](crm.md) "Views"), smaller, without checkboxes, ungrouped; the stage focus narrows it. A click opens the row's
  drawer on the CRM's own overview, and the project elsewhere.
- **board** (`columns`, GP-700): the rows in a column per stage (or the view's grouping), read-only cards; with more
  than six columns the empty ones are left out.

## Insight widgets

What a view's rows say as a whole (GP-791): four kinds of the shared pool, drawn by `crm/insight-widgets.js`, for any
view's overview, any dashboard that gives them a period, and the assistant's answers.

| kind | shows | choices |
|---|---|---|
| `attention` | open leads or projects that need someone, by reason: an appointment within 7 days not confirmed, no next step (no appointment and no to-do), too long in their stage, nobody assigned | |
| `lead_sources` | leads and the won part of them, value, spend, cost per lead and per sale by source | period |
| `lead_funnel` | how many reached each step and the share that went on | period; compare by source, person, scope or month |
| `workload` | per person or crew: open leads, to-dos due and overdue, appointments and jobs, and the days they fall on; who has nothing is listed as free | period (days); people or crews |

- **One read counts.** `POST /v1/crm/organizations/:orgId/insights` (`crm/insights.ts`, `readInsight`) answers each kind;
  the browser adds nothing up. The same read is published as `crm.attention`, `crm.lead_sources` (the catalog itself is `crm.lead_source_catalog`), `crm.lead_funnel` and
  `crm.workload`, and pool.json's `read` names it, so `dashboard_show_widget` hands the assistant the figures the widget
  shows. `pick: { key, column }` asks for the rows behind one number.
- **What it is about.** On an overview: the view as it is filtered right now, with what is tapped over it and the search.
  Elsewhere: the view the widget names (`options.view_id`), or every lead the person may see. The funnel and the sources
  leave out the view's rules about outcomes (`withoutOutcomes`): a view of open leads would otherwise have no sales.
- **Too long in a stage** is against that stage's own usual time: the median of the stays that ended in the last year
  (`stageStays`), else of the leads in it now, and nothing with fewer than five. Late is more than twice that, and at
  least two days over. Never a fixed number of days.
- **Period**: the dashboard's where it has one, else the widget's own, changed from its header.
- A number opens its rows in a popover (a tray in a narrow dashboard); a row opens its record, and on the CRM they open
  as a list of their own. What is done to a row that needs attention goes through the shared
  [list actions](list-actions.md), booking and appointment confirmations.
- The widget is its own container: `@container crm-in` picks its form, so it is the same at a third of a desktop as on a
  phone.

Run `tests/crm-insights.test.ts` and `tests/crm-insight-widgets-browser.test.mjs` for changes here.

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
  height /* optional: { grow, min } shares the overview's height; none = natural */, key /* optional: (ctx) => text when minimized */,
  description, thumbnail, span, minSpan, settings /* the dashboard kind fields (dashboards.md) */,
  mount(host, ctx) { return { update(ctx), destroy() } }
});
// ctx: the dashboard's (widget, style, span as columns, options, width, size, head, L, esc, relayout, change) plus
//      { orgId, view /* the draft */, result /* last /query result */, map /* last /map result or null */, api,
//        openDrawer(rowId), openAutomations(scope), listActions /* FirstMateListActions */, showRows(filterPatch), refresh() }
```

Each session commits on its own branch from `claude/crm-overview-20261210`, rebases on
`devpush/codex/consolidated-firstmeasure-20260923`, runs the tests its change touches, ships to dev
itself with `tools/dev-push/submit.mjs --wait` and reports the release id. The browser must
tolerate the server pieces not being live yet (a 404 from `/map` or the scheduled actions routes
shows the widget's empty state, never an error).

Tests: `tests/crm-views.test.ts`, `tests/crm-app-browser.test.mjs`, `tests/route-access.test.ts`
(new routes), and new `tests/crm-map.test.ts`, `tests/crm-scheduled-actions.test.ts`,
`tests/crm-overview-browser.test.mjs`.

