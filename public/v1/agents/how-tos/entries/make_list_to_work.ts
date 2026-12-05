import type { HowToEntry } from "../types.js";

// Lists (docs/architecture/list-actions.md, "Lists"), exercised in tests/lists.test.ts and tests/crm-assistant.test.ts.
export const makeListToWork: HowToEntry = {
  id: "make_list_to_work",
  title: "Make a list of leads, projects or contacts for someone to work one at a time",
  use_when: "The user wants a call list, a worklist or \"a list of these to go through\" (\"make me a call list of everyone in Estimate sent\", \"welcome calls for this week's sales\"), wants more people put on a list, or wants an automation to keep a list filled.",
  keywords: ["call list", "worklist", "list", "calls", "dial", "go through", "work these", "welcome calls", "daily call list", "queue"],
  steps: [
    {
      title: "Find who goes on it",
      detail: "Read the collection's fields with crm_fields, build the filter and check it with crm_rows or crm_stats: say how many match before making anything. A stage is a filter on stage_id; \"mine\" is the owner field with $me.",
      refs: { tools: ["assistant.crm_fields", "assistant.crm_rows", "assistant.crm_stats"] }
    },
    {
      title: "Pick what the list is",
      detail: "call: every entry is a call, and the list also shows in the Calls tab. mixed: a worklist, the person chooses per entry to call, text, email or skip. flow: one flow is played per entry (welcome calls with a script, emails to write, scheduling each job); it needs the flow's id. When they did not say, a list of people to phone is call; anything else is mixed."
    },
    {
      title: "Make it, or add to one",
      detail: "crm_lists shows the lists the user already has. crm_list_create makes a new one from the same definition (or view_id, or ids); crm_list_add puts more on an existing one, and someone already on it keeps their one entry. It is the user's own list unless they say who works it (assigned_user_ids, assigned_role_ids). Say how many went on and how many were left out because the user cannot see them.",
      refs: { tools: ["assistant.crm_lists", "assistant.crm_list_create", "assistant.crm_list_add"] }
    },
    {
      title: "Tell them where it is",
      detail: "They open and work it from the CRM's views menu, under Lists; a call list is also in the Calls tab. It keeps its place: they can stop and pick it up later, and two people working one list never get the same entry."
    },
    {
      title: "Keep a list filled by automation",
      detail: "When they want it to happen by itself (\"everyone who reaches this stage goes on today's call list\"), that is the automation lists.add.v1 on the stage or an organization rule: list { key, title, list_kind, flow_id }, per_day true for one list per day, subject contact to list the contact alone. lists.remove.v1 takes the project off one list or every list. Reading who is on what is the published data crm.lists and crm.list_entries.",
      refs: { automations: ["lists.add.v1", "lists.remove.v1"], data: ["crm.lists", "crm.list_entries"] }
    }
  ],
  notes: [
    "A list writes nothing on a project or contact. Working an entry does: a call disposition, a result or the flow's own effects.",
    "Never make a list the user did not ask for, and never put people on one to message them all at once: that is a bulk action, not a list."
  ]
};
