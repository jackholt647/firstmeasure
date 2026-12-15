# Automation editor

One widget for making or changing **one automation**, with the agent on by
default. The person says what they want, the agent fills the form, and the
person reads it and saves. The CRM pipeline (a stage board's "+" and its
automation rows) is the first host; anything else can open it.

It is not a new runtime. It is the agentic flow `automation_edit` (config
library `flow_template`, data) played by the one agentic flow player
(`libraries/flows/agentic.js`), with the form as that flow's host widget
`automation`. Where the editor's own box is 720 px or wider the conversation is
on one side and the form on the other, shown from the start (`open`); narrower,
the form is drawn inside the conversation (`inChat`, as on a phone). The box's
own width decides (measured once it is laid out, watched afterwards), never the
screen's; a switch reopens the player around the same form, so nothing typed is
lost.

## API

```js
FirstMateAutomationEditor.open({
  organizationId,
  target: { scope_template_id, stage_id, phase? }   // new, preset to this pipeline and stage
        | { ref }                                    // existing, by inventory ref ("A-7K3Q")
        | { source_id },                             // lead routing for one lead source (below)
  compact,                                           // the form alone, for a popover (below)
  host,                                              // optional element whose CSS variables it takes
  onSaved({ ref, template_id, stage_id, pushed, updated }),
  onClose()
}) // -> { close() }

FirstMateAutomationEditor.mount(element, sameOptions) // in place, no modal
FirstMateAutomationEditor.preload(orgId)             // ready to open at once (edit mode on)
```

`open` is a window `min(1200px, 92%)` wide and 86% tall where the overlay is
720 px or wider, and a bottom tray below that (a container query on the
overlay). It is registered with `Portal.modals` and
closes on Escape or a tap outside. Styles come from `--ae-*` variables, which
fall back to the `--fm-*` tokens, so a host restyles it by setting either.

## Compact

`mount(el, { compact: true, agent: false, ... })` draws the form alone: the
plain-English summary with its icons and the editable fields, no conversation,
no window and no presets, sized for a popover about 360 to 420 px wide (the CRM
overview's click popover beside a board). The summary changes as the person
types, and Save is still theirs. While it is mounted it tells the page's
assistant what it shows (`PlatformAssistant.provideContext('automation_editor')`,
with `ae_compact: true`) and applies the `automation_draft` the agent's
`automation_editor_fill` returns (`PlatformAssistant.watchTurns`), so someone
with the assistant open can still say what they want. The server offers that
tool only in the editor's own conversation or when `ui_context.automation_editor`
says a compact editor is open in new or edit mode, never read only. The newest
compact form on the page is the one filled.

## Lead routing

`target: { source_id }` edits what happens to a new lead from one source, shown
as one automation: the trigger (a new lead arrives from that source), ordered
branches (if a condition, go to a pipeline and its entry stage, or stay a new
lead) and the default (otherwise). It reads and writes only the CRM's
per-source routing ([CRM overview](crm-overview.md), "Routing by source"):
`GET`/`PUT /v1/crm/organizations/:org/sources/:source/routing`, the PUT with the
`expected_revision` it read, and `GET .../fields`. That is a view of the
organization's intake routing (`scopes/router.ts`); nothing here routes a lead.
Routing cannot assign or tag a lead (those are organization rules on
`lead.received`), so the form offers neither.

- The form is the routing itself, read once as a sentence with its choices as
  small pills: "Goes to [Sales] › [Appointment]", with "Add a condition" under
  it. A branch reads "When [field] [is] [value] / goes to [pipeline] › [stage]"
  and the default becomes "Otherwise goes to". There is no separate summary
  card; the same words are kept for screen readers and shown when the person
  cannot change it. The field chips show while a branch has no condition, or
  after "+ and".
- A branch's `when` is the one condition contract (`work/conditions.ts`,
  `match: all`) without the source clause. Conditions are on the source's own
  fields (form answers, `lead_source.*`, tags), offered as chips with sample
  values from its recent leads; operators follow the field's type.
  Five chips show first and the rest wait under "More fields". The order is
  one rule for every source (`rankRouteFields`): the form's own questions, then
  what kind of lead it is (kind, provider, channel, type, category, service),
  then tags, then the rest; ids, record names, numbers, timestamps and billing
  state last. A `rank` sent with a field wins.
  A source the catalog does not know has the id `raw:<lead_source.kind>`
  (encoded in the path); for it `lead_source.kind` is not offered, and
  `lead_source.source_id` never is, since the server refuses both in a `when`.
- The words (screen readers, read-only, `sr_now`): "New leads from Free
  inspection web form go to Sales › Appointment. If roof age is over 20, they go
  to Insurance claim › Inspection."
- A rule that names no stage shows the stage its leads land in (`entry_stage_id`)
  and is sent back as read, with no stage: writing that stage into it would be
  a change, and a split for a shared rule.
- The organization's default is sent as `null` while it is unchanged; changing
  it here gives the source its own default.
- A branch other sources share says which. Changing or removing one asks first
  ("Give this source its own copy?") and saves with `split: true`; a
  `409 routing_rule_shared` from the server asks the same.
- `409 routing_changed` says someone else changed it; a 403 on reading shows who
  may change it; a `400` shows the server's first error.
- "Then" lists the read's `rules[]`: the organization rules on
  `lead.received` that run for this source (assigning, tagging, telling
  someone), each an inventory entry, one line each (title, "every source"
  when it is not this source's own). A click shows what it does and Open; Open calls
  `onOpenAutomation(ref)` when the host gives it, otherwise opens the editor by
  its `ref`.
- The page's assistant fills it with `source_routing_fill`
  (`crm/source-routing-agent.ts`): the form provides `ui_context.source_routing`
  (`sr_source_id`, `sr_revision`, `sr_branches`, `sr_fields`, in short words) and
  applies a `source_routing_draft` for its own source. Nothing is saved until
  the person presses Save. It has no conversation of its own, also in a window.

## Opening at once

People make many automations in a row, so each open is instant. The editor opens the player with `fast: true`
([flows](flows.md), "Fast open"): the opening line and the form come with the window and the conversation loads behind
them. It asks for no conversation of its own first; if the player cannot open one (`onError`) the form opens alone. A
new automation's form draws from the pipelines, presets and new-lead rules this page already read for the organization
(the caller's pipeline and stage on them) and reads them again behind; editing one by ref waits for its inventory entry.
`FirstMateAutomationEditor.preload(orgId)` loads the scripts, the player and the flow and reads those lists, so even
the first open is instant: a host calls it when its edit mode turns on. Measured on dev at 1440x900, warm: under
150 ms from the call to the line and the form (was about 1.2 s to the form and 3 s to the line).

## What it writes

Only the existing writers:

- A stage automation is a CRM automation on the scope template
  (`FirstMateCrmAutomations.model.withAutomation`), saved with
  `PUT …/scopes/…/templates/:id` and `expected_version`. Moving it to another
  pipeline removes it from the old one in the same pass.
- A new-lead automation is an organization rule (`crm_new_lead_*`), saved with
  the automation rules route.
- Any other inventory entry opens as title, description and on/off only,
  through the inventory `PATCH` with `expected_revision`.

Conditions are the one condition contract (`work/conditions.ts`); there is no
second matcher and nothing in the engine changed.

**Existing leads.** Saving a stage automation reads
`GET …/templates/:id/instances` and, when there are open leads, asks "Also
apply to the N leads already in this pipeline?" with No as the default. Yes
saves with `apply_to_instances: "open"`.

**Read-only is what the server says.** The editor's reads need
`manage_company_settings`, as its saves do: when they answer 401 or 403 the form
is read-only (what the host passed, its controls gone, "Changing it needs company
settings access"). A host's `readOnly` is not read: a host's edit mode or guess
must never lock out someone who may change it (an Overview with edit mode off
opened an admin read-only). Read-only is the same window with the agent beside
it, which explains the automation and answers questions; `automation_editor_fill`
refuses a read-only editor (`ae_mode: read_only`) and needs
`manage_company_settings` anyway. Without the agent the form alone is a window
sized to it (`.fmae-sheet.is-solo`), never a near-empty full-size one. Their
opening is the server's (`registerAgenticOpening`, `READ_ONLY_OPENING` in
`automations/editor.ts`): "Ask me anything about it" with question chips (When
does this run? Who does it affect? What does it send?), no presets to create
from. It does not say what the automation does, since they may not read
automations; the form beside it shows what their page could. The page skips the
fast open's cached opening when its own permissions say the person lacks
`manage_company_settings`, so the create opening never flashes. The workspace's
"Edit agent" shows only in edit mode for the development tools audience (who may
edit agents).

## The agent

The conversation subject kind is `automation`: the record is
`<userId>.<key>`, so a conversation is the person's own, never shared, and needs
`manage_company_settings`, or `view_projects`/`manage_projects` to ask about one
read only (`AUTOMATION_CONVERSATION_PERMISSION`, `flows/agentic.ts`). `agentic_flow_start` refuses this flow: it is opened
only from an automation.

The agent is the shared assistant with one extra tool,
`automation_editor_fill` (`automations/editor.ts`). It checks a draft with
`normalizeAutomationDraft` and pushes it to the form as an `automation_draft`
render. It saves nothing. The person saves. To read what exists it uses the
ordinary `automations_*` tools. The form sends what is on screen as `ae_*`
`ui_context` keys (each a scalar of at most 200 characters).

If the agent is off or unavailable (the conversation request fails), the form
opens on its own.

## Presets

Preset triggers and automations are data: `agent.widgets[automation].config.presets`
in the `automation_edit` flow template. Change them with the config library
CLI, never in code. The copy in `public/v1/tests/fixtures/automation-edit-flow.json`
is the first version, put on dev once, and the test's sample.

## Tests

`public/v1/tests/automation-editor.test.ts` (draft checks, presets, the
conversation subject and its access, the fill tool) and
`tests/automation-editor-browser.test.mjs` (create with the agent, preset,
push yes and no, edit by ref, read-only, form without the agent, phone tray,
fast open, compact with the assistant's fill, lead routing read, edit and save,
condition chips from fields, the split ask and the server's 409s, no access,
and the assistant's routing draft).
