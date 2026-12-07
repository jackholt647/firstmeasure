# Automations app and inventory

One app shows every automation the organization has, in plain English, and lets
people and the assistant explain, change and question them. It is Settings ›
**Automations** and CRM settings › **Automations** (the same app, opened on the
CRM's pipelines). It replaces the per-pipeline list in `crm/automations.js` and
the board-scoped assistant screen in `settings/automations.js` as the place to
see automations; their editors stay and open from it.

Status: contract (2026-12-07). Built by the automations-app program; see the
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
customers only with `customer_visible`); it is not the description. Where an
entry has no description the app says so; it never invents one and never
stores the generated English as one.

## The entry

`GET /v1/automations/organizations/:orgId/inventory?branch_id=` returns
`{ entries, counts, generated_at }`, readable with `manage_company_settings`.
An entry:

```json
{
  "ref": "A-7K3Q",
  "source": "scope_binding",
  "source_key": "scope:tpl_sales:node:appointment:binding:onReady:b_1",
  "title": "", "description": "", "explainer": "",
  "missing": ["title", "description"],
  "words": { "when": "When a lead enters Appointment", "then": ["Text the customer “See you soon”"], "only_if": "" , "summary": "…" },
  "trigger": { "kind": "hook|event|schedule|timer|sequence|outcome|routing", "event": "work.node.ready", "label": "…" },
  "actions": [ { "automation": "communications.sendSms.v1", "title": "Send a text" } ],
  "group": { "id": "pipeline:tpl_sales", "kind": "new_leads|pipeline|contacts|organization|flows|connections", "label": "Sales", "stage_id": "appointment", "stage_title": "Appointment" },
  "topic": "messages|tasks|pipeline|notifications|payments|documents|feedback|other",
  "origin": "platform_default|crm|automations_hub|setup|assistant|person|unknown",
  "enabled": true,
  "edit": { "where": "crm_automation|project_scopes|contact_automations|lead_routing|flows|connections|rules", "template_id": "tpl_sales", "node_id": "appointment" }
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
  description is still readable.
- **`group`** is where it lives (the categories the app lists by); **`topic`**
  is what it does, from its first action's catalog category.

`GET .../inventory/:ref` adds `raw` (the declaration as stored), `catalog` (each
action's catalog entry and input schema, and the trigger event's definition),
`location` (template name and revision, rule module revision, flow version) and
the handler file of each action, so the assistant can explain exactly what it
does.

`PATCH .../inventory/:ref` with `{ title?, description?, explainer? }` and the
revision it read writes those fields through the owning writer (scope template
save, `saveAutomationRules`, a new flow version, the connection store); nothing
else changes. A conflict is a 409 the caller reloads from.

## Agent tools

The shared assistant and the Automations agent have:

- `automations_list({ group?, topic?, missing?, text? })`: entries without `raw`.
- `automations_get({ ref })`: one entry with `raw`, `catalog` and `location`.
- `automations_describe({ ref, title?, description?, explainer? })`: the PATCH.

Changing what an automation does still goes through the existing tools (scope
template edits, rule saves). The app sends the refs a person selected as
context, so "this one" means the selected entry.

## The app

`public/libraries/apps/automations/`, `FirstMateAutomations.mount(host, { orgId,
branchId, scope, focus })`; `scope` narrows it (`{ template_id }` from the CRM).

- **Layout**: the standard assistant workspace (`PlatformAssistant.workspace`,
  conversation on the **left**, the app on the right). On a phone one side at a
  time. The conversation is open by default.
- **The list**: grouped by `group` (New leads, each pipeline and its stages,
  Contacts, Organization, Flows, Connections), filtered by topic, origin, on/off,
  text, and **Missing a description** (with its count). Each row: the ref, the
  title (or "No title" in a muted style), the description (or "No description"
  flagged), the generated English, and an on/off switch beside the title, not
  at the far edge of the screen. Rows can be selected to bring them into the
  conversation.
- **Controls**: our own components only: `FirstMateSelectList` for every choice,
  the platform switch and checkbox styles, no unstyled native `<select>`,
  checkbox or button.
- **Detail**: clicking a row opens it on the right: everything in `words`, the
  title and description to edit, where it lives with a link to its editor,
  "Ask about this", and the raw declaration under a fold.
- **New automation**: the CRM automation editor (`crm/automations.js`) for the
  kinds it makes; anything else is asked of the assistant.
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
unique, words, describe writes only the description fields, access) and
`tests/automations-app-browser.test.mjs` (layout at desktop and phone widths, no
native controls, filters, detail, describe).
