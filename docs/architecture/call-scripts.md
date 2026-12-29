# Call scripts

Decided 2026-12-21: a call script is a **workflow**: the same versioned record, list and editor as
Templates › Workflows, marked as a call script. Communications › Call scripts is Templates'
workflows list and editor showing only call scripts; Templates › Workflows shows them too, with their kind on the card
(GP-753, [one editor](flows.md#one-editor)), and the same script is the same editor from either.
Nothing on the Call scripts page calls them workflows. A change to the workflow list or editor
changes both pages, because both run the same code (`apps/documents/studio.js`).

A script plays as cards in one scroll unless it says otherwise (`layout`; [layouts](flows.md#layouts)): the line to
say, what to ask, forks that open the card an answer leads to, and every card behind it a touch away.

## Where things are

- **Record.** A document workflow asset (`documents/storage.ts`, `docwfl_…`) with
  `purpose: "call_script"`, set when it is made and never changed. `listDocumentWorkflows` lists
  document workflows unless asked for `purpose: "call_script"`, so every existing list (the catalog, library copies, notifications, the assistant's workflow tools) leaves call scripts out.
- **Routes.** The ordinary workflow routes (`/v1/documents/organizations/:orgId/workflows…`, with
  `?purpose=call_script` on the list). A call script belongs to Communications, not the Documents
  app: the documents plugin's gate lets its routes (and `catalog?purpose=call_script`, which the
  editor reads) through for any signed-in member, and each write needs `canEditFlows` (company
  settings or communications access) instead of Documents' workflow authoring. The list answers
  `can_edit`.
- **Page.** `apps/comms/workspace.js` mounts the `documents.studio` app with
  `params.embed = { collection: "call_script" }` in its own `[data-scripts]` host. The studio then
  shows only its workflows list and editor, without its header, sections or route; the list's
  New script button sits beside its search; the editor's Fields offer only what a call can ask.
- **What calls play.** Calls, call lists, the CRM worklist and automations play flows of kind
  `call` (see [flows](flows.md), "The call surface"). Publishing a call script (create with a
  definition, publish, rename) compiles its published version into that flow under the workflow's
  own id (`comms/calls/script-workflows.ts`, `compileCallScript`, pure): each page a step in page
  order, text elements `say` lines and fields `ask` blocks, read top to bottom; the last page ends
  the script. Kinds a call cannot ask (signature, payment, media…) are left out. Archiving a call
  script archives its flow; restoring it restores it. The flow is output: edit the call script.
- **Branches and outcomes.** A script may branch (GP-753): an answer that goes somewhere compiles to a `choice` block's
  `to` or `outcome`, a rule about one answer to a branch of the step's `next`, the script's outcomes to the flow's. A
  rule about anything else is left out of the call, which goes on as it would without it. A script that says none of
  this plays its pages in order and the person picks the outcome at wrap-up.
- **Older scripts.** A `call` flow that no call script compiled (made in the flow editor before
  this) becomes a call script the first time someone who may edit them opens Call scripts, or opens it from Templates
  (`FMWorkflowEditor.convertCallFlow`, its branches and outcomes included): same id when
  the id is already a valid workflow id, so lists and rules naming it keep working; otherwise the
  old flow is archived. One with a rule a workflow page cannot say stays a flow and opens in the flow editor.
- **Default call scripts (GP-705).** A config library `document_workflow` entry with
  `purpose: "call_script"` (and `seeding: "on_request"`, the only seeding a call script may have)
  is a default call script: `wfl_call_new_lead` (New lead call) and `wfl_call_customer_welcome`
  (Customer welcome call). Nothing copies one into every organization. Templates › Workflows › New and an empty list of scripts
  offer them (`GET …/workflows/library?starts=1`, `callScriptStarts`): starting from one makes the organization's own copy; a sandbox configuration
  asks for them with the setup step `sandbox.communications.seedCallScripts` (`ids` to pick some),
  which runs `ensureLibraryCallScripts` (`documents/library-copies.ts`): a missing copy is made
  and published as the owner (so its call flow is compiled), an untouched one follows the
  library, an edited one is kept. Copies already there follow the library too, when the list of workflows is read by
  somebody who may edit scripts (`followLibraryCallScripts`): untouched, with no draft and not archived. Edit their words with `tools/config-library/cli.mjs`.

## Writing a script with the agent (GP-706)

- **New script has no dialog.** It makes a blank call script named "Untitled script" (`metadata.untitled: true`) and
  opens it in its workspace: the agentic flow `call_script_edit` (config library `flow_template/call_script_edit`,
  subject `call_script`, one conversation per script), the conversation on the left and the script's editor as its
  host widget `script` (`apps/documents/studio.js`). Without the assistant it opens the editor alone.
- **The conversation is data.** The flow's opening line asks what to call the script; its steps say to name it, ask what
  the call is for, write it, and tell the person to publish. `comms/calls/script-agent.ts` only says a named script's
  opening line and what the agent knows each turn.
- **Tools** (in the workspace only): `call_script_read` (pages of `{ say }` and `{ ask, answer, options?, required? }`
  lines), `call_script_rename` (clears `untitled`, recompiles the call flow's name) and `call_script_write` (replaces the
  pages). Naming the script by hand in the editor also clears `untitled`.
- **Draft.** What is being edited is the workflow's `draft` until it is published: the editor saves `{ definition }` a
  moment after each change and before each message to the agent; the agent's changes are
  saved as `{ definition }` too (a draft from before GP-746 may hold `{ pages }`, which the editor reads). Publishing clears it. The agent never
  publishes: calls play a script only after the person presses Publish.

Tests: `tests/call-script-workflows.test.ts`.
