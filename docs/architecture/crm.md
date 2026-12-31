# CRM

The CRM is a way of looking at and working records that already exist. It adds no
lead record. The records are a **contact** ([contacts](contacts.md)), a **project**
with its **opportunities** ([opportunities](opportunities.md)), **schedule events**
([schedule events](schedule-events.md)) and **to-dos**. The CRM adds
four things on top of them:

1. **Views**: saved filters over a collection of those records, shown as a list, a
   board or an agenda, shared or personal, pinned as a person's daily lists.
2. **Worklists**: working a view one record at a time (call, text, record what
   happened, schedule the next touch, next).
3. **Sources and the funnel**: where each lead came from, what it cost, and how far
   it got, read from history.
4. **Building blocks for industries**: appointment setting on the scheduling system,
   agreements signed before a sale, structured records such as an insurance claim,
   cancellation windows and reviews, all configured by scopes and presets.

Everything a business might do differently is data: scopes, presets, settings and
organization rules. Every word the CRM shows comes from terminology. Features a small
company does not need stay off behind capabilities, and the setup turns on what fits
the company's industry and size.

## Words

Every label below is a terminology key in the `crm` section of
`platform-terminology.js` (and the generated contract), so an organization renames
it once and every screen follows. Funnel step names and source names are the
organization's own data, like stage titles, and are not terminology keys.

| Key | Default | Meaning |
|---|---|---|
| `crm.portal_tab` | CRM | The app |
| `crm.lead` / `crm.leads` | Lead / Leads | A contact with an open opportunity |
| `crm.new_lead` / `crm.new_leads` | New lead / New leads | A lead with no scope yet |
| `crm.customer` | Customer | A contact with a won opportunity |
| `crm.opportunity` / `crm.opportunities` | Opportunity / Opportunities | An open sales question on a project |
| `crm.lead_state` / `crm.relationship` | Lead state / Relationship | The state fields of the two collections |
| `crm.source` / `crm.sources` / `crm.source_type` | Source / Sources / Source type | Where a lead came from |
| `crm.disposition` | Result | What happened on a touch |
| `crm.follow_ups` | To-dos | The `follow_ups` collection: to-dos and calls to make |
| `crm.appointment` / `crm.appointments` / `crm.next_appointment` | Appointment / Appointments / Next appointment | Booked meetings |
| `crm.call_list` / `crm.worklist` | Call list / Worklist | Lists worked by phone |
| `crm.funnel` | Funnel | Steps from lead to net sale |
| `crm.rescission` / `crm.rescission_until` | Cancellation window / Can cancel until | The time a customer may cancel |

## Views

A **view** is `{collection, filter, sort, group_by, layout, layouts, columns, overview, assistant_open}` plus who sees it. `layout` is
`list`, `board`, `calendar` (appointments) or `overview`, a dashboard of widgets about the view's rows (the pipeline
they move through, scheduled actions, a summary, the rows) stored as `overview.widgets`; see
[CRM overview](crm-overview.md), which also describes `POST .../map` (the pipeline map) and boards of contacts.

Two more layouts (GP-700, `libraries/apps/crm/layouts.js`): `tiles`, a card per row (projects, leads, contacts), and
`map`, projects or leads on a map drawn by `libraries/apps/crm/map-widget.js` (`FirstMateCrmMap`), with a collapsible
list by stage beside it. On the map the CRM header floats over it, translucent (as on My Projects' map), with the view
picker, View, the layout switch (when the view offers another layout), Actions, the view menu and the settings gear, and no
search.
The same map is the overview's `map` widget kind (no header, a smaller list). Rows of `projects` and `opportunities`
carry `lat`/`lng` (`projectPoint` in `crm/records.ts`); a row with only an address is geocoded in the browser. The map
is a prototype of the one that will replace My Projects' map (`libraries/apps/projects/map-view.js`, unchanged).

**Layouts a view offers** (GP-715). `layouts` lists the layouts in the view's layout switch, in order; the first is its
primary; one layout shows no switch. No view offers every layout by default (GP-735): one that lists none (stored empty)
is read with the layout it opens on and its kind's usual ones (`offeredLayouts` in `crm/views.ts`, `defaultLayouts` in
`app.js`), and a new view starts with those. **Every default view and suggestion lists the layouts that suit it**
(`tests/crm-views.test.ts` checks). A view opens on the first, and switching between them is not an unsaved change;
`layout` is saved as the first. Switching to a layout the view does not offer (an overview's Show these rows) adds it,
an ordinary unsaved change. A layout the kind cannot be drawn in is refused on save.

**Quick filters** (GP-774, `libraries/apps/crm/kinds.js`). One button in the header, never a row of its own: a colour and
what is chosen ("Roofing · In production"). Its menu has All; the **lead field**, the first of `quick` whose choices have
colours (for projects and leads the board, `scope_template_id`), most held first and what holds nothing folded; the view's
`segments`, named parts of it (`{ id, name, color?, icon?, optional?, filter }`: New, Gone quiet, Won); then the other
`quick` fields, each a fold (left out: the kind's own). `segment` is the one it opens on, and none is the whole view.
`optional` hides one while it holds nothing. The Photos app mounts the same button (`filterButtonHtml`, `filterMenu`).
Never add a second row to a header for filters. Tapping narrows what is read and is never an unsaved change. The server reads a
view through `viewFilter` (its filter and the active segment's) and a page answers `segments: { "": all, <id>: n }`.
How many each choice of a field holds comes from `count_by` ("What a query sends").
Prefer one view with segments to several views of the same thing.

**Tile size** (GP-774, GP-776). `tiles.size` (1 to 5) is the view's; the slider in the header changes it for the person,
on their device, and is never an unsaved change.

**The assistant with a view** (GP-732). `assistant_open: true` opens the page's assistant whenever the view is opened,
until the person closes it on that view (kept in their browser per view; `PlatformAssistant.dock.setView`,
[assistant dock](assistant-dock.md)). Left out or false, the assistant is as the person left it in the CRM. The Dashboard has it.

The `pipeline` layout (GP-717) is the overview's pipeline widget over the whole view (projects, leads, and contacts
grouped by a choice field): the overview mounted with `only: 'pipeline'`, one widget the dashboard draws with `single`
(no card, title, size, minimize, move, remove or edit mode; its ⋯ menu keeps Style, Open hand-offs, Edit pipeline and
the legend). Its style and options are the view's own `definition.pipeline` (`{ style, options }`), apart from any
pipeline widget on its overview, and kept when the layout changes; Pipeline ↔ Board morphs like Overview ↔ Board.

What a tile shows is the view's `tiles` setting (`{ image, pills, text }`, Edit view › Look): the
picture (`cover`, the project's cover photo from `cover_photo`, carried on rows as `cover_media_id`; `icon`; `initials`,
a round avatar that is a contact's profile photo, `profile_media_id`, when there is one), up to four select or multi
fields as pills, and one field as text (none by default on Project tiles; days in stage is the default elsewhere). A
view without it gets its collection's defaults (`TILE_DEFAULTS` in `layouts.js`). In the full view tiles and boards
sit on the page's grey (`crm-bare`); as widgets they keep their card. Every layout but the overview is also an
overview widget kind: `list`, `board` (`columns`, read-only, empty columns left out past six), `tiles` (`cards`) and
`map`.

### Kinds

What a view can be about is a **kind** (GP-774): one declaration in `public/v1/crm/kinds/` (`ViewKind` in
`contracts.ts`), stored on views as `collection`. The query, the counts, New view, Edit view, the assistant's tools and
the browser (`GET …/meta`) read everything from it. **Never branch on a kind's id outside its own files.** To add one:

1. **Server**: a file in `crm/kinds/` exporting the declaration, and its name in `KINDS` (`kinds/index.ts`). Words, icon,
   `offered(ctx)` (who may have it), `layouts` and `usual_layouts`, `group_by`, `quick`, `card` (what a tile shows),
   `subject` (for actions on many rows), `about` (a sentence for the assistant). A mistake here stops startup.
2. **Its rows**, one of two ways. `rows()` builds them whole and the shared query filters, sorts, groups and pages them:
   for what fits in memory. `page()` with `fields()` is the kind's own query, for what does not (photos, activity): it
   gets the whole checked filter (one-tap filters and `$me` resolved), sort, limit and a `cursor`, and answers `{ rows,
   next, total | null, segments? }`. Both get `range` (the days a layout shows) and `scope` (one project's or contact's
   part) when a caller sends them. Statistics and scheduled actions, which need every row, refuse a paged kind.
3. **A drawing of its own**, if a list, board or tiles will not do: name it in `own_layouts` and the kind's browser file
   in `client`. That file registers with `FirstMateViewKinds.register(<kind id>, { mount(node, host), open?(row, host) })`
   (`libraries/view-kinds/view-kinds.js`) and is loaded with the first view that needs it. It reads its own rows
   (`host.read({ range, cursor })`); `host.definition()` is the view as it is read now, with what is tapped in its filter
   and the person's tile size; the header, the chips, search, saving and sharing stay the app's. Naming a shared layout
   (`list`, `calendar`) in `own_layouts` replaces the CRM's drawing of it. With `movable: "own"` it also registers
   `moves: [keys]` and `move(row, { orgId, key, value, from })`, the writer behind dragging cards on a board grouped by one
   of those fields; a refusal puts the card back and says why.
4. **Default view**, if everyone should have one: a `crm_view_default` entry (below).

`home: { app, capability }` puts a kind in another app as well: someone with that app has its views without the CRM
(the app is added to `VIEW_APPS`). `options` is a schema for settings only that kind has, kept in `definition.options`
and checked on save. `opens` is what a pressed row opens: `record` (the project and contact drawer), `own` (the browser
file's `open`) or nothing. Tests: `tests/crm-view-kinds.test.ts`, `tests/crm-view-kinds-browser.test.mjs`.

The CRM's own kinds are `crm/kinds/core.ts`, their rows `crm/records.ts` through `crm/collections.ts`: flat rows built
from the records, with a field catalog the browser shows as filters, columns and groups:

- `opportunities`: one row per project that arrived as a lead or has a sales scope:
  the project, its primary contact, lead source (catalog source with its path,
  channel and provider), the active plan and stage, state (`new_lead`, `open`, `won`,
  `lost`, `closed`), value, next appointment, next follow-up, last touch, age, won
  and lost dates and reason, the cancellation window (`rescission_until`), rating,
  funnel milestones reached (`milestone.<id>`, with dates), branch, tags and custom
  fields (`cf.<path>`). Custom fields come from the scope templates as well as the
  projects, so a view can filter on a field before any project has it.
- `contacts`: one row per contact: name, kind, phone, email, tags, and what their
  projects say: relationship, lead, new lead, customer, open opportunities, last
  activity, leads referred and value won.
- `follow_ups`: one row per open to-do someone made or call-list entry (a call to make is one row): due, overdue,
  list, attempts, channel, the project and contact.
- `appointments`: one row per project event of an appointment type or preset: start,
  type, who it is with, confirmation, status, upcoming, the project and contact.
- `projects`: one row per project at any stage, completed and closed included (merged
  and deleted ones left out): the project, its primary contact, address, **where it is**
  (`phase`: new lead, selling, in production, completed, lost, canceled, no scope; from the
  project's lifecycle and its current plan, `projectPhase` in `crm/records.ts`), the current
  plan's scope and stage (the newest live plan that is not sales, else the live sales plan,
  else the last one finished; intake plans and plans hidden from boards never count), every
  scope it runs, value, started, completed and won dates, next appointment and follow-up, last
  touch, age, days in stage, branch, tags and the same custom fields as opportunities. Same
  access as opportunities (`view_projects`, branch scope, department access). A board groups
  by stage and a drag moves the stage like an opportunity's. The pipeline map (`/map`) does not
  draw pipelines for it yet.
- `outreach`: no rows. A view that lists outreach is for what goes out to people: its only
  layout is the overview, and its default overview is the Schedule widget (week and agenda).
  It needs `view_contacts`.
- `assistant`: no rows. The view is the assistant itself (GP-770): its only layout is `assistant`. See "The
  assistant's view" below.

- `people`, `money`, `documents`: see "People, money and documents" below.

Rows are built server-side from the stores (contacts, projects, work plans and nodes,
work events, results), filtered by the caller's branch scope and department access,
and never written to. Building them reads every record of the collection; that is in
the [optimization backlog](../optimization-backlog.md).

**People, money and documents** (GP-790). Three kinds over records other apps own. Each is one declaration
(`crm/kinds/people.ts`, `money.ts`, `documents.ts`) and one row reader (`crm/people-rows.ts`, `money-rows.ts`,
`document-rows.ts`); `libraries/view-kinds/records.js` opens a row where the record lives. All three are looked at here
and changed there: nothing is dragged and there are no actions on many rows.

- `people`: one row per assignee (employee, group or crew, outside company) from the assignee base, in the caller's
  branches. Who gets what follows the reads it is made of: employees need a People permission or `view_schedule`, groups
  and companies `view_schedule`, `view_projects` or `manage_company_settings`, an employee's phone and email a People
  permission, hours and appointments `view_schedule`, and to-dos, leads and jobs `view_projects` (only projects the caller
  may see count). A person always sees themself. **How busy** is counted in one pass over the company, never per person:
  a group's work is its members' too, and someone named twice on an event is counted once. Hours are the union of a
  week's events inside the person's set working hours; with none set, at most 8 a day. Weeks start on Monday in the
  company's time zone.
- `money`: one row per Financials record (`financials/records.ts`), kept to what that caller sees in Financials; without
  `view_financials` the kind does not exist for them. Amounts are the records' own. They are named `amount_cents` and
  `open_cents` on purpose: a field called `value_cents` is summed for each group, and **a view of money adds nothing up**.
  Totals come from Financials. `owed`, `overdue` and `to_pay` are the same tests as Financials' own lists.
- `documents`: one row per document the Documents app lists, void ones left out, with its access (`view_projects`,
  branch, department access). It reads named fields, never whole documents, and keeps each per write stamp. Status and who
  it waits for come from the document's own progress rules. The amount is the document's own total, worked out again on
  a read only when a line of it can change with time or with the job (a discount that ends).

**New view** (GP-774, `apps/crm/new-view.js`). New view is a place, not a form: ideas and kinds where the view will be, and
the assistant beside them. Whatever is picked or said is drawn at once from real data as an unsaved view; Save keeps it
and × leaves it. Nothing is asked first: the name and icon come with the idea or from the assistant, and Edit view changes both.

- **Ideas** are `crm_view_default` entries with `use: "idea"` (`crm/suggestions.ts`, `GET …/view-suggestions` answers
  `{ ideas }`), of the kinds this person may see. Adding one is a config library save. Under them is every kind the person
  has, from its declaration, starting with its own defaults.
- **The conversation** is the agentic flow `flow_template/view_new` played without a header or widgets, because the view
  is the widget. Its prompt holds the view format and every offered kind with its fields and values (kept five minutes,
  read when the conversation opens), so the first view needs no lookups. What it suggests next is the entry's
  `editor.suggestions`, conditioned on the view as it stands (`registerTurnEditorFlow`). While it is open it is the page's
  assistant (`dock.host`). On a phone it is a sheet that starts small, with what it
  could be asked, grows when someone taps its message box, and folds to that box when a view is drawn.
- **Beside any view** the assistant's suggested questions follow what is on screen: `guided_tab_faqs/portal.crm` entries with
  `when: { lists: "<kind>" }`; the app tells the page which kind through `Portal.assistantContext`.
- Without the assistant, or when the flow cannot open, the ideas have the whole page.

**Edit view** (GP-774, `apps/crm/edit-view.js`). The one button for everything a view is: a side panel (a sheet on a phone)
beside the view, which changes as you change it. Name and icon, then one line per setting with what it is now: what it
shows, its layouts, filter, quick filters, group, sort, what the layout draws (columns, pills, picture), who it is for.
A line that holds more than one choice unfolds in place, one at a time; keep new settings to a line. It writes the draft: Save,
Save as new view and Undo are in the panel while it is open. A condition nobody has finished is left out of what is read
and saved. Changing what it lists keeps every filter, order and column the new kind also has and names the filters it had
to drop. The person's own size of tile is never part of it.

**Filters** use the one condition contract (`work/conditions.ts`): chips that become
`all`/`any` groups, the shared operators, relative times (`now-7d`). Views add three
relative values resolved per viewer before evaluation: `$me` (the viewer's user id),
`$my_branches` and `$my_departments`. One shared "My leads" view works for every rep.

**Who sees a view.** `private` (the owner), `roles` (named roles), `everyone`. A view
can be pinned by default for roles; `*` pins it for everyone. Sharing a view or
making it a role's default needs `manage_company_settings`. Changing a view in the
browser is unsaved until the person picks **Save for everyone**, **Save as new view**
or **Discard**; saving checks that they may read the kind it now lists. Pins are per person; a person can hide a shared view without deleting
it. The view is in the URL (`crmView`); `crmPanel=settings` opens CRM settings over it. An old link to a page that
is gone (`crmPanel=reports`, `duplicates`) opens the first view; `sources` opens the Lead sources page.

Saved views live in the `crm` SQL store (`crm/views.ts`, `crm.sqlite`), with
preferences, source spend and results.

### Default views

The views a company starts with are [config library](config-library.md) entries of kind `crm_view_default` (GP-774):
`{ name, collection, order, pinned, use?, packs?, definition }`, edited on dev with the CLI and never in code. One per thing
people look at; what used to be more views are one-tap filters of these. `packs` keeps an entry for industries that
apply that pack. `use: "idea"` makes it something New view offers, copied to nobody. `syncDefaultViews` (`crm/defaults.ts`) copies them when a company's views are read and keeps the hash
of the entry each copy came from: a copy nobody saved follows its entry (an entry taken out takes it away), one somebody
saved is theirs, and a deleted one stays deleted. The defaults from before the library are recognised by what they
listed (`crm/retired-views.ts`): untouched ones went, changed ones stay. **People** (order 45: employees,
crews, companies, away now) is one of them; money and documents have none, and start from an idea. The CRM opens on the first pinned view, the
**Dashboard** (`company_dashboard`): an overview of the numbers, the pipeline, what needs someone, the week and the money
(the money tiles are not there for a person without access to them). A key a company once had is never given again, whether a person
or the library took it away, so a default that returns needs a new key (`TAKES_PLACE_OF` in `crm/retired-views.ts`
keeps it from a company that kept its own).

**Reading views.** `POST .../query` answers one view (rows, groups, total); `POST .../counts` with `{ view_ids }`
answers `{ counts: { <view id>: total } }` for the rail, building each collection once for all of them (the same
total `/query` gives, with the same access; a view the caller cannot read is left out). `/query`, `/counts` and
`/map` send a `Server-Timing` header with the time of each read (projects, plans, nodes, milestones, rows), for
profiling on any host. Projects are read with only the fields the CRM uses, and on PostgreSQL only the projects
written since the last read are read again (`crm/project-source.ts`), and the same for sales plans (`crm/work-source.ts`,
both on `crm/kept.ts`); what is still read in full is in `docs/optimization-backlog.md`.

### What a query sends

A layout asks for what it draws and fetches the rest as the person reaches it (GP-772). Without these fields `/query`
answers as it always did, whole rows as one list (`runQuery`; the assistant uses it); with any of them it answers a page
(`runPage`). Both have the same rows, order, access, counts and sums: a page only leaves rows and fields out.

- `per_group: 30`: the first rows of each group, at most 400 rows in all. `groups` always has every group's true `count`
  and `value_cents`, so nothing on screen counts the rows it happens to hold. `group_limits: { <group>: n }` asks for
  another depth: how far a group was already scrolled, 0 for one that is folded.
- `group` with `offset` and `limit`: the next rows of one group. A list with no groups pages with `offset` alone.
- `row_fields`: only these fields of a row. `@columns` is the columns the collection shows by itself. What is asked for
  also decides what is read: funnel milestones, last touch, next to-do and stage dates are only read when a field,
  filter, sort or group names them (`readsFor`). **A card, tile, drawer or action that reads a new row field adds it to
  its kind's `row_keys`**, or it is blank.
- `fields_key`: the field list the browser already has, so it is not sent again unless it changed.
- `summary`: the overview's numbers, over every row.
- `count_by: [{ field, filter? }]`: at most 8 choice fields; answers `counts: { <field>: { <value>: rows } }` for the filter
  menu. `filter` is the view's filter without what is picked of that field, so its other choices keep their numbers.
  Not for a kind that pages itself.

In `app.js`, `viewRequest` writes the request of the layout on screen, `loadMore` fetches the next rows when the end of
what is loaded comes within 600px (`moreHtml`, `watchMore`), and `everyRow` reads all of a view or a group for Select
all, a worklist and the action menus: use it, never `state.result.rows`, for anything about "all" of them. The list,
board, pipeline and overview share one request, so switching between them reads nothing again.

### Lost and Cancelled on a leads board

They are not stages. A lead that is lost keeps the stage it was in and gets an outcome, so a board of stages, whose view
usually lists open leads, had nowhere to show it. With `ends: true` a leads view grouped by stage also gets them as
groups after its stages (`crm/ends.ts`; values `end:cancelled` and `end:lost`, rows marked `_end`): the leads lost in the
last 30 days that the view would list had they not been lost, or, in a view that lists lost leads itself, those. Whether
a loss is a cancellation is the pipeline map's rule. They are not in the view's `total`, and Select all leaves them out.
Cancelled is there when the pipeline has a rule for it. The overview's Lost box counts lost **sales scopes**, these
count **leads**: a lead that lost one scope and is still open in another is on the board in the open one.

Dropping a card on Lost asks why and marks it lost; a lead in a stage the Cancelled rule names, or still in its
cancellation window, becomes a cancellation. A sold lead is refused. Dragging one out onto a stage starts that scope again.

### The assistant's view

A view of the `assistant` collection is the page's own assistant as a page (`PlatformAssistant.mountSurface` with
`page`, [global assistant](global-assistant.md) "As a page"), not a second chat. Every organization has one (base view
`assistant`, pinned, last, so nobody's CRM opens on another view), and New view makes more.

- It opens on a new conversation each time. A conversation is made when the person first sends something, never by
  opening the view. Switching tabs and back keeps it; earlier ones are under Conversations.
- Nothing about rows is offered: no search, View, layout switch, Actions, slot, settings, filters or their keys. The
  header is the view's name, a chip per thing shown, New conversation, Conversations and the view menu.
- While it is open it is the page's assistant (`dock.host` with `focus`): the docked column stays away and the top bar's
  button, on a phone too, goes to its message box.
- It needs no permission of its own (the assistant acts as the person). Where `apps.assistant` is off the view, the
  collection and the choice are not listed (`collectionOffered`); nothing is deleted.
- The questions it starts with are `guided_tab_faqs/portal.crm.assistant` in the config library. How it answers there
  (show the widget, stay on the page, next steps as replies) is `assistant/page-view.ts`, given only when the page sends
  `assistant_view`.

## Actions on a list

The CRM is built around one idea: take a set of leads or contacts and do something
to them ([list actions](list-actions.md)). There are three places, all drawn by
`FirstMateListActions` from the organization's menus; the CRM only says what the
subjects are (`libraries/apps/crm/actions.js`):

- **The view's action button**, in the header where the Worklist button was
  (surface `crm.view`): everything in the view as filtered and searched, up to 1,000
  rows. Work this list is one of its actions.
- **A stage's action button**, at the right of every board column's head (surface
  `crm.stage`): the rows of that column as filtered. On a board of stages the scope
  names the pipeline and the stage, so the stage's or the pipeline's own menu
  applies; on a board grouped by anything else it is the surface's menu.
- **The bulk bar** on checked rows (surface `crm.selection`): the first five actions
  as buttons, the rest behind More. What used to be a fixed list (work these, assign
  a person field, start a scope, schedule a follow-up, mark lost with a reason, tag,
  merge two) is now registered actions (`libraries/list-actions/handlers-core.js`)
  that run through the same writers, four at a time, reporting what failed.

A lead row is a project subject with its contact; a contact row is a contact
subject, and only actions that can act on a contact are offered there. The CRM has
no list of actions of its own: adding one is a `list_action` entry and a handler.

## Worklists

Any view can be worked ("Worklist"). It steps through the view's rows (up to 1,000)
or a selection: the person, their phones and email, the opportunity and its stage,
and the history. Call and text go through comms (`Portal.Communications.open` and the
project's comms tab). The person records a **result**: what happened (talked, left
voicemail, no answer, texted, met), an outcome from the work configuration's
follow-up outcomes, a note and when to try again, then **Save and next**. Skip (`S`)
and Back move without recording.

- A result is `POST /v1/crm/organizations/:orgId/results` (`crm/results.ts`). On a
  call-list entry the call-list disposition path runs; on a call to make the
  outcome path runs (retry ladder, the next call). On any other row an outcome that
  tries again makes a call to make, or a plain to-do for another channel (on the date
  given, or by the retry schedule), and a lost outcome marks the opportunity lost. A note becomes a
  `call_note` message on the project channel. Every result is kept (`crm_results`)
  and emits `crm.disposition.recorded`, so organization rules decide what follows.
- Rows already worked or skipped in the session are not shown again.
- Call lists stay: automations add entries (`crm.callLists.add.v1`, `lists.add.v1`),
  and a call list is worked like any view of to-dos.

## Upcoming messages

The Inbox's **Upcoming** filter lists the texts and emails waiting to go out, soonest
first: an automation's next message on a lead, a scheduled text or email action, a
message someone timed, and a text blast or email run set for later. Nothing is stored
for it: `comms/upcoming.ts` reads each from where it already waits, with the words as
they stand now, and shows only what the reader may open (the project's own access, or
the Inbox's branch rule when there is no project). A later step of a sequence appears
once the step before it is done. Route: `GET /v1/comms/organizations/:orgId/upcoming`.
Run `tests/upcoming-messages.test.ts` for changes here.

**The runner is its own library.** The worklist is drawn by
`public/libraries/list-actions/list-runner.js` (`FirstMateListRunner.open`), not by the
CRM app: the CRM passes it the rows, the outcomes, its panel and its drawer's record
loader, and forwards keys to it. The same runner works a transient set (a view, a
stage, a selection) and a **saved list** of any kind
([list actions](list-actions.md), "Lists"; store and routes in
`public/v1/comms/CALL_LISTS.md`), and plays a flow per entry. A transient worklist
can be kept with **Save this list**, which makes a worklist (`mixed`) of what is left
and carries on in it.

**Where saved lists are.** The views menu has a **Lists** section: the person's own
and assigned lists that still have entries, each with how many are left; opening one
resumes it in the runner. Call lists are also in the Calls tab and the `follow_ups`
collection, as before; worklists and flow lists are only here. Lists are made from
the action button (`call_list`, `worklist`, a flow action), by the assistant
(`crm_list_create`, `crm_list_add`) or by an automation (`lists.add.v1`).

## The record

Selecting a row opens the **lead drawer** beside the list: contact header with
state, actions (call, text, email, set appointment, result, open project, more:
start a scope, mark lost), the cancellation window with **Customer cancelled** while
it is open, each opportunity with its scope and stage, source, value, next
appointment and follow-up, the rating, the fields a scope shows in its overview, the
contact's phones, emails and tags, and the history (arrival, results, appointments,
won and lost). Calls, texts and email are in the project's comms tab, one click away.

## Sources and attribution

The **source catalog** (`crm/sources.ts`, branch module `crm_sources`, default
branch) is a tree: source, sub-source, campaign or event. Each has a channel (web,
phone, referral, canvass, event, aggregator, paid, email, walk in, other), match
rules in the condition contract over the arriving project (`lead_source.kind`,
`provider`, `utm_source`, `utm_medium`, `utm_campaign`, `gclid`, `fbclid`,
`page_url`, `form_id`, tracking number, connection), and an active flag.

`receiveLead` calls `stampLeadSource`: it copies the ad tracking tags of the page a
lead came from onto `lead_source` (UTM tags and click ids, for any the intake did not
record), then stores the most specific matching source (`source_id`, `source_path`,
`source_channel`): Website › Google Ads before Website. A person may correct it on
the project; a source a person set is never replaced.

**One rule names a lead's source** (`crm/lead-source.ts`, `leadSourceId`; GP-791): its
`source_id` while the catalog has it; else the raw source `raw:<lead_source.kind>` (the
provider when there is no kind); else none. Every reader uses it: a row's `source_id`
field and quick filter, the pipeline's source boards, their routing, the insight widgets
and the statistics fact table. `leadSourceNames` names them: the catalog's path, or for a
raw source its leads' most common label. Never read `lead_source.source_id` directly to
say where a lead came from. `tests/crm-insights.test.ts` holds them to one answer for
every way a lead arrives.

**Spend** is entered per source and period (`crm_source_spend`) where it is shown, on the
"Where leads come from" widget, and prorated by the days a period overlaps it. A source
that was paid for and brought no leads still shows. Spend and cost are shown only with
`crm.source_spend` and `manage_company_settings`.

Sources are changed on their settings page ([Views settings](#views-settings)), one at a time: `saveSource`, `mergeSources`
and `removeSource` in `crm/sources.ts`. A source added inside one that a lead rule names is in that rule too. Merging moves the
source's leads, spend, matching, sub-sources, lead rules and saved views to the other one. A source with leads, spend or
sub-sources is not removed (`crm_source_in_use`): it is merged or turned off. `saveSourceCatalog` writes the whole
list and is for presets only; no route has it.

A **referral partner** is a contact whose leads name them
(`lead_source.referrer_contact_id`); the contact row counts the leads they sent and
the value won. Setters and reps are credited by the funnel; who is paid for a role
stays an assignee field on the project ([pay rules](pay-rules.md)).

## The funnel

The **funnel** (`crm/funnel.ts`, branch module `crm_funnel`) is an ordered list of
steps, each reached when the first matching work event happens on a project:

```ts
{ id, label, when: [{ event: "project.event_scheduled", conditions }], unless: ["cancelled"], credit: "actor" | "assignee" | "", color }
```

`node.template_node_id` is available to conditions, so a step can be a scope step
(Contingency signed is `work.node.completed` of `sign_contingency`). `unless` drops a
step a project also reached another step for. `credit` names who gets the step in
reports: the event's actor (the setter who booked) or the appointment's assignee (the
rep). The default funnel is Lead, Appointment set, Appointment held, Won; presets
replace it (below).

Steps are computed per project from the work event log and are fields on the
`opportunities` collection. How many leads got how far is the **lead funnel** widget
(`lead_funnel`, [CRM overview](crm-overview.md#insight-widgets)): the leads that arrived
in the period, by source, person, scope, month, branch, setter, rep or not at all, with
the share that went on from step to step (`funnelCohorts`). What they cost is on the
sources widget.

## Appointment setting

Appointments are booked with the scheduling system, the same as production work:
the booking dialog (`FirstMateBooking.open`) with appointment presets
(`scheduling.appointment_catalog`), availability, travel time and the planned
booking writer. The CRM opens it from the drawer and the worklist with the project
locked; nothing in the CRM computes slots or writes events.

- A preset names the event type its bookings carry (`event_type_id`, default
  `appointment`; "Counts as" in the preset settings). The sales preset names
  `sales_appointment`, so a booking from the CRM or a website form advances the sales
  scope and counts as Appointment set.
- The `appointments` collection gives the confirmation list (Unconfirmed in the next 2
  days) and a rep's day (a view filtered on With is `$me`).
- Territories, timeslot grids per market and a forward look at unfilled slots are
  designed, not built: they belong to the scheduling system, for every kind of
  appointment.

## Building blocks for industries

**Agreements before a sale.** A scope stage completes when a document is signed. The
insurance roof sale scope's Claim stage has *Get the contingency agreement signed*,
completed by `document.signed` with `contingency` in its `document_tags`. A
consultation waiver or a membership agreement is a document template plus a stage;
signing one mints no receivables unless its type says so.

**Structured records on a project.** A scope contributes a custom field group, shown
on the project and in the lead drawer and filterable in views. The insurance roof sale
scope adds Insurance claim: status, carrier, claim number, date of loss, cause,
adjuster and their phone and email, adjuster meeting, deductible, replacement cost,
actual cash value and mortgage company. No claim record type is built into the
platform.

**Cancellation windows (rescission).** The `crm_rescission` module (`crm/rescission.ts`)
holds rules: days, how days are counted (`calendar`; `business`, Monday to Saturday;
`weekdays`), federal holidays skipped or not, and conditions in the condition contract
over the project, its primary contact (with `contact.age` from a birthday) and its
lead source. The first matching rule applies; with none, or with rescission off, the
sale has no window. The window is a scope step (`rescission_stage` in the
`insurance_roof_sale` and `in_home_sale` entries of the scope library, config library
kind `scope_template`):

- `onReady`: `sales.startRescission.v1` sets the step's due date to the end of the
  last day the customer may cancel, in the organization's time zone, and records the
  signed proposal; with no rule it skips the step.
- A timer on the due date runs `work.finishItem.v1`, completing the step.
- `onCompleted` and `onSkipped`: `scopes.activateFromProposal.v1` with the recorded
  proposal starts production. The closing stage of these scopes marks the sale won at
  signing but does not start production.
- **Customer cancelled** (`POST .../projects/:projectId/cancel-sale`, needs
  `manage_projects` and `crm.rescission`) makes the won sale whose window is open
  lost, which cancels its open work, so production never starts.

The deadline is mirrored on the plan (`metadata.rescission.deadline`) for the
`rescission_until` field. A Net sale or Sale stands funnel step is the window step
completing or being skipped. Same-day presets have no cancellation step.

**Reviews.** The feedback system asks for a rating when a scope binds
`feedback.requestReview.v1`. The rating is a field on leads and shows in the drawer.

**Financing.** Not built; it waits for the financing partner. Applications will be a
provider integration writing events (`financing.applied`, `financing.approved`,
`financing.declined`) that funnel steps and scope stages use, the same way payments
do. Nothing in the CRM needs to change for it.

## Presets and size

`crm/presets.ts`. `POST .../presets/apply` (needs `manage_company_settings`; no screen, setups and
agents call it) applies an industry pack
and, when asked, the features for the team size. Applying only adds: views a company
lacks, a source catalog when it has none, a funnel and cancellation rules when it has
never saved them, and the pack's scopes when they are not installed. Applying a
second pack adds its scopes and views only.

| Pack | Adds |
|---|---|
| Roofing and exteriors | Insurance roof sale scope; canvassing, storm, lead vendors, yard signs, insurance agent sources; Lead, Inspection set, Inspected, Contingency signed, Won, Sale stands; federal cooling-off rule; referral partners (below) |
| In-home sales | In-home sale scope (production after the window); events, canvassing, lead vendors, direct mail, TV and radio; Lead, Appointment set, Sat, Sold, Net sale; federal cooling-off rule |
| Home services and repair | Lead vendor, local services and yard sign sources; the default funnel |
| Appointment businesses | Walk-in, online booking, social sources; New client, Booked, Visited; Due to rebook view (`rebook`) |
| Something else | The base views and sources |

**Referral partners** (`installReferralPartners`, roofing and exteriors, and the Signup Suite's fully set up demo
roofing company with five synthetic partners from `development/demo-company/crm.ts`): the contact choice field
*Partner stage* (`partner_stage`: New partner, Introduced, Referring, Top partner, Dormant), the pinned contacts view
**Referral partners** (key `referral_partner_board`: tag `referral_partner`, the default contact tag shown as
Referral Partner; grouped by Partner stage; a board) and three contact automations, each with a title and
description: *Start new referral partners* (tagged, no stage yet: set New partner and a welcome to-do), *Thank a
partner for an introduction* and *Reconnect with a dormant partner* (to-dos when the stage changes to those). The
field and the automations go in once, when the organization has no Partner stage field; the view by its key; the tag
is put back in contact settings if it was removed.

Every pack also adds the common sources (Website with Google Ads and Facebook and
Instagram under it, Phone call, Referral, Repeat customer). The industry scopes are
scope library entries with `metadata.industry_preset` ([config library](config-library.md)
kind `scope_template`, read through `scopes/library.ts`) and are not installed in every
organization; an untouched copy follows the library like any other scope.

| People | CRM features on |
|---|---|
| 1–2 | Views, sources (plus appointments and follow-ups, which every size has) |
| 3–10 | Worklists, call lists, the funnel |
| 11 or more | Spend and cost per lead |

Capabilities (`apps.crm` children): `crm.views`, `crm.worklists`, `crm.sources`,
`crm.source_spend`, `crm.funnel`, `crm.rescission`, `crm.call_lists`; appointment
setting uses `scheduling.appointment_slots`. A pack with cancellation rules turns on
`crm.rescission`. A feature that is off renders nothing: no menu, panel or setting.

## Published data

The CRM collections are published as the `crm` provider (`crm/publication.ts`), with the
exports `opportunities`, `contacts`, `follow_ups` and `appointments`: the rows the CRM tab
shows, nested by their dotted keys (`cf.crm.owner` is the path `cf` › `crm` › `owner`),
limited by the caller's branch scope and department access. An export reads its collection
once per execution, so a program's selections share one build. Reads never write.

`crm.leads.update` (organization scope, `manage_projects`, idempotent) writes declared
custom fields on one lead's project, `{ project_id, values }`, through
`custom-fields.project.write` with the caller's own access. It is how a program that works
across many leads (routing, a reassignment sweep, a score) changes one of them.

## Lead routing and scoring

Who gets a lead is **one ordered list** (`crm/lead-routes.ts`): the first row that fits wins, and the last is always
Everyone else. A row says which leads (conditions: source, city, state, anything a lead has), who gets them and how they take
turns, the pipeline and stage they start on, who is told, and whether they go on the call list. People change it in
Views › Settings › Who gets leads ([Views settings](#views-settings)); the assistant with `crm.lead-routes.route.save` (one
row) and `crm.lead-routes.save` (order, everyone else, limits, score).

The list has no store of its own. `readLeadRoutes` puts together what three places hold, and `saveLeadRoutes` writes them
under one revision (`lead_routes_revision_conflict` when any of them moved on):

| Part of a row | Kept in |
| --- | --- |
| Which leads, the pipeline and stage | intake routing (`scopes/router.ts`), one rule per row |
| Who gets them, how they take turns, limits, score | the `crm_routing` branch module (`crm/routing.ts`), by the row's id |
| Who is told, the first call | the organization rules on `lead.received` |

A row that names nobody takes Everyone else's people. `GET .../lead-routes/try?source_id&city&state` says which row a lead would
take and who is next, and changes nothing. `GET .../lead-routes/forms?ids=` says the same for each website form.

Giving a lead to somebody and scoring it are programs. The module becomes organization rules, every one with an id
starting `crm_routing_`, whose action is `scope.code.run.v1`: a sandbox program with the settings as its inputs. Saving
replaces only those rules; a company's own rules are left alone.

| Rule | Trigger | Program |
| --- | --- | --- |
| `crm_routing_assign` | `lead.received` | routing, mode `assign` |
| `crm_routing_reassign` | every five minutes, when *Pass on if untouched* is set | routing, mode `reassign` |
| `crm_routing_score_<event>` | lead received, result recorded, appointment booked or held, won, lost | scoring |

The settings:

- **Method**, of each row: take turns (whoever has waited longest for a lead), by share (each person's
  share of leads routed in the last 30 days, from their weight), fewest open leads, or nobody.
- **Most open leads per person** skips anyone at the limit; **When nobody can take it**
  names the fallback people.
- **Pass on if untouched after** moves a lead whose owner has not touched it since it was
  routed, to the next person (never back to the same one), up to **Times a lead may be
  passed on**. A touch is the lead's `last_touch_at`.
- **Lead scoring**: rules of conditions and points; the score is the sum of the points of
  the rules the lead matches, and is written only when it changes.
- Conditions are the one condition contract over the lead's row (any opportunities field:
  source, scope, stage, value, custom fields, funnel milestones), picked with the settings kit's
  conditions ([settings](settings.md#conditions)).

The programs write four declared project fields, added to every branch when routing or
scoring is turned on: `crm.owner` (Lead owner, a person), `crm.score` (Lead score),
`crm.routed_at` and `crm.route_count` (background). Because they are ordinary fields,
views filter and group on them, worklists and the board use them, and pay rules can read
the owner.

**What a program can read.** A program declares bindings; each binding names a published
source (`provider`/`export` and a target). It may read a binding whole with
`api.data.read(name)` or query it with `api.data.select(name, selection)`: the shared
selection (`where` in the condition contract, `orderBy`, `period`, `limit` up to 5,000)
plus `fields`, a list of dotted paths returned as flat keys. Any published provider can be
a binding, so a program may draw on the whole data layer; nothing is hidden from
automation beyond what its author may see. The standard routing program selects open
leads and leads routed in the last 30 days to count each person's load, and selects a
single lead with a rule's conditions to test whether it matches. The trigger is
`state.trigger` (`type`, `project_id`, `payload`, `at`).

**Custom code.** A company may replace either program: `crm.lead-routes.save` with `custom: { routing, scoring }` stores it in
`custom.routing_source` or `custom.scoring_source`, and the rules run it instead of the
standard program, with the same inputs, bindings and outputs; an empty string goes back to the
standard one. The page only says that a program is in use and offers to drop it. A program in an organization rule must be the one saved in the rules (its hash
is checked) and runs with the access of whoever last saved the rules.

## Contact automations

Rules that start from a contact instead of a project. They are listed, made and changed in the Automations app (New › For a
contact); the editor is a settings kit page, `apps/crm/settings-contacts.js`, that saves itself. They are kept in the
`crm_contact_rules` module (`crm/contact-rules.ts`), and each is one organization rule with an id starting `contact_rule_`;
saving replaces only those. One is saved or removed at a time (`POST .../contact-rules/rule`, `DELETE .../contact-rules/:id`,
actions `crm.contact-automations.save` and `.remove`), on the list as it is then, so two people's changes are both kept.

- **Trigger**: a contact is created; a tag is added (any tag, or one); a contact is changed
  (any field, or one: email, phone, address, tags, name, company, birthday, a custom field);
  two contacts are merged; or a date on the contact (the birthday or a date custom field), a
  number of days before or after it, at a time of day in the organization's time zone, every
  year or once.
- **Conditions**: the one condition contract over `contact.<field>` (name, email, phone,
  address, company, kind, tags, birthday, `contact.cf.<field>`), with the settings kit's
  conditions.
- **Actions**, in order: text the contact (`{{contact.phone}}`; skipped when it has none),
  email the contact, create a to-do for roles or people (it opens the contact), or start a
  lead for the contact (`contacts.startLead.v1`: a new project through `receiveLead` with
  the existing contact, so intake routing, lead routing and `lead.received` run). Messages
  use `{{contact.first_name}}` and any other contact field. Or **set a contact field**
  (`contacts.setField.v1`, `{ kind: "field", field: "cf.<path>", value }`): on a board of contacts grouped
  by that field it moves the card, and the overview's pipeline draws it as an automatic move
  ([CRM overview](crm-overview.md#contact-boards)). A value the contact already has changes nothing and
  emits no `contact.updated`, so a rule on that field's change does not run again.

The events and the engine side are in [contacts](contacts.md#contact-events) and
[automation authoring](automation-authoring.md#rules-that-start-from-a-contact).

## Automation on a lead

The lead drawer has an **Automation** section (`public/libraries/apps/crm/automation-activity.js`)
that answers, for the lead that is open: which cadences are running and how far along each
is ("2 of 4 done"), what each step did and when, what is next and when, and what stopped a
cadence. It draws one read and stores nothing:

- `GET /v1/crm/organizations/:orgId/projects/:projectId/automation` (`view_projects`, the
  caller's access to that project), and the same value as the published export
  `crm.automation_activity` (project scope) for the assistant and programs.
- `leadAutomationActivity` (`crm/automation-activity.ts`) builds it from what the engine
  records ([automation authoring](automation-authoring.md#what-a-sequence-leaves-behind)): a
  **cadence** is any work item with a compiled `sequence`; a step is `done` (its actions ran;
  each carries what was sent and the message id), `held` (it fired and its conditions let
  nothing run), `failed`, `scheduled` (with `due_at`, the anchor plus its offset) or `stopped`
  (the work item ended first). `ended.reason` is `replied`, `stage_finished`, `lost`,
  `person`, `removed`, `canceled` or `event`. `history` is every automated text, email,
  call-list entry, to-do, outcome and pipeline start on the project, from a cadence, a
  stage's own automation or an organization rule, newest first; `counts` totals them.
- **Past totals**: `GET /v1/crm/organizations/:orgId/automation-totals?from&to&template_id&stage_id`
  and the export `crm.automation_totals` count automated texts, emails, call-list entries
  and to-dos in a period (the last 30 days by default), overall and by pipeline and stage,
  over the projects the caller may see.

The `opportunities` rows carry no automation counts
([optimization backlog](../optimization-backlog.md#automation-totals-and-counts-read-plans-and-work-items-per-request)).

## Automations

Everything that runs by itself is in the Automations app ([automations app](automations-app.md)); the Views app has no list
of its own. `FirstMateCrmAutomations.open({ template_id, stage_id })` goes there from anywhere in Views (a stage's menu on
the board, a cadence in the drawer) and opens that stage (`settingsEntity=pipeline:<template>:<stage>`).
`public/libraries/apps/crm/automations.js` is the editor the app opens for the kinds the CRM
makes (`mount(host, { editor, onClose })` opens one automation, or a new one, alone); its list,
described below, is no longer mounted by the CRM. It has no engine and no store: it reads the scope templates, intake routing,
the organization rules and the automation catalog, and saves through the routes Settings ›
Project Scopes and the rules use, each with the revision it read (a conflict reloads).

For the chosen pipeline it lists, each row in words (when it runs, what it does):

- **New leads**, before any pipeline: where a new lead goes (intake routing's rules in
  order, then the default: stays a new lead, or straight onto a pipeline) and what happens
  when one arrives (every organization rule on `lead.received`: the platform's defaults,
  the call list and the flow its call plays, lead routing, and the organization's own).
  A default can be switched off; who gets leads is changed in Views settings. **New
  automation** here saves an organization rule `crm_new_lead_<id>` on `lead.received`; it
  has no waits, because nothing holds a timer before a pipeline.
- **All stages**: automations on every stage of the pipeline, and the pipeline's own
  bindings (read only).
- **Each stage**: the automations made here, and under a fold the ones made elsewhere
  (Settings › Project Scopes, the assistant, a preset), read only.

**An automation made here** is a [background work item](automation-authoring.md#background-work-items)
on the stage with a `sequence`: `auto_<stage>_<id>`, `metadata.crm_automation: { id,
all_stages }`. One step with no wait is "when a lead enters the stage"; steps with waits are
a cadence. A step is a wait (after the previous step), optional conditions (the one
condition contract over the project, in the filter editor views use) and what to do: text
or email the customer, add to a call list, add a to-do (the list actions that have an
unattended twin, [list actions](list-actions.md)). A text or email is skipped, not failed,
for a customer with no phone or email. **Stop when the customer replies** is an external
trigger on `communication.received` that completes that work item only. **All stages** puts
the same work item on every stage, sharing the id; a stage added later shows as missing
until the automation is saved again. Nothing here moves a lead to another stage: no
registered automation does that.

**A lead moved by hand** (dragged on the board, the Move stage action, the assistant)
starts the stage it lands in as if the pipeline had reached it, after a short wait (one
minute unless the organization changes it) and only if the lead is still there: in, out
and back in starts it once, and a move undone in time sends nothing. The stage it left
stops and stages passed over send nothing. A lead moved back into a stage it was in
during the last 24 hours is not sent again what that stage already sent; later it is
([a stage set by hand](automation-authoring.md#a-stage-set-by-hand)). The automation
editor says so under each stage automation. The settings (`stage_moves` in the work
configuration: on or off, the wait, the no-repeat window) have no screen yet.

**Who a save reaches.** Every save says it applies to leads that enter the stage from now
on, and offers, unticked, to also apply it to leads already on the pipeline (the explicit
push in `scopes/instances.ts`). Deleting leaves it running on leads already in it until
they leave the stage.

## The CRM app

`portal.crm` (`public/libraries/apps/crm/app.js`, `crm.css`), the CRM tab. It is declared
in the app registry (`platform/app-experience/registry.ts`) with the organization switch
`apps.crm`, and its manifest entry and bundle name `apps.crm` too, so More apps can open
and pin it. Who sees it, on which device, is App experience
([app experience](app-experience.md)); `crm.views` off shows that views are off.

**Every CRM route names the app** (`requirePlatformAuth({ app: ["portal.crm"] })` in
`crm/api.ts`), including the reads of sources, the funnel and cancellation rules: only the
CRM tab calls them. Lead intake (`stampLeadSource` in `receiveLead`) and the cancellation
step (`sales.startRescission.v1`) read those settings in-process from `crm/sources.ts` and
`crm/rescission.ts`, never through the routes, so the app gate does not reach them. A new
consumer outside the CRM tab reads the module or a published provider, not these routes.

The tab:

- **Views menu** (GP-360): pinned views with live counts, more views, New view and lists.
  What the leads say as a whole is widgets on any view's overview
  ([insight widgets](crm-overview.md#insight-widgets)), never a page here (GP-791). It drops down from the view picker (the header's
  title: the view's icon, name and a caret); at phone width it is a sheet from the
  bottom and also holds the settings.
- **Settings** are the gear at the right end of the header, for people who may share views
  (`can_share_views`): [Views settings](#views-settings).
- **Views as tabs** (GP-508): every saved view is a pinnable subview of `portal.crm`
  (`AppChrome.registerSubtabs` with `crmView`; the manifest marks `dynamicSubviews`, so a
  pin loads the CRM bundle and the list is kept on the device). Dragged from the views
  menu or the title onto the left column it is its own tab with the view's icon; opened
  from its pin the CRM shows that view alone, titled with its name and no settings (its title
  still opens the views menu, with only the views to go to: no New view or lists;
  choosing one opens it as its own pin would, alone when pinned, else in the CRM; GP-720), and
  elsewhere leaves it out of the default view until it is unpinned
  ([left-column pins](app-experience.md)). The views menu still lists it: each view has a
  pin at its right (GP-700), upright in the brand colour when the view is on the left
  column and faint otherwise; tapping it pins or unpins (`FirstMateLeftColumnPins.setPinned`),
  and pinning the view on screen keeps it on screen.
  While the menu is open, the CRM's views on the left column look as they do while More
  apps is open: a grip on the left and their pin on the right, so they can be dragged to
  another place or unpinned there (`FirstMateLeftColumnPins.editApp(appId, on)`, only in a
  column wide enough for names; it never widens the column). The tab itself is called
  Views (terminology default `crm.portal_tab`) with a dashboard icon (`fa-gauge-high`). Settings › CRM's styles are scoped to
  `.crm-settings`: an unscoped `.crm-head` rule there once hid the picker.
- **View header**: one line, always: name and count, the filter button (above), search, the layout switch (one button with
  a menu where the header is narrow), the view's action button, Edit view, and the save bar when changed.
- **List**: one table whose groups fold (GP-772). A group's header has its color, count and value and stays in reach
  while its rows scroll: the headers above stack at the top and those below at the bottom while they take at most two
  fifths of the list, else only the current one stays (`stackGroups`). A press folds or opens it, or goes to it when its
  rows are out of sight; the arrows at the right of the column names fold or open all. What is folded is kept per view in
  the browser; Lost and Cancelled start folded. A group's box checks every lead in it, loaded or not. Rows arrive as they
  are reached, and what is drawn is patched, never redrawn. At phone width rows are cards under the same headers.
- **Board**: columns by the group-by field; stage columns are the stages of the
  scopes present plus New leads, then Cancelled and Lost. Dragging to a stage starts or moves the scope;
  where the company does not move stages by hand (`platform.manual_project_stage_movement`, `meta.features.stage_moves`)
  a stage of the card's own scope does not take it, and only Lost, Cancelled and another scope do;
  dragging to a person sets that field. Each column's head has the stage name on the
  left and its count and action button on the right.
- **Agenda** for appointments, by day.
- **Lead drawer** on row select, with its Automation section; the **worklist** as a
  focused full panel.
- **Duplicates** (`crm/duplicates.js`): a badge with how many in the header of a view of
  contacts, there only when there are some. It opens the pairs of contacts and projects
  side by side; keep one or say they are not the same.
- **At phone width** (820px or narrower) the CRM follows the other phone apps (My
  Contacts, Feed): the title is a view picker (icon, name, count) beside icon-only
  controls (filter, layout, Worklist, Edit view); the search takes the whole line while it is used. List rows are cards; the board scrolls a column at a
  time; the drawer is a full sheet with round icon actions; every popover (filter
  editor, Display, view menu, bulk choices) is a sheet from the bottom and does not
  focus a field, so no keyboard opens over it. The manifest entry declares
  `presentation: { phoneSearch: 'icon' }`, so the portal's header search folds into an
  icon left of More while the CRM is open ([the mobile top bar](app-experience.md#the-mobile-top-bar)).
- Keyboard while the CRM is on screen: `/` search, `f` filter, `j`/`k` next and
  previous row, `Esc` close, `Ctrl+K` command menu, `S` skip in a worklist.

## Views settings

Four pages on the [settings kit](settings.md) (GP-792), the same behind the gear and in Settings › Apps › Views (the category
has the app's own name, `crm.portal_tab`). `apps/crm/settings.js` is the kit app (`FirstMateViewsSettings`), with one file per
page; every page saves itself, and everything it saves is a published action (`crm/settings-publication.ts`, needing
`manage_company_settings`).

| Page | What | Actions |
| --- | --- | --- |
| **Who gets leads** (`leads`, `settings-leads.js`) | The ordered rows, changed on the row, dragged by the grip or moved with its arrow keys, and a line to try a lead. Limits, calls and leads added by hand, and lead score are pages inside it | `crm.lead-routes.route.save`, `crm.lead-routes.save` |
| **Lead sources** (`sources`, `settings-sources.js`) | The tree with how many leads each brought, and this month's spend where it is recorded; matching and every spend entry on the source's own page | `crm.lead-sources.save`, `.merge`, `.remove`, `crm.source-spend.save`, `.remove` |
| **Forms** (`forms`) | Website forms as Templates › Forms has them (`settings/forms.js`), each with where its leads go | the `forms_*` tools |
| **Cancellations** (`cancellations`, `settings-sources.js`) | The windows by state or rule, in rows | `crm.cancellation-windows.save` |

A list people may change at the same time is one record of `{ order, by }` (`keyed` in `settings.js`), so adding a row, changing
another and moving a third are different places in it and all are kept.

What the older settings had: contact automations are in the Automations app, funnel steps are set in the funnel widget, a
business pack is applied through `presets/apply`, and routing rules by source in Settings › Project Scopes are these rows (that
page links here). Older addresses open the page that has it now (`old` in `settings.js`): `routing` and `general` open Who gets
leads, `flows` Forms, `rescission` Cancellations, `automations` the Automations app, and `crmPanel=sources` Lead sources.

Tests: `tests/crm-settings-browser.test.mjs` (every page, two people at once, a phone) and `tests/crm-views-settings.test.ts`
(the routes, the revisions and the actions).

## The assistant

The CRM has no agent of its own (FM-551). The shared assistant
([global assistant](global-assistant.md#crm)) has `crm_*` tools in every conversation
(`crm/assistant.ts`):

- `crm_fields`: the view format and a collection's fields, their types, operators and values.
- `crm_views`: the person's saved views, with which ones the assistant made.
- `crm_rows`: matching rows through a definition or a saved view (up to 200).
- `crm_stats`: count, sum, avg, min, max, median, p25, p75, p90, stddev, distinct, filled,
  empty, true count and share of any field, overall and by up to two fields (dates by day,
  week, month, quarter, year, weekday or hour in the company's time zone; numbers in bins).
- `crm_show`: draws a definition (or a saved view) in the Views tab as an unsaved change, with a name and icon for a new
  one. It works whenever the tab is on the person's screen, in the one conversation they are already having.
- `crm_save_view`: the person's own Save as new view (or a save of a view they may edit),
  private unless they ask to share it and may.

Every read goes through the same collection reader as the tab (branch scope and department
access), and every definition is checked against the view schema, the condition contract
and the collection's fields before anything is shown or saved.

There is no agent, chip or bar of the CRM's own: beside the tab is the page's one assistant. Every message carries what is
on screen (`ui_context.crm`: the page, view, its whole definition, how many match, whether it is changed;
`PlatformAssistant.provideContext`), so "only the ones from Google" is about the view in front of them
(`crmConversationContext`). `crm_show` reaches the page at once as the realtime event `crm.view.shown`, before the reply
is written; the reply carries the same render for a page that missed it.

**Made by the AI.** A view's definition has `origin` (`""` or `"ai"`). `crm_save_view` sets
`"ai"`; a later save keeps it, so the
view stays marked, and a copy a person makes is not. Marked views carry the magic icon in
the views list and by the title. Tests: `tests/crm-assistant.test.ts` and the second test
in `tests/crm-app-browser.test.mjs` (which also checks the filter row has no AI chip).

A list the assistant makes is an ordinary saved view (`definition.origin: "ai"`), so it has the view's action
button, board columns have theirs and its rows can be checked: nothing about actions is
special for an AI-made view.

## Not built

Timeslot grids, financing, and a funnel step editor for
conditions (steps with conditions are
kept and shown, and are edited through the API or presets).

- **No place record** (decided 2026-10-19): an address lives on the contact and on the
  project; nothing waits on a shared property or site.
- **Contact date rules read every contact** once per firing:
  [optimization backlog](../optimization-backlog.md#contact-date-rules-read-every-contact).
- **Territories** are routing rules: a rule whose conditions name ZIP codes, a state or a
  branch, with the people who cover it. A map editor is not built.

Validation: `tests/crm-views.test.ts` (collections, views, results, sources, spend,
the funnel, presets, tracking tags and the cancellation window),
`tests/crm-view-suggestions.test.ts` (ideas, the projects and outreach collections,
changing what a view lists),
`tests/crm-rescission.test.ts` (deadlines and rules), `tests/crm-routing.test.ts` (routing
by turns, capacity, fallback and rules, scoring, passing on untouched leads),
`tests/contact-triggers.test.ts` (contact automations on created, tagged, changed and dated
contacts) and
`tests/crm-assistant.test.ts` (the assistant's CRM tools and the AI-made mark) and
`tests/crm-automation-activity.test.ts` (a cadence part-way, held, stopped by a reply, ended
by its stage, finished; totals; the exports), `tests/crm-automations-browser.test.mjs` (the
drawer section and the pipeline automation editor in a browser), `tests/crm-settings-browser.test.mjs` and
`tests/crm-views-settings.test.ts` (Views settings) and
`tests/crm-app-browser.test.mjs` (the app in a browser against the server; set `CRM_SCREENSHOTS` to keep a screenshot of each screen and
`CORS_ALLOWED_ORIGINS=http://crm.test` to run it outside the regression server).
