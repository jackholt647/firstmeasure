# The message editor

One small editor writes every text and email people send: `public/libraries/message-editor/message-editor.js`
(`FirstMateMessageEditor.mount(host, options)`). It draws the message as it arrives (a phone bubble, an email with the
company's look, a portal card, a post) and the person types in it. Never write another message textarea with merge
buttons, a character meter or a separate preview.

| Where | File | Channels | Stored as |
| --- | --- | --- | --- |
| Message templates, automatic texts | `apps/comms/settings-messages.js` | the template's channel | `subject`, `body` |
| Feedback request | `apps/settings/feedback.js` | text, email, portal | `messages.*` |
| Appointment confirmation | `apps/settings/company.js` | text, email | `messages.*` |
| Blast | `libraries/blast/blast.js` | text or email | nothing until it is sent |
| Scheduled text, email or post | `apps/crm/overview-schedule.js` | the action's | the action's `input` |
| Automatic payment reminders | `apps/finance/settings.js` | email | the `steps` of `PUT /reminders` |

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
- A picture is uploaded to the media library and gets an address that works in a mailbox: `POST
  /v1/comms/organizations/:org/email-images` signs one for a picture the caller added, and `GET
  /v1/comms/public/email-images/…` serves that picture and nothing else (`comms/email-images.ts`).

Run `tests/message-editor-browser.test.mjs` and `tests/blast-browser.test.mjs`, and in `public/v1`
`tests/message-editor-places-browser.test.mjs` (each place, byte for byte), `tests/message-email.test.ts` and
`tests/comms-api.test.ts`, for changes here.
