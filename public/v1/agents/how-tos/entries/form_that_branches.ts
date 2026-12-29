import type { HowToEntry } from "../types.js";

// Branching in a website form (forms/assistant.ts, docs/architecture/forms.md), tried in GP-758.
export const formThatBranches: HowToEntry = {
  id: "form_that_branches",
  title: "Make a website form ask different questions for different answers",
  use_when: "The user wants a form whose next steps depend on an answer (\"ask roofing, siding, gutters or windows and ask different things for each\").",
  keywords: ["form", "branch", "condition", "depends", "skip", "different questions", "steps", "website", "lead"],
  steps: [
    {
      title: "Read the form and what it can hold",
      detail: "forms_get with the form that is open, and forms_building_blocks for the kinds of questions and how a step says when it shows. A form is steps of blocks; there are no form types.",
      refs: { tools: ["assistant.forms_get", "assistant.forms_building_blocks"] }
    },
    {
      title: "Ask the question that decides",
      detail: "forms_change: one step with a choice block holding the branches as its options, required, so everyone takes a branch.",
      refs: { tools: ["assistant.forms_change"] }
    },
    {
      title: "One step for each answer, then back together",
      detail: "In the same forms_change add a step per answer that shows only for it, each with the few questions that answer needs, and keep the steps everyone gets (name, phone, address, booking) once, after them. Never copy the contact step into every branch.",
      refs: { tools: ["assistant.forms_change"] }
    },
    {
      title: "Check every way through",
      detail: "Follow each answer from the first step to the end: every one reaches the contact step and an ending, and nothing refers to a question that branch never asked. Then say in one sentence how it branches."
    }
  ],
  notes: ["A form cannot take photos. Say so, and offer to ask for them by text after it is sent.", "Publishing is theirs: forms_publish only when they ask."]
};
