# Notification declarations and subscriptions

Notification delivery is shared by platform apps, Work events, and scope automation.
The catalog in `public/v1/platform/notification_catalog.ts` is the settings contract.

## Built-in events

Register events through the existing `work/events.ts` catalog and emit them through
`emitWorkEvent`. Each registered event has an `event.<event-name>` preference for
in-app and push delivery. No scope or organization automation rule is needed.
Add new domain ownership to `eventGroups` with its real app flag and permission.
New event subscriptions are off by default; existing direct-app and Measurements
preferences retain their prior defaults. Subscribe explicitly in Notifications.

The Work worker checks active membership, branch, app enablement and the domain's
permission before selecting subscribers. Event notifications contain catalog copy
and a project link; raw event payloads (which may contain private data) are never
copied into notifications. The event ID is the deduplication identity.
This subscribes to eligible events in the branch, not only events assigned to the
subscriber. Explicit workflow recipients continue to be controlled by the workflow.

## Scope declarations

Existing `notification.create.v1` bindings are automatically inventoried. Their
preference identity uses branch, scope template ID, node, hook and binding ID.
Keep binding IDs stable. Legacy bindings lacking an ID use their index; authors
should give those bindings explicit IDs before reordering them.

For custom code, declare notifications at the scope definition's top level:

```json
{
  "notifications": [
    {
      "id": "shingles_done",
      "label": "Shingles completed",
      "description": "The crew has finished installing shingles.",
      "defaults": { "in_app": true, "push": false }
    }
  ]
}
```

Call the existing published `notification.create.v1` action in command mode with
`notification_id: "shingles_done"`, a title/body, and explicit recipients as usual.
The trusted Work host validates that ID against the executing scope's pinned
version and supplies the preference key and defaults. The notification action may
also use `notification_id` to share an explicitly declared notification type.
Unknown declarations fail; code is never scanned or executed to discover alerts.

Renaming a scope, changing message text, or publishing a new version keeps explicit
notification preferences. Current templates plus declarations from active pinned
versions are shown. Archived and empty installed scopes remain visible. Organization
notification rules appear under Company automations for administrators.

Preferences are per organization member, with branch-scoped workflow keys. Partial
updates preserve other keys, including temporarily hidden or retired definitions.
Legacy category opt-outs are inherited until a workflow-specific choice is made.
Turning off a notification never disables the underlying workflow or its effects.

## Messages inbox and bell fallback

`topbar.messages` controls the separate Messages notification inbox on desktop and
mobile. It requires Channels because that inbox is built from Channels attention;
turning it off does not disable project notes or comments. The MVP configuration
leaves Channels available for Notes, hides its app, and disables this separate inbox.

When the Messages inbox is unavailable, enabled message notifications and mentions
appear in the regular bell. Routing is evaluated when reading notifications, so
retained entries follow the switch without copying or redelivering them. Recipient,
branch, expiry, delivery opt-outs and unread state still apply. Turning Messages
back on restores the separate inbox.

## Settings and mobile

The preferences GET endpoint returns `catalog` and effective `preferences`; it is
read-only and does not install scope templates. Both GET/PATCH accept `branch_id`.
The UI renders this catalog with Apps and Workflows & scopes views, cross-view
search, collapsible groups, 1–3 responsive columns, tooltips and accessible switches.
Saves are serialized; failures retain pending changes and expose a Retry control.

Messaging has a separate settings section. In-app delivery offers Off, Silent and
Alerting while push remains independent. The existing `in_app` boolean remains
compatible with producers and assistant tools; `in_app_sound` distinguishes Silent
from Alerting. Optional `in_app_bell` and `in_app_badge` booleans control placement
and unread counts through each row's initially collapsed Advanced tray. All maps
use the same catalog keys and validated partial-update behavior. Existing enabled
preferences allow sound unless explicitly disabled. Direct Messages default to
the messaging inbox; users can additionally enable notification-bell placement.

The list API returns recipient-specific `presentation` metadata. Deliveries outside
the bell use `in_app_alerts`, allowing an alert without adding a bell entry. Both
lists share recipient, branch, expiry and in-app preference filtering. Off does not
remove the underlying conversations or disable push. Silent celebrations remain
ordinary entries without playing their animation or sound. The bell badge counts
unread entries whose badge preference is enabled; total entries remain in its menu.


Native OS channels remain the existing broad categories. The larger catalog lives
inside FirstMate; push still requires a configured provider and device permission.

## Verification

Focused tests cover event subscription without scopes, duplicate event replay,
unknown keys, scope declarations, undeclared custom-code notifications, empty scope
categories, branch isolation and preservation through renaming. Browser checks cover
1/2/3 columns, search across views, collapse, keyboard operation, rapid toggle saves
and retry. Run `npm run check`, `npm run test:publication`, and the notification,
automation-engine and scope-artifact tests after changing these contracts.

## Programmable delivery (September 29, 2026)

The implementation lives in `public/v1/platform/notifications`. A durable occurrence
captures the parent notification, safe event envelope and resolved user audience
before creating recipient children. Explicit user/role targets or `broadcast: true`
are required for new producers. The existing `notification.create.v1` adapter keeps
its historical empty-audience broadcast behavior for compatibility. Recipient and
method identities are stable across replay. A worker recovers partially materialized
occurrences without expanding their saved audience.

Each recipient has independent `in_app`, `push`, `email`, `sms`, `celebration`,
`toast`, `audio` and `customer_portal` delivery records. Email/SMS use the existing
communications service (including sender configuration, consent and idempotency).
Push uses the existing FCM/APNs configuration. Provider acceptance is not proof of
receipt. Interrupted external sends become `uncertain`, rather than being blindly
repeated. Missing devices/providers are `unavailable`; failures are recorded.
Client audio/toast/celebration claims are atomic across tabs. The ordinary bell entry
is not completed merely because an animation played.

Customer delivery requires explicit `target_portal_ids` plus separate
`customer_copy: {title, body}`. The owner portal receives this copy only; internal
text and event data are not projected, and guest/preview portals receive no inbox.
Personal employee rules cannot target customer recipients.

### Event selection and document labels

`document.signed` is the canonical completed-signature event. Legacy incoming
`proposal.signed` events normalize to it, and retained old subscriptions match only
the legacy proposal source. The retired proposal signing entry point remains
blocked; consolidation does not restore it. Event copy/schema is catalogued once.

Document instances copy normalized, multiple template tags on creation, retaining
their own labels when a template changes later. Tags are included in new accepted
signing content and emitted signature metadata. Existing signed hashes are not
recomputed to add tags. Old untagged instances are not automatically classified.

A rule selects one base event with bounded structured filters (`eq`, `in`,
`contains`, numeric comparisons); all filters must pass. A proposal selector uses
`payload.document_tags contains proposal`. Free regex is not needed for exact tags.
Optional `scope_template_id` and `notification_key` narrow the rule. `subscribe`
creates a personal notification; otherwise the rule treats matching existing
notifications. A failed selector does not invoke an agent. Future templates inherit
behavior by carrying the selected tags. Tag quality/registration guidance is a
separate product layer.

### Delivery programs and precedence

Rules retain natural-language `intent`, versioned source, typed publication
bindings, permitted methods, and explicit permission to bypass quiet hours. Run
rules by ascending priority then stable ID; later matching decisions replace the
same method. Producer-disabled methods and explicit user opt-outs cannot be enabled
by code. Quiet hours apply last unless the applicable method has an authorized
`bypass_quiet`; timezone-aware quiet hours are independent per method. Defaults on
failure mean ordinary preferences **including quiet hours**, not unconditional send.

Programs execute in the existing bounded QuickJS document-module runtime, with no
Node/network/action capabilities, 1.5 seconds and sixteen publication reads. They
receive `inputs.event`, `inputs.baseline`, `api.now`, and
`await data.require(bindingName)`. Bindings use authorized published source references;
`$organization`, `$project`, `$document`, `$snapshot` resolve from the event.
Missing, denied, wrong-type and missing nested fields fail the host evaluation even
if guest code catches the exception. Authors must not substitute zero or silent
false conditions for missing inputs. `documents.signed` reads explicitly published
parameters from the exact completed signing package, never current recalculated
pricing. Live operational conditions may use other authorized registry providers.

Code returns `{outputs:{push:{decision:'send',bypass_quiet:true}}}` (or `suppress`
or `defer` with a future `until`). Explicit typed `exports` allow
`outputs.variables`; other programs read these through `notification-rules.value`.
Outputs are owner scoped, recheck source permissions, reject dependency cycles,
and become unavailable when the declaration is revoked. Only a winning delivery
evaluation publishes outputs or successful regression samples.

### Bounded repair and default delivery

On execution failure, a recipient gets at most one backend repair attempt using
the shared notification assistant's model/settings/credentials. The agent receives
intent, code, failure and safe event context, with read-only publication tools. It
cannot ask a user, send a notification, broaden filters/audience/methods, or grant
itself a quiet-hours exception. It can propose source/binding changes or return
`use_default`. The host evaluates the candidate, replays up to twenty captured
successful samples, and accepts it using revision compare-and-swap. Revisions,
reasons, task IDs and recipient decisions are retained for inspection.

A repair task has a nine-second budget; a claimed recipient has a twelve-second
evaluation budget. Missing credentials, uncertainty, invalid repair, concurrency,
timeout or crash release normal delivery instead of leaving it waiting on an agent.
Equivalent repairs share a durable key (rule/revision/template/type/failure); failed
keys use defaults on later occurrences until the rule or failure context changes.
Successful repairs become the next rule revision. Late evaluation results cannot
replace an already planned default. See [background agents](background-agents.md).

### Grouping, settings and execution

A group uses owner, rule, a selected event resource ID and a bounded time window.
Rendering collapses matching bell records, with group actions applied to members.
Dispatch independently chooses `every`, `first` or `digest`; digest defers external
alerts until the window ends. Quiet hours can defer that further. Groups never cross
recipient boundaries.

The settings panel exposes quiet hours visually and custom intentions as text with
enable switches and change history. The existing notification assistant inspects
actual template tags/publications before `save_delivery_rule`. API endpoints are
`GET/PUT /v1/platform/organizations/:orgId/notification-rules`,
`PATCH .../notification-quiet-hours`, and `POST .../notification-deliveries/:id/ack`.
They use the existing member authentication, capability checks and CSRF handling.

The API and platform worker drain the durable lane every two seconds using claims;
`NOTIFICATION_LANE_DISABLED=1` disables the API timer for a dedicated worker setup.
No new provider credentials or separate AI service are introduced. SQLite is used
locally through SqlStore; PostgreSQL uses the existing shared store abstraction.
No production rollout was performed as part of this implementation.

## Registration and settings (September 29, 2026)

Settings separates All, General, Messaging, Flows, Scopes, Documents and Custom.
Existing app and scope declarations retain their default behavior; opening settings
never installs rules or rewrites organization records. Organization setup can vary
those defaults independently. Personal registrations appear under Custom, grouped
by the event's declared semantic group (for example Signatures or Payments).

The Add notification form discovers authorized app sources and events, accepts
existing active document tags (all selected tags must match), an optional document
workflow or supported scope selector, independent delivery methods, and grouping.
It saves a personal subscription with a no-op delivery program. Complex event
filters and conditional delivery remain assistant-authored, shown as natural-language
intent. Template/workflow tag IDs are stable across label renames. Missing tags do
not trigger agent repair because the initial event filter never matched.

Advanced controls expose email, SMS, confetti, toast and audio alongside the compact
in-app mode, push, bell and badge controls. Custom rules additionally expose enabled
state, grouping field/window, alert-every/first/delayed-group behavior, unconditional
per-method quiet-hour exceptions, and deletion. Editing these options preserves
program source, bindings and conditions. Customer portal delivery remains workflow
owned because it needs an explicitly authorized customer audience and customer copy.
Membership-sensitive chat/channel events retain their existing app-owned producers;
the generic personal-subscription picker cannot broaden their audience.

POST registration accepts an owner-scoped request ID for retry safety. Rule deletion
uses revision checks, logs retained history, cancels pending deliveries and records a
tombstone so an in-flight repair cannot recreate the rule. Legacy selected events and
assistant-created custom automations can also be removed for the current user without
removing other recipients. Native app/scope declarations are reusable source templates; the current personal-copy architecture below allows a user to delete their own registration unless organization protection forbids it.

Validation includes the notification runtime integration tests, declaration grouping
tests, document tag API/module tests and the browser settings test
(`tests/notification-settings-ui.test.mjs`; set CHROME_BIN outside the default Windows
Chrome installation). The browser test checks creation, failed-save retry, tag/workflow
selection, grouping, independent delivery toggles, program-preserving edits, deletion,
mobile assistant access and compact control sizing.


## Personal ownership, organization defaults and protection

Every active notification configuration is owned by a user within an organization
(and retains its branch binding). App/workflow declarations supply source templates,
not shared editable personal settings. An explicit initialization POST, personal
mutation, or authorized background delivery creates the user's snapshot. Read-only
catalog inspection does not create domain records. Existing personal choices survive
migration, and first-observed producer definitions are copied only once. Deletion
tombstones prevent a producer from recreating a removed personal definition.

Organization notification managers can publish their current setup as defaults.
Newly initialized users receive independent definition/program/preference copies;
subsequent default updates do not rewrite existing users. Stable rule IDs are scoped
by user, personal preference keys are remapped on copying, and only authorized events
are cloned. Defaults include removed native definitions so first delivery does not
resurrect them. Snapshotting unknown producer methods must not turn an undeclared
method into a false hard opt-out; explicit method selections remain authoritative.

Two permissions are declared under Notifications:
- `manage_own_notifications`: change personal definitions, delivery, quiet hours or rules.
- `manage_notification_defaults`: publish organization defaults and manage protection.

Existing users retain personal editing by default; organization management follows
existing company-settings authority unless explicitly configured. Explicit role/user
denials win even for administrators. FirstMeasure's seven production permission keys
remain unchanged. Read access and normal delivery do not require editing permission.
API, shared assistant configuration entry points, and legacy preference saves enforce
these permissions. Direct backing preference writes cannot override a full lock at delivery.

Organization protection is versioned live policy, separate from starting defaults:
- Unlocked: ordinary personal editing/deletion permissions apply.
- Removal-protected: registration and enabled state are required; delivery can be edited.
- Fully locked: the organization manager's saved configuration governs delivery and
  ordinary users cannot modify or remove it. Personal delivery programs cannot override it.

Lock policy uses a stable definition key or `rule:<id>`, checks current event access,
and preserves recipient authorization. Required custom rules can be introduced to
existing users. Their first permitted edit creates a private copy with a newer
revision than any prior deletion tombstone, retaining history and fencing stale repairs.
Unlocking removes live protection; it does not overwrite personal configuration.

Settings has a distinct far-right control, separate from notification category tabs.
It contains responsive quiet-hour controls, delivery rules, configuration/rule history,
and the organization-default publishing control. All binary controls are rendered as
toggles. Per-notification advanced controls expose protection and readable lock state.
The organization protection API snapshots the manager's current configuration when
Save protection is used; editing their personal copy alone does not silently republish
that policy. Default and protection mutations use revision checks and audit history.


### Messages surface and bell fallback

`topbar.messages` controls the separate Messages surface (and requires Channels).
When unavailable, retained message notifications use the regular bell; switching
surfaces does not create deliveries or reset read state. Message inbox-placement
preferences do not hide those fallback entries, but in-app delivery opt-outs, badge
choices, quiet/delivery decisions, membership, media access, audience, thread/channel
mutes and read state still apply. Explicit mentions in separate project notes and
photo or document discussions use the same authorized occurrence path; ordinary hidden-note
activity is unchanged. Photo entries retain their project/photo route. A document
in a project's Docs tab that is not a media file (an invoice, a delivered report) is
discussed in a document discussion (`channels/document-comments.ts`, GP-68) with the
project's notes access; its mentions open the project's Docs tab at that document
(`open_project_document`). Per-entry
authorization reads are tracked in the [optimization backlog](../optimization-backlog.md).

## Crew (December 5, 2026)

`workforce/crew_notifications.ts` tells the people doing the work about their own work, which branch-wide
event subscriptions do not: `crew.schedule` (put on a project's visit, taken off it, or their visit moved;
from `saveProjectScheduleEvent`, never to the person who made the change), `crew.timesheet` (a shift
approved or sent back, with the manager's note, and a claimed stop time approved or not accepted), and
`crew.clock_reminder` ("Did you forget to clock out?" after the organization's `crew.clock_reminder_hours`
or `crew.clock_reminder_after_schedule_minutes` past the scheduled end, and "You were clocked out
automatically" at `crew.auto_clock_out_hours`; one each per shift, from the work scheduler's minute tick; unset
or 0 is off, and the defaults are library data in `capability_defaults/platform`;
[time clock edge cases](time-clock-edge-cases.md)). Each is a platform notification
with `push: true`, its own preference key (the "Field work" group, shown when the Crew app is on), and an id
that is stable per change, so a retried save or a second sweep makes nothing twice. A notifier failure is
logged and never fails the save. A tap opens the project, or the crew tab named by an `open_portal_tab`
action (only crew tabs are allowed). `PlatformPush.status()` says whether this phone can and does receive
push, so a page can offer to turn it on.

