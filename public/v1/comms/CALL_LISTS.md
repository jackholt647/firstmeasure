# CRM Call Lists API

Call lists are durable, organization-scoped CRM objects. A list owns presentation and assignment attributes; entries point at callable subjects such as projects and may also point at the work node that created them. The implementation is idempotent at two levels:

- list keys are unique within an organization and create the list on first use;
- entry `source_key` values are unique within a list (scope automations use the work-node id).

## List shape

```json
{
  "key": "new_customers",
  "title": "New Customers",
  "description": "Signed customers whose welcome call is ready.",
  "kind": "signature",
  "icon": "fa-handshake",
  "tone": "customer",
  "sort_order": 30,
  "status": "active",
  "assigned_user_ids": [],
  "assigned_role_ids": ["office"],
  "metadata": { "purpose": "welcome_call" }
}
```

An empty assignment means organization-wide visibility. If users or roles are present, the queue endpoint returns the list only to matching callers. Managers and administrative tools can pass `include_all: true` when an unfiltered view is authorized by the caller.

For backward compatibility, the queue read ensures the `new_leads` and `new_customers` list objects exist. `new_leads` is synchronized from current project stage, while `new_customers` is populated by scope automation rather than stage inference. Legacy project follow-up date fields are migrated into calls to make and cleared when the queue synchronizes.

## Lists of any kind

A call list is one kind of **list** ([list actions](../../../docs/architecture/list-actions.md), "Lists"). The same store (`crm-call-lists`, `comms/call-lists.ts`) holds all three, told apart by `list_kind`:

| `list_kind` | What an entry is | Worked with |
|---|---|---|
| `call` (the default; every list made before this) | a call | the Calls tab, the CRM's to-dos, the list runner |
| `mixed` | a worklist entry: call, text, email or skip | the list runner |
| `flow` | one run of the list's `flow_id` | the list runner, which plays the flow |

The older `kind` column is unchanged: it is the list's purpose label (`follow_up`, `signature`). A list's `list_kind` is fixed once made (`list_kind_fixed`). Only `call` lists appear in the Calls tab queue, `GET /call-lists` and the CRM's follow-ups collection.

**Entries** point at a project (`project_id`, with `contact_id` when known) or at a contact alone (`subject_type: "contact"`, source key `contact:<id>`). Each has a `state` (`pending`, `done`, `skipped`; stored as `status`, where `completed` is done and `removed` is hidden), a `result`, the `flow_run_id` it is being worked with, and `worked_by_user_id`.

**Two people on one list.** `claimNextListEntry` hands out the next pending entry with a conditional update, so two callers never get the same one; a claim (`claimed_by_user_id`, `claim_expires_at`) lasts `ENTRY_CLAIM_MS` (15 minutes), is renewed by asking for the same entry again, and is let go by `releaseListClaims` or by finishing the entry. An entry someone else holds is passed over and counted in `held_by_others`.

**Leaving and resuming.** State is on the entry, so a list reopens at its first pending entry. A flow list's run is attached when the run starts (`entryRunStarted`, from `startRun` with source `{ kind: "call_list_entry", entry_id }`) and the entry is done when the run finishes (`entryRunFinished`); reopening continues the same run.

**Who sees a list.** A list made by a person belongs to them (`owner_user_id`) and is assigned to them unless they name users or roles, or say `visibility: "everyone"` (unassigned: anyone who works lists). The owner always sees their list; managers (`manage_communications` or `manage_company_settings`) see all.

### Routes (`/v1/lists`, `comms/lists-api.ts`, service `comms/lists.ts`)

Every route needs a session and one of `view_projects`, `view_contacts`, `manage_projects`; a list the caller cannot see answers 404. Subjects are checked with the CRM's row access (`rowAccess`): what the caller cannot see is counted in `left_out`, never added. Making a `call` list needs the capability `crm.call_lists`; `mixed` and `flow` need `crm.worklists`.

- `GET /organizations/:orgId/lists?kinds=call,mixed,flow&mine=1` the caller's lists with counts.
- `POST /organizations/:orgId/lists` `{ title, list_kind, flow_id?, visibility?, assigned_user_ids?, assigned_role_ids?, subjects, origin?, key? }` makes a list (with an existing `key`, adds to it).
- `GET /organizations/:orgId/lists/:listKey` the list and its entries.
- `POST /organizations/:orgId/lists/:listKey/entries` `{ subjects, reopen? }`; someone already on the list is not added twice.
- `DELETE /organizations/:orgId/lists/:listKey/entries/:entryId`.
- `POST /organizations/:orgId/lists/:listKey/next` `{ entry_id?, exclude_ids? }` claims and returns the next entry; `.../release` lets go of the caller's claims; `.../archive` puts the list away (its maker or a manager).
- `POST /organizations/:orgId/list-entries/:entryId/state` `{ state, result? }`.

A call on a call-list entry is still recorded by the disposition route below; a worklist touch that is not a call is a CRM result (`POST /v1/crm/.../results` with `entry_id`), which marks the entry done.

### Automations

`lists.add.v1` puts the node's project (or `subject: "contact"`, its primary contact) on a list of any kind, creating the list from `list: { key, title, list_kind, flow_id }` when missing. `per_day: true` adds to that day's list instead (`<key>_<YYYY-MM-DD>` in the organization's time zone, created on first use), which is how "add to a daily call list" is written. `lists.remove.v1` removes the project or contact from `list_key`, or from every list. `crm.callLists.add.v1` and `crm.callLists.remove.v1` work as before.

### Published data and the assistant

The `crm` provider publishes `lists` and `list_entries` (read-only, filtered by the same visibility). The assistant has `crm_lists`, `crm_list_create` (from a view definition or rows) and `crm_list_add`, which run through `comms/lists.ts` as the person. Run `tests/lists.test.ts` and `tests/list-runner-browser.test.mjs` for changes here.

## Calls due later

There is no follow-ups list. A call to make later is an ordinary entry on an ordinary list with a due date, and an ordinary to-do beside it for the person it is assigned to ([to-dos](../../../docs/architecture/todos.md), "Calls to make"); the entry names the to-do in `work_node_id` and `metadata.call_todo_id`, and closing either closes the other. A call worked from a list stays on that list, so its attempts keep counting; any other goes on the list the Work configuration names (`follow_ups.call_list`, "Call backs").

Until it is due an entry is `upcoming`: listed under Upcoming with its day, not `ready`, and left out of power dialing, but it can still be opened and called. `POST /organizations/:orgId/call-list-entries/:entryId/due` moves it.

Company Settings stores the quick intervals, the retry cadence and the outcomes in the Work configuration. The cadence is an ordered set of waits used after voicemail, no answer and, when chosen, a manual "call again". Lists, Today and the CRM read the same configuration.

Records from before December 24, 2026 (`metadata.kind: "follow_up"`) are converted when the call queue is read: a call moves to a list, anything else becomes a plain to-do.

## Company settings

Managers can see and edit these objects in **Company Settings → CRM → Call workflows**. That workspace shows pending counts, active status, presentation, display order, and caller routing by access role or individual user. List keys become read-only after creation because scopes and automations use them as stable references. Deactivating a list keeps its definition and entries but removes it from the Calls tab until it is reactivated.

When designing a scope, reuse the key shown in Company Settings or provide the complete `list` definition to `crm.callLists.add.v1`. The automation creates a missing list automatically, so project-specific call types such as a mid-project production check-in do not require a separate setup step.

## Endpoints

All routes are under `/v1/internal/crm`.

- `GET /organizations/:orgId/call-lists` lists definitions and pending counts.
- `POST /organizations/:orgId/call-lists` creates or updates a list by `key`.
- `POST /organizations/:orgId/call-lists/queue` returns visible lists and their pending, project-enriched tasks. Body fields are `user_id`, `role_ids`, and optionally `include_all`.
- `POST /organizations/:orgId/call-lists/:listKey/entries` ensures the list and upserts an entry. Use a stable `source_key`; accepted associations include `project_id`, `work_plan_id`, and `work_node_id`.
- `DELETE /organizations/:orgId/call-lists/:listKey/entries/:entryId` removes a pending entry.
- `POST /organizations/:orgId/call-list-entries/:entryId/disposition` records `answered`, `voicemail`, `no_answer`, or `skipped`, plus optional `outcome`, `note_text`, and `followup.due_at`. A non-empty `note_text` becomes one message in the project's channel (the internal messaging backend at `/v1/channels`) tagged `call_note` with structured call metadata, idempotent via `client_msg_id = call_disposition:<note_id>`. The disposition result stores only the resulting `note_id`, so note text has a single source of truth. For a tagged follow-up entry, the configured outcome resolver completes or replaces the associated Work node.

Message classifications use the shared `tags` string array on channel messages. These tags are separate from `mention_users`, which controls person mentions. The channels UI library (`window.FirstMateChannels`) renders known tags such as `call_note` while safely rendering unknown future tag keys.

Server-side scope code should use the registered `crm.callLists.add.v1` and `crm.callLists.remove.v1` automations documented in [`../../scopes/README.md`](../../scopes/README.md), rather than calling HTTP endpoints from the work engine.
