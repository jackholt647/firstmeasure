# The assignee base and the roster

Read this before changing what every assignee has, the assignee directory, who
is on a piece of work, availability (working hours, days off, holds, time off),
or staffing requirements. The code is
`public/v1/assignees/`. [Assignees](assignees.md) covers units, commitments and
delivery; [schedule events](schedule-events.md) covers what an event stores.

## Words

| Word | Meaning |
|---|---|
| **Assignee** | Anyone work can be assigned to. |
| **Kind** | Which of the three an assignee is: a user (`organization_user`), a group of users (`resource_group`) or an outside company (`organization_connection`). Stored references are `{ type, id }`; that `type` is the kind and keeps its stored name. |
| **Type** | What an assignee is within its kind. Always `type_ids`, a list, in code and published rows. **A user's types are their access roles**; there is no separate user type. **A group has exactly one type** (its `kind_id`). **An outside company has zero or more** company types, because one company can do several jobs. |
| **Trait** | A structural fact about a kind: `has_members`, `has_login`, `external_link`, `splits_pay`. Not a *capability*: in this codebase a capability is what kinds of work an assignee can do (`labor/capabilities.ts`, [requirements](requirements.md#capabilities)). |
| **Key** | `organization_user:<id>`: the one string form of a reference. Published row ids, roster ids and condition values use it. |
| **Assignment** | A list of entries that add or remove an assignee, for all of a piece of work or part of it. |
| **Roster** | The people an assignment actually puts on the work at each moment. |
| **Staffing requirement** | A count and a condition over the people on the work: who has to be there. "Requirements" alone means what a job needs done ([requirements](requirements.md): material, work and functions). |
| **Branch** | The organization's settings scope; every assignee belongs to one or more ([branches](branches.md)). Above branches are optional flat **regions**; below them, each branch's departments. |

## One contract, three stores

The three kinds stay in their own stores. `AssigneeRecord` in `contract.ts` is
what every assignee has; `adapters.ts` has one adapter per kind that fills it
with that store's own reader. Nothing outside the adapters reads a user
document, a group row or a connection row to learn these things.
`labor/assignees.ts` is a thin user of it and keeps the names labor, payroll and
scheduling already import.

The kinds differ by **trait**, not by class. Ask the trait:

| Trait | User | Group of users | Outside company |
|---|---|---|---|
| `has_members` (members are always users) | no | yes | no |
| `has_login` | yes | no | only once linked to its own organization |
| `external_link` (can be linked and onboarded) | no | no | yes |
| `splits_pay` | no | yes | no |

### Where each shared field lives

A field is read from the home it already had. The base record holds only what
had none.

| Field | User | Group of users | Outside company |
|---|---|---|---|
| name, status | user document | `resource_groups` row | `organization_connections` row |
| **types** (`type_ids`) | the roles they resolve to today: the user document's `access_role_ids`, or the role inferred for them when none are saved. Also given as `role_ids` | the row's `kind_id`, exactly one. The kind **is** the type; there is no second field | base record `type_ids`, zero or more |
| **tags** | user document `assignment_tag_ids` | row `assignment_tags_json` | row `metadata.assignment_tag_ids` |
| **departments** | the department catalog (`workforce/departments.ts`), for all three kinds: direct assignment (`subject_keys`), a role, the type of a group, and for a user the groups they are in. Resolved by `resolveOrganizationStructure`, the same resolver access and scheduling use | same | same |
| **permissions** | their own roles and overrides, on the user document | none of its own: the roles a member gets on joining belong to the group **type** | its own permission set, in the base record |
| standing staffing requirements | not allowed | base record | not allowed |
| members | none | `resource_group_memberships` | none |
| **branches** (`branch_ids`) | user document `branch_id` (their own branch) plus `branch_ids` | row `branch_id` plus `metadata.branch_ids` | `organization_connection_branches`; none means every branch |

A user and a group always belong to at least one branch (`default` when nothing
is saved). A branch is not a department and does not stand in for one; a
department belongs to one branch. Branch membership is set with
`organization-branches.membership.set`; department assignment with the existing
`workforce.departments.assign`, which already takes a user, a group or a
connection.

**Branch scope.** With the multiple-branches feature and more than one branch, a
person reading the directory (or the People lists) sees only the assignees of
the branches they may see: their own, their region's with
`view_region_branches`, every branch with `view_all_branches`. Writes need the
assignee in a branch they manage. See [branches](branches.md#access-the-branch-scope-rule).

`assigneeTypeIds(orgId, ref): Promise<string[]>` (`base.ts`) answers "what are
its types" for any kind, and is what pay defaults and field homes call. It is
empty for an assignee that does not exist.

A user's types are the roles they resolve to today, by the same resolution the
permission system uses (`resolveAccessProfile`). A saved `access_role_ids` list
is authoritative and is read as it is. A user with none saved still has the role
inferred from their older permission level, and that role is their type, so pay
defaults and field definitions on a role reach them. Reading this saves nothing
to the user.

### The type lists

There are two, both in the workforce configuration and of the same shape
(`id`, `name`, `description`, `status`):

- **Group types** are `resource_group_kinds`. The list keeps its stored name
  because a group's `kind_id`, department `group_kind_ids` and assignment rules
  already point at it.
- **Company types** are `organization_connection_types`.

There is no user type list. A user's types are roles, and roles live in the
role store (`workforce/access.ts`); the directory names them from there.

`assignees.type.save` adds, renames or archives a type in either list (`kind`
says which). A type cannot be archived while a group or a company still has it.
`assignees.profile.set` sets an assignee's tags, and its types where they can be
set: the whole list for an outside company, exactly one for a group. It refuses
types for a user; change their roles with the existing role assignment.

### Roles a group type gives its members

Permission defaults belong to the group **type**, not to each group. A group
type carries `member_role_ids`. When a user becomes an active member of a group
of that type, those roles are added to the user's `access_role_ids`, where
permissions live.

- A role the user already has is left alone.
- **Nothing is removed when they leave.** A role outlives the membership that
  gave it.
- Changing a type's `member_role_ids` changes no one who is already a member.
- The roles added are recorded on the membership row (`joined_role_ids`), so it
  can be told afterwards that they came from joining.
- A saved role list is authoritative, so for a user with none saved yet the
  roles they resolve to today are written together with the new ones. Saving
  only the new ones would take their inferred role away.

It happens in `grantGroupTypeRolesOnJoin` (`workforce/storage.ts`), which every
path that adds a member runs after the membership is saved: creating a group
with members (`createResourceGroup`), replacing a group's member list
(`patchResourceGroup`: whoever is active now and was not before), and adding
one member or reactivating an inactive one (`putResourceGroupMember`). Each
returns `member_role_grants`, one entry per user who joined, with the roles
added or the reason they could not be. A failure to write a user's roles is
reported there; the membership stands.

Choosing those roles is permission administration: `assignees.type.member-roles.set`
needs `manage_company_user_permissions`. Saving the type list or the workforce
configuration with company settings access keeps `member_role_ids` as they are
and cannot change them. Someone with company settings access can still put a
user into a group and so give them that type's roles; that is the point of the
default, and it is why the roles are chosen by a permission administrator.

**Pay never hangs off tags.** Pay defaults attach to types: a role for users,
the group type, a company type. That wiring is payroll's
([pay rules](pay-rules.md)) and is not in this module.

### History of types and memberships

What an assignee's types were, and who was in a group, is kept with dates, so
anything that works something out for a past day (pay, first of all) asks what
was true that day rather than what is true now.

- **Types** (`assignee_type_history` in `assignees/base.ts`, schema version 3):
  one row per type over `active_from` to `active_until`, by day, written at the
  change: a user's roles whenever their user record is saved, a group's type
  when it is created or its kind changes, a company's types when its base
  record is written (`noteAssigneeTypes`). A type held when the history began
  has a blank `active_from`. Read it with `assigneeTypeHistory`.
- **Group membership** (`resource_group_membership_history` in
  `workforce/storage.ts`, schema version 3): one row per member over
  `active_from` to `active_until`, written by every path that adds or removes a
  member. A member write takes `effective_from` and a removal `effective_on`
  (`DELETE .../members/:userId?effective_on=`), each a day on or before today,
  so a change entered late is dated when it happened; a member removed on a day
  is not a member that day. Members there before the history began were
  backfilled as members since always. Read it with `membersOfGroupOn(day)` and
  `groupMembershipHistory`.

### The base record

`assignee_base` (in `assignees.sqlite`, or PostgreSQL in cluster mode) has one
row per assignee that has something saved: `type_ids` and `permission_defaults`
(outside companies), `staffing_requirements` (groups), `revision`. An assignee
with no row reads as an empty record; reading never writes. A user has nothing
here.

An outside company's **permission set** is `{ access_role_ids, permission_overrides }`:
what its own people get while they work on this organization's projects
(`assignees.permission-defaults.set`). It is stored and documented only.
Nothing resolves it yet, and nothing reads the base record when a permission is
checked. Permission resolution is unchanged.

`carriedPermissions(orgId, record)` reads what each kind carries from where it
lives: a user's own roles, the roles a group's type gives on joining, a
company's permission set.

### Removal

`cleanupAssignee(orgId, ref, actor)` removes what hangs off a reference to an
assignee that is archived or gone. It refuses an assignee that is still active.
Each step reports what it removed and what it kept, and one failing step does
not stop the others. A module that keeps records by assignee registers its step
with `registerAssigneeCleanup` and is listed in `cleanupOwners` in `base.ts`.

| Wired | What it does |
|---|---|
| `assignee-base`, `assignee-availability` | deletes the base record and the availability entries that name the assignee itself (entries for its group, role, department or branch reach others and stay) |
| `labor-pay-sheets` | archives the assignee's pay sheets |
| `assignee-units` | archives units from the bottom up; one that holds committed work is kept and reported |
| `assignee-capabilities`, `labor-delivery-settings` | deletes the record |
| `payroll-pay` | payroll's own step (`payroll/assignee-cleanup.ts`): it works out and posts what was earned through the last active day, keeps everything and closes the pay setup |

It runs when a group or an outside company is archived through its HTTP route
(the response carries `assignee_cleanup`), and when a user is archived
(`workforce/user-archive.ts`, as the platform). Not wired: the scheduling setting in `assignee_scheduling_settings`; `subject_keys`
in the department catalog; a removed user's group memberships; commitments,
which are frozen and never touched. Restoring an archived assignee does not bring cleaned up
records back.

## Published

Everything here reads only. Reads need `view_schedule`, except the one noted.

| Export | What |
|---|---|
| `assignee-directory.assignees` | One row per assignee, selectable with `selectPublishedData` |
| `assignee-directory.types` | The group types and the company types |
| `assignee-availability.entries` | Every availability entry (see [Availability](#availability)) |
| `assignee-availability.effective` | Each assignee's resolved availability for a day or a window |
| `assignee-directory.staffing-requirements` | Each group's standing staffing requirements |
| `assignee-directory.permission-defaults` | One outside company's permission set, `{ assignee, permission_defaults, revision }`. The target `id` is the company's key (`organization_connection:<id>`). Needs `manage_company_user_permissions`, not `view_schedule`: it is kept out of the directory row on purpose |
| `assignment-roster.roster` | Who is on a piece of work (arguments: the assignment and the window) |
| `assignment-roster.check` | What is wrong with an assignment |

| Action | Permission |
|---|---|
| `assignees.type.save`, `assignees.profile.set` (types and tags), `assignees.staffing-requirements.set` | `manage_company_settings` |
| `assignees.type.member-roles.set`, `assignees.permission-defaults.set` (outside companies only) | `manage_company_user_permissions` |
| `assignees.availability.save`, `assignees.availability.remove` | `manage_schedule`, and every branch the entry reaches must be one the person manages |

A directory row:

```json
{ "id": "resource_group:rg_1", "kind": "resource_group", "assignee_id": "rg_1", "name": "Crew A", "status": "active",
  "type_ids": ["crew"], "type_names": ["Crew"], "role_ids": [], "tag_ids": ["roofing"], "department_ids": ["production"], "branch_ids": ["default"],
  "traits": { "has_members": true, "has_login": false, "external_link": false, "splits_pay": true }, "link_status": "",
  "fields": {}, "fields_error": "",
  "member_ids": ["organization_user:ana", "organization_user:ben"], "member_count": 2,
  "members": [{ "id": "organization_user:ana", "user_id": "ana", "name": "Ana", "role": "member", "is_lead": true, "status": "active", "type_ids": ["crew_foreman"], "tag_ids": ["lead"], "fields": { "has_cdl": true } }],
  "member_fields": { "has_cdl": [true, false] }, "member_tag_ids": ["lead"], "member_type_ids": ["crew_foreman"],
  "group_ids": [], "revision": "sha256:..." }
```

`type_ids` is a list for every kind: a user's role ids (also in `role_ids`,
which is empty for the other kinds), a group's one type, a company's zero or
more. `type_names` names them in the same order, from the list that kind draws
on; an id with no name there is its own name. A member's `role` is their role
*in the group* (member, lead), not an access role. A type row is
`{ id, name, description, status, kind, member_role_ids }`, where `kind` is
`resource_group` or `organization_connection`.

**What is true of a person lives on them and rolls up.** "Has a CDL" is an
ordinary user custom field. A user's row carries their values under `fields`; a
group's row carries its members with their fields and, under `member_fields`,
each field as the list of its members' values. No field is special.

```json
{ "where": { "rules": [{ "field": "kind", "operator": "equals", "value": "organization_user" }, { "field": "fields.has_cdl", "operator": "equals", "value": true }] } }
{ "where": { "rules": [{ "field": "member_fields.has_cdl", "operator": "contains", "value": true }] } }
{ "where": { "rules": [{ "field": "type_ids", "operator": "contains", "value": "crew_foreman" }] } }
```

The second selects groups with at least one member who has a CDL. "At least
two" is a staffing requirement, not a selection. The third selects everyone
with a role.

A row carries a user field only if it is not `private` and names no
`read_permission`. The rule is the same for every reader, so a staffing
requirement never comes out differently depending on who asked. Non-private
user fields are therefore visible to anyone who can view the schedule; a field
that schedulers must not see has to be marked private. When a user's fields
cannot be read, `fields_error` says so rather than the row looking as if they
had none.

## Assignment and roster

```json
[ { "op": "add", "assignee": { "type": "resource_group", "id": "rg_1" } },
  { "op": "remove", "assignee": { "type": "organization_user", "id": "ben" } },
  { "op": "add", "assignee": { "type": "organization_user", "id": "dan" }, "from": "2026-10-13T08:00:00Z", "until": "2026-10-13T17:00:00Z" } ]
```

Entries apply in order and a later one wins where they overlap. `from` and
`until` are optional; left out, the entry holds for the whole window.

`resolveRoster` (`roster.ts`) is pure. `loadRoster(orgId, input)` gathers what
it needs from the stores. The effective roster is the members of the groups,
plus the people added, minus the people removed, minus anyone who is off.

- **Exact intervals.** Everything is stored and compared as instants. Someone
  off for a morning is off for that morning and on for the afternoon. Showing it
  by the day or by the hour is a screen's choice.
- **A person in two assigned groups is one person.** `via` lists both.
- **An outside company is one party.** Nothing is known about who it sends.
- **Unavailable people come off the roster.** What is unavailable comes from
  the one resolver ([Availability](#availability)): every block that reaches the
  person and the time outside their working hours (`source` `block` or
  `outside_hours`). Someone with no working hours set anywhere is never off
  for hours.
- **Being promised twice is a conflict, and the person stays on the roster.**
  Other work is every scheduled event in the window: a group on another event
  holds its members.
- A member who is not active, and an entry naming no one, are reported.

Worked example. Crew A is Ana (CDL), Ben and Cy. The work runs 8:00 to 17:00 on
Oct 13. Ana has time off 8:00 to 12:00. The assignment is `[add Crew A]`:

```json
{ "window": { "from": "2026-10-13T08:00:00.000Z", "until": "2026-10-13T17:00:00.000Z" },
  "assigned": [{ "id": "resource_group:rg_1", "kind": "resource_group", "name": "Crew A" }],
  "people": [
    { "id": "organization_user:ana", "name": "Ana", "type_ids": ["crew_foreman"], "fields": { "has_cdl": true }, "via": ["resource_group:rg_1"], "whole_window": false,
      "present": [{ "from": "2026-10-13T12:00:00.000Z", "until": "2026-10-13T17:00:00.000Z" }], "removed": [],
      "unavailable": [{ "from": "2026-10-13T08:00:00.000Z", "until": "2026-10-13T12:00:00.000Z", "reason": "Dentist", "source": "block", "source_id": "availability_1" }] },
    { "id": "organization_user:ben", "name": "Ben", "present": [{ "from": "2026-10-13T08:00:00.000Z", "until": "2026-10-13T17:00:00.000Z" }], "whole_window": true },
    { "id": "organization_user:cy", "name": "Cy", "present": ["..."], "whole_window": true } ],
  "absent": [], "parties": [], "conflicts": [], "unknown": [],
  "timeline": [
    { "from": "2026-10-13T08:00:00.000Z", "until": "2026-10-13T12:00:00.000Z", "person_ids": ["organization_user:ben", "organization_user:cy"], "party_ids": [] },
    { "from": "2026-10-13T12:00:00.000Z", "until": "2026-10-13T17:00:00.000Z", "person_ids": ["organization_user:ana", "organization_user:ben", "organization_user:cy"], "party_ids": [] } ],
  "facts": { "count": 3, "min_count": 2, "max_count": 3, "party_count": 0, "person_hours": 23, "type_ids": ["crew_foreman"], "tag_ids": [],
    "person_ids": ["organization_user:ana", "organization_user:ben", "organization_user:cy"], "fields": { "has_cdl": [true] } } }
```

`people` also carry `user_id`, `type_ids` (their roles), `tag_ids`,
`department_ids` and `group_ids`. A party carries the company's `type_ids`.
`absent` lists people the list names who are not on the work at all, with
`reason` `removed`, `unavailable` or `inactive`. `facts` is what duration
formulas and pay read. `rosterAt(roster, instant)` answers one moment.

## Staffing requirements

A staffing requirement is exactly a count and a condition:

```json
{ "id": "cdl", "label": "CDL driver", "count": 1, "where": { "rules": [{ "field": "fields.has_cdl", "operator": "equals", "value": true }] } }
```

"At least `count` people on the work for whom `where` holds." `where` is the
group form of the one condition contract (`work/conditions.ts`); there is no
second matcher. Its fields are `id`, `user_id`, `name`, `type_ids`, `tag_ids`,
`department_ids`, `group_ids` and `fields.<path>`. "Someone with this role" is
`{ "field": "type_ids", "operator": "contains", "value": "crew_foreman" }`.
"This specific person" is
`{ "field": "id", "operator": "equals", "value": "organization_user:dan" }`.
`label` is a singular noun phrase used in the reason.

- A group's standing staffing requirements are in its base record
  (`assignees.staffing-requirements.set`). Only an assignee with members can
  have them.
- A piece of work carries its own and passes them to the check as
  `staffing_requirements`.
- Both are checked against the **whole** effective roster, at every moment of
  the window. Adding someone to the work can meet a group's requirement.

`evaluateStaffingRequirements(roster, requirements, { timezone })`
(`staffing-requirements.ts`) is pure. `checkAssignment(orgId, input)` loads the
roster, adds the standing staffing requirements of every group the list adds,
and returns warnings. For the example above with Crew A's requirement:

```json
{ "ok": false, "timezone": "UTC",
  "staffing_requirements": [{ "id": "staffing-requirement:5c1f...", "staffing_requirement_id": "cdl", "label": "CDL driver", "count": 1,
    "source": { "kind": "assignee", "id": "resource_group:rg_1", "name": "Crew A" }, "met": false,
    "unmet": [{ "from": "2026-10-13T08:00:00.000Z", "until": "2026-10-13T12:00:00.000Z", "matching": 0 }],
    "matching_ids": ["organization_user:ana"],
    "missing": [{ "id": "organization_user:ana", "name": "Ana", "reason": "unavailable", "intervals": [{ "from": "2026-10-13T08:00:00.000Z", "until": "2026-10-13T12:00:00.000Z" }] }],
    "reason": "Crew A is assigned, but its only CDL driver (Ana) is off 8:00 AM-12:00 PM on Oct 13." }],
  "warnings": [
    { "id": "staffing-requirement:5c1f...", "kind": "staffing_requirement_unmet", "message": "Crew A is assigned, but its only CDL driver (Ana) is off 8:00 AM-12:00 PM on Oct 13.", "accepted": false, "staffing_requirement_id": "cdl", "intervals": ["..."] },
    { "id": "unavailable:9a20...", "kind": "unavailable", "message": "Ana is off 8:00 AM-12:00 PM on Oct 13 (Dentist) and is not counted on the work then.", "accepted": false, "person_id": "organization_user:ana", "intervals": ["..."] } ] }
```

**Warnings never block.** Nothing in this module refuses a save. The remedies
are to add another assignee for that time, or to accept the warning: pass its
`id` in `accepted` and it comes back marked accepted. A warning's id changes
when what it is about changes, so an old acceptance does not cover a new
problem. Warning kinds: `staffing_requirement_unmet`, `double_booked`,
`unavailable`, `unknown_assignee`, `nobody_assigned`.

## Departments

Departments are read from where they already live, the one department catalog.
Each department belongs to one branch (`branch_id`); a role or a group type
puts an assignee in a department only when the assignee belongs to that branch.
There are no department categories.
A department definition has a `color` and, beside it, an optional `icon`: a
Font Awesome class name such as `fa-helmet-safety`, the same kind of value
scope templates and equipment types store (`departmentIconSchema` in
`workforce/department-contracts.ts`; an empty string clears it). It is kept
through every catalog save and published wherever the color is, which is the
`workforce-departments.catalog` export and the departments HTTP route.

## For scheduling

Scheduling reads the roster and the check for what it shows: `schedule-roster.events`
(`scheduling/roster.ts`, see [schedule events](schedule-events.md#roster-and-warnings))
calls `assignmentFromEvent` and `checkAssignment` for each event and each draft
being placed, passing the schedule it read once as `other_work` and the unavailability
for the window as `unavailable`, and limited to the reader's branches. The
answer is derived and never stored on the event.

The event writes read it too. The project event save, the calendar event save
and `POST .../schedule/overlap-check` read the roster of the event as it would
be saved, with the events under it (`rosterForWrite` in `platform/api.ts`,
through `readEventRosters`). They return `roster_warnings`, add the person
conflicts to `assignee_conflicts`, and keep `accepted_roster_warnings` when the
caller sends it. A person double-booked through another assignee whose overlap
setting is `block` refuses the save unless that warning is accepted; every other
roster warning only warns ([schedule events](schedule-events.md#roster-and-warnings)).
What is left:

1. **Keep `op` on a `resource_refs` entry.** `normalizeResourceRef` drops
   everything but `kind`, `id`, `name`, `role`, `unit_id` and `quantity`. Keep
   `op: "remove"` on an assignee entry (absent means add), so "crew A minus Ben"
   can be stored. `eventAssignees` and the overlap check must skip entries with
   `op: "remove"`.
2. **Time-limited entries.** Keep "a resource never carries its own dates" and
   store "Dan covers Tuesday" as a child event whose resources are the change;
   that fits the event model as it stands. `assignmentFromEvent(event, changes)`
   also accepts `from` / `until` on an entry should that rule ever change: it reads
   `op`, `from` and `until` from each entry, adds `assigned_user_ids`, and limits
   the entries of each event in `changes` to that event's own range. Which
   children are roster changes is scheduling's to decide.
3. **Staffing requirements on the work.** The roster read takes
   `staffing_requirements` from the event and from the scope piece it was made
   for (an array of the shape above). Nothing yet writes them from the list or
   the scope template.
4. **Per-person booking.** `roster.conflicts` is the answer to "a person who
   belongs to a group is not treated as booked when the group is". It does not
   replace capacity by units, which stays in `occupancy.ts`.
5. **Availability** has one home here ([Availability](#availability)).
6. `assignee_scheduling_settings` should register a cleanup step with
   `registerAssigneeCleanup` and be added to `cleanupOwners`.

## Open with other threads

Each of these is a place where two parts of the platform answer the same
question. None is resolved in this module; each needs the other owner.

**One home for time off.** Resolved (December 2026): see [Availability](#availability).
Working hours, days off, holds and time off are one store and one resolver; the
scheduling settings' weekday lists, per-date flips, working hours and exceptions
and the old `assignee_time_off` table were moved in once and removed.

**One conflict check.** Scheduling's `assessAssigneeOverlap` and this module's
roster both decide whether an assignee is already promised. For what scheduling
shows they now give one answer: `schedule-roster.events` feeds the roster's
people conflicts into `assessAssigneeOverlap` (`rosterOverlaps`), which leaves a
conflict to its own assignee check, with units, when the other event names one
of the assignees that put the person on this one, and otherwise reports it once
per person (`reason: "person"`). The event writes and
`POST .../schedule/overlap-check` do the same through `rosterForWrite`, so a
save's `assignee_conflicts` and `block` see a person reached through two groups.

**Project and labor commitment lists published once.** Payroll re-publishes the
project and labor-commitment sources its pay rules select from, alongside the
exports their owners already publish (`labor-commitments.project` and the
project provider). Two exports of the same records can drift in shape,
permission and revision, and a consumer cannot tell which is authoritative.
Proposed: each list is published once, by its owner, as a selectable
collection; pay rules bind to those exports and payroll removes its copies.

**Nesting.** The product rule is that groups and departments do not nest.
Divisions are gone: above departments are branches and flat regions
([branches](branches.md)). One structure still nests: labor's units
(`assignee_units`, `parent_unit_id`) inside an assignee. A unit is capacity
inside one assignee, never a group of its own, has no members, types or
permissions, and nests only to describe how capacity is divided. A reporting line
is not nesting either: Canvassing's team hierarchy (GP-663) runs through who
leads a group, a lead of one team being a member of another
([canvassing](canvassing.md#the-team)). Whether it
becomes a count on the assignee is a decision for labor.

**Hourly and salary entered twice.** An hourly rate or a salary can be put on a
pay sheet (how an assignee prices a job) and as a pay rule (what an assignee is
paid, and when). The same number in two places will be changed in one and not
the other, and an assignee could be paid on both. Proposed: time-based pay is a
pay rule only. A pay sheet prices work on a job from its measurements and
inputs and does not carry hourly or salary lines; sheets that have them are
converted to rules and the sheet editor stops offering them.

**The older assignable-subject code.** `public/v1/workforce/assignability.ts`
(with `listAssignableResources` and `resolveAssignableSubjects` in
`workforce/service.ts`) builds its own projection of users, groups, companies
and equipment and filters it with its own policy rules over `kind_ids` and
`assignment_tag_ids`. It predates the assignee contract and repeats what the
directory now publishes; for a user it already puts roles in `kind_ids`, which
is the same idea as "a user's types are their roles", under another name.
Proposed: retire it in favour of the assignee contract. Assignment policies
become declared selections over `assignee-directory.assignees` (`type_ids`,
`tag_ids`, `department_ids`, `fields`), equipment is selected from the
equipment provider, and the `assignable-resources` and
`assignable-subjects/resolve` routes are removed once their callers have moved.

## Archived people

Removing a person archives them (`workforce/user-archive.ts`): the user
document is kept with `deleted: true`, `deleted_at`, `deleted_by`, an optional
`archived_reason` and `status: "disabled"`, so sign-in is refused and
everything that skips disabled or deleted users skips them. Roles, groups,
departments and assignments stay attached. `workforce.users.restore`
(`manage_company_users`, branch scope) clears the archive fields and puts back
the status they had (active, invited or suspended). People lists them under
Archived with a Restore action.

Archiving also runs the [assignee cleanup](#removal) for them, as the platform:
what was kept against them as an assignee (their base record, availability entries, pay
sheets, units, declared capabilities and delivery setting) is removed, and
payroll pays them through the day they were archived and closes their pay
([pay rules](pay-rules.md#when-a-payee-is-removed)). Restoring them does not
bring those back; their roles, groups, departments and assignments, which the
cleanup does not touch, are as they were.

## Onboarding outside companies

A company type can carry `onboarding_requirements` (`{ id, label, kind:
document | date | check, expires, required }`, saved with
`assignees.type.save`). A company's own record is `metadata.onboarding` on its
organization connection (`{ items, documents }`), written whole by
`connections.onboarding.save` (`manage_company_settings`). Documents are media
owned by the company (`owner_type: "company"`). `onboardingStatus`
(`connections/onboarding-contract.ts`) says what is done, missing, optional,
expiring (within 30 days) or expired; People shows it in the company's window
and as a warning icon in the list. It never blocks work.

## Not built

Any interface of this module's own (scheduling shows the roster and the check on
events; see [schedule events](schedule-events.md#roster-and-warnings)). Applying an outside company's permission set. Exposing
selections, and therefore the directory, to the module sandbox. An index: the
directory reads every assignee, and each user's fields one at a time, on every
read; the roster's conflict check reads every project's events. Availability
loads every entry of the organization on each read (it is small); an index by
target would come before a large one.

## Availability

When an assignee can be given work. One store (`assignee_availability`, schema
version 4 of the assignees database) and one resolver
(`assignees/availability.ts`). The appointment slot engine, routing, the
roster and the scheduling screens all read it; nothing else says when someone
works.

An **entry** has a target and one rule:

| Target `kind` | `id` | Reaches |
|---|---|---|
| `organization` | empty | everyone |
| `branch` | branch id | assignees in that branch (an outside company with no branch: every branch) |
| `department` | department id | assignees in it, however they got there (directly, a role, a group type, a group) |
| `role` | access role id | people with that role (a person's types) |
| `group_type` | group type id | groups of that type and the people in them |
| `company_type` | company type id | outside companies of that type |
| `assignee` | assignee key | that person, group or company; a group also reaches its active members |

| Rule `kind` | Fields |
|---|---|
| `weekly_hours` | `days`: weekday (`"0"` Sunday to `"6"`) to time ranges (`HH:MM`, `24:00` allowed; an end before the start runs past midnight). A weekday left out is not worked. Optional `starts_on` / `ends_on` (seasonal hours) |
| `day_hours` | `date` and its `ranges`; empty means not working that date |
| `block` | a day off, holiday or hold: `all_day` with `start_date` / `end_date` (local days), or the exact interval `from` / `until`; part of one day is written as `date` with `start` and/or `end` (HH:MM in the organization's zone, a missing one meaning the start or end of the day) and stored as that exact interval |
| `recurring_block` | `days` (weekday numbers), optional `start` / `end` (else the whole day), `starts_on`, optional `ends_on`, `every_weeks` |

Every entry also has `reason` and `category` (the organization's own word:
`day_off`, `holiday`, `hold`, `vacation`; free text, never a fixed list).

**Resolution**, for one assignee over a window, by local day in the
organization's (branch's) time zone:

1. **Working hours** come from the most specific target that says anything
   about that day: the assignee itself, then a group they are in, then a
   group or company type, then a role, then a department, then a branch, then
   the organization. A `day_hours` entry beats `weekly_hours` of the same or a
   less specific target. Two entries equally specific (someone in two groups
   with their own hours) add up. Nothing said: the whole day is working time.
2. **Blocks** from every target that reaches the assignee take the time they
   cover away. "All crews off Friday" is one block for the group type; "this
   sales team off" one block for that group; "everyone in production" one for
   the department.

`resolveAvailability(entries, subject, window, timezone)` is pure and returns
`working`, `available` (working minus blocks), `off` (each block with its entry
and target, and the time outside working hours), `hours` (each day's ranges
and the entry that set them) and `hours_defined`. `loadAvailabilityContext`
reads the entries and the directory once; `resolveFor` answers one assignee.
The effective export adds `status`: `off` (nothing available), `partial` (a
block takes part of it) or `on`.

A group as an assignee is resolved by its own targets (itself, its type, its
departments, branch, organization); a block for one of its people does not
take the group off. The roster takes the people off instead.

**Writes** (`assignees.availability.save` / `.remove`, also through
`saveAvailabilityEntry`) need `manage_schedule`. With branch scope, an entry
must reach only branches the person manages; one that reaches every branch
(organization, role, group type, company type, a company with no branch) needs
someone who manages every branch. An assignee target must exist and not be
archived; a department or branch must exist.

**Moving the old stores in.** Before December 2026 there were three: the
scheduling settings' `availability_weekdays` and `unavailability` (per-subject
weekday lists and per-date flips by bare subject id),
`resource_availability["<kind>:<id>"].working_hours` / `.exceptions`, and
`assignee_time_off`. Time off rows move in the store's version 4 upgrade (as
`block` entries with their ids, category `time_off`) and the table is dropped.
The scheduling settings move the first time an organization's availability is
read (`migrateLegacyAvailability`, recorded in
`assignee_availability_migrations`): weekday lists become whole-day
`weekly_hours`, a flip on a worked day becomes a one-day block and on a day not
worked a whole-day `day_hours`, working hours become `weekly_hours` and
`available: false` exceptions become blocks. Those keys are then removed from
the settings; booking settings in `resource_availability` stay.

**Screens.** Browser code reaches it through `FirstMateAvailability`
(`libraries/availability/firstmate-availability.js`): effective reads cached
per day, saves and removes, and `fm:availability:changed` after each write.
The scheduling resource rows' day switch (`toggleDay`) removes a one-day block
of the assignee's own, or adds one.
`libraries/availability/firstmate-availability-editor.js` is the one editor:
`mountEditor(host, { orgId, target })` (weekly hours with where inherited hours
come from, upcoming time off from every target that reaches the target, and an
add form for whole days, part of a day or repeating time off; each change saves
itself) and `openWindow({ orgId, target, date })`, the same editor beside a
picker of every target (everyone, branches, departments, roles, group and
company types, groups, outside companies, people). People shows it as the
Availability tab of a person, group, outside company, role, group type, company
type and department (the `availability` slot, which needs `view_schedule`), and
the Users list's Availability button opens the window. The schedule's
[day window](dashboards.md#the-day-window) shows who is on that day.

**Agents** use the published export and actions through `platform_read` /
`platform_invoke`; the how-to `set_availability` says how.

Run `tests/assignee-availability.test.ts`, `tests/assignee-base.test.ts`,
`tests/assignee-roster.test.ts`, `tests/assignee-base-store.test.ts`,
`tests/schedule-roster.test.ts` and `tests/appointment-rescheduling.test.ts`
for changes here.

Run `tests/assignee-base.test.ts`, `tests/assignee-roster.test.ts` and
`tests/assignee-base-store.test.ts` (also through
`node tests/run-embedded-postgres.mjs tests/assignee-base-store.test.ts`) for
changes here.
