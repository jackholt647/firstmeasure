import type { HowToEntry } from "../types.js";

// A board's visit stages (docs/architecture/project-overview.md "Visit stages"), exercised in tests/crew-job-layout.test.ts.
export const arrangeVisitStages: HowToEntry = {
  id: "arrange_visit_stages",
  title: "Change the stages of a field visit",
  use_when: "The user wants the stages of a visit changed (call ahead, arrived, safety, work, wrap-up; for sales arrived, inspected, presented, done), or a stage to start a flow or run an action",
  keywords: ["visit", "stages", "steps", "arrived", "safety", "wrap up", "disposition", "sales visit", "field visit", "field", "flow", "on site", "workflow"],
  steps: [
    {
      title: "Read the stages",
      detail: "platform_read visit-workflow.stages: each board's own visit workflow (null when it has none) and the platform's (production, sales; a board without its own gets the one whose when holds for the visit), and can_edit.",
      refs: { data: ["visit-workflow.stages"], tools: ["platform_read"] }
    },
    {
      title: "Change the board's workflow and save it whole",
      detail: "Start from the board's own workflow, or copy the platform's for that kind of visit, and change only what was asked. Each stage is a step { id, title, navigation_title (the short name on the bar), kind, description, actions: [{ id, label, transition, do? }] }. A button with no do just moves the visit on (transition \"arrived\" is I've arrived: it records the arrival, starts the person's timer and can clock them in). do: { type: \"flow\", flow_id } starts a flow and the stage is done when it ends (the last stage's flow is the disposition); do: { type: \"action\", action_id, input? } runs a published action as the person. event_types says which appointment types it is for. Save with platform_invoke visit-workflow.save { board, workflow }; null drops the board's own. Needs permission to manage company settings.",
      refs: { actions: ["visit-workflow.save"], tools: ["platform_invoke"] }
    },
    {
      title: "Show them on the job view",
      detail: "The job view shows the stages where its layout has a stages tile (how-to arrange_crew_job). Each visit's progress (who did which stage, when, and the flow run behind it) is visit.progress.",
      refs: { data: ["visit.progress"], actions: ["job-view.layout.save"], tools: ["platform_read", "platform_invoke"] }
    }
  ],
  notes: [
    "Stages are per board: \"roof jobs\" is the roof board. Changing them changes the visits still to come and the stages a visit has not done yet; what was done stays.",
    "A flow a stage names must be one of the organization's flows; a published action must exist (the save says which do not)."
  ]
};
