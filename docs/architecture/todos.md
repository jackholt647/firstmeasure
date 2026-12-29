# To-dos and agent publication

Work plans and nodes own to-dos. Project trays, the personal global list, the
sales Today screen and the header tray all consume the same records; they do not own
independent copies. The older Platform action-items API remains a compatibility
adapter. Personal display state belongs to the organization user.

## Published data and operations

`todos.items` supports organization and project targets. Organization reads are
the authenticated caller's assignment view; `includeAll` deliberately requests
all assignments with the existing `view_projects` management permission. Project
and branch filters, completed/canceled/future/hidden filters, contact, kind, status
and due-date filters are discoverable. Records include title, description, dates,
priority, assignments, parent identity, notes, the call it asks for and the
caller's display state. Read `work.plan.read` with the plan identity for dependency and workflow structure.
Internal automation context is not exported. Bounded
pages use cursors tied to the caller, source and current result. Frozen reads
recheck the caller and current record visibility.

`todos.summary` is the same list counted: `open` is what the `todos.list` widget
shows, split into `ready` and `waiting` (on an earlier step), with overdue, due
today, completed and the first ten. An agent says these numbers instead of
counting a page of items.

Actions callable through API, agents, modules and authenticated Work contexts:

- `work.todos.list`, `work.todos.read`, `work.todos.history`
- `work.todos.create`, `work.todos.patch`, `work.todos.transition`
- `work.todos.userState`
- `work.followUps.outcome`
- `work.configuration.read`, `work.configuration.save`

Creation shares `work/todos.ts` with the Work HTTP route. Editing and transitions
reuse Work schemas and services; due dates retain the exact requested timestamp.
Mutations require publication receipts. Creation derives a unique task identity
from its receipt, allowing multiple tasks of one kind on the same project.
Resource operations authorize the current caller and project before receipt
replay. Caller display-state writes cannot name another user. Setting seen,
hidden or dismissed to false clears that personal mark.

Read operations require `view_projects`; domain edits and call outcomes
require `manage_projects`. Branch configuration writes require
`manage_company_settings`. Personal state requires authenticated record visibility.
The assistant's project-data scope restriction also covers `todos.items`; disabling
project data denies its discovery and reads. These permissions do not extend
human or autonomous agent authority. Autonomous
system grants without a human principal do not inherit this personal surface;
`work.createTodo.v1` remains available to the trusted Work engine.

Calling again creates a successor through the cadence service; scheduled outcomes
still require an actual project appointment. The published outcome does not accept
an override that fabricates appointment completion.

## Calls to make

There is no follow-up kind of work (`work/followups.ts`). Something to do later is an
ordinary manual to-do with a due date and an assignee: knocking on a door again,
dropping off samples. Two things are more than that:

- **A call to make** is the same to-do with `metadata.call` (contact, number, which try)
  and an ordinary entry on a call list, due when the to-do is. Completing, moving or
  removing one does the same to the other. A call worked from a list stays on that
  list; others go on the list `follow_ups.call_list` in the Work configuration names.
  `todoCall(node)` answers whether a to-do is a call; never test a kind or a tag.
- **A text or an email** is sent by an automation, not by a to-do. What is waiting to go
  out is in the Inbox ([CRM](crm.md), "Upcoming messages").

How many times someone was tried is counted from the call list entry's history, never
typed. The function and route names (`createFollowUpTodo`, `work.followUps.outcome`,
the configuration key `follow_ups`) and the CRM collection key `follow_ups` are kept
because they are stored in views and called by agents.

Records made before December 24, 2026 say `metadata.kind: "follow_up"` and
`metadata.follow_up`. They are still read, and converted when the call queue is read.

## Global header tray

`topbar.todos` is an independent feature under Top Bar, defaulting on. Disabling
it closes the tray and hides the header/mobile controls; the left-column setting
is independent. `platform-action-items/todo-tray.js` mounts the same shared list
inside the standard dockable window manager, initially at the right. It supports
placement, mobile sizing, project context, completed and future sections. The
content has 12px padding; Close hides the tray and its header control reopens it,
so the minimize button is hidden. Navigation retains the list; branch changes rebuild it with the
new identity. Only an open tray refreshes on focus, task edits and a 30-second
interval. It does not create a second task store or an agent-specific tool list.

Validation: `tests/todo-publication.test.ts`, `tests/todo-tray-browser.test.mjs`,
`tests/project-todo-tray.test.mjs`, `npm run test:publication`, `npm run check`,
and the registered `todos.list` widget's `tests/todo-widgets-browser.test.mjs`.

## Agent to-do widget

`todos.list` version 1 is a registered content-sized widget for assistant,
project and dashboard surfaces. An organization target displays the caller's
cross-project tasks; a project target displays that project's tasks. The compact
renderer in `platform-widgets/todo-widgets.js` reads `todos.items` afresh and uses
receipt-backed `work.todos.patch` and `work.todos.transition` for user edits.
It displays overdue/today/upcoming colors with text labels, priority badges,
project context, search and open/completed/all filters. Clicking a title opens
the title/description/due-date/priority editor; completion controls also reopen
tasks. Errors retain failed edits without falsely reporting success, and a denied
refresh removes prior task rows. Mount teardown removes refresh listeners.

Shared agent instructions prefer this widget to static visualization tables.
The catalog declares its provider so discovery and presentation honor the
assistant's project-data restriction. The browser uses current session and CSRF
authorization for each read/write. Legacy table panels remain immutable chat
snapshots and are not automatically rewritten as live task widgets.

Widget discovery matches normalized search words across the catalog id, title,
description and app, including to-do/to do/todo spellings and task/list plurals.
It does not require the agent's complete multiword query to occur as one literal
substring. Permission and agent-scope filtering still precede presentation.
