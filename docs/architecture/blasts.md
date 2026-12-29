# Text and email blasts

One text or one email to a set of people picked in the CRM (a stage, a view, or checked
rows), with the agent on by default. The person says what they want, the agent writes the
message into the form, and the person checks who gets it, picks now or a time, and presses
Send. The agent never sends.

It is not a new runtime. It is the agentic flow `blast` (config library `flow_template`,
data) played by the one agentic flow player (`libraries/flows/agentic.js`) with the form as
its host widget `blast`, laid out like the [automation editor](automation-editor.md): where
its own box is 720 px or wider the conversation is on one side and the form on the other
from the start; narrower, the form is drawn inside the conversation (a bottom tray on a
phone). The box's own width decides, never the screen's; a switch reopens the player around
the same form, so nothing typed is lost. Without the assistant or the flow the same form
opens alone. It opens with the player's fast open (`fast: true`, `onError` falls back to the
form alone, `?v=20261215-bl1` or later: that is the first that sends `blast_key`); `FirstMateBlast.preload(orgId)` (called by `check`)
loads the player and the flow so the first open is instant.

## API (`public/libraries/blast/blast.js`, `window.FirstMateBlast`)

```js
FirstMateBlast.open({
  channel: 'sms' | 'email',
  organizationId,
  selection: { subjects: [{ type: 'project', project_id, contact_id?, name? } | { type: 'contact', contact_id, name? }],
               source?: { kind: 'stage' | 'view' | 'selection', label?, template_id?, stage_id?, view_id? } },
               // or { project_ids, contact_ids }
  onDone(result), onClose(), agent?: false, style?: { '--bl-accent': ... }
}) // -> { el, close(), result: Promise<Result> }

FirstMateBlast.mount(el, sameOptions) // in place -> { destroy(), result }
FirstMateBlast.check({ channel, organizationId }) // -> { status: 'ready' | 'needs_setup' | 'not_allowed', reason }
```

`Result` is `{ status: 'sent' | 'scheduled', channel, id, recipients, scheduled_for? }`,
`{ status: 'needs_setup', channel, reason }`, `{ status: 'not_allowed', channel }` or
`{ status: 'closed', channel }`. `onDone` runs once with it.

**Needs setup.** `open` checks first (`GET /v1/comms/organizations/:org/blast/setup?channel=`).
When the organization has no texting line the person may use (`no_line`), or texting or
email is switched off (`sms_off`, `email_off`), nothing opens and the result is
`needs_setup`: the caller's **Set up** pill runs the channel's setup flow. This flow never
sets anything up. A menu can call `check` up front to decide whether to show the pill.

**The list actions.** `blast.js` registers the `text` and `email` list-action handlers
(replacing the plain compose sheet of `list-actions/messaging.js`, which still owns Past
sends and direct mail). A stage, view or selection scope becomes the `source`. One project
picked for a text still opens that project's Comms tab. When the channel needs setup the
handler toasts and dispatches `fm:blast:needs-setup` `{ channel, reason, status }`.

## Who gets it

`POST /v1/comms/organizations/:org/blast/recipients` `{ channel, subjects }` (500 a call;
`apps.comms`, CSRF) answers one row per subject: the contact a project names, else its
primary contact, else its first (as the messaging list actions decide), with name fields,
the address the channel uses and `excluded`, one reason or `""`:

| Reason | When |
|---|---|
| `no_phone` / `no_email` | No valid mobile number (the broadcast's own E.164 rule, `smsAddressOf`) or email address |
| `opted_out` | The number said STOP (SMS consent `opted_out`) |
| `no_consent` | The number never agreed to marketing texts; the broadcast engine would skip it anyway |
| `unsubscribed` | The address used the marketing-email unsubscribe link |
| `duplicate` | A second row for the same address or the same person (the first one stays in) |
| `no_contact` / `unavailable` | A project with no contact, or one the person may not see |

`classifyBlastRecipients` (server) and `model.mergeRecipients` (browser, across chunks) are
the same rule. The widget shows the count, where they came from, how many were left out by
reason, the list with tick boxes (anyone can be unticked) and who was left out by name.
The writers check everything again when they send: this list is what the person sees, not
a bypass.

## The message

Merge fields are the four both writers fill (`renderBroadcast`): `{{first_name}}`,
`{{last_name}}`, `{{name}}`, `{{company_name}}`; any other field stops the send. It is written
in the shared [message editor](message-editor.md), which shows it as it arrives for a real
recipient (choose another in its row of icons), with a text's characters and parts (GSM-7
160/153 a part, else 70/67, the engine's `estimatedSmsSegments`) and an email's subject, body,
links, buttons, pictures and unsubscribe footer: every email of a
run ends with the footer line (language key `bl_email_footer`) and its
`/v1/comms/email-preferences/:org/:token` link, as the list-actions program decided; there
is still no `List-Unsubscribe` header (see [list actions](list-actions.md), "Marketing-email
opt-out").

**The agent** has one tool, `blast_fill` (`comms/blast.ts`): it checks a draft with
`normalizeBlastDraft` (the channel comes from the conversation key `sms.<id>` /
`email.<id>`) and pushes it to the form as a `blast_draft` render. It sends and saves
nothing. The form sends what is on screen as `bl_*` `ui_context` keys.

**The conversation** subject kind is `blast`: the record is `<user id>.<channel>.<key>`, a
new one each time, the person's own, and needs a send permission
(`send_comms|send_communications|manage_communications|manage_company_settings`).
`agentic_flow_start` refuses it: a blast opens from the people it goes to.

## When and sending

**Send now** or **Schedule** (a date and time). Send asks once ("Text 42 people now?"),
then writes through the existing writers, with only the ticked people:

- **Text**: the SMS broadcast ([phone marketing](phone-marketing.md)):
  `phone-marketing.broadcast.save` (template, line, the line's sending hours, contact time
  zone), `broadcast.audience.add` (500 a call), `broadcast.control` `start`. Progress from
  the `broadcast_report` export.
- **Email**: the email run (`PUT .../list-email/runs/:id`, `POST .../audience`,
  `POST .../control` `start`); progress from `GET .../report`.

**Scheduling is on schedule events** ([schedule events](schedule-events.md), "Action
events and layers"): the event is the one clock. Schedule writes the draft and its audience
with no time and no start, then a schedule action (`POST /v1/crm/organizations/:org/schedule-actions`,
type `marketing_text` / `marketing_email`, audience `{ kind: "broadcast", channel, run_id }`).
When it comes due the sweep calls `launchPreparedBlast(ctx, channel, runId, { idempotencyKey })`
(`comms/blast.ts`) as the planner: it starts the draft through the writer's own start, and a
draft that already left draft is never started again. Deleting the event calls
`abandonPreparedBlast`, which cancels a draft that has not started. The writer's own
`scheduled_for` is never used, so a moved or deleted event can never leave a second clock
behind. `BLAST_SCHEDULE_ON_EVENTS` (on since the sweep learned the broadcast audience) is what the setup route answers as `schedule`; with it false
the form would send now only. Consent, sending hours, pacing, opt-outs and delivery limits stay the engines'.
After Send the form shows "38 of 42 sent", a bar, and failures and skips with their
reasons, read every 3 seconds while it is open; closing it does not stop the send. A draft
that fails before it starts is canceled.

## Tests

`public/v1/tests/blast.test.ts` (exclusions, merge fields, draft checks, the conversation
and its access, the fill tool) and `tests/blast-browser.test.mjs` (recipients and
unticking, the phone bubble and segments, the text send path and progress, an email
scheduled with its footer, needs setup, the agent beside the form at 1440, the phone tray
at 375; every send stubbed) and `public/v1/tests/blast-send.test.ts` (recipients from real
records, setup, a prepared draft started once by its event or abandoned; delivery captured).
