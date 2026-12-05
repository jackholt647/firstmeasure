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
The dropdown shows the common actions, then a quiet **More** with the rest and, for
people with `manage_company_settings`, **Edit these actions** (add an existing
action, create one from a flow, reorder, hide). Prefer the slots system
([slots](slots.md)) for storing and resolving menus where it fits; do not build a
second overlay mechanism.

## Browser API (`public/libraries/list-actions/list-actions.js`, `window.FirstMateListActions`)

```js
FirstMateListActions.registerHandler(id, async ({ action, subjects, scope, orgId, anchor }) => { ... })
FirstMateListActions.button(el, { surface, scope, subjects: async () => Subject[], count? })  // draws the action button and its dropdown
FirstMateListActions.bar(el, { surface, selection })      // the bulk bar for checked rows (selection: { count, subjects(), clear() })
FirstMateListActions.run(actionId, { subjects, scope, anchor })
```

`subjects` is a function so a stage or view of thousands is only read when an action
runs. A handler confirms with the person before anything is sent, saying how many
will get it and how many are skipped and why (no phone, opted out).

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
