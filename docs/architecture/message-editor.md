# The message editor

One small editor writes every text and email people send: `public/libraries/message-editor/message-editor.js`
(`FirstMateMessageEditor.mount(host, options)`). It draws the message as it arrives (a phone bubble, an email with the
company's look, a portal card, a post) and the person types in it. Never write another message textarea with merge
buttons, a character meter or a separate preview.

| Where | File | Channels | Stored as |
| --- | --- | --- | --- |
| Message templates, automatic texts | `apps/comms/settings-messages.js` | the template's channel | `subject`, `body` |
| Feedback request | `apps/settings/feedback.js` | text, email, portal | `messages.*` |
| Appointment confirmation, visit reminder, on the way | `apps/scheduling/settings.js` | text, email | `messages.*` |
| What a customer reads while moving a visit | `apps/scheduling/settings.js` | the portal and email | `messages.*` of the rescheduling rules |
| Blast | `libraries/blast/blast.js` | text or email | nothing until it is sent |
| Scheduled text, email or post | `apps/crm/overview-schedule.js` | the action's | the action's `input` |
| Automatic payment reminders | `apps/finance/settings.js` | email | the `steps` of `PUT /reminders` |
| A contact automation: texts, emails, and the name of its to-do | `apps/crm/settings-contacts.js` | text, email, `line` | the automation's `actions` |
| All of them but the two one-off ones, large | `apps/documents/messages.js` | each one's | where its settings store it |

The channel `line` is one line with values and no frame around it: what is written is a name (a to-do's), not a message.

What each place gives the editor (its values, sample, limits, what the sender adds) is written once, in the editor's
`places`: `template()`, `feedback()`, `confirmation({ portal })`, `visitReminder()`, `visitChange(id)`,
`onMyWay()`, `reminder(step)`. The settings page and
the Messages tab both mount with it, so they cannot differ.

## The Messages tab

Templates › Messages (`apps/documents/messages.js`, loaded when the tab first opens) shows every text and email the
company has, in the card list every tab has. It stores nothing: each **place** reads the record that has the message and
writes it back through the same API its settings use, with that record's revision.

| Place | Its messages | Shown to someone who may | Its record |
| --- | --- | --- | --- |
| `templates` | the templates people pick | manage company settings; texts or email on | `CommsAPI.templates` |
| `replies` | the replies while open and closed, and after a missed call | manage communications; texts on | `phone/messaging` |
| `visits` | the appointment confirmation, the visit reminder, the "on my way" text | manage company settings; scheduling on | appointment settings |
| `feedback` | the feedback request | manage company settings; Feedback on | feedback settings |
| `reminders` | one per payment reminder | manage company settings; invoices on | `/reminders` |
| `forms` | the email a form sends its customer | open Forms | the form: the card opens the form |
| `automations` | each text and email an automation sends | manage company settings; CRM automations on | the automation: the card opens its editor |

- The last two are saved together with what they belong to (a form is published, an automation gets a version), so
  their cards open that editor. The automations' words come from `GET …/inventory?messages=1`.
- A card says "Not written" when it has no words and "Off" when its place has it switched off. Nothing here writes words
  for the business ([texting compliance](sms-compliance.md)).
- When a message is sent, and whether it is on, stays in its settings: the gear in the editor goes there.
- Only a template can be made, renamed, duplicated or deleted. A new one is stored with its first words.
- Before a save the record is read again. Another field that changed there is kept; the same message changed by someone
  else asks which one to keep.
- The address is `studioSection=messages&studioDocument=message:<card id>`, for example `message:reminder.due`.
- A new place that sends a message the company writes gets an entry in `PLACES` (and in `messagePlaces()` in `studio.js`,
  which says who has it), and its mount options in the editor's `places`.

A blast and a scheduled message are written for one sending, so they are not here. Neither are emails whose words are
fixed or written as they are sent (an invoice, a statement, a proposal).

## What is stored

What each place always stored: plain text with `{{key}}` values. `message-format.js` parses it into parts whose `raw`
join back to exactly the same string, and only what the person changes is written, so a message nobody touched is saved
back **byte for byte** (line breaks, spaces, unknown values, broken markup). An email body may also hold, in the same text:

- `[words](https://…)`: a link; `**[words](https://…)**` alone on its line: a button.
- `![what it shows](https://…)`: a picture. An address may be a value, `{{link}}`.

`public/v1/email/message-html.ts` makes the email from it with the same `message-format.js` the page draws with:
`messageEmail(merged, look, footer)` gives the HTML and the plain text. Fill values with `messageValues` first: it
protects a customer's own words, so a name can never become a link. A text is never marked up.

A value is one chip that shows the sample customer's words. Each place passes the keys its sender fills (`variables`);
the editor names them (`VALUES`), so nobody sees a key. Something the sender adds by itself (a link the text lacks, an
unsubscribe line) is `tail` or `footer`: shown dimmed and counted, never stored.

## Using it

Load it with `FirstMateEmbeddableApps.need('FirstMateMessageEditor')`; it waits until something asks
([lazy apps](lazy-apps.md)). Options: `channels`, `channel`, `value` or `fields` (hidden inputs that hold the stored
text and get a bubbling `input` event when the person changes it), `variables`, `sample` or `samples`, `tail`,
`footer`, `look`, `max`, `rich`, `pictures`, `uploadPicture`, `onChange`, `onChannel`, `onSample`, `key` (which message this
is: opened large, each message has its own conversation with the assistant; without one it is private to that opening).
The handle has `value`, `set`,
`apply({ subject, text })` (one undo step, for the assistant), `context()` (`ui_context.open_message`), `undo`, `redo`, `openLarge`, `destroy`.

- A host that draws itself again keeps the editor's element and puts it back; it never mounts a second one while the
  person types. `hold()` keeps the caret across the move.
- Inside a panel it is the message and one row of icons. Opened large it is the shared frame (`EF.workspace`,
  `editor_kind` `message`, see [visual editors](visual-editors.md)).
- `frame` fills the host with the large editor at once, for a screen that is the editor (`back`, `tab`, `note`,
  `actions`, `menu`). `picture(host, options)` draws the message small and still, for a card.
- A picture is uploaded to the media library and gets an address that works in a mailbox: `POST
  /v1/comms/organizations/:org/email-images` signs one for a picture the caller added, and `GET
  /v1/comms/public/email-images/…` serves that picture and nothing else (`comms/email-images.ts`).

Run `tests/message-editor-browser.test.mjs` and `tests/blast-browser.test.mjs`, and in `public/v1`
`tests/message-editor-places-browser.test.mjs` (each place, byte for byte), `tests/templates-messages-browser.test.mjs` (the Messages tab), `tests/message-email.test.ts` and
`tests/comms-api.test.ts`, for changes here.
