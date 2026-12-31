# Automations app and inventory

One app shows every automation the organization has, in plain English, and lets
people and the assistant explain, change and question them. It is Settings ›
**Automations**; a stage's menu in Views opens it on that stage
(`settingsEntity=pipeline:<template>:<stage>`). It replaces the per-pipeline list in `crm/automations.js` and
the board-scoped assistant screen in `settings/automations.js` as the place to
see automations; their editors stay and open from it.

Status: server built (2026-12-07): `public/v1/automations/` (inventory, routes at `/v1/automations`, a
covered prefix with its own access table, agent tools). Built by the automations-app program; see the
branch `claude/automations-app-20261207`.

## What counts as an automation

Anything stored as configuration that says "when this happens, do that" and is
run for the organization without a person clicking. The inventory finds them by
reading every store that holds one, never by a list kept by hand:

| Source (`source`) | Where it is stored | One entry per |
| --- | --- | --- |
| `scope_binding` | scope template node or plan `automation_bindings` | binding (hook or event) |
| `scope_trigger` | node `external_triggers` | trigger |
| `scope_timer` | node `timers` (not ones compiled from a sequence) | timer |
| `scope_sequence` | node `sequence` (CRM automations and cadences) | work item with a sequence; a CRM automation on every stage is one entry |
| `org_rule` | per-branch `automation_rules` module (organization rules, contact automations, lead routing rules, feedback and notification rules, platform defaults) | rule |
| `intake_routing` | intake routing rules and default | rule, and the default |
| `flow_effect` | a flow outcome's `effects` | outcome (its effects are its actions) |
| `connection` | a connection's automations | automation |

How each is read and written (`public/v1/automations/inventory.ts`, one reader per source):

- Scope entries come from every template in the branch that is not in the trash, disabled ones included
  (`enabled` is then false). A CRM automation (a work item with `metadata.crm_automation`) is a
  `scope_sequence` entry named by its work item's title; its "stop when the customer replies" trigger is
  part of it, not a `scope_trigger`. A timer's actions are its work item's `onTimer` bindings.
- `org_rule` covers every rule `readAutomationRules` returns. Rules generated from other settings are
  written through those settings so a later save there keeps the words: `contact_rule_*` through
  `crm_contact_rules` (`saveContactRules`), `crm_routing_*` through `crm_routing`'s new `texts` map
  (keyed by the rule id without the prefix, applied by `routingRules`). `crm_new_lead_*` rules (the CRM
  editor's new-lead automations) and everything else are written with `saveAutomationRules`. Describing a
  platform default stores it as the organization's own rule, as any change to a default does.
- `intake_routing`: each rule, and the default (whose words are `default_title` and
  `default_description` on the routing module). A rule is `enabled` only while routing uses its rules.
  Routing has no customer-facing words: an `explainer` is refused.
- `flow_effect`: outcomes with effects of each flow's published version, and platform flow templates the
  organization has not copied. Describing writes a new version from the newest one, published when the
  newest was the published one (a pending draft stays a draft); a template is copied. An outcome's
  explainer is its first effect's `explainer`.
- `connection`: integration objects of kind `automation`; written with the integration store's `save`,
  revision checked. Their `title` is required there.

Not read, on purpose: the plan bindings `defaultInstantiationBindings` adds when a scope starts (computed,
not stored; platform machinery), and a flow step's `action` blocks (they run when a person finishes the
step they are on, as part of playing the flow).

A source the inventory cannot read yet is a bug in the inventory, not a reason
for an automation to be missing. Compiled machinery (`compiled_from: "sequence"`)
is shown inside its sequence, not as its own entry.

## Title and description on every declaration

Every automation declaration takes two optional fields, stored on the
declaration itself:

- `title`: a short name ("Text new leads within 5 minutes").
- `description`: plain English for the people who run the business: when it
  runs, what it does, why.

They are optional to save, required by convention: **code, presets, setups and
agents that declare an automation give it a title and a description.** The
existing `explainer` stays what it was, the customer-facing words (shown to
customers only with `customer_visible`); it is not stored as the description.

The inventory reads them this way. An entry's `description` is the stored
`description`, else the stored `explainer` (words someone already wrote about
what it does, such as the platform defaults' rules, which carry only an
explainer), and `description_source` says which: `"description"`,
`"explainer"` or `""`. An organization rule's explainer that only repeats its
title is not a description. `missing` holds `"description"` only when there is
neither, and `"title"` only when there is no title (a rule's title counts). The
stored fields stay separate: `explainer` is always the stored explainer, and a
PATCH of `description` writes the description, never the explainer. Where an
entry has neither the app says so; it never invents one and never stores the
generated English as one.

## The entry

`GET /v1/automations/organizations/:orgId/inventory?branch_id=` returns
`{ ok, entries, counts, facets, generated_at }` (and `errors: [{ source, message }]` when a source could not be
read; the others are still listed), readable with `manage_company_settings`. Query filters: `group` (a
group id or kind), `stage` (a stage id), `topic`, `missing` (`title`, `description` or `any`), `source`,
`template_id`, `text`, `include_inactive=1`, and `messages=1`: only the entries that send a text or an email, each such
action with its `message` (`channel`, `subject`, `text`, values said in words), for Templates › Messages. No other list
read carries the words.
`counts` is `{ total, by_source, by_group (by group kind), by_group_id, by_topic, missing_title,
missing_description, enabled, inactive }` over the filtered entries (`inactive` counts every inactive entry,
listed or not). `facets` is for a filter bar: `{ groups: [{ id, kind, label, count, stages: [{ id, title,
count }] }], topics, sources }` counted over every entry the list could show (the active ones, or all with
`include_inactive`) whatever the other filters, groups and stages in the order they are found (a
pipeline's stages in its order).

**Only what the organization runs is listed.** An entry is `active: false`, with
`inactive_reason` in plain words, when:

- its project scope is archived, or turned off in Settings › Project Scopes (the
  scope flags);
- its project scope is the board of a kind of work the company does not do
  (`scopes/work-boards.ts`: the library's kitchen, siding and gutter boards, and
  a `work_<service>` board), or is measured only as kinds of work it does not do
  (`measurement_schema_ids`, as `offeredForWorkKinds` does). The kinds of work
  are the company profile's picked services, else the services its kind of
  company is offered first; with neither answered nothing is left out for this;
- its flow is archived, or has no published version (read from its newest).

Inactive entries are left out unless the query has `include_inactive=1`; their
refs are the same either way, and `GET .../inventory/:ref` opens them. An
archived flow's words cannot be changed until it is restored (saving a version
would bring it back). Organization rules carry no feature switch of their own,
so a rule is never inactive; `enabled` is its on/off switch.
An entry:

```json
{
  "ref": "A-7K3Q",
  "source": "scope_binding",
  "source_key": "scope:tpl_sales:node:appointment:binding:onReady:b_1",
  "title": "", "description": "", "description_source": "", "explainer": "",
  "missing": ["title", "description"],
  "active": true, "inactive_reason": "",
  "words": { "when": "When a lead enters Appointment", "then": ["Text the customer “See you soon”"], "only_if": "" , "summary": "…" },
  "trigger": { "kind": "hook|event|schedule|timer|sequence|outcome|routing", "event": "work.node.ready", "label": "…" },
  "actions": [ { "automation": "communications.sendSms.v1", "title": "Send a text" } ],
  "group": { "id": "pipeline:tpl_sales", "kind": "new_leads|pipeline|contacts|organization|flows|connections", "label": "Sales", "stage_id": "appointment", "stage_title": "Appointment" },
  "topic": "messages|tasks|pipeline|notifications|payments|documents|feedback|other",
  "origin": "platform_default|crm|automations_hub|setup|assistant|person|unknown",
  "enabled": true,
  "edit": { "where": "crm_automation|project_scopes|contact_automations|lead_routing|flows|connections|rules", "template_id": "tpl_sales", "node_id": "appointment" },
  "revision": 7
}
```

- **`ref`** is how a person names one ("what does A-7K3Q do?"): `A-` and the
  first characters of the base32 sha256 of `source_key`, four by default,
  longer only when two entries would collide. It changes only if the
  declaration moves (another template, node or id). Both the agent and the URL
  (`?automation=A-7K3Q`) accept it.
- **`words`** is the English generated from the configuration alone,
  deterministically, from the catalog's action titles, the event labels and the
  condition contract. It is always present, so an entry with no title or
  description is still readable. It never shows machinery: a `{{placeholder}}` is said as words ("with the
  notice's title", "[the customer's first name]"), an id the organization has a name for (scope template,
  document template, flow) is its name, and a condition is a sentence (`PHRASES` in `automations/inventory.ts`
  for the common ones, the field path in words otherwise).
- **`revision`** is the revision of the store the declaration lives in (template version, rules module,
  contact or routing module, intake routing module, the flow's newest version, the connection object). A
  PATCH sends it back as `expected_revision`.
- **`source_key`** spellings: `scope:<template>:node:<node|plan>:binding:<hook>:<id>`,
  `…:trigger:<id>`, `…:timer:<id>`, `…:node:<node>:sequence`, `scope:<template>:crm_automation:<id>` (a
  CRM automation on every stage), `rule:<branch>:<rule id>`, `intake:<branch>:rule:<id>`,
  `intake:<branch>:default`, `flow:<flow>:outcome:<outcome>`, `connection:<automation id>`. A scope key
  in a branch other than `default` is `scope:<branch>:<template>…`. A binding or trigger without an id
  uses its index.
- **`group`** is where it lives (the categories the app lists by); **`topic`**
  is what it does, from its first action's catalog category.

`GET .../inventory/:ref` returns `{ ok, entry }`, the entry with `raw` (the declaration as stored; a
sequence's also carries `compiled`, the timers and bindings it compiles to), `catalog` (`actions`: each
action's `automation`, `title`, `category`, `internal`, `input_schema` and `handler_file`; `event`: the
trigger event's definition) and `location` (template id, name and revision, node; rule id and module; flow
id, version and newest version; connection ids). The ref is matched case-insensitively, and a shorter ref
read before a collision lengthened it still resolves while it fits one entry (otherwise 409
`automation_ref_ambiguous`).

`PATCH .../inventory/:ref` with `{ title?, description?, explainer?, enabled?, expected_revision }` (`revision`
is accepted for `expected_revision`) returns
`{ ok, entry }` (the detail as above). It writes those fields through the owning writer (scope template
save, `saveAutomationRules`, `saveContactRules`, `saveRouting`, `saveIntakeRouting`, a new flow version,
the connection store); nothing else changes, and code in a scope or a rule keeps running as whoever
published it. An empty string clears a field. Any other field is a 400; a missing `expected_revision` is a
400; a different one is a 409 `automation_changed` the caller reloads from. CSRF is required.

`enabled` is the on/off switch, written where the engine honours one: a binding, a timer, a sequence (every
stage's copy of a CRM automation), an organization rule (switching a platform default off stores it), a
contact automation, an intake routing rule, a connection automation (through the connection's own
`saveAutomation`, with its checks). It is refused (400 `automation_switch_unsupported`) for external triggers
(the engine runs them all), flow outcomes, lead routing and scoring (switched in Views › Settings › Who gets leads) and the intake
default. An entry in a disabled template stays `enabled: false` whatever its own switch.

`POST .../conversation` with `{ branch_id?, template_id? }` returns `{ ok, thread }`: the person's own
assistant conversation beside the app (subject `automations:all` or `automations:<template id>`, one per
person and subject), `manage_company_settings` and CSRF. In it the assistant is told the app is beside it and
that the turn's `ui_context` (`surface: "automations"`, `branch_id`, `scope: { template_id }`,
`selected_refs`, `open_ref`, `filters`) says what "this one" means; those fields are kept by the assistant's
`ui_context` schema (`assistant/api.ts`).

## Agent tools

The shared assistant and the Automations agent have:

- `automations_list({ group?, stage?, topic?, missing?, text?, include_inactive? })`: entries without `raw`.
- `automations_get({ ref })`: one entry with `raw`, `catalog` and `location`.
- `automations_describe({ ref, title?, description?, explainer?, enabled?, revision })`: the PATCH. It needs a
  signed-in person (a run with no person is refused).

All three need `manage_company_settings` (`public/v1/automations/assistant.ts`); both agents' instructions
say to give every automation they create or change a title and a description, and that refs name entries.

Changing what an automation does still goes through the existing tools (scope
template edits, rule saves). The [automation editor](automation-editor.md) is the one UI for making or
changing a single automation with the agent; it saves through those same writers. The app sends the refs a person selected as
context, so "this one" means the selected entry.

## The app

`public/libraries/apps/automations/`, `FirstMateAutomations.mount(host, { orgId,
branchId, scope, focus })`; `scope` narrows it (`{ template_id }` from the CRM).

- **Layout**: the assistant workspace (`PlatformAssistant.workspace`), conversation on the
  **left**, the app on the right, both on the page's own background: the conversation is just
  its messages, a few suggested questions and the composer, with no column or panel colour of
  its own. It is the page's assistant while the app is open (`PlatformAssistant.dock.host`,
  `tray: true`): the top bar's assistant button opens and closes it, and nothing in the app does.
  Closed until a person opens it, and then kept as they left it (`fmau:chat`); while it is closed
  the rows have no ticks. On a phone one side at a time. In a narrow shell (Settings beside its nav) the conversation narrows first.
- **Header**: one compact row: search, the filters, **Missing a description** (with its count),
  **Inactive** (only when there are any) and New automation. The filters are
  where (a group, or a pipeline's stage), topic, origin and on/off; when the app is narrower
  than about 960px they fold behind one **Filters** button that counts what is chosen.
- **Inactive**: an entry with `active: false` belongs to work the organization does not run
  (a kitchen remodel pipeline in a roofing company). Inactive entries are left out until
  Inactive is pressed, and are marked when shown.
- **The list**: grouped by `group` (New leads, each pipeline and its stages, Contacts,
  Organization, Flows, Connections). Every group and every stage folds open and closed; what a
  person folded is remembered per organization in their browser (`fmau:folded:<org>`), a search
  looks inside folded ones, and opening one unfolds what holds it. A row is two thin lines: the
  title and the description (the server's `description`, which may come from the explainer,
  `description_source`). With no description the second line is the generated English and a
  small **No description** flag sits beside the title. The ref shows only where it is needed:
  as the name of an entry with no title, on hover, while searching and in the open view. The
  on/off switch is on the title's line at the row's end; rows can be ticked into the
  conversation.
- **Controls**: our own components only: `FirstMateSelectList` for every choice,
  the platform switch and checkbox styles, no unstyled native `<select>`,
  checkbox or button.
- **Open in place**: clicking a row opens it in place, full width, animated open and shut,
  scrolled so it is wholly in view and roughly centred: what it does (everything in `words`),
  the title and description to edit, where it lives (with its ref, a link to its editor and
  "Ask about this"), in columns as wide as the app allows, and the raw declaration under a fold.
  Clicking the row again, Close or Escape shuts it; one is open at a time. There is no detail
  column.
- **New automation**: the pipeline automation editor (`crm/automations.js`) for the kinds it makes, and **For a
  contact**, a settings kit page that saves itself (`crm/settings-contacts.js`; [CRM](crm.md#contact-automations)); anything else is asked of the assistant.
- **Published read**: `automations.inventory` (`automations/publication.ts`, same access as the route) is the source
  both widgets name; without it no agent can find or show them.
- **Widgets**: the list and the detail are platform widgets
  (`automations.inventory`, `automations.detail`) so agentic flows can show them.

What the browser sends and expects (built 2026-12-07, `tests/automations-app-browser.test.mjs`
against `public/libraries/apps/automations/fixture.json`):

- **Conversation**: `POST /v1/automations/organizations/:orgId/conversation { branch_id,
  template_id? }` returns `{ thread }`, the person's automations conversation. Until it exists
  (404) the app uses the person's own assistant conversation.
- **Every turn's `ui_context`**: `{ surface: 'automations', branch_id, scope?, selected_refs,
  open_ref?, filters }`. "This one" is `open_ref`, "these" are `selected_refs`.
- **On and off** is `PATCH .../inventory/:ref { enabled, revision }`, beside the description
  fields; the response is `{ entry }`.
- The app is `libraries/apps/automations/app.js`, a waiting file
  (`app-runtime/lazy-files.json`); Settings and the widgets reach it with
  `FirstMateEmbeddableApps.need('FirstMateAutomations')`, and the widget renderers
  (`platform-widgets/automations-widgets.js`) load at start. The widgets' source is the
  publication export `automations.inventory`.

Settings › Automations is a top-level section for `manage_company_settings`. The
scope template editor's own Automations section stays (one template's
machinery).

## Tests

`tests/automations-inventory.test.ts` (every source found, refs stable and
unique, words, describe writes only the description fields, access; the
explainer fallback, inactive scopes and flows, facets) and
`tests/automations-app-browser.test.mjs` (layout at desktop and phone widths, no
native controls, the header row, filters, inactive, folding, opening in place, describe).
