# List actions

A **list action** is something done to a set of leads, projects or contacts: text
them, email them, put them on a call list, work them one at a time, add a to-do, run
a workflow on each. The same action can be clicked (on a stage, on a whole view, on
checked rows) or run by an automation on a condition. There is one registry of
actions; a surface never hard-codes its own list.

This file is the contract the build sessions of 2026-12-04 share. The session that
owns a part fills in its section and corrects anything here that the code proves
wrong, then tells the coordinator, so the others follow.

## Words

| Word | Meaning |
|---|---|
| **pipeline** | A scope template with stages and their automations (sales or production). The Automations Hub and older docs call this a "board"; new code and copy say pipeline. |
| **board** | A layout: a view grouped into columns. A board over `stage_id` shows a pipeline's stages. |
| **subject** | What an action acts on: `{ type: "project", project_id, contact_id? }` or `{ type: "contact", contact_id }`. A lead in a pipeline is a project (the opportunity) with its primary contact; a contact view gives contact subjects. |
| **scope of a run** | Where the subjects came from: `{ kind: "stage", template_id, stage_id }`, `{ kind: "view", view }` or `{ kind: "selection" }`. A stage scope on a filtered view means the rows of that column as filtered. |
| **bulk action** | Does one thing to every subject at once (text, email, add a to-do, tag, assign, move stage, direct mail). |
| **list** | Subjects to go through one at a time, each with its own step: a **call list** (every entry is a call), a **worklist** (mixed: call some, text some, skip some), or a list that plays a flow per entry (welcome calls, emails to write). |

Every label is a language key or a terminology key; none of these words is fixed copy.

## The action definition (data)

```ts
type ListAction = {
  id: string                       // stable: "text", "email", "call_list", "worklist", "todo", "direct_mail", "flow:<flow id>", custom ids
  label: string; icon: string; description?: string
  group: "bulk" | "list"
  subjects: Array<"project" | "contact">   // what it can act on
  run:
    | { kind: "handler"; handler: string }                         // browser code registered under this id
    | { kind: "flow"; flow_id: string; per: "subject" }            // a flow played once per subject, through a list
    | { kind: "published_action"; action: string; input?: object } // run per subject as the person
    | { kind: "coming_soon"; waitlist: string }                    // shows the notice and records interest
  automation?: string              // the registered automation that does the same thing unattended, when one exists
  requires?: { capability?: string; permission?: string }
  setup?: { experience: string }   // the guided experience that sets up what it needs (see "Setting up first")
}
```

Platform actions are config library entries (kind `list_action`); an organization adds
its own (a flow that takes a list) and they are stored with its configuration. An
action is its own object: a menu refers to it by id, so one action can be on several
pipelines.

**Menus.** A menu is the ordered action ids for a surface, resolved most specific
first: the stage, the pipeline, the surface, the platform default. Surfaces:
`crm.stage`, `crm.view`, `crm.selection`, `projects.stage`, `projects.selection`.
The dropdown shows two groups, **Bulk actions** and **Lists**, then a quiet **More**
with the rest and, for people with `manage_company_settings`, **Edit these actions**
(add an existing action, create one from a flow, reorder, hide). A group's heading is
not repeated under More when the menu already shows it above.

## Setting up first

An action whose channel is not set up yet is still offered: its item carries a small
**Set up** pill and stays enabled. A click plays the action's `setup.experience` (a
guided experience, `FirstMateGuides.play(id, { replay: true, fast: true })`), reads the
catalog again and, when the action is ready, runs it on the same subjects; nothing is
asked twice. Two things say an action is not set up:

- **The server**, for a feature that is off: an action with `requires.capability` off
  is left out of the catalog, unless it names `setup`, when it is listed with
  `unavailable: "setup"`.
- **The browser**, for what only it can tell: `FirstMateListActions.registerReadiness(id,
  ({ action, orgId }) => ({ ready, experience? }))`, registered by the library that owns
  the action. `messaging.js` registers `text`: texting is on but there is no line this
  person may send from (`GET .../list-actions/text-setup`). Answers are kept for half a
  minute.

`text` names `comms.setup` (Communications, which starts on phone) and `email` names
`documents.send_email_setup` (email alone). Both need `manage_company_settings`; anyone
else is told that someone who manages company settings needs to set it up.

## The stage menu (`libraries/stage-board/stage-board.js`)

Every stage board draws the same header and the same dropdown: the CRM's Board layout,
the CRM Overview's stage boards and My Projects' Stages. Both belong to the stage board
library (`FirstMateStageBoard`), never to an app:

- `headHtml({ name, icon, count, countHtml?, dropLabel, below, classes, tag })` is the
  header's markup (the stage's icon in its colour beside the name, the count large under
  them, the menu's slot at the top right, then `below`: the app's own rows, such as the
  CRM's sum or the Overview's stats). `head(col, options)` draws it into a column or
  patches the one there, writing only what changed. `classes` adds an app's own class
  names (`head`, `row`, `title`, `name`, `count`, `menu`) for its phone layout.
- `menu(col, { surface, orgId, name, scope, subjects, count, subjectTypes, context, onDone,
  extras, edit })` draws the dropdown's button in the header (drawn once per stage, then
  told its new count; never redrawn while open; `null` takes it away);
  `openMenu(anchor, options)` opens it from an app's own button. `surface` is
  `crm.stage` (default) or `projects.stage`.

The menu is Bulk actions and Lists from the menus above, then a **Stage** group (Rename
stage, Remove stage) only while `edit.editable()` and `edit.editing()` are true, then More
(the rest, Automations for this stage, Edit these actions). Rename and remove are the
app's own (`edit: { editable(), editing(), rename({ anchor, scope }), remove({ anchor, scope }) }`):
the Overview passes its rename and its remove flow (impact and choices), so the menu adds
no confirm of its own. Underneath it is `FirstMateListActions.openMenu` with `sections` (a
host's own groups after the actions: `[{ id, heading, items: [{ id, label, icon, danger?,
run({ anchor, scope }) }] }]`, a function read when the menu opens).

A door-knocking list joins Lists by being registered as a `list_action` with a
`crm.stage` placement (GP-640); the menu has no code for it.

## Server (`public/v1/platform/list-actions/`)

**Platform actions** are entries of the config library kind `list_action`
(`config-library/kinds/list_action.ts`), id = the action id. An entry's `surfaces`
says which surfaces' platform default menus list it, at which `priority`, and whether
behind More. The entries the platform ships are in `tools/list-actions/defaults/`
(one JSON file each); `node tools/list-actions/put-defaults.mjs` writes them to the
dev library once, and from then on they are edited there like any default
(`node tools/config-library/cli.mjs put list_action todo todo.json`). Export the
snapshot before a production release.

**What an organization adds** is kept in the slot overlay store
(`platform/slots/store.ts`: one row per organization and id, a revision, lost-update
checks, an append-only history) under ids that start `list_actions:`, so there is no
second overlay mechanism:

- `list_actions:actions`: the organization's own actions. An organization's action
  runs a flow once per subject (id `flow:<flow id>`) or a published action per
  subject (id `org:<name>`), has a plain text label and no `surfaces`. It cannot name
  a browser handler (those are code) or take a platform action's id.
- `list_actions:menu:<key>`: one **layer** of a menu, a patch in the slot overlay's
  shape: `{ added: [{ id, group?, priority? }], changes: { [id]: { hidden?, group?, priority? } } }`
  with `group` `"menu"` or `"more"`. The key is the surface (`crm.stage`), a pipeline on
  it (`crm.stage|p|<template id>`) or one stage (`crm.stage|p|<template id>|s|<stage id>`).

**Resolution** is `resolveSlot` (the slots resolver, also the browser's): the
platform default (every action that names the surface), then the surface's layer,
the pipeline's and the stage's, each a patch over the one below, so the most specific
wins and a platform action added later still reaches a menu someone edited. Because
a layer links actions by id, one action is on as many pipelines as link it.
`resolveListActionMenu` on the server and `FirstMateListActions.resolveMenu` in the
browser give `{ main, more, hidden }`.

| Route (under `/v1/platform`) | Access | Also checks | What |
|---|---|---|---|
| `GET /organizations/:orgId/list-actions` | `customer_or_staff` | member of `:orgId` | `{ actions, actions_revision, menus, can_edit, version }`: every action the organization has (one whose `requires.capability` is off is left out; one whose `requires.permission` the person lacks is marked `unavailable: "permission"`, drawn disabled) and every menu layer by key. The browser resolves. |
| `PUT /organizations/:orgId/list-actions/menu` | `customer_or_staff` | CSRF; `manage_company_settings` | `{ surface, template_id?, stage_id?, menu, expected_revision }` saves one layer (`menu: null` resets it); 409 on a lost update; every added id must be an action the organization has. |
| `PUT /organizations/:orgId/list-actions/actions` | `customer_or_staff` | CSRF; `manage_company_settings` | `{ action, expected_revision }` saves one of the organization's own actions; the flow or published action must exist. |
| `DELETE /organizations/:orgId/list-actions/actions/:actionId?expected_revision=` | `customer_or_staff` | CSRF; `manage_company_settings` | removes one; menus that still name it stop showing it. |

A save publishes `platform.list_actions.updated` on the platform event stream; open
pages read the catalog again. `manage_company_settings` is the permission to change
a menu; it never decides what an action may do, which its own writer checks as the
person.

## Editing a menu (`list-actions-editor.js`)

Edit these actions opens on the layer the button is about: a stage button starts on
its **pipeline's** layer (an action is linked to a pipeline), with Everywhere and
This stage beside it. Rows can be moved, kept behind More or hidden; Add an action
links an existing one; New action from a flow asks for the flow and a name, saves the
action and links it. Save writes only what differs from the layer below
(`patchFor`): order is written only when it changed. Reset deletes the layer.

## Handlers in `handlers-core.js`

| Action | What it does | Writer |
|---|---|---|
| `todo` | One to-do about each subject, for a person, a role or anyone, with an optional due day | `POST /v1/work/.../todos` (`createTodo`), one id per subject and run |
| `tag` | Adds a tag to each contact (a lead's contact, once) | the contact writer, with its revision |
| `assign` | Sets one of the project's person fields | published action `custom-fields.project.write` |
| `move_stage` | Moves each lead to a stage; from a stage or a pipeline's view only that pipeline's stages are offered; a lead not in the pipeline is started on it | `setManualStage`, `startOnProject` |
| `start_scope`, `follow_up`, `mark_lost`, `merge` | The CRM's old bulk list | scopes, the CRM result writer, `markProjectLost`, contact and project merge |

`text`, `email`, `direct_mail`, `call_list`, `worklist` and `flow` are registered by
the libraries that own them. `door_knocking_list` is registered by
`list-actions/door-knocking.js` (Canvassing's: leads become a door-knocking list given to
a person or a group; [canvassing](canvassing.md#door-knocking-lists)). Until the lists library registers `worklist`, the CRM
registers one that opens its own worklist on the rows (`crm/actions.js`).

## Browser API (`public/libraries/list-actions/list-actions.js`, `window.FirstMateListActions`)

```js
FirstMateListActions.registerHandler(id, async ({ action, subjects, scope, orgId, anchor, context, ui }) => { ... })
FirstMateListActions.button(el, { surface, scope, subjects: async () => Subject[], count?, ...options })  // draws the action button and its dropdown; returns { refresh(next?), destroy() }
FirstMateListActions.bar(el, { surface, selection, ...options })   // the bulk bar for checked rows (selection: { count, subjects(), clear() }); returns { update(next?), destroy() }
FirstMateListActions.run(actionId, { subjects, scope, anchor, orgId?, context?, onDone? })   // resolves to the handler's result, or false when nothing ran
```

`subjects` is a function so a stage or view of thousands is only read when an action
runs. A handler confirms with the person before anything is sent, saying how many
will get it and how many are skipped and why (no phone, opted out).

What the code settled beyond the first draft of this contract (2026-12-04):

- **Which handler runs.** The one registered under the action's `id`; else, for
  `run.kind: "handler"`, the one under `run.handler`; for `run.kind: "flow"`, the one
  registered as **`flow`** (one handler plays every flow action; it reads
  `action.run.flow_id`); `published_action` is run by the library itself (confirm,
  then once per subject as the person); `coming_soon` shows the notice unless a
  handler under the action's id records interest, on an empty set too (every other
  action answers that there is nothing to act on). An action with no handler is drawn
  disabled with "Not available yet"; it is never an error.
- **What a handler gets.** `subjects` is already an array, already limited to the
  types the action's `subjects` allow: a contact-only action run on project subjects
  gets each project's contact once (`{ type: "contact", contact_id }`), and a project
  with no contact is left out. A subject may carry `name` for display. `context` is
  whatever the surface passed (the CRM passes `{ collection, fields, meta, rows }`).
  `ui` is `{ popover(anchor, html, { width, alignRight, onClose }), close(), toast(message, ok),
  confirm(message, options), prompt(message, value, options), each(subjects, label, fn), esc, text, label }`:
  `each` runs four at a time and toasts "{label}: {done} done, {failed} not done".
  `popover` returns the element to draw into; every popover but a menu has a close X in
  its top-right corner (`close: false` leaves it out), which closes it like Escape or a
  click outside, so `onClose` runs and a form resolves to nothing (GP-536).
- **What a handler returns.** `false` when nothing was done (the person cancelled):
  the surface does not read its rows again. Anything else (or nothing) means done:
  the surface's `onDone` runs and the document gets `fm:list-actions:done` with
  `{ action, scope, count, result }`.
- **Options of `button` and `bar`.** `orgId`, `context`, `onDone`, `subjectTypes`
  (only actions that can act on one of these types are listed), and for looks
  `className` (button) or `buttonClass` (bar), `label`, `icon`, `variant: "icon"`.
  `bar` also takes `scope` (merged into `{ kind: "selection" }`, e.g. the pipeline's
  `template_id`) and `inline` (how many actions are buttons before More; default 5).
- **Scopes name the pipeline when they know it.** `{ kind: "view", view, template_id? }`
  and `{ kind: "selection", template_id? }`: with a `template_id` the pipeline's menu
  applies.
- **`ListAction` gained** `count?: { min?, max? }` (merge needs exactly two; outside
  the range the action is disabled and says why), `surfaces?: Record<Surface, { priority?, more? }>`
  (platform actions only: the platform default menu of a surface is every action that
  names it, by priority; `more` puts it behind More), and the server adds `origin`
  (`"platform"` or `"organization"`) and `unavailable?: "permission" | "capability"`.
  `label` and `description` are plain text, `{ key: "<catalog>.<key>", fallback }` or
  `{ term: "<terminology key>", fallback }`.
- Also exported for surfaces and tests: `load(orgId, { force })`, `setCatalog(orgId, catalog)`,
  `menu(surface, scope, options)`, `resolveMenu`, `menuKey`, `openMenu(anchor, options)`,
  `hasHandler(id)`, `unavailable(action, count)`, `ui`.

## Messaging actions (`text`, `email`, `direct_mail`)

**Since 2026-12-15 `text` and `email` open a [blast](blasts.md)** (`libraries/blast/blast.js`
registers both handlers over the ones below): an agentic flow with who gets it (left out by
reason, untickable), the message with the agent, now or a time, and progress. It sends
through the same writers described here. `messaging.js` keeps Past sends and `direct_mail`.

Browser: `public/libraries/list-actions/messaging.js` registers the three handlers; its
sheet is its own (`messaging.css`), because a click outside must never throw a message
away. Server: `public/v1/comms/list-messaging.ts`, routes in `list-messaging-api.ts`
under `/v1/comms`, the waitlist action in `list-messaging-publication.ts`.

**Who a set reaches.** `POST /v1/comms/organizations/:orgId/list-actions/audience`
turns subjects (500 a request) into `{ project_id, contact_id }`: the contact a
project subject names, else the project's primary contact, else its first; a contact
subject keeps no project (`project_id: ""`). Projects with no contact and subjects the
person may not see are counted (`unresolved.no_contact`, `unresolved.unavailable`) and
shown as skipped. Access is `recipientAccess` (`comms/phone/broadcast.ts`): a recipient
on a project follows the project; one with no project needs `view_contacts` and the
contact's branches.

**Every send has the same three steps.** Compose; **Review**, which writes a draft, adds
the audience and shows how many of the set get it, each reason someone is skipped with
its count, and what the first message reads; **Send**, the only thing that launches.
Back keeps the draft and its audience. Closing before Send cancels the draft. After
Send the sheet shows the run's totals and keeps them current with
`PlatformAttention.every` while it is on screen. **Past sends** (in the sheet's header,
or `FirstMateListMessaging.openResults({ orgId })`) lists the texts and emails sent to
sets with each one's totals.

**`text`** is an SMS broadcast ([phone marketing](phone-marketing.md)); there is no
second sender. The handler saves a draft with `phone-marketing.broadcast.save`, adds
the audience with `broadcast.audience.add`, reads `broadcast.preview` (every page) and
launches with `broadcast.control` `{ action: "start", confirmed: true }` at the revision
that was reviewed; totals come from the `broadcast_report` export (sent, delivered,
skipped, failed, replied, opted out). The draft's sending hours are the company's own
for the chosen line (`GET .../list-actions/text-setup` returns each line the person may
use with its messaging schedule), in the contact's time zone when known, else the
company's. Consent, registration, sending hours, pacing and opt-outs are the engine's:
this action checks nothing itself and bypasses nothing. It needs what a broadcast
needs (phone settings management and a send permission); without them the sheet says
so. One project subject opens that project's Comms tab (the ordinary one-to-one text)
instead.

**`email`** is an **email run**: a draft (`PUT .../list-email/runs/:id`), its audience
(`POST .../audience`, 500 a request, one recipient per address), a preview
(`GET .../preview`), `POST .../control` (`start` or `cancel`, with `confirmed: true`
and the revision) and `GET .../report`; `GET .../list-email/runs` lists recent runs.
The phone worker's background lane (`maintainListEmails`) sends one message per
recipient, never a shared To line, with purpose `marketing`: through `sendProjectEmail`
when the recipient is on a project, so it is a thread on that project's Comms tab like
any one-to-one email, else `sendEngineEmail` with the contact as context. The
idempotency key is `list-email:<run id>:<recipient id>`, so a repeated tick or a run
picked up after a crash replays in the delivery service and never sends twice. The
delivery service's hourly and daily organization limits pace it: on a 429 the run
waits ten minutes and carries on. Subject and body take the broadcast placeholders
(`name`, `first_name`, `last_name`, `company_name`); another placeholder is refused.
A recipient is skipped, with the reason kept, when there is no email address
(`no_email`), the address repeats (`duplicate`), the contact is out of reach
(`unavailable`), the address changed after the review (`email_changed`), or it opted
out (`opted_out`). The run stops (`paused`) when its owner loses the permission or the
organization turns `comms.email` off. Sending needs
`send_comms|send_communications|manage_communications|manage_company_settings`; a run
is read by its owner or someone who manages communications. A run holds at most
10,000 recipients (`LIST_EMAIL_MAX_RECIPIENTS`); its preview and report read every
one ([optimization backlog](../optimization-backlog.md)).

**Marketing-email opt-out.** The platform had none before this; text opt-outs (STOP)
are separate and unchanged. Every email of a run ends with the footer line the client
sent (language key `msg_email_footer`) and a link,
`/v1/comms/email-preferences/:org/:token`. The token is an HMAC that names nobody; the
address it stands for is saved on the server when the email is written, so only a link
that was sent works. Opening the link changes nothing (mail scanners follow links);
its button posts, and the address is then skipped by every later run of that
organization. Staff can record an opt-out (`POST .../list-email/opt-outs`); nothing
takes one back. This is an opt-out mechanism, not a compliance statement: the email
carries no postal address and no `List-Unsubscribe` header, and one-to-one and
automated emails do not read the opt-out.

**`direct_mail`** is behind the feature flag `crm.direct_mail` (off by default,
`requires.capability`), so the menus leave it out until direct mail is built. With the
flag on it is `run.kind: "coming_soon"` with its own handler: a notice, and
**Join the waitlist**, which invokes the published action `list-actions.waitlist.join`
(`{ waitlist }`, run as the person, `api` only). It saves the organization, the person
and when, once; joining again returns the first time. The notice reads
`GET .../list-waitlists/:waitlist` and then says they are on the list. Platform
administrators read everyone waiting, across organizations, at
`GET /v1/comms/list-waitlists/:waitlist/entries`.

**Unattended twins.** `text.automation` is `communications.sendSms.v1` and
`email.automation` is `communications.sendEmail.v1` (both already in
`work/automations/catalog.ts`), each for one project; `direct_mail` has none. The
entries also set `requires.capability` (`comms.sms`, `comms.email`), so an
organization without the feature is not offered the action.

Run `tests/list-messaging.test.ts` and `tests/list-messaging-browser.test.mjs` (with
`CHROME_PATH`) in `public/v1` for changes here, and `tests/phone-marketing.test.ts` for
changes to the broadcast engine.


## Lists (lists session)

**Store and routes.** A list is a row of the call list store with a `list_kind`:
`call`, `mixed` (a worklist) or `flow` (plays `flow_id` per entry). Entries are
projects or contacts with a state (`pending`, `done`, `skipped`), a result and, on a
flow list, the flow run. Claims keep two people off one entry. The whole server
contract (routes under `/v1/lists`, access, `lists.add.v1` / `lists.remove.v1`,
published `crm.lists` and `crm.list_entries`, the assistant's `crm_list_*` tools) is
in [`public/v1/comms/CALL_LISTS.md`](../../public/v1/comms/CALL_LISTS.md), "Lists of
any kind". Browser calls go through `PlatformAPI.lists`.

**The runner** (`public/libraries/list-actions/list-runner.js`,
`window.FirstMateListRunner`):

```js
const handle = FirstMateListRunner.open({
  el,            // a panel to draw in; without one the runner covers the page
  orgId, title,
  rows,          // a transient set: rows with project_id / contact_id (and entry_id / node_id for follow-ups)
  listKey,       // or a saved list, worked through /v1/lists (claims, state, resume)
  kind,          // "call" | "mixed" | "flow"; flowId for a flow list
  outcomes, features, loadRecord, timeline, toast, canSave, onClose
})
handle.close(); handle.key(event); handle.isOpen()
```

One look and one set of keys (`S` skip, `Esc` close, Back) for every kind. It lays
itself out by its own width (a container query), not the screen's. On a saved list,
skip is remembered for a worklist or a flow list and lasts the sitting on a call list
(the call is still owed). Which flow an entry plays, first match: the entry's open
run, the list's flow, an open waiting run on the project, the entry's own `flow_id`
(a call script). A run left unfinished stays on the entry and is continued next time.

**The actions** (`public/libraries/list-actions/lists.js`, `window.FirstMateLists`)
register three handlers:

| Handler | Does |
|---|---|
| `worklist` | Opens the runner on the subjects as a transient worklist (it can be saved from there). |
| `call_list` | Asks which call list (a new one, with a name, who works it and optionally a call script, or an existing one), adds the subjects, reports how many were added, already there or left out, and offers **Start working it**. |
| `flow` | Plays `action.run.flow_id` per subject: confirms, makes a `flow` list and opens it in the runner. Every `run.kind: "flow"` action uses this one handler, so an organization's "flow that takes a list" needs no code. |

Subjects may carry `row` (the CRM row), or `row_id`, `entry_id` and `node_id`, so a
follow-up row is worked through its own entry. `FirstMateLists.work({ rows | subjects,
title, orgId })` and `FirstMateLists.openList({ key })` are for any app (My Projects'
bulk bar); `FirstMateLists.registerHost({ open })` lets an app draw the runner in its
own panel, as the CRM does. After a run `fm:list-actions:done` is dispatched so a view
can patch itself.

**Where lists are worked.** Call lists: the Calls tab and the CRM's follow-ups, as
before. Every saved list, of any kind, that still has entries: the **Lists** section
of the CRM's views menu. Nothing else was added.

## Who owns what (2026-12-04 build)

| Session | Owns |
|---|---|
| **actions-core** | This contract, the registry and menus (server and config kind), `list-actions.js`, the CRM's stage button, view button and bulk bar (the fixed bulk list and the global Worklist button become actions), the `todo`, `tag`, `assign`, `move_stage` handlers, a board view per sales pipeline. |
| **actions-messaging** | The `text` and `email` handlers and their unattended twins (text through the SMS broadcast engine in [phone marketing](phone-marketing.md)), and `direct_mail` (coming soon, with a waitlist that is saved). |
| **lists** | Generic lists on top of call lists (`comms/call-lists.ts`), the worklist runner as its own library taken out of `apps/crm/app.js`, the `call_list`, `worklist` and `flow:<id>` actions, a flow played per entry. |
| **automations-view** | What automation did and will do on a lead (cadence progress in the lead drawer), and one place in the CRM to see and manage a stage's automations, all stages' and what happens to new leads before any pipeline. |
| **projects-bulk** | My Projects: checkboxes on Tiles and List (shown on hover, all shown once one is checked), the bulk bar, and the action button on each stage in Stages. Not on Map. |

`public/libraries/apps/crm/app.js` is one large file several sessions touch. Put new
code in new files and keep edits to `app.js` to the lines that call them: actions-core
owns the view header, board columns and bulk bar; lists owns the worklist; automations-view
owns the drawer section and its CRM settings section.

## Automations (automations-view)

- **From a stage's menu to its automations:** call
  `window.FirstMateCrmAutomations.open({ template_id, stage_id })`. It exists as soon as the CRM app has mounted
  (the screen's files load on first use) and goes to CRM settings › Automations with that pipeline chosen and that
  stage marked. `stage_id` is the stage's template node id (the part of a row's `stage_id` after `<template_id>:`).
- **Which actions have an unattended twin today** (the automation catalog, `work/automations/catalog.ts`): `text`
  (`communications.sendSms.v1`), `email` (`communications.sendEmail.v1`), `call_list` (`crm.callLists.add.v1`),
  `todo` (`work.createTodo.v1`). `move_stage` has none: no registered automation moves a lead to another stage, so
  CRM settings › Automations does not offer it. The screen's list is `FirstMateCrmAutomations.model.ACTIONS`, cut
  down to the automations the catalog returns; when the registry carries `automation` on its entries it should be
  read from there instead.
- **Counting what went out:** `GET /v1/crm/organizations/:orgId/automation-totals` and the lead read
  `GET /v1/crm/organizations/:orgId/projects/:projectId/automation` ([CRM](crm.md#automation-on-a-lead)).
