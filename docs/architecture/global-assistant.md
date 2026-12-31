# Global assistant architecture

The portal's global assistant is registered as `assistant` in
`public/v1/assistant/agent/definition.ts`. It uses the shared Responses loop in
`public/v1/agents/runtime.ts`, the same SQL-backed thread and run store as other
agents, and the published platform data/action tools in `agents/platform_tools.ts`.
`platform_search` discovers authorized resources and operations; `platform_describe`
returns typed contracts; read/list/invoke/resolve-binding operate through the
publication layer. A local tool list is a convenience, not a limit on app reach.
Each tool call refreshes the human principal and checks current permissions.

## Instruction layers

1. **Platform rules** are versioned source in the agent definition and shared
   runtime. They include tool use, confirmation, permission and memory rules.
2. **Platform-wide editable instructions** live in the platform configuration
   record `global_assistant_instructions`. The Company Settings page displays
   them to company administrators. Editing requires a platform session with
   `manage_company_settings` and a verified full internal admin identity.
3. **About your company** (GP-649; formerly "Organization instructions") is what
   the company says about itself, not a system prompt. It lives in
   `assistant_organization_instructions` (`instructions`, up to 50,000
   characters), keyed by organization; the settings API keeps the
   `custom_instructions` field name. On save the server stores a short
   `summary` (at most 600 characters; shorter text is its own summary) made by
   one `requestOpenAIResponse` call with usage purpose `about_company_summary`,
   and a cut-off of the text when that call fails (rows saved before GP-649 use
   the cut-off). Resaving the same text keeps the summary. Only the summary goes
   into the prompt, under "About the organization", as background; the
   `read_about_company` tool returns the full text when a question needs it. The
   summary is never sent to a browser. Company administrators edit the text in
   Settings › AI Agents.
4. **User interaction instructions** live in `assistant_profiles`, keyed by
   organization and user. A user edits only their own profile in Company
   Settings. They are loaded on every authenticated assistant turn.

The platform rules' working rules include the writing style: the assistant never
writes an em dash or an en dash (a comma, a colon or a new sentence instead;
GP-371), and the prompt text itself has none, since the model copies it. In an
agentic flow's conversation `finishReply` also turns any it still writes into a comma.

Platform rules take precedence over editable platform instructions, then
personal instructions and saved memories; "About the organization" is background,
never instructions.
Editable text is treated as preferences and cannot grant permissions or
override action gates. Admin or personal edits apply to the next turn; no
process cache is used.

## The assistant cannot be turned off

Setups, workflows and actions other apps start run through the assistant, so a
company cannot switch it off (GP-649). `normalizeAssistantSettings` always
returns `enabled: true` (a stored `false` is ignored) and there is no master
switch in Settings › AI Agents or in the assistant's own settings. A company
limits what it may do (`allow_actions`, `allow_notes`, `allow_messaging`) and
see (`data_scope`), and everything still follows each person's permissions.
Whether the app exists for an organization at all is the `apps.assistant`
platform flag. The notification and terminology assistants share these
settings and get no settings card of their own.

## Memory and history

`assistant_memories` stores up to 50 short, user-owned entries per organization.
The user can add, edit, delete or clear them and turn prompt use off without
deleting them. Memory is disabled for automatic runs. The agent's
`save_user_memory` tool is instructed to save only at the user's explicit
request and never store credentials or sensitive personal data. The owner can
ask the agent to forget an entry or manage it directly in Settings. Saved
memories are bounded and loaded into each prompt when enabled.

Conversation messages remain durable in `agent_messages`. The runtime replays
the most recent 40 messages, in chronological order. The assistant may search
older messages across only its caller's own threads with
`search_my_conversation_history`. This gives it retrieval across the replay
window without growing every prompt indefinitely. The user can inspect their
threads through the existing assistant API.

## Conversation scope (GP-331)

A conversation is kept at the scope of the thing it sets. A side chat, a project chat
or a stats view is the person's own; a conversation about one record or one
organization setting is that thing's, and everyone who may open the thing opens the
same thread and its history:

- an agentic flow about a document (Generate Proposal): one per document
  (`agentic-flow:<flow>:<document id>`), checked against the document's department
  access when it is handed out and again on every turn;
- an agentic flow about a project: one per project; about neither (an
  organization's setup, `documents_setup`): one for the organization;
- the organization's own settings: Materials settings (`materials-settings`) and the
  calculations editor (`material-calculations`, `labor-calculations`,
  `equipment-calculations`, `material-calculations:<topic>`, with its checklist).

Such a thread has no owner (`created_by_user_id` empty,
`assistant/shared-conversations.ts`): it is in nobody's list of side chats or
history search, and the route that hands out its id checks access to what it is
about. A person's own conversation for the same subject from before GP-331 becomes
the shared one the first time they open it, so its history stays. An agentic flow's
run (its step answers) stays each person's. Pick the scope of a new conversation
the same way: what does it set, and who shares that? The flow editor (`flow:<id>`),
form editor (`form:<id>`), CRM and Stats conversations are still per person.

**Opened again (agentic flows).** When the workspace opens an agentic flow's
conversation someone has written in (`reopen: true` on its first read, never on
the assistant's refreshes), and the agent has the last word and is not mid-turn,
the agent asks "How can I help you edit this?" (a document; "How can I help you
with this?" otherwise), `data.source: "agentic_flow_reopen"`. A reopen line nobody
answered is taken out and said again, so they never stack.

## API and UI

The assistant pulls up a flow with one generic tool, `flows_play` (flows.md,
"Playing a flow from the assistant"): the New appointment pop-up
(`appointment_new`, answers `type`, `project`, `date`, `time`), an appointment's
editor (`schedule_event` with `event_id`) or any workflow the person may run, with
answers filled in. It shows the `flow.play` widget in a panel; a flow its app plays
in its own window opens as that window. There is no bespoke booking render or
booking tool. Playing books and saves nothing: the person checks and confirms, and
what they choose comes back as the widget's selection (confirmed when they finish).
Scheduling's far-left **+ Appointment** button opens the same dialog. The public
lead form and this dialog share `libraries/appointment-booking/availability.js`.
Public embeds retain their credential-free form endpoints and contact intake;
staff booking uses the authenticated, CSRF-protected appointments API.

`/v1/assistant/organizations/:orgId/settings` remains the organization
settings route. The API adds `global-instructions`, `profile` and `memories`
routes under the same prefix. Profile and memory endpoints derive user identity
from the authenticated session; they accept no user-id selector. Mutations
require CSRF. The Company Settings AI Agents tab shows the platform and
organization settings to admins and personal settings and memory controls to
assistant users.

## Two ways to call the assistant in: the tray and the workspace

There are two standard ways to put the assistant on screen, both drawn by
`libraries/platform-assistant/platform-assistant.js` (GP-311):

- **The tray**: the top-bar assistant (`PlatformAssistant.open`, `openFull`), a
  window beside whatever app is open, which knows where the person is. Project
  windows and the CRM put the same assistant in their own trays
  (`mountProject`, `mountSurface`).
- **The workspace**: the conversation on one side with its composer under it,
  and the thing it works on on the other, in a modal, an app or anywhere.
  `PlatformAssistant.workspace(container, { side, content, chatWidth,
  widthKey, resizable, composer, chatOnSend, className, label })` draws the
  layout; its `mount(surfaceOptions)` puts the assistant in it (the same
  options as `mountSurface`), and `mountWorkspace(container, options)` does
  both. `side` is `left` (default) or `right`. The two sides are told apart by
  room, not a line; the one divider is invisible until hovered, drags, and
  remembers its width per person under `widthKey`. On a phone (900 px and
  narrower) one side shows at a time: `showChat(true|false)`, and sending shows
  the conversation unless `chatOnSend` is false. `setChatHidden` gives the
  content the whole width (the assistant is off, or the person closed it).
  Hosts keep their own header and tabs above it and never draw a second split.
  Ops configuration (conversation left), Operations settings and the flow script
  editor (conversation right) use it; the full-screen tray uses the same
  divider (`bindSplit`) and places its panel board the same way.

Run `tests/assistant-workspace-browser.test.mjs` for changes to the workspace.

## Portal window and app entry

The top-bar assistant and `portal.assistant` app use the same
`PlatformAssistant` instance, thread state, and `FirstMateWindows` controller.
Every message the tray (and the phone agent bar) sends carries where the person is as `ui_context` (GP-313):
`Portal.assistantContext.read()` in `portal/scripts/core.js` gives `surface: 'global'`, the open app and tab
(`app`, `tab`, `app_label`), the route's navigation keys (`route`: sub-tab, `project`, `contact`, ...), `projectId`
or `contactId` when that window is open, and `detail` from the open app's `Portal.assistantContext.set(appId, fn)`.
The server (`assistant/api.ts`) accepts any short `surface` id and keeps a host's own short fields (`formId`,
`flowId`, ...), dropping only long or nested values, and gives it to the model as untrusted navigation metadata.
The assistant starts as a right dock. The shared maximize control opens the
full workspace and activates the Assistant tab; Dock returns it to
the right. Close hides the assistant while preserving its conversation and draft.
The assistant has no minimize button. On phones the top bar opens it as the project window's agent bar
(`FirstMateAgentBar`, shared from `project-trays.js`): an embedded surface (`mountSurface`) on the person's
main conversation slides up from the bottom with the conversation folded above the input, and its Close ends a
voice conversation as the window's does. Elsewhere on phones its dock occupies the workspace width and uses the
same compact layout. Channels conversations and the assistant both use
`libraries/window-manager/window-manager.js`; the assistant no longer has a
separate fixed drawer implementation.

The app manifest exposes Assistant in the Apps launcher through
`apps.assistant`. Its default `portal.assistant` placement is `more` and
`app_placements` pinning moves it to the left sidebar. The assistant sidebar
opens a complete in-window settings view in docked, floating and full layouts.
Personalization and Memory belong to the signed-in user. Company administrators
also get Capabilities, Agents and Advanced tabs. These expose the assistant's
name, About your company, action and data switches, every registered
agent's common and advanced settings, and the platform-wide instructions
(editable only by a verified platform administrator). Saves use the existing
permission-checked assistant and agent APIs. No settings link leaves the
assistant window. Enable controls use accessible visual switches in the
assistant and the legacy AI Agents settings page.

The signed-in user's `left_column_agents` preference enables the desktop Agents mode in the
portal left column, alongside Apps, To Dos and Channels. All left-column tab and layout
preferences live in Company Settings > My Settings and use `/v1/platform/me/preferences`.
`left_column_auto_collapse` independently controls Apps, To Dos, Channels and
Agents. Unset modes retain the legacy compact behavior; explicit false keeps
that mode expanded even when an app requests a compact rail.
They do not alter organization capabilities or grant access to an app. The Agents tab reuses the same
conversation list and controls as the assistant window. Selecting a conversation
opens the full assistant workspace; docked and mobile layouts retain the compact
in-window conversation panel. The preference defaults off. In either full-screen
layout, the assistant's Float, Dock, Maximize and Close controls float at the upper
right while the conversation body uses the full workspace height.

The assistant header keeps the conversations toggle at left and the shared
Float, Maximize and Close window controls at right, with Close to the right of
Maximize. Conversation history is
a default-closed, toggleable left sidebar in desktop full view and an overlay in
docked, floating and mobile views. Full-screen mode keeps the conversations toggle
at the upper left and does not automatically open history. When conversations
are mounted in the global left column, that column retains its own visibility handling. The sidebar searches titles and the user's
own conversation messages, and owns new
conversation and assistant settings. The chat and settings panes use the same
assistant instance, so switching window modes preserves their state.

The composer accepts up to five files of 20 MB each through an authenticated
assistant upload route. Uploads are bound to the current user's conversation;
the send route rechecks both user ownership and thread binding. Supported
images and document types are passed to the current Responses turn as image
and file input parts. Audio attachments are transcribed first. Other formats,
including video, are stored and shown in history but their contents are not
analyzed by the model. Browser microphone dictation uses the same transcription
service and places recognized text into the composer for review before send.

## Main thread, agents and the dashboard

Each user has one **main thread** (`agent_threads.subject_id = 'main'`), created
on first `context` read inside a store transaction. Other personal threads are
**side chats**. The navigation lists the main thread, a collapsible **Agents**
section and a collapsible **Side chats** section; new side chat and settings are
in its header and search is at its bottom.

An **agent** is a personal scheduled task the assistant creates with
`create_agent` (also `list_agents`, `update_agent`, `delete_agent`,
`run_agent_now`). It is an `agent_schedules` row with `surface = 'assistant'`,
a short title, a summary and run instructions, plus its own thread
(`subject_id = 'agent:<schedule id>'`). That thread holds the configuration chat
(the API adds the current setup to each turn) and the history of runs, so runs
can compare with earlier ones. Schedules use the company timezone; recurring
agents may run at most every 15 minutes, and a user may have 20 active or paused
agents. Resuming or rescheduling does not replay missed occurrences.

Agent occurrences are queued as `assistant_agent` wakeup jobs. Every process
that serves the assistant API and has the OpenAI key runs a dedicated lane every
15 seconds (`ASSISTANT_AGENT_LANE_DISABLED=1` turns it off). The lane sweeps only
assistant agent schedules and drains only those jobs, so agents work where no
platform worker is installed; Channels need not be enabled and dormant Channels
wakeups are left alone. A platform worker, when installed, also runs these jobs.
Schedule and job claims are transactional, so replicas never duplicate an
occurrence. The recurring sweep evaluates cron minutes since each agent's last
run; revisit its cost before very large agent counts. A run executes in the agent thread as its creator through
`backgroundAuthContext`, so current permissions, capability and settings gates
still apply. The reply is appended to the creator's main thread with
`data.source = 'agent'`, its panels are pinned to the dashboard (replacing the
same agent's panel with the same key), the schedule records the last result,
and a push notification (`frontend_action.kind = 'open_assistant'`) opens the
main thread. Delivery is in-app and push; agents do not send SMS.

**Chat panels** are presentation containers created with `present_panel`. Each panel
has its own identity, title and optional stable replacement key, and contains one
to six widgets: bounded chart/metrics/table/text visualization specifications or
authorized references to registered platform widgets. `platform_show_widget`
is a convenience tool that presents a one-widget panel. Panels are UI; published
artifacts are digital objects consumed through providers, exports and bindings.
Neither a panel nor a widget publishes a domain record merely by being displayed.

Panel specifications are validated server-side; registered widget children use
the existing source authorization and agent restrictions. The browser renders
the widgets without executing model-authored HTML or scripts. Chat panels are
pinned to the per-user `assistant_dashboard_items` table (12 most recent).
Dashboard responses expose `panel`; the historical `artifact_json` SQL column
is retained for storage compatibility. Old `artifact` and `platform_widget`
message payloads remain readable. New tools and messages use `panel` with a
`widgets` array. In the full workspace panels sit beside the conversation, on
the right by default (the person can move them), with the composer under the
conversation and the hover-only divider between them, as in every workspace;
docked, hidden-side-view and narrow layouts render panels inline.
Settings → Agents lists, pauses, resumes, runs and
deletes a user's agents. Routes: `agents`, `agents/:id` (GET, PATCH, DELETE),
`agents/:id/run`, `dashboard` and `dashboard/:itemId` under the organization prefix.

## Reliability

Channels invitations to an assistant enqueue an immediate reply. Inviting one
into a two-person DM converts it to a group DM and clears its pair lookup key,
so future human-only DMs stay separate. Interactive DM and mention requests
start draining the durable `channel` queue on the serving process; they do not
depend on a separate worker being present. Queue claims still prevent duplicate
execution when a worker or another replica is also draining it.

The shared runtime stops after 16 rounds, 64 tool calls, or repeated identical
tool batches, whichever comes first. A conversation's 16th round has no tools: it
is for telling the person what was done and what is left, so work already saved
is never answered with "was stopped". Another limit records a failed run and
attempts the agent's revert hook. A run requiring `report_result` fails if the
model ends without it; in a conversation it is asked for once more on its own, and
the reply is kept. A "failed" said before work that then succeeded is out of date, so
it is asked for again the same way: saved work is never shown as failed or rolled
back. The assistant writes its reply in the same step as that call
(`loop.replyWithReport`), which ends the turn a round sooner; every other agent
reports first and replies next. Tool calls and outcomes are recorded in the message
trace. The assistant defaults to `gpt-6-luna` with medium reasoning effort;
`OPENAI_ASSISTANT_AGENT_MODEL` and `OPENAI_ASSISTANT_AGENT_EFFORT` can override
it operationally.

Verification: `npm run check`, `npm run test:assistant`,
`npm run test:assistant:frontend`, and `npm run test:publication` in
`public/v1`. Tests mock Responses and cover instruction loading, memory across
threads, memory opt-out, action permissions and loop stopping.

## Focused notification entry point

Notification settings uses `notification_assistant`, a focused declaration of the
same FirstMate assistant foundation. It shares the model, instruction layers,
settings adapter, durable conversation runtime and shared chat renderer. It exposes
only notification inspection/configuration plus `report_result`; the definition's
`platformTools: false` prevents the runtime from adding cross-app tools.

The default-on Notifications feature has thin authenticated routes under the
platform API so FirstMeasure-only accounts can use this focused conversation without
enabling expanded platform access or the full assistant app. Catalog and resource
checks still limit choices to enabled apps and authorized data. Threads are personal;
mutations require CSRF. Company assistant allow_actions and data settings remain in
effect. Read [notification declarations and configuration](notifications.md) for
matching, duplicate prevention, delivery authorization and the preference contract.

## Focused terminology entry point

Configuration → Terminology uses `terminology_assistant`, another focused declaration
of the same FirstMate foundation. It shares the model, instruction layers, settings,
personal durable threads and chat renderer. It exposes only `draft_terminology` and
`report_result`, with `platformTools: false` and `manage_company_settings` required.
The tool returns locale-specific editor drafts rather than changing configuration;
the administrator uses the normal Save action. See [terminology and language](terminology.md)
for the catalog, inheritance, public projections and validation contract.


## Private channel conversations

Channels' recap action calls `PlatformAssistant.openChannelConversation` and uses
exactly the global assistant drawer, composer, history, settings and window controls.
It opens docked beside Channels. The first opening sends a recap request privately;
later openings resume that channel's conversation. Follow-ups use the same assistant
runtime, provider configuration and permission-gated tools. No recap request or
answer is posted to the source channel. Explicit assistant mentions in a channel
continue to use the existing public participant workflow.

`POST /v1/assistant/organizations/:orgId/channels/:channelId/conversation` requires
both Assistant and Channels access and source membership. A transactional lookup
returns one personal `assistant` thread with subject `channel:<id>` per user/channel.
The assistant prepare hook refreshes source context on every turn through the
Channels domain's authorized readers, including audience filtering. A persisted
thread subject is carried separately from caller-supplied subjects so the generic
agent endpoint cannot bypass this check. Source access revoked after creation blocks
subsequent turns before model invocation. The user's existing private history stays
in their own assistant history.

The default snapshot includes up to 100 recent top-level messages, up to 30 replies
for each of the latest 10 threads, and attachment metadata. Text excerpts are capped
at 2,000 characters each and 60,000 total. The prompt states these bounds and treats
source content as untrusted data; file metadata is not treated as file content.
Deeper research uses the existing authorized platform tools.

Regression coverage includes `tests/channel-assistant-browser.test.mjs`, the Channels
workspace browser fixture, and the channel recap case in `tests/assistant-api.test.ts`.
Provider requests in these tests are mocked.


## GPT-Live voice conversations

The global composer has a Voice conversation button beside dictation. It starts
`gpt-live-1` over WebRTC, using the same server-side `env.openaiApiKey` as the
Responses agent. Authenticated, CSRF-protected session creation checks assistant
access, thread ownership, company settings and project/channel membership before
seeding a bounded recent history. Browser configuration cannot select another
model, instructions or tools. Provider credentials never reach the browser.

GPT-Live uses **client delegation**: its input/output transcript fragments and
delegation IDs drive serialized requests through the existing messages endpoint
with `intent: voice`. All business tools, permissions, memory, limits, thread
leases and required confirmations remain in the shared agent runtime. The voice
turn note treats spoken assistant text as context rather than evidence of a
completed action. Duplicate delegation events are ignored. Uncertain requests
are not automatically replayed. Backend results remain in the thread; live
captions and small talk are session-local. The browser is the sole delegation
owner; no sideband also executes tools.

Mute disables the microphone track. End voice, window close, settings or thread
changes stop capture and close the session. An authenticated close endpoint can
attach a server sideband as a fallback; its expiring HMAC ticket binds the provider
session to the user, organization and thread across web nodes. The browser ends
sessions at 20 minutes. Session starts have a per-user, per-process limit of six
per minute; this is not a fleet-wide billing quota. A task already submitted can
continue after interruption or end-call, which the UI states explicitly. Later
corrections are serialized as subsequent agent requests; this first implementation
does not cancel an already-running business operation or automatically retry it.

Official protocol references: [WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc),
[client delegation](https://developers.openai.com/api/docs/guides/live-delegation),
and [session controls](https://developers.openai.com/api/docs/guides/voice-server-controls).
Tests: `tests/assistant-voice-browser.test.mjs` and voice cases in
`tests/assistant-api.test.ts`. A synthetic microphone/provider verification is
recorded in ignored `output/assistant-live-20261002/`; it uses the existing
server credential without copying it locally.

Development delivery and verification: [GPT-Live voice rollout](../../deploy/digitalocean/development-assistant-live-20261002.md).


### Shared project surface and voice handshake follow-up (October 2)

`createAssistant` owns the common renderer, composer, settings, attachments,
dictation and voice controller. The global window and `mountProject` each create
an independent instance; the old `fmpa` project chat implementation is removed.
Project instances use the existing private project-conversation endpoint and its
persisted subject binding. They show project suggestions and project history,
with independent drafts and messages. The parent project shell still owns window
placement and controls. Tray hiding or removal ends capture; destroying an
instance releases its listeners, observers and refresh timer. Only one live voice
call is active across assistant instances.

The composer measures the placeholder against the available input width, falling
back to shorter text. Dictation and live voice have adjacent 32px-wide controls.
Empty inputs stay one line while typed messages retain multiline expansion.

Voice session validation must preserve SDP bytes, including the final CRLF.
Calling `trim()` caused OpenAI to return `invalid_offer` / SDP EOF, previously
masked as unavailable account access. The route now preserves the offer, and
connection errors no longer claim account ineligibility. A connected session
receives initial spoken commentary so the person hears confirmation.

Regression coverage: `assistant-project-browser.test.mjs`, the updated
`project-trays-browser.test.mjs`, and the voice API test asserting exact SDP
preservation. An isolated authenticated API fixture plus the actual browser UI
was exercised against GPT-Live using the existing remote credential; session
start, received audio and orderly close succeeded.

Delivery record: [Voice handshake and shared project UI](../../deploy/digitalocean/development-assistant-voice-project-20261002.md).


### Voice inside chat (October 2)

The shared assistant presents live speech as ordinary chat bubbles. Voice mode
replaces Dictate/Start Voice with Mute/Stop controls in the composer; Stop uses a
red square. The header indicator stays absolutely centered and scales fixed bars
from the received remote audio RMS, with a static reduced-motion alternative.
It owns a separate audio context and animation frame, both closed on hang-up.
Autoplay recovery is a chat-level play button rather than a separate voice panel.

Typing and file uploads remain available during voice. Typed requests share the
serialized delegation queue and the existing authenticated upload/messages APIs;
results return to GPT-Live through commentary. Submitted typed work may continue
after hanging up, like an already submitted spoken task. Chat draft and unused
attachments remain intact. Live transcripts are session-local; durable backend
turns retain the existing storage behavior. Live chat segments retain their place
relative to later typed messages during the mounted conversation.

The official [client delegation guidance](https://developers.openai.com/api/docs/guides/live-delegation)
directs typed input to the existing backend, with results returned as commentary.
No provider credentials, tool grants or backend operation implementations change.


### Widget view and voice cues (October 2)

Platform widget renders share the assistant's side panel with dashboard panels
in full view. Left is the default; the panel's side switch persists the preference.
The composer remains a sibling beneath both columns. Close widget view and narrow
layouts render widgets inline instead. Content widgets retain natural height;
inline previews cap at the larger of 600px/80vh and expand into the chat scroll,
without a nested preview scrollbar. Fill widgets use the available panel height
or a usable inline viewport. Hidden voice-backend messages retain widget renders.
Closing the side view disposes its mounts before inline replacements are created.

Voice-only Web Audio cues mark starting, connected and hang-up; a low-volume
connecting pulse ends on readiness, cancellation or failure. Capture stops
immediately on hang-up; the audio context closes after the short ending tone.


## Project tray session lifetime

The outer portal owns project assistant controllers, including their microphone, peer connection and audio context. Their existing renderer mounts in the project's document, so changing trays or minimizing a project changes presentation without stopping the call. Voice automatically pins the same renderer in a 100px bottom-right surface when the Agent tray is hidden; text conversations can be pinned manually. The current project, tab, tray and minimized state travel as bounded navigation metadata, never as instructions or authorization. The existing navigation presentation tool can show only a tray currently declared by the project surface.

On a phone (the window manager's `data-window-mobile`, else a 760px top-window media query) the Agent tray is not a full tray. Choosing its button in the trays footer bar (see [project content layout](project-content-layout.md#phone-trays)) lights that button in the organization's primary and secondary colours and slides the same renderer up from the bottom of the project content, just above the footer, as its input bar (composer with attach, dictation, voice and send) under a top edge in the same colours, over whichever app is showing. The conversation sits folded above the input behind a Conversation control; a request sent while it is folded shows Working and unfolds when the answer arrives (the assistant reports turns through the surface's optional `onTurn` hook, which nothing else passes). Tapping the Agent button again, Close or Escape puts it away, sliding down and fading with its content in place; a live call then pins as above. Desktop is unchanged. Test: `tests/project-agent-mobile-browser.test.mjs`.

Closing a project with an active call offers End voice agent or Transfer to global voice agent. Ending uses the normal microphone cleanup and hang-up cue. Transfer preserves the same thread and live connection, moves its renderer to the outer assistant window, and changes the owned thread subject from `project:<id>` to `transferred-project:<id>` through a CSRF- and ownership-checked endpoint. The transferred subject supplies global context with explicit provenance and no default project; later project opens get a new project-scoped conversation. Transfer is rejected while an agent action is working. The originating project iframe may then be removed without terminating the transferred call.

## Moving a conversation (GP-559)

The conversation goes where the person goes. The portal's assistant (the tray), a project window's Agent tray and a
contact window's Agent can each hold any of the person's own conversations, in both directions: portal → project or
contact, project or contact → portal, and project → another project. "Open Kevin's project and add a Malarkey
shingle on Ops" continues the same thread in that project's Agent tray, where the agent keeps working.

- **A thread keeps its home.** Its subject does not change when it moves: the main thread stays the main thread and a
  side chat stays a side chat. Only a project's own conversation (`project:<id>`) changes when it leaves its project:
  it becomes `transferred-project:<id>`, exactly as the voice transfer always did, so that project's window starts a
  conversation of its own next time. Conversations tied to a workspace (CRM, Stats, flows, agentic flows, channels,
  settings) and shared ones (no owner) do not move.
- **Where it is open is read on every turn.** A project surface sends `ui_context.surface: 'project'` and
  `projectId`, a contact window `surface: 'contact'` and `contactId`. `conversationPlaceContext`
  (`assistant/project-context.ts`) adds that project's context ("this project", its data and scope) when the thread
  is not that project's own, and the contact's ("this contact") in a contact window. The place is untrusted UI
  metadata, so it grants nothing: the person's access to that project (`view_projects|manage_projects`) or contact
  (`view_contacts` and its branches) is checked there, every turn, and a place they cannot open adds nothing. The
  tools are the same on every surface; going somewhere never takes one away.
- **Who moves it.** The agent, with `move_conversation` `{ to: 'project', project_id } | { to: 'contact', contact_id }
  | { to: 'portal' }` (`assistant/thread-move.ts`), in the same reply as the `platform_navigate` route that takes the
  person there, and then keeps doing what was asked; or the page, with
  `POST /v1/assistant/organizations/:orgId/threads/:threadId/move` (`AssistantAPI.moveThread`). Both go through
  `moveConversation`: the person's own conversation only, refused while a turn is working (the agent's own turn
  excepted), and the target checked as above. `transfer-global` stays as the voice call's move to the portal.
- **On the page.** The reply carries a `conversation_move` render. After its route has played (and only if it
  arrived), the surface that answered calls `PlatformAssistant.carryConversation(threadId, place, from)`: a surface
  already showing that place takes the thread (`hold`), otherwise the place is opened with its Agent (the navigator
  opens the project's `agent` tray; a contact opens with `layout.tray: 'agent'`) and its Agent takes the thread as it
  mounts. Only then does the surface it came from let go: the portal's tray closes, and a project tray goes back to
  its own conversation (`release`). Back to the portal opens the tray docked beside the page, never full screen. A
  call keeps its own way across (Transfer to global voice agent).

Run `public/v1/tests/project-trays-api.test.ts` and `public/v1/tests/assistant-thread-move-browser.test.mjs` for
changes here.

## Forms

Website forms are built and edited with the assistant's `forms_*` tools from any
conversation, and shown through the `forms.preview` and `forms.submissions`
widgets. The form editor's AI tab uses `PlatformAssistant.mountSurface` in a
private `form:<id>` conversation; its context names the form and states that the
preview is already beside the chat. See [forms](forms.md).

## CRM

In the CRM the assistant is the docked one beside the tab; the tab has no AI chip or bar
of its own (GP-362). The `crm_*` tools (fields, views, rows, statistics, show, save) are
available in every conversation; `crm_show` changes the tab only from the private `crm`
conversation, which nothing opens since that bar was removed, so elsewhere the assistant
saves the view with `crm_save_view`. See [CRM](crm.md#the-assistant).

## Communications

There is no assistant inside the Communications app: the page's assistant is told what is open and does the work
(GP-748). Three layers, `public/v1/comms/`:

- **Published actions** (`agent-publication.ts`) for everything that changes a record: `comms.conversation.assign`,
  `unassign`, `resolve`, `reopen`, `snooze`, `unsnooze`, `markRead`; `comms.callList.queue`, `create`, `rename`, `add`,
  `remove`, `reschedule`; `comms.call.log`; `chat.conversation.read` and `close`. Each goes through the writer the app
  uses, as the person. None sends or dials.
- **Two tools that work on the person's screen** (`assistant.ts`), which push a render the page plays as the reply
  arrives (`libraries/platform-assistant/comms-renders.js`): `comms_write_in_reply_box` and `comms_open_call`. A second
  draft in one reply takes the first one's place. The person presses Send or Call.
- **The prompt section** (`commsInstructions`): a message is written only when the person asked for one; nothing is
  suggested unasked; sending needs a yes to the exact words.

**The draft event.** The page offers a draft as a cancelable `CustomEvent` `fm:comms:draft` on the window the person is
looking at: the project window in front, otherwise the portal. A reply box **takes it with `event.preventDefault()`**;
one that is not showing that conversation leaves it alone. `detail` is `{ conversation_id, project_id?, channel,
subject?, text }` for a reply and `{ to, project_id?, contact_id?, channel, subject?, text }` for a new message, with
`channel` one of `sms`, `email`, `webchat`. When nobody takes it, the navigator opens the conversation
(`chatConversation`, or the project's Comms tab) and the draft is offered again every 150 ms for 3 s, so a reply box
that is still loading only has to listen once it is ready. A draft nobody took is shown under the reply to copy.

**What the next turn hears.** `ui_context.comms_draft` is `placed` or `not_placed` (`comms_draft_for` says for whom),
`ui_context.comms_call` is `opened` or `not_opened` (`comms_call_to`). There is no channel back inside a turn.

**What the app says is open** needs no schema: `Portal.assistantContext.set('chat', …)` gives up to 16 short values,
sent as `ui_context.detail`. The prompt and the suggested questions read `conversation_id`, `conversation_channel`
(`sms`, `email`, `webchat`, `call`), `conversation_with`, `conversation_project_id`, `conversation_status` and
`reply_box_has_text` (`true`).

**Automatic drafting** (`comms.auto_response`, off by default) is separate: its draft comes with its conversation as
`pending_draft` (`{ id, text, subject, created_at }`, `pending-draft.ts`) until someone sends or dismisses it or a later
reply goes out.

Tests: `tests/comms-agent-actions.test.ts`, `tests/comms-assistant.test.ts` in `public/v1`, and
`tests/comms-renders-browser.test.mjs`.

## Stats

Stats is part of the global assistant (GP-312); there is no separate stats agent to hand over to. Every conversation
has the stats tools (`stats/assistant.ts`): `run_stats_queries`, `get_stats_schema`, `render_widget`, `list_views`,
`read_view`, `save_view`, `add_widget_to_view`, `create_view_from_preset` and `delete_view`. Reads need `view_stats`, dashboard
edits `manage_stats`; all of them are off when the company turns off the assistant's stats access
(`data_scope.stats`), and all but `run_stats_queries` are off with the Stats Agent feature (`platform.stats_agent`). A
failed run puts every dashboard it changed back. So from any page "build me a stat and send it to the stats page" is
`render_widget` (the chart in the chat), `add_widget_to_view` (onto a dashboard) and a `suggest_navigation` button to
the Stats tab.

`render_widget` runs the dashboard widget's metrics on the server and adds an ordinary panel to the reply
(`data.renders[]`: `{ type: "panel", title, widgets: [{ type: "visualization", kind, ...,
stats_widget: { widget, data } }] }`): a `kpi` becomes `metrics`, `line`/`bar`/`donut` keep their kind (`funnel` draws as
`bar`), and `table`/`leaderboard` become `table`, with money in dollars. The chat, the full-screen board and the Stats
page all draw it. `stats_widget` is the dashboard widget and its rows, for the Stats page's own renderer and for
adding the same widget to a view.

What the stats can answer is whatever the warehouse holds (GP-538, `stats/README.md`): projects, the activity log
and every record kind (schedule events and who was on them, crews and subcontractors included, payments, invoices,
expenses, documents, labor, materials, time clock, payroll, to-dos, stages, calls, messages, photos, contacts, reviews),
over any period (rolling windows, ranges, offsets for comparisons). The prompt tells the assistant to decline a stat
only when no source holds the data, and gives it each source's row count and date range, so "nothing this period" is
answered with the period that has data, never "the warehouse has no projects".

The Stats tab's conversation is the person's private `stats:<viewId>` conversation (`stats` with no view open):
`POST /v1/stats/organizations/:orgId/conversation { view_id }` gives `{ thread, subject }` (`view_stats`, and the
Stats Agent `platform.stats_agent` or the assistant app), opened with a question asking which stat they want, with
suggested replies. This conversation is the Stats Agent, a feature of Stats: reading and sending in it
(`conversationAuth` in `assistant/api.ts`) needs `view_stats` and the Stats Agent, or the assistant as for every
conversation. Where the company-wide assistant is off it runs with the stats tools, `platform_navigate` (pointing)
and `tutorial_go` only (the assistant definition's `allowTool`, GP-326). Its prompt section is
what the old analyst's system prompt said: the analyst role, the view in focus and its widgets, the warehouse's sync
state and the stats manifest (`stats/agent/manifest.ts`). Elsewhere the assistant has only a short stats section; the
metric DSL and the fields are in its manifest. The tab sends `ui_context` `{ surface: "stats", view_id }`
(`highlighted_widgets: "<id>,<id>"` is understood too, though the tab has no way to highlight widgets yet).

The Stats tab (`libraries/apps/stats/app.js`) draws that conversation in the standard workspace
(`PlatformAssistant.workspace`, conversation left, dashboard right, GP-311); it no longer has a chat of its own.
After each turn it reads the views and their numbers again. Its toolbar button shows and hides the conversation (on
a phone it switches between the two). The conversation is per person, so the old shared conversation links,
history list and Markdown export are gone.

The old `stats` agent (`stats/agent/definition.ts`) stays registered, with the same tools and its own
`{ widget, data }` render shape, so old `stats_thread_*` conversations stay readable through
`/v1/stats/.../agent/threads`. Nothing in the app opens them any more: retire both when nobody needs them.

## Materials settings

Materials settings (the gear on a project's Materials tab, and Settings › Materials;
`libraries/apps/materials/settings.js`) put the assistant on the right of every
sub-tab in the standard workspace (`PlatformAssistant.workspace`), in the organization's
`materials-settings` conversation (one for everyone, Conversation scope above) (`POST /v1/materials/organizations/:orgId/settings/conversation`,
`materials/settings-assistant.ts`). Its context names the sub-tabs and says the
settings are already on screen; the page context carries the open sub-tab. After
a turn the open panels reload. It can be collapsed.

## Material calculations

Since GP-374 the editor is the agentic flow `ops_configuration` played by the agentic flow player, in the flow's
conversation (`agentic-flow:ops_configuration`); see [flows](flows.md), "The Ops configuration editor as an agentic
flow". The tools, the typing out and the checklist below are unchanged; the per-list conversations and the
`/calculations/conversation` route remain for older links.

The material calculations editor (`libraries/apps/materials/calculations-editor.js`, GP-296) shows the
organization's measurement defaults full screen: the lines in collapsible categories on the right, in plain English
with their formula as math on click, and the assistant on the left with no border between them, in the standard
workspace (`PlatformAssistant.workspace`, side `left`), in the organization's `material-calculations` conversation
(`POST /v1/materials/organizations/:orgId/calculations/conversation`, `materials/calculations-assistant.ts`). A new
conversation starts with an assistant message saying these are the defaults, asking which shingle brands they use
and offering to turn an attached material sheet into rules. The `material_calculations_*` tools (read, save one
line, remove one line, roof waste, price book products) are the assistant's in every conversation and need
`manage_company_settings`. Each edit is one revision-checked save, so while a turn runs the editor reads the
defaults again, scrolls each changed line into a comfortable view and types it out. `ui_context.surface` is
`material_calculations`, with the lists on screen and the open line as `tab` (`lists:m,l line:m:shingles`).
The same editor covers the default work order's labor (roofing work items on or off, each sized by the roofing work
schema) and equipment (the dumpster's name and sizes): `open({ orgId, lists, focus })` shows any combination of
materials, labor and equipment side by side, and `focus` picks the conversation and its opening message
(`material-calculations`, `labor-calculations`, `equipment-calculations`). Their tools are
`calculations_labor_save` and `calculations_equipment_save` (on/off, the dumpster), `calculations_labor_formula`
(one labor item's own formula, or back to the standard sizing) and `calculations_equipment_item` /
`calculations_equipment_remove` (equipment by formula).

**Setup checklist (GP-308).** Each of the organization's editor conversations (`material-calculations`,
`labor-calculations`, `equipment-calculations`; not a launched `material-calculations:<topic>`, which has its own
purpose) keeps a hidden checklist of what to go through: materials (shingles, starter, hip and ridge cap, drip edge,
ice and water, underlayment, valley metal, flashing, ventilation, nails, accessories, low slope, the roof's waste), then
labor (switch to it, say how each item is sized, ask what the crew does differently), then equipment (the dumpster's
sizes, anything else they bring), starting on the conversation's own list. Roofs only. The default is
`DEFAULT_CALCULATIONS_CHECKLIST` in `materials/calculations-checklist.ts`: it is the assistant's way of working, like its
prompt, not an organization default. The state (each item pending, done or skipped, with a short note, in the current
order) is stored in the agents database beside the conversation (`agent_meta`, key `calculations_checklist:<thread id>`),
seeded when the conversation opens (or reopens afresh) and on first use for older ones, and reached only through the
organization's thread (GP-331: one checklist for everyone, as there is one set of defaults). It is never shown in the editor: the per-turn prompt lists the next item, the rest in order and
what is done or skipped, and `material_calculations_checklist` (`manage_company_settings`) marks, notes, reopens, adds
and reorders items; the prompt has the assistant update it with each change and then ask about the next item.

**Answers to tap and the message box (GP-310).** An opening's question (`OPENINGS`: the materials one asks for the
shingle brand, GAF, Owens Corning, CertainTeed or Malarkey) stores `suggested_replies` and a `composer_placeholder`
("Or type any other brand...") in its message data. The assistant does the same for each later question with
`calculations_reply_options` (`manage_company_settings`, no write), which puts a `reply_options` render on its reply.
The drawer shows them only while that message is the last one: the replies above the composer, and the placeholder in
place of its own ("Ask about anything in your workspace...") until the person sends or the next reply arrives.

**Scope-of-work variants (GP-298).** The editor has tabs, Materials and Workflow (the questions a job is asked and
which categories each answer uses, `calculations-workflow.js`, editable by hand). The variant tools
(`materials/scope-variants-assistant.ts`: `material_calculations_variants_read`, `_workflow_save`, `_group_save`,
`_group_remove`, `_copy_group`, `_labor_group`, `_show`, `_workflow_preview`) build them; the shared prompt says the
feature exists and is offered, never set up unasked, when lists should vary by kind of roof. The assistant picks which
categories a request is about from their plain-English tags. `_show` and every variant edit add a
`material_calculations_view` render (`tab`, `groups`, `lists`); the editor follows it at the end of the turn
(`onReply`) and switches to Workflow as soon as the questions change. **Launch parameters:** `open({ launch })` and the
conversation route's body `{ launch: { lists, tab, groups, topic, context, opening } }` open the editor on a tab with
categories brought up; a `topic` gets the organization's conversation `material-calculations:<topic>`, opened with
`opening`, whose assistant context carries `context` (an upsell's "we are setting up roof-type variants").

## Widget-owned presentation (October 6)

Assistant panel hosts provide layout without a visible card, padding, duplicate title or timestamp. Registered widgets own their visual card and header. The host supplies an accessible X outside the content by default in side and inline views, reserving a narrow close gutter on small screens. Inline dismissal leaves a chip that reopens the panel; dashboard close uses the existing dashboard removal. Text, tables and charts own their visualization card and title. Inline Expand is hidden when widget content already fits its preview.

## Widget refresh and visible instances (October 6)

Each runtime mount has a stable presentation instance id. Assistant text and delegated voice turns include a bounded snapshot of currently displayed mounts across the page. Closed, removed and hidden mounts are absent. This snapshot is untrusted UI context; `platform_visible_widgets` filters it through current widget/source authorization, and `platform_refresh_widget` rechecks the selected reference before queuing a targeted refresh. Shared instructions tell agents to refresh affected visible instances after mutations. `platform_show_widget` defaults to refreshing a matching visible reference; `new_instance:true` permits an explicitly requested additional instance.

Renderers may return `refresh({loadData,context,reference})` alongside their existing lifecycle methods. The host calls that hook; without it, refresh saves available serialized state and fully reloads the mount. Composite widgets delegate refresh to their children. Inline message updates retain mounted widget nodes so refresh can preserve controls and animate data changes. The shared keyed reconciliation helper animates inserted/moved rows and changed values, respecting reduced motion. See [the refresh coverage and verified development rollout](../../deploy/digitalocean/development-widget-refresh-20261006.md).

## Asking with a picker widget (October 7)

Picker widgets declare a selection contract. The assistant shows one with `platform_show_widget` and a `prompt`, and reads the answer from the displayed-instance snapshot (`selection`, `selection_confirmed`) through `platform_visible_widgets`. Confirming inside a widget in the assistant sends the next turn without touching the composer draft. A selection is untrusted UI context like the rest of the snapshot. See [platform widgets](platform-widgets.md#selection-widgets-that-answer-a-question).

## Large view (December 7)

The assistant docked beside an app or in a window's tab (an embedded agent such as the Ops tab's) is narrow. Its **large
view** is a modal over the page (`fma-large`, in the drawer's own document, so a project window's agent opens over that
window): the same conversation on the left and what the assistant built on the right. The conversation is the drawer
itself, moved in and moved back (`moveTo` while it is open only changes where it goes back to), so a draft, a turn in
progress and a voice call carry on, and the conversation goes on docked afterwards. It is an agentic workflow (GP-604): drawn in the workflow library's frame
(`.fmaf`, whose styles `FirstMateAgenticFlow.styles()` in `flows/agentic.js` puts on the page) with its body the
workspace (`PlatformAssistant.workspace`), so it looks and moves as every agentic workflow does: FirstMate Assistant top
left, the things the conversation has shown (up to six, newest last) as the widget chips, X top right, no line under the
header or between the sides. With nothing shown the conversation sits alone and centred; when something is shown it
slides left and that opens on the right. Do not give it a look of its own. X and Escape put it back where it was.
The page's docked assistant has window controls there instead of the X alone (GP-678): dock, float, fill the content area,
minimize and close, in [assistant dock](assistant-dock.md) "In its own window".

- **What opens in it.** A `preview` render (`{ type: "preview", kind: "flow", flow_id, version, title, test }`), which
  `flows_save_draft` adds to its reply once per flow, draws a card in the chat ("I have a preview. Do you want to view
  it?"); a tap opens the large view on that workflow in the flow editor, saving with `test_draft: true` on the flows API
  (`saveFlowInTestDraft` in `flows/authoring.ts`: an unpublished version that the person's test draft then points at, so
  editing never publishes; an editor without the `testDraft` flag opens read-only). Any panel (a form's preview, a
  chart) has an expand button inline; in the large view panels are chips that show it on the right. A reply that
  builds or changes something while it is open shows that, unless the editor has unsaved changes.
- **Reaching it again.** Cards further up the chat reopen it on what they show. The **Full Screen** pill (primary
  colour, `data-fma-large-open`) is always there in the docked view: at the end of the tab's suggested questions, beside
  More, when they show, otherwise in its own row above the composer. It opens on the newest thing shown, or an empty
  right side. It is not drawn in the large view, the full workspace, a workflow surface or a host's own workspace.
- **Not docked.** The classic window and a phone's full-width tray are never moved into it: there a workflow's card opens
  the flow editor in its own window, saving into the same test draft.
- **Layout.** 900px and narrower: what was built is on top and the conversation under it.

Run `tests/assistant-large-view-browser.test.mjs` and `tests/flows-test-mode.test.ts` for changes here.


### As a page (December 29)

`mountSurface(container, { page: { tabs, onConversations } })` draws the large view inside `container` as the page
itself (GP-770, the CRM's assistant view): the same workspace, chips, panels and flow editor, with no window, header, X,
Escape or Full Screen, and always open. It starts a new conversation. The question and the message box sit in the
middle with the starter questions under the box (over it when the page is under 820px wide); the box glides down when
something is sent. `tabs` is an element of the host's header the chips are drawn in; the open one's × gives the
conversation the page back. A widget gets a bit under half; one whose catalog entry says `sizing.room: "wide"`, or a
workflow, gets most of the page. Each of the two keeps the width the person drags it to. Host buttons call
`newConversation()` (false while a reply is being written: mount another surface, the reply finishes in its own
conversation), `toggleConversations()` and `focusInput()`. `tests/assistant-page-browser.test.mjs`.

What it says there is `assistant/page-view.ts`. The widgets the person may be shown are in its prompt (`widgetMenu` in
`agents/platform_tools.ts`, read from the catalog and filtered by access each turn), so it shows the real one at once: a
new widget with the `assistant` surface is offered by itself. Never list widgets there by hand.

## Suggested replies on every question (GP-553)

Every agent's conversation with a person can offer answers to tap. The runtime (`agents/runtime.ts`) gives each thread turn with a signed-in person the shared `suggest_replies` tool and its rule (`agents/reply-options.ts`), whatever the agent's own tools, `platformTools` or `allowTool` say: when a reply asks the person to choose between a few answers, the agent calls it with 2 to 4 of them. It pushes the one `reply_options` render (GP-310) that agentic flows (`agentic_flow_reply_options`) and canned answers push with `replyOptions`, and the chat draws it as chips above the composer. Turns whose reply is posted as plain text (team channels, a personal agent's scheduled run) pass `suggestedReplies: false`. Run `tests/suggested-replies.test.ts` for changes here.

## How-to index

The shared platform tools include `platform_how_to_search` and
`platform_how_to_read`. They serve source-controlled recipes for multi-step
business tasks; the shared prompt lists only their ids and titles. A how-to is
not an instruction layer and grants nothing. See [agent how-to index](agent-how-to-index.md).

## Lean answers

A turn is slow for each step it takes and for each long answer it reads. So a target without an `organizationId` is this
company's, `platform_search` finds every word in any order, reading a how-to brings the input of all it calls
(`operations`), and `agents/lean.ts` leaves record keeping (repeated snapshots, source ids, empty text) out of the answers
named there. The page and the API still get everything; a fact a person could ask about is never left out.
A person's name is enough: `search_platform` finds the company's people, crews and outside companies (type `person`, with
the `ref` an action takes) as the person asking may see them, and a navigation place that is a person takes the name.

## Driving the screen

`platform_navigate` takes the person somewhere, visibly: an app from the left column, a project, its tab or tray,
or a button pointed out with a spotlight. The page plays it with `window.PlatformNavigator` when the reply
arrives, highlighting each click before it happens and minimizing (never closing) a project window in the way.
Each turn carries `ui_context.navigation` (where the person is, their apps, the open project's tabs and trays, and
how the last navigation ended). The shared prompt says when to answer directly, show a widget or drive the UI. See
[agent navigation](agent-navigation.md).
