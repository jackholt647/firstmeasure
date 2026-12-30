# Communications

The Communications tab, a project's Comms tab, the Communications widgets and the phone are one app drawn in several
places (GP-745). There is one inbox, one conversation, one reply box and one new message; a place mounts them and adds
nothing of its own.

```
Portal.CommunicationsUI.inbox()      loads the pieces once (styles first)
  CommsKit.mount(host, options)      comms/kit.js           list · conversation · new message
  CommsComposer.mount(host, options) comms/kit-composer.js  the reply box
  comms/kit.css                      every style (.ck*), sized by the element's own width
```

| Place | File | What it adds |
| --- | --- | --- |
| Communications tab | `apps/chat/app.js` | the header, the tabs Inbox, Call lists and Manager view, the settings window |
| A project's Comms tab | `apps/comms/project.js` | the project, its contacts, the contact type filter, the project's settings |
| Widgets | `platform-widgets/comms-widgets.js` | `comms.inbox`, `comms.conversation`, `comms.compose`, `comms.call_lists` |

A project's tab is the company inbox kept to one project (`project_id`), never a second kind of list. Something a
project can do and the company inbox cannot, or the other way around, is a bug.

## What is shown is data

- **Views** (Inbox, Needs reply, Mine, Missed calls, Snoozed, ...) are config library entries, kind `comms_view`: a name,
  an icon and filters the inbox read understands. A new view is an entry, not code.
- **Header buttons** are slots: `communications.header.end`, `project.comms.header` and
  `comms.conversation.header.end` ([slots](slots.md)). The handlers are `comms.*` in `platform/slots/handlers.ts`. The
  same Send menu is in both headers. An entry whose handler says it is hidden is left out of its menu.
- **Channels** come from what the person has (`comms.email`, `comms.sms`, `apps.live_chat`, `comms.portal_chat`; calls
  with `apps.comms`). A channel that is off has no button, no rows and no view. Manager view needs `comms.voice` and
  someone who supervises calls. Without FirstMate calling, calls are logged from the person's own phone.
- A channel that is on but not set up is offered to someone who may set it up, and opens the guided setup
  (`comms.setup`); anyone else is told to ask.
- **What a person may do** is their permissions: without sending there is no Send menu and no reply box, without calls no
  phone button. The server decides the same way: the inbox, search, a conversation and the activity feed leave out the
  channels a person may not read (`comms/channels.ts`), for people and for the assistant.

## Reading and sending

| | |
| --- | --- |
| `GET /v1/comms/organizations/:org/inbox` | the list: `project_id`, `channel`, `status`, `snoozed`, `owner`, `needs_reply`, `missed`, `before`, `limit` |
| `POST …/conversations/:id/reply` | an answer in a conversation, by its own channel |
| `POST …/organizations/:org/messages` | a new email or text, with or without a project |

A message shows at once as "Sending", settles in place, and when it fails keeps its words and offers to try again. What
is typed belongs to the conversation: leaving and coming back loses nothing. Website chat keeps its own routes
(`/v1/chat`) because it has who is on the page, typing and who took it.

The list and the open conversation are read again every few seconds with `PlatformAttention.every` and patched row by
row ([incremental refresh](incremental-refresh.md)). There is no stream of its own.

## Its own width decides its form

`data-size` on `.ck` follows the element, never the window: **small** (under 620 px, the list or the conversation, one
sliding over the other), **medium** (under 900, both, buttons as icons) and **large**. `data-tight` is a list too narrow
for channel buttons: they move into the view menu. So the same pieces work on a phone, in a project window, with the
assistant open beside them and as a widget.

Everything that opens has a matching way to close (`.is-entering` and `.is-leaving`), and none of it moves for someone
who asked for reduced motion.

## The assistant

Communications has no agent, AI button or draft button of its own. The page's assistant sees what is on screen
(`context()`: the view, the conversation, who it is with), acts through published actions (`comms.*`, `chat.*`), and
writes into the reply box the person is looking at: it raises `fm:comms:draft`, and the inbox on screen takes it with
`preventDefault()`. Nothing is sent until the person presses Send. A draft that an older automatic
answer (`comms.auto_response`, which no longer runs) left behind is still shown in the reply box.

A new thing a person can do here is also a published action the assistant can use
([global assistant](global-assistant.md), "Communications").

## Settings

There is one set of settings, drawn by `Portal.CommunicationsUI.settings()` → `FirstMateCommsSettings`:

| Place | What it is |
| --- | --- |
| The gear in Communications | `open(section)`: the shared settings window (`AppChrome.settingsModal`, `frameless`) |
| Settings › Communications | `mount(host, …)`: the same pages in the company settings, for as long as the company has Communications |
| The gear in a project's Comms tab | `open('', { only:'project', projectId })`: one page, who is told about this project |

The frame, saving and the controls are [the settings kit](settings.md) every app uses; `comms/settings.js` has what only calls need; `settings-phone.js` has My phone, Numbers and Calls;
`settings-messages.js` has Inbox, Texts, Website chat, Templates, Call scripts, Call lists and Layout. A page is
registered with `S.define({ id, title, icon, allowed, load, draw })`. An older address (`sub=sms`, `calls`, `live_chat`)
lands on the page that took it over (`OLD` in settings.js, `normalizeSettingsLocation` in company.js).

Rules:

- **A setting is here because something reads it.** What is not finished is off, not shown with an excuse: website
  tracking, tracking numbers with their report, and number reputation are the feature `comms.number_marketing`
  (`number_marketing_off` from every route and action), off for everyone. When one of them is finished it gets a page
  here and its own answer to who pays for it.
- **Each thing is in one place.** Voicemail is in the inbox, blasts are the blast flow, the bill is company billing.
- **Everything saves itself**, through a record (`ctx.doc`): what was typed stays on screen, one save goes out at a time,
  and when somebody else saved first theirs is read and only what changed here is put on top. A record that is not
  complete says what is missing and waits (`valid`). There is no Save button and one place that says Saved.
- **Nothing here writes for the business.** An automatic text is empty, and off, until somebody writes it. Nothing
  answers a customer by itself (`resolveProjectCommsSettings`), and there is no AI button: every page is also an action
  the assistant has (`comms.settings.*`, `phone-settings.*`, `work.configuration.save`; `comms/settings-publication.ts`).
- A page fits its own width: small is the list, then the page; Escape and Back go one step at a time.
- Settings search reads these files (`v1/scripts/settings-search-index.mjs`): titles, groups, switches and rows, plus the
  words in a page's `find`.

Run `tests/comms-settings-browser.test.mjs`, `tests/phone-settings.test.ts`, `tests/comms-agent-actions.test.ts` and
`tests/settings-search-ranking.test.mjs` in `public/v1` for changes here.

## Texting rules

See [SMS compliance](sms-compliance.md) for STOP, consent and the opt-out line on a first text. Here: a conversation whose
customer replied STOP says so where the reply box would be and cannot be written to by text, and the line that will be
added to a first text is shown before it is sent and under the message afterwards.

## Calls

[Calls in Communications](communications-calls.md) covers Call lists, Manager view, one call and call scripts
(`comms/workspace.js`). The inbox shows a call with `CommunicationsWorkspace.mountCall`; the call itself is the call
panel, never drawn here.

## Addresses

`?tab=chat&chatFilter=<view>&chatChannel=<channel>&chatConversation=<id>`, `&communicationsView=lists|manager`, and in a
project `commsView` and `commsConversation`. `new` as the conversation is the new message being written; its draft is kept
for the browser session. Older names (`chat.center`, `open`, `unclaimed`, `overview`) still open the
right place.

## Tests

`tests/comms-kit-browser.test.mjs` (the pieces), the other `tests/comms-*.test.mjs`, `public/v1/tests/slots-browser.test.mjs`,
and `npm run test:comms` in `public/v1`.
