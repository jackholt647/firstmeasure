# Calls in Communications

Call lists, Manager view, one call and call scripts (GP-749). [Communications](communications-app.md) owns the header, the
tabs, the inbox and the settings window; this library draws what goes under them. The call itself (dialing, controls,
wrap-up) is the call panel: [global phone tray](global-phone-tray.md).

| File (`public/libraries/apps/comms/`) | What it is |
|---|---|
| `workspace.js` | the views, `Portal.CommunicationsWorkspace` |
| `call-views.css` | their look (`.fmcv-*`), laid out by the view's own width (container queries) |
| `communications-ui.js`, `communications.css` | what the views, the call panel and the phone tray share: words, dates, dialogs, `cssReady` |

## The contract

`Portal.CommunicationsWorkspace`. Nothing it draws has a header or a title.

| Call | What it draws |
|---|---|
| `mountView(root, 'lists', { departmentId, listId, entry, onContext })` | the lists, who is on the chosen one, and the toolbar slot |
| `mountView(root, 'manager', { departmentId, onContext, onCall })` | live calls, who waits, who is available, with Listen, Whisper, Barge in and Take over |
| `mountCall(root, { callId, projectId, onBack, onChange })` | one call for a conversation pane: outcome, follow up, recording, transcript, notes |
| `mountScripts(root, { onEditing, scriptId })` | call scripts, the same list and editor Templates has; `onEditing(true)` while one is open |
| `callBack({ call \| callId, projectId })` | opens the call panel for whoever that call was with |
| `resolveRoute(route)` | what an address opens: `{ view, inboxView?, entry? }`, older links included |
| `canManage()` | whether Manager view shows |

- A view's handle is `{ destroy, update(options), context(), refresh() }`. `context()` is what the assistant is told.
- `fm:comms:manager-changed` (window) says `canManage()` changed. An address can ask for Manager view before the person's
  phone status is known: `resolveRoute` answers `manager` until then, and the `communications` route handler is applied
  once more when it is.
- `onChange` on a call means its row in the inbox is out of date.
- An older `communicationsEntry` address opens that person on Call lists.

## Without FirstMate calling

`comms.voice` is a switch of its own, off by default. With it off everything here still works and nothing says that it is
off: Call shows the number to dial on the person's own phone, asks how it went and logs it. Only what needs our phone is
not there: automatic dialing and Manager view.

## Rules

- **Notes belong to the call they were typed on.** They save themselves, and choosing another call first saves the one left.
- **A follow up is a to-do** (`kind: follow_up`) due when the person picked; the planned one shows beside the outcome.
- **A change shows at once** and is then read again from the server. A refresh patches rows by id (`paint`, `paintRows`)
  and never redraws a list, moves the scroll or closes an open menu. Polls are `PlatformAttention.every`.
- **Rows, blocks and menus open and close the same way**, and not at all with reduced motion.
- The buttons over a list are the slot `comms.lists.toolbar` (handlers `comms.list_*`). Which list, and which department,
  are choices, not buttons.

## Work hours

Communications' settings (`comms/settings.js`, the `hours` part) edit a person's, a line's and the office's hours as a week of days, each with one or more spans picked with the
shared time input, plus closed dates. What is stored has not changed.

## Tests

`public/v1/tests/comms-call-views-browser.test.mjs` (page and stubbed API: `tests/helpers/comms-calls-page.mjs`),
`department-communications-browser.test.mjs` and `comms-settings-browser.test.mjs` in `public/v1`;
`tests/comms-loading-state-browser.test.mjs`, `tests/comms-call-scripts-embed.test.mjs` and
`tests/comms-chat-incremental-refresh.test.mjs`. The panel: `call-tray-browser`, `customer-call-default-browser`,
`customer-call-workspace-browser`, `call-assistance-browser`.
