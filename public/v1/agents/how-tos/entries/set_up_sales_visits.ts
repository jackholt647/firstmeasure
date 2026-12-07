import type { HowToEntry } from "../types.js";

// The salesperson's app (docs/architecture/sales-app.md): the field app loaded with a sales visit layout, and the
// disposition flow (config library flow_template/sales_disposition), exercised in tests/sales-disposition-flow.test.ts.
export const setUpSalesVisits: HowToEntry = {
  id: "set_up_sales_visits",
  title: "Set up how your sales visits work",
  use_when: "The user wants to change what a salesperson sees or does on an appointment: the questions at the end, what each answer does, the job view or the visit stages",
  keywords: ["sales", "salesperson", "sales rep", "appointment", "disposition", "finish the appointment", "outcome", "lost reason", "follow-up", "proposal", "selling points", "objections", "tactics", "visit", "stages"],
  steps: [
    {
      title: "Read the disposition flow",
      detail: "assistant.flows_get { flow_id: \"sales_disposition\" } (\"Finish the appointment\"). Its first step asks tactics, selling points, objections and notes; it then branches on the project: sold (project.lifecycle.sold_at), a proposal out (project.signature_requirements.document_count > 0) or none yet. Each answer path ends at an outcome whose effects are existing automations: sales.markWon.v1, sales.markLost.v1 (reason from {{answers.lost_reason}}), work.createTodo.v1 for the rep ({{run.started_by}}), scheduling.createRequirement.v1 for a follow-up appointment. Until the organization saves its own, it plays the platform's.",
      refs: { tools: ["assistant.flows_get", "assistant.flows_guide"], automations: ["sales.markWon.v1", "sales.markLost.v1", "work.createTodo.v1", "scheduling.createRequirement.v1"] }
    },
    {
      title: "Change the questions or what each answer does",
      detail: "Change only what the user asked (a lost reason, a follow-up delay, a new question) in the COMPLETE definition and save it with assistant.flows_save_draft { flow_id: \"sales_disposition\", definition } so they try it in test mode first, then publish on their yes (build_workflow_with_button, the last two steps). Never put a business decision in code: when a sale is won or lost is an outcome's effect.",
      refs: { tools: ["assistant.flows_save_draft", "assistant.test_mode_publish"] }
    },
    {
      title: "Change the job view on a sales appointment",
      detail: "platform_read job-view.layout with the appointment's project as target shows the layout that job uses, the key and the variant it was chosen by. A sales visit uses the variant of key default whose when is visit.kind sales; change only that variant and save the whole value (every variant, the fallback last) with job-view.layout.save { key: \"default\", layout: { version: 1, variants } }. Never copy it per board. Buttons on the job view are slot items in crew_job.actions, added with the slot tools, not tiles.",
      refs: { data: ["job-view.layout"], actions: ["job-view.layout.save"], tools: ["platform_read", "platform_invoke", "assistant.slots_draft_item"] }
    },
    {
      title: "Change the visit's stages",
      detail: "platform_read visit-workflow.stages lists every board's visit workflow and the platform's (sales: On my way, optional with Skip; Arrived; Inspect; Proposal; Present; Close and deposit; Finish the appointment, whose button plays sales_disposition with do { type: flow }). Save a board's own with platform_invoke visit-workflow.save { board, workflow } (the complete workflow; null puts the platform's back). Keep the disposition on the last stage.",
      refs: { data: ["visit-workflow.stages"], actions: ["visit-workflow.save"], tools: ["platform_read", "platform_invoke"] }
    },
    {
      title: "Which apps a salesperson has",
      detail: "The Salesperson role shows Home, Schedule, Earnings (commissions first) and, on a job, the job view, Customer, Photos, proposals (present), payments and checklists. Who sees an app is People › App experience, by role, group, department or person.",
      planned: "The assistant has no tool to change a role's apps; tell the user to change it in People › App experience."
    }
  ],
  notes: [
    "Answers stay on the run; the run's outcome is what happened at the appointment. Do not also record it by hand.",
    "Repair and service visits use the production job view, not the sales one."
  ]
};
