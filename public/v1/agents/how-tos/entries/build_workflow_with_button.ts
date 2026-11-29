import type { HowToEntry } from "../types.js";

// Test mode (docs/architecture/edit-mode.md "Test mode", flows.md "Authoring from the assistant"), exercised in
// tests/flows-test-mode.test.ts.
export const buildWorkflowWithButton: HowToEntry = {
  id: "build_workflow_with_button",
  title: "Build a workflow and the button that opens it, in test mode",
  use_when: "The user asks for a new workflow, checklist or step-by-step process, or a button that starts one (\"add a roof check workflow with a button in the Ops header\").",
  keywords: ["workflow", "flow", "button", "test mode", "try it", "publish", "header", "toolbar", "menu", "slot", "checklist", "script", "process"],
  steps: [
    {
      title: "Know what it is and where it lives",
      detail: "What: the steps, questions and what happens at the end. Where: which app and which header, toolbar or menu, its label and icon. If the user did not say where, call slots_list (app filter, e.g. project.materials for the project window's Operations) and propose one place in a sentence, or ask. Who sees it and when it applies are the user's choices, never yours.",
      refs: { tools: ["assistant.slots_list"] }
    },
    {
      title: "Write the flow as a draft",
      detail: "assistant.flows_guide for today's block kinds and styles (with kind for one kind's fields). Build the COMPLETE schema_version 2 definition and save it with assistant.flows_save_draft (no flow_id for a new one). It returns flow_id and version; nobody else can play that version.",
      refs: { tools: ["assistant.flows_guide", "assistant.flows_save_draft"] }
    },
    {
      title: "Add the button in the test draft",
      detail: "assistant.slots_draft_item { slot, change: \"add\", label, icon, flow_id, after?: <item id> }. Problems come back as a list to fix (label length, a slot that takes no buttons). The button is in the user's own draft: only they see it, with a Test pill.",
      refs: { tools: ["assistant.slots_draft_item"] }
    },
    {
      title: "Take them to it",
      detail: "slots_draft_item returns show: call platform_navigate with show.platform_navigate ({ target: { app, project_id?, focus: { slot, item_id } } }) when it is there; it minimizes an open project window rather than closing it and points at the button. Otherwise it adds an Open chip; tell them where to look."
    },
    {
      title: "Let them try it, then ask",
      detail: "Say: \"I added the button and the workflow in test mode. Only you see it, marked Test. Try it out: it walks the whole workflow but changes nothing.\" A Test button starts a test run: every effect is a dry run and the run never counts. Then ask: \"Should I publish this and hook it up?\" Changes they ask for go into the same draft (flows_save_draft again; slots_draft_item restyle or move), then ask again."
    },
    {
      title: "Publish only on their yes",
      detail: "When their next message says yes, assistant.test_mode_publish { approval: <their words, quoted exactly> }. It is refused without a yes in that message, or if the draft changed in the same turn. The flow version and the button publish together as one changeset that records who approved it. assistant.test_mode_list shows what will publish; assistant.test_mode_discard throws the draft away.",
      refs: { tools: ["assistant.test_mode_publish", "assistant.test_mode_list", "assistant.test_mode_discard"] }
    }
  ],
  notes: [
    "Needs company settings access (manage_company_settings) for every step.",
    "A published flow changed with flows_save goes live at once; prefer flows_save_draft so the user tries it first.",
    "Never put a flow in the New menu with entry.new_menu: the New menu is a slot like any other."
  ]
};
