# Automation authoring contract

Scopes are versioned templates that instantiate Work plans; the Work engine runs
their automations. This guide covers the layer between the two: the contracts an
editor or an agent builds automations against. It does not change how events are
stored, leased or executed. Read [the Work API](../../public/v1/work/README.md) and
[scope templates](../../public/v1/scopes/README.md) for the runtime itself.

Everything here is served by one read:
`GET /v1/scopes/organizations/:orgId/automation-catalog` (`manage_company_settings`),
built by `work/catalog.ts`. The Automations Agent reads the same catalog through
its `get_automation_catalog` tool.

## Actions have typed inputs

`work/automations/catalog.ts` gives every registered automation a title, a
category and a JSON Schema for its binding `input`. `x-control` on a property
names the editor widget (`template_text`, `role_ids`, `scope_template`, `code`,
…) and is ignored at run time. Text inputs accept `{{template}}` interpolation,
so numeric inputs are typed `["number","string"]`. `internal: true` marks setup
actions that run from defaults and are not offered in a picker. Templates walk
lists by position, so `{{project.contacts.0.phone}}` is the first contact's phone.

Adding an automation means registering the handler and adding its catalog entry.
`tests/automation-contracts.test.ts` fails when a registered action has no entry,
when an entry is not registered, or when an input the handler documents is not a
typed property. Runtime validation of published actions stays in
`platform/publication/work-actions.ts`.

## One condition contract

`work/conditions.ts` evaluates conditions for scope bindings, external triggers,
sequence steps, organization rules and intake routing. Two spellings, freely
nested:

```json
{ "payload.payment_kind": "deposit", "project.claims.welcome_call": "" }
```

Every entry must match; a list means any of; `""` means missing or empty.

```json
{ "match": "all", "rules": [
  { "field": "project.total_cents", "operator": "greater_than", "value": 1000000 },
  { "field": "payload.received_at", "operator": "after", "value": "now-3d" },
  { "match": "any", "rules": [ { "field": "project.tags", "operator": "contains", "value": "insurance" } ] }
] }
```

Operators: `equals`, `not_equals`, `in`, `not_in`, `contains`, `not_contains`,
`starts_with`, `ends_with`, `is_present`, `is_missing`, `greater_than`,
`greater_or_equal`, `less_than`, `less_or_equal`, `before`, `after`. `before` and
`after` take an ISO date, `now`, or a relative time (`now-3d`, `now+2h`; units
`m`, `h`, `d`, `w`). Fields are dot paths over `event`, `payload`, `context`,
`project`, `plan` and `node`; a path that does not resolve is retried under
`payload.`.

An event may declare `payload_types` beside its `payload` docs (`registerWorkEvents`); the automation catalog
then gives each `payload.<key>` field its type (string, boolean, number, date, list, id), so condition editors
and agents offer the right operators. The canvassing events are the first to declare them.

Intake routing keeps its stored shape (`{match, conditions: [{field, operator,
value}]}`) and its matching style: case-insensitive, with a comma-separated value
read as a list. Malformed conditions are rejected when a scope template or the
organization rules are saved.

## Binding keys mean one event

`automation_bindings` are keyed by a lifecycle hook or a full event name
(`work/bindings.ts`):

- `onReady`, `onStarted`, `onCompleted`, `onSkipped`, `onCanceled`, `onBlocked`,
  `onDue`, `onTimer` on a work item mean that item's own `work.node.*` event; on a
  scope, `onCreated`, `onStarted`, `onCompleted` mean its `work.plan.*` event.
- A full event name (`payment.received`) matches that event when it explicitly
  targets the work item or scope. A project event that names no scope or work item
  (`project.event_scheduled`, `payment.received`) reaches the scope-level bindings of
  every scope still running on its project, once per scope (`work/engine.ts`, step 4);
  one that names a scope (`work_plan_id`) reaches only that one. Give an action that
  must happen once per job, not once per board, a key (`work.createTodo.v1` `key`).

A hook does not answer another domain's event that shares its suffix, and
neither spelling hides the other: both lists run, hook entries first, deduplicated
by binding id. Saving a template rewrites `work.node.completed`-style keys to the
hook, so stored definitions have one spelling per event.

A saved `proposal.signed` subscription matches a signed proposal from either
path: the retired proposal link, or a proposal signed through Documents
(`document.signed` with `document_type: "proposal"` or a `proposal` tag). That is
what moves the sales pipeline's signature step.

## Sequences

A work item may declare `sequence` for "do this, wait, then do that":

```json
{ "start": "ready", "steps": [
  { "id": "text_now", "actions": [ { "automation": "communications.sendSms.v1", "input": { "text": "Thanks for reaching out!" } } ] },
  { "id": "email_later", "wait": { "days": 2 }, "conditions": { "project.replied": "" },
    "actions": [ { "automation": "communications.sendEmail.v1", "input": { "subject": "Still interested?", "text": "…" } } ] }
] }
```

`wait` is the delay after the previous step, so times accumulate from the moment
the item becomes ready (`start: "started"` anchors on start instead). A step's
actions run in order; step and action conditions both apply. The sequence ends
when the item is completed, skipped or canceled, so an external trigger such as
`communication.received` stops a cadence when the customer replies.

`work/sequences.ts` compiles a sequence, when the plan is created, into what the
engine already runs: one-shot node timers (`sequence:<step>`) and bindings on
`onTimer` and the start hook, each marked `compiled_from: "sequence"`. The engine
has no sequence concept, and compilation is idempotent. Templates keep the
authored `sequence`; the event map and artifact views show its compiled timers
and actions as read-only entries.

`timers` (`{id, anchor: created|ready|started|due, offset_minutes}`) are now part
of the node schema rather than an unvalidated extra.

### What a sequence leaves behind

Nothing extra is written for a sequence; what the engine already records ties every
step to what it did, and `crm/automation-activity.ts` reads it
([CRM](crm.md#automation-on-a-lead)):

- A later step fired when its `work.node.timer` event exists (idempotency key
  `<node id>:timer:sequence:<step>`); the first step fires on the work item's
  `work.node.ready` (or `.started`) event.
- Each action is one row in `work_automation_executions`, keyed by that event and the
  compiled binding id `sequence_<step>_<action>`, with the interpolated input and the
  handler's result. A text or email's result is the message, and the message carries
  `work_plan_id`, `work_node_id` and `source.trigger_event_id`.
- A step whose conditions did not match leaves its event and no execution.
- A step that never fired has no event: the work item ended first, and the last entry
  of its `metadata.history` says why (`external_event:communication.received`,
  `parent_finished`, a person, a lost sale).

`listAutomationRuns` (`work/storage.ts`) is the read: executions joined to their
events, by project or by period.

### Background work items

A work item with `metadata.background: true` runs beside its parent without being
part of the parent's work: it becomes ready when the parent is open (active, or ready
when the parent has no work of its own), it is not counted when the parent rolls up
(`all_children`, `any_child`), and it is skipped with the reason `parent_finished`
when the parent finishes. A stage whose only children are background items behaves as
a stage with no children. This is how a cadence sits on a stage: its own work item, so
"stop when the customer replies" (an external trigger on `communication.received`)
ends the cadence and not the stage, and leaving the stage ends the cadence. It is a
rule of roll-up in `recalculateWorkPlan`, not sequencing.

### A stage set by hand

Moving a project to a stage by hand (a card dragged on a board, the `move_stage` list
action, the assistant) is `setManualPlanStage`. The stage then starts through the
engine's own transitions (`moveWorkflowToStage` in `work/service.ts`), exactly as it
does when the pipeline reaches it: its ready and start bindings run and its sequence
timers count from the start. There is no second path and the move itself fires nothing.

**The wait.** A move is shown at once (the plan's `manual_stage_override`) and the stage
starts only if the project is still there after `stage_moves.settle_seconds` (default
60). The pending start is one value on the plan, `manual_stage_override.start_due_at`:
the next move replaces it and a move back to where the pipeline is drops it. So in, out
and back in inside the wait starts the stage once, and a move undone in time starts
nothing, the first step of a sequence included. The scheduler turns a due start into
one event, `work.plan.manual_stage_due`, keyed by the move
(`<plan>:manual_stage_due:<stage>:<set_at>`), and the engine starts the stage while it
holds that event's claim (`startSettledManualStage`), so two schedulers or two people
moving the same project start it once. With a wait of 0 the same event is handled at
once. Starts run on the scheduler's tick (5 seconds), so the real wait is up to a tick
longer.

**What starting does.**

- **Forward.** Every stage before the target that is not finished is skipped with its
  open work (reason `manual_stage_move`), and recalculation opens the target. The stage
  left stops: its work items are finished, so their timers are no longer candidates, and
  its cadences end (`parent_finished`). Its completion bindings do not run; it was
  skipped, not completed. A stage passed over was never ready or started, so none of its
  automations run.
- **Back.** The stages after the target wait again (blocked) and the target reopens, as
  the engine's reopen does, with the work that was closed when it was left (skipped by a
  move, or a cadence closed with its stage).
- **Shown only.** A stage whose own work is all finished cannot be held open (roll-up
  would finish it again), and the canceled column or a column kept from an older
  template has no work item in the plan. Those moves keep the earlier behaviour: the
  override shows the project there and nothing runs, until the workflow catches up
  (`releaseCaughtUpManualStage`).

**No repeat.** Work that had run before and comes back is marked `metadata.rerun_at`.
Its timers count again from the new start, under a new key
(`<node>:timer:<id>:<rerun_at>`; an unmarked work item's timers stay one shot). When a
marked work item becomes ready, starts or reaches a timer, a binding or organization
rule that already succeeded for that work item within `stage_moves.no_repeat_hours`
(default 24) is not run again; one that never ran, or ran longer ago, runs. So a stage
re-entered soon repeats nothing it sent, and after the window it sends again. This is
the engine's once-only rule kept across a re-entry (`nodeBindingRanSince`), not
sequencing.

Moving to the stage the project is already in does nothing. `stage_moves` is in the
work configuration (per branch, saved through the work configuration route):
`start_automations` (default on; off, every move is shown only), `settle_seconds` and
`no_repeat_hours`. Each move is recorded in project history (`scope`, `stage_moved`,
with when it starts) and emits `work.plan.stage_manually_set`.

## Organization rules run several actions

A rule keeps one trigger (`event` or `schedule.cron`) and conditions, and may
list `actions`:

```json
{ "id": "deposit_thanks", "event": "payment.received", "conditions": { "payload.payment_kind": "deposit" },
  "actions": [
    { "id": "text", "automation": "communications.sendSms.v1", "input": { "text": "We received your deposit." } },
    { "id": "todo", "automation": "work.createTodo.v1", "input": { "title": "Order materials" }, "conditions": { "project.kind": "roof" } }
  ] }
```

Actions run in order as separate idempotent executions (`org_rule:<rule>:<action>`).
An action's conditions are checked in addition to the rule's, against project
state as left by earlier actions. A single `automation`/`input` on the rule itself
is still accepted and runs first under the rule's own id. Rule ids, and action
ids within a rule, must be unique.

A rule whose event has no project (canvassing knocks) cannot address "the project's people"; to tell whoever is
on the appointment the event names (`payload.event_id`), `notification.create.v1` takes
`notify_event_assignees: true`: the event's assignees, with a group's members today. When that finds nobody and
no roles or departments are given, the notification is skipped (`no_event_assignees`), never broadcast.

### Rules that start from a contact

A rule on `contact.created`, `contact.updated`, `contact.tagged` or `contact.merged`
([contact events](contacts.md#contact-events)) runs once per contact event. The engine loads
the contact (`contactForEvent` in `work/engine.ts`) and gives it to conditions as
`contact.<field>` and to inputs as `{{contact.<field>}}` (`contactView` in
`contacts/events.ts`: name, first_name, email, phone, address, emails, phones, tags, company,
birthday, branch_ids, `cf.<field>`). On a project event `contact` is the project's primary
contact, read only when a rule or binding mentions it. A text or email sent from a contact
rule carries `context.contact_id`; a to-do made without a project names the contact and
opens it (`frontend_action.kind: "open_contact"`). `contacts.startLead.v1` starts a lead for
the contact through `receiveLead`, with a project id derived from the execution so a retry
makes no second lead.

A **date on each contact** is a schedule: `schedule: { cron, contact_date: { field, offset_days,
yearly } }`. `cron` is the time of day it is checked, in the organization's time zone; `field`
is `birthday` or `cf.<field>`; `offset_days` moves the firing from the date (-14 is two weeks
before); `yearly` matches month and day (29 February matches 28 February in other years).
Each matching contact gets its own `contact.date` event, keyed by rule, contact and date, so
a sweep that runs twice in a day fires once. The rule's event is `contact.date` and its
conditions are scoped to its own id, like a cron rule.

### A program as a rule's action

An action may be `scope.code.run.v1`, a sandbox program, as in a scope. In a rule the
program must be the one saved in the rules (a content hash is checked, else
`rule_program_not_authored`) and runs with the access of whoever last saved the rules
(`automationRulesAuthor`; a rule set nobody saved cannot run programs). The program sees
the trigger as `state.trigger` and may read and select from any published source it
declares as a binding (`api.data.read`, `api.data.select`). CRM lead routing and scoring
are generated rules of this kind ([CRM](crm.md#lead-routing-and-scoring)).

## Report, document and materials milestones

Scopes can follow a project's report and documents through events any template may
use in `external_triggers`, bindings or rules (`work/events.ts`):

- `measurement.report.ordered`: a project write links a FirstMeasure report it did
  not link before (`firstmeasure/project-events.ts`, called from the platform
  project writer). A report already complete when linked also publishes
  `measurement.report.completed`.
- `measurement.report.completed`: a linked report's status becomes `completed`,
  published on every project that links it. Not built: this lists the
  organization's projects to find them
  ([optimization backlog](../optimization-backlog.md)).
- `document.created`: a document is made on a project (`payload.document_type`
  tells a proposal from an invoice).
- `material.lines.created`: a material set first has lines, whoever made them;
  once per set.

Each is published once per project and report, document or set. The MVP
platform's Generic Roofing scope uses them for its board
(the `sandbox_configuration` library entry `swf_mvp_platform`): a stage's to-do finishes on
its milestone or any later one, so a project skips ahead and never moves back.

## Dry run

`POST /v1/scopes/organizations/:orgId/branches/:branchId/automation-dry-run`
(`scopes/dry-run.ts`) replays steps against a definition and reports what would
happen. Nothing is executed or saved.

```json
{ "template_id": "sales_pipeline", "project_id": "…",
  "steps": [ { "advance": { "days": 2 } }, { "event": "communication.received", "payload": { "channel": "sms" } },
             { "transition": { "node_id": "send_proposal", "status": "completed" } } ] }
```

- Subject: `template_id` (a new instance of a saved template), `definition` (an
  unsaved draft), or `plan_id` (the current state of a running instance).
  `rules` tests draft organization rules; `include_organization_rules: false`
  leaves them out. `project_id` supplies real data; `project` layers sample fields.
- The reply lists, per step and event: organization-rule and binding actions with
  whether they would run, why not, the condition results, the interpolated input
  and any input problems against the action catalog; external-trigger
  transitions; then the final work-item statuses, pending timers and project
  changes. `issues` holds definition problems such as unknown actions.
- It mirrors the engine's order (organization rules, external triggers, then
  bindings), dependency unlocking and parent roll-up. Effects are not performed:
  only `project.patch.v1` and `project.claim.v1` alter the simulated project that
  later conditions read, and custom code is reported rather than run.

Dry run is exposed to agents (`dry_run_automations`) and over HTTP for tests and
tooling. It is intentionally not offered in the product UI.

## Defaults are library entries

The scope templates the platform ships (the scope library) and the platform's
default organization rules are [config library](config-library.md) entries,
edited as data on dev, not code:

- **`scope_template`** (`config-library/kinds/scope_template.ts`, read through
  `scopes/library.ts`). Every organization gets a copy of each entry without
  `metadata.industry_preset`; an industry scope is copied only by its CRM pack
  (`crm/presets.ts`). A copy records `metadata.library_stamp` (the entry's
  revision and sha256) and keeps `metadata.preset: true` until someone edits it.
  An untouched copy made from an older entry (or before the library, with no
  stamp) is replaced by the current entry the next time the organization's
  scopes are read; an edited copy is never touched until it is reset
  (`POST /v1/config-library/organizations/:orgId/copies/scope_template/:id/reset`).
  A save checks actions against the catalog, events, conditions, measurement
  schemas and keys, and scope templates a visit workflow names.
- **`automation_rule_default`** (`config-library/kinds/automation_rule_default.ts`).
  Defaults are read live by `readAutomationRules` and never copied: an
  organization stores a rule with the same id only to switch one off or change
  it. Each default it returns carries `library_default` (the hash of the rule as
  returned); `saveAutomationRules` leaves out a rule whose content still matches
  its marker or equals the current default, so read-modify-save callers
  (routing, contact rules, the editor, the Automations Agent) do not freeze a
  default into the organization's rules.

An event may name a `capability` (`work/events.ts`). While an organization has it off, the event is not offered in any
editor, agent catalog or notification setting, and rules that start from it, defaults included, are left out of what is
read; a rule the organization had changed is kept for when it is switched on again. `weather.storm.hit` is one
([weather](weather.md#alerts)).

Feedback timing is three such defaults, all off until the feedback setup switches one on for the organization
([guided experiences](guided-experiences.md#feedback-setup), `feedback/setup.ts`).

## Pushing a template change to running instances

A plan runs the template version it was created from, so a saved edit affects
instances started afterwards. `scopes/instances.ts` moves running instances to
the current version when asked:

- `GET …/templates/:templateId/instances` previews, per open instance, the work
  items that would be updated, added or no longer exist.
- `POST …/templates/:templateId/instances/update` applies it. Body: optional
  `plan_ids`, `project_ids`, and `removed_work` (`keep` by default, or `skip`).
- `PUT …/templates/:templateId` accepts `apply_to_instances: "open"` to save and
  push in one request. Without it, a save never touches running instances.

An update replaces automations (bindings, triggers, timers), dependencies and
completion mode on existing work items and keeps their status, history,
assignments and notes. Title and description follow the template only where the
instance still shows the previous version's text. New work items are added as
pending and become ready through the normal rules, which runs their automations.
Removed work items are kept unless `removed_work` is `skip`, which skips open ones
and runs their skip automations. Finished and canceled instances are never
changed. Each update is recorded on the plan (`metadata.template_updates`).

The pipeline automation editor asks on every save ([CRM](crm.md#automations)): the save
says it applies to leads that enter the stage from now on, with a checkbox, off by
default, to also apply it to leads already on the pipeline (`apply_to_instances:
"open"`). The push carries every saved change to that pipeline since each lead's
version, not only the one being saved, and the screen says so. For a cadence added by
a push, waits count from the push; for a cadence already running, steps that have not
fired take the new timing and a new step whose time has already passed fires on the
next scheduler tick. Settings › Project Scopes still saves without pushing.

## Verification

Run `npm run check` and
`node --experimental-sqlite --import tsx --test --test-force-exit tests/automation-contracts.test.ts`
from `public/v1`, alongside `tests/automation-engine.test.ts`,
`tests/scope-event-map.test.ts`, `tests/scope-artifacts.test.ts` and
`tests/project-scopes-routing.test.ts`. The contracts suite loads the CRM screen's own
model (`public/libraries/apps/crm/automations.js`) to save what that screen saves.
