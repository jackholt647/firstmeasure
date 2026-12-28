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
`preventDefault()`. Nothing is sent until the person presses Send. Automatic answers (`comms.auto_response`) leave
their draft in the conversation's own reply box.

A new thing a person can do here is also a published action the assistant can use
([global assistant](global-assistant.md), "Communications").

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
