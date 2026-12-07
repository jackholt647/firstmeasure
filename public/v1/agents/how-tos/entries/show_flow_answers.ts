import type { HowToEntry } from "../types.js";

// Reading a finished flow run back (docs/architecture/flows.md "Reading a run back"), exercised in
// tests/flow-run-readback.test.ts.
export const showFlowAnswers: HowToEntry = {
  id: "show_flow_answers",
  title: "Show what was answered in a finished workflow",
  use_when: "The user wants a button or a tile that shows the answers of a finished workflow (\"a View dispo button on the visit\", \"show the disposition on the job\"), or asks what someone answered in one",
  keywords: ["dispo", "disposition", "answers", "outcome", "finished", "completed", "run", "read back", "view", "visit", "workflow", "form", "results"],
  steps: [
    {
      title: "Read it yourself",
      detail: "platform_read flows.run_readback with args { run_id } for one run, or { flow_id, event_id? } on a project target for that flow's latest finished run about the project (event_id: one visit of it), or { flow_id, contact_id } on an organization target. It answers who ran it, when, the outcome and the answers step by step, or null when there is none yet. Only runs the person may see come back.",
      refs: { data: ["flows.run_readback"], tools: ["platform_read"] }
    },
    {
      title: "Or add a button that opens it",
      detail: "assistant.slots_list for the place, then assistant.slots_draft_item { slot, change: \"add\", label (\"View dispo\"), icon, flow_id, opens: \"answers\" } (an item naming the handler flows.run_view with input { flow_id }). The button opens the latest finished run of that flow about the slot's visit, project or contact, read-only: a bottom tray on a phone, a window on a computer. It is in the user's test draft until they say to publish (build_workflow_with_button, last two steps).",
      refs: { tools: ["assistant.slots_list", "assistant.slots_draft_item"] }
    },
    {
      title: "Or put it on the Overview or the job view",
      detail: "A widget tile with { id: \"flow.run_view\", version: \"1\", config: { flow_id } } (or { run_id }) shows the outcome, who and when, and opens the answers. Save it as arrange_project_overview or arrange_crew_job say.",
      refs: { actions: ["overview.layout.save"], tools: ["platform_widgets"] }
    }
  ],
  notes: [
    "Which flow is the disposition is the organization's: find it with flows_list, never guess an id.",
    "A run only shows to people who may see what it is about (its project, its contact) or who ran it."
  ]
};
