# Work API

The Work API is the canonical runtime for project phases, stages, to-dos, and sub-items. Those labels are presentation terminology over one recursively nested work-node model.

## Ownership

- `schemas.ts` defines plans, nodes, transitions, hooks, automation bindings, and branch terminology.
- `storage.ts` owns durable plans, nodes, events, automation executions, and idempotency records.
- `service.ts` creates plans, mutates nodes, returns to-do and board projections, and rolls status up the tree.
- `engine.ts` emits events, matches external triggers, runs hooks, unlocks dependencies, and deduplicates work.
- `registry.ts` is the only bridge from stored automation ids to trusted server TypeScript.
- `automations/builtins.ts` contains the built-in project, notification, and scheduling handlers.
- `scheduler.ts` emits due and scheduled-event lifecycle hooks.

## Model

A work plan contains one or more root nodes. Every node can contain child nodes, depend on sibling nodes, be actionable, appear in a user's to-do list, and bind automations to lifecycle hooks. The same tree can therefore render as boards, phases, stages, tasks, or nested sub-items without copying state between subsystems.

To-do assignment is additive: `assigned_user_ids` targets specific organization
users, `assigned_role_ids` targets workforce access roles, and
`assigned_resource_group_ids` targets typed resource groups dynamically. A
node may also store the shared workforce `assignment_policy`; when present,
creation and reassignment are validated against its allowed person roles,
group kinds, exact subjects, tags, and unassigned setting. A field user sees a
task when any concrete assignment matches. Project tasks additionally require
the user or their group to have access through a scheduled project-work event;
unassigned tasks remain management-only.

Node statuses are `pending`, `blocked`, `ready`, `active`, `completed`, `skipped`, and `canceled`. Parent status is derived from its configured completion mode and children. Completing a dependency unlocks eligible downstream nodes.

Branch configuration controls the displayed words for `phase`, `stage`, `task`, and `board`; those labels do not alter the stored shape.

## Calls and other things to do later

Nothing here is a follow-up type of work. Something to do later is a dated manual to-do. When it is a call it also carries `metadata.call` (who, which number, which try) and waits on a call list ([to-dos](../../../docs/architecture/todos.md), "Calls to make").

The branch Work configuration (`follow_ups`) defines the default title and time, quick intervals, the ordered retry cadence, the list calls go on, and the `reschedule`, `scheduled` and `lost` outcomes. Outcomes are for calls; any to-do, a call included, can simply be marked done. Calling again closes this to-do and makes the next one with its cadence step, a booked sales appointment closes it, and a lost outcome closes the project as lost.

## Automations

Templates store automation ids and JSON input, never executable source. `registry.ts` resolves an id to a handler compiled into the server. Handlers receive a constrained context with the event, plan, node, project, scope, proposal, idempotency key, and service methods for project updates, scheduling, notifications, node transitions, and nested events.

Bindings may be attached to lifecycle hooks such as `onReady`, `onStarted`, `onCompleted`, `onDue`, and `onCanceled`. External event triggers can transition nodes when their conditions match. Event and execution keys make retries idempotent.

## HTTP Surface

The API is mounted at `/v1/work` and includes plan creation/read, node patch/transition, current to-do projection, tagged follow-up outcomes, project board/projection views, branch terminology, event emission, execution history, and the registered automation catalog.

The older `/v1/platform/organizations/:orgId/action-items` routes are compatibility adapters over work nodes. The generic `action_items` document collection is not a live write path.
