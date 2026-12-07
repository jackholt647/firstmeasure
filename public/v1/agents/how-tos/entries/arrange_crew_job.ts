import type { HowToEntry } from "../types.js";

// The crew job view's layout (docs/architecture/project-overview.md "The crew job view"), exercised in
// tests/crew-job-layout.test.ts.
export const arrangeCrewJob: HowToEntry = {
  id: "arrange_crew_job",
  title: "Change what an assignee sees on a job",
  use_when: "The user wants the job view an assignee opens on their phone (the Visit tab) to show other tiles or another order, for one kind of job (roof, gutters) or every job",
  keywords: ["crew", "assignee", "job", "visit", "phone", "field", "layout", "tile", "widget", "sales visit", "salesperson", "role", "tabs", "button", "roof job", "gutter job", "foreman", "technician", "reorder", "move to the top", "customize"],
  steps: [
    {
      title: "Read the layouts",
      detail: "platform_read job-view.layout (with a project target, also the layout that job shows and the keys it was chosen by): the organization's layouts by key, the person's own, the platform's, the boards (id, name, library_board), the tile kinds, and can_edit_organization. A key is a board's id (a scope template, e.g. roof_replacement, gutters) or \"default\" for any job. A job uses its own board, then the library board it was copied from, then default; at each key the person's own layout, then the organization's, then the platform's.",
      refs: { data: ["job-view.layout"], tools: ["platform_read"] }
    },
    {
      title: "Change it and save the whole layout",
      detail: "Start from the layout that job shows (or the platform's for that key) and change only what the user asked: tiles stack top to bottom in order, w is 1 or 2 (a phone shows one column), stages (scheduled, en_route, on_site, completed) limit when a tile shows. A platform widget is a widget tile (config { id, version, config }, from platform_widgets with surface project); the action bar's config.buttons picks and orders its buttons. For everyone in the company: platform_invoke job-view.layout.save { key, layout }; for one person only add person (their user id). Both need permission to manage company settings; if can_edit_organization is false, say so: nobody changes their own job view. Keep it to one phone screen, what matters most on the job first. A problem comes back as a list to fix. Open job views redraw at once.",
      refs: { actions: ["job-view.layout.save"], tools: ["platform_invoke", "platform_widgets"] }
    },
    {
      title: "Different for sales visits, or for a role, group or department",
      detail: "At the same key, save variants instead of one layout: { version: 1, variants: [{ id, when?, layout }] }. The first variant whose when holds is shown; the one with no when is for anyone and goes last. when is the one condition contract ({ field, operator, value }, or { match: \"all\" | \"any\", rules: [...] }) reading only person.role_ids, person.group_ids, person.department_ids, person.branch_ids, person.id, visit.kind (\"sales\" or \"production\"), visit.event_type, visit.department_ids and visit.board. Production and repair visits share a variant by its condition; sales visits get their own. A layout's tabs (app ids, in order) narrows the job window's tabs for that variant: only those of the apps the person has, never another.",
      refs: { actions: ["job-view.layout.save"], tools: ["platform_invoke"] }
    },
    {
      title: "Visit stages and buttons",
      detail: "A stages tile shows the visit's stages and the current stage's buttons; what the stages are is the board's visit workflow (how-to arrange_visit_stages), not the layout. A buttons tile is where the job view's buttons are drawn: the slot crew_job.actions. The buttons themselves are slot items, added with the slot tools (assistant.slots_draft_item { slot: \"crew_job.actions\", ... }, how-to build_workflow_with_button), never in the layout; who sees one is the item's when.",
      refs: { actions: ["job-view.layout.save"], tools: ["platform_invoke"] }
    },
    {
      title: "Or put the more general layout back",
      detail: "job-view.layout.reset { key } drops the organization's layout for that key; with person, that person's own.",
      refs: { actions: ["job-view.layout.reset"], tools: ["platform_invoke"] }
    }
  ],
  notes: [
    "Save under the board the user means: \"roof jobs\" is the roof board's key (job-view.layout boards lists them, with the library board each came from), not default.",
    "This is the job view assignees open in the field, not the project window's Overview tab (that is arrange_project_overview). Changing it for the whole company or for one person is the user's call: ask when they did not say."
  ]
};
