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
        | { ref },                                   // existing, by inventory ref ("A-7K3Q")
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

**Read-only.** When the inventory answers 401 or 403 the form is read-only and
the agent is not offered.

## The agent

The conversation subject kind is `automation`: the record is
`<userId>.<key>`, so a conversation is the person's own, never shared, and needs
`manage_company_settings`. `agentic_flow_start` refuses this flow: it is opened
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
push yes and no, edit by ref, read-only, form without the agent, phone tray).
