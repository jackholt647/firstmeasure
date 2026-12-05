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
(add an existing action, create one from a flow, reorder, hide).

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
the libraries that own them. Until the lists library registers `worklist`, the CRM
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
  handler under the action's id records interest. An action with no handler is drawn
  disabled with "Not available yet"; it is never an error.
- **What a handler gets.** `subjects` is already an array, already limited to the
  types the action's `subjects` allow: a contact-only action run on project subjects
  gets each project's contact once (`{ type: "contact", contact_id }`), and a project
  with no contact is left out. A subject may carry `name` for display. `context` is
  whatever the surface passed (the CRM passes `{ collection, fields, meta, rows }`).
  `ui` is `{ popover(anchor, html, { width, alignRight, onClose }), close(), toast(message, ok),
  confirm(message, options), prompt(message, value, options), each(subjects, label, fn), esc, text, label }`:
  `each` runs four at a time and toasts "{label}: {done} done, {failed} not done".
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

## My Projects (`public/libraries/apps/projects/selection.js`)

Tiles and List have a checkbox on every project: shown on hover, all shown once one
is checked, the checked ones outlined. Shift-click takes the range from the last one
checked, Esc clears, and on a phone a long press (450 ms, as in Photos) starts
selecting. A click anywhere else on a tile or row still opens the project. What is
checked is kept by project id, so it survives another page, a sort or a background
refresh, and is dropped when the view, the search or a filter changes. Nothing is
drawn on the Map, and Stages has no checkboxes.

While anything is checked the **selection dock** floats over the panel. It is the slot
`projects.selection.dock` ([slots](slots.md)): the count with **Select all** (every
project the current filter matches, read whole when the view draws one page) and
**Clear**, then `FirstMateListActions.bar` for the surface `projects.selection`,
told of each change with `update()` and how many actions fit the panel (`inline`).
The dock has the one count and Clear; the library's own are hidden inside it.

In Stages each stage's header has `FirstMateListActions.button` (surface
`projects.stage`, `variant: "icon"`) at its top right, with scope
`{ kind: "stage", template_id: <the board's id, which is its scope template>, stage_id }`.
Its `subjects` are every project in the column under the current filters, read when
an action runs. A board's New leads column is a stage (`stage_id: "__new_leads"`);
No stage and No board are not and get no button.

Subjects are `{ type: "project", project_id, contact_id? }` with the project's
primary contact when the list knows it. After an action runs (`onDone`) the app
reads its projects and boards again as a background refresh. The viewer's part is
four calls (`projectSelectionController`, `stageActionInfo`); run
`tests/projects-selection-browser.test.mjs` in `public/v1` for changes here.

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
