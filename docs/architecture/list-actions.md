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

## Messaging actions (`text`, `email`, `direct_mail`)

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

**`direct_mail`** is `run.kind: "coming_soon"` with its own handler: a notice, and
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
