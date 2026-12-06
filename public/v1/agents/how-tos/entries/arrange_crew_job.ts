import type { HowToEntry } from "../types.js";

// The crew job view's layout (docs/architecture/project-overview.md "The crew job view"), exercised in
// tests/crew-job-layout.test.ts.
export const arrangeCrewJob: HowToEntry = {
  id: "arrange_crew_job",
  title: "Change what an assignee sees on a job",
  use_when: "The user wants the job view an assignee opens on their phone (the Visit tab) to show other tiles or another order, for one kind of job (roof, gutters) or every job",
  keywords: ["crew", "assignee", "job", "visit", "phone", "field", "layout", "tile", "widget", "roof job", "gutter job", "foreman", "technician", "reorder", "move to the top", "customize"],
  steps: [
    {
      title: "Read the layouts",
      detail: "platform_read job-view.layout (with a project target, also the layout that job shows and the keys it was chosen by): the organization's layouts by key, the person's own, the platform's, the boards (id, name, library_board), the tile kinds, and can_edit_organization. A key is a board's id (a scope template, e.g. roof_replacement, gutters) or \"default\" for any job. A job uses its own board, then the library board it was copied from, then default; at each key the person's own layout, then the organization's, then the platform's.",
      refs: { data: ["job-view.layout"], tools: ["platform_read"] }
    },
    {
      title: "Change it and save the whole layout",
      detail: "Start from the layout that job shows (or the platform's for that key) and change only what the user asked: tiles stack top to bottom in order, w is 1 or 2 (a phone shows one column), stages (scheduled, en_route, on_site, completed) limit when a tile shows. A platform widget is a widget tile (config { id, version, config }, from platform_widgets with surface project); the action bar's config.buttons picks and orders its buttons. For everyone in the company: platform_invoke job-view.layout.save { key, layout } (needs permission to manage company settings; if can_edit_organization is false, say so and offer the person's own instead). For only the person: job-view.layout.save_own { key, layout }. A problem comes back as a list to fix. Open job views redraw at once.",
      refs: { actions: ["job-view.layout.save", "job-view.layout.save_own"], tools: ["platform_invoke", "platform_widgets"] }
    },
    {
      title: "Or put the more general layout back",
      detail: "job-view.layout.reset { key } drops the organization's layout for that key; job-view.layout.reset_own { key } drops the person's own.",
      refs: { actions: ["job-view.layout.reset", "job-view.layout.reset_own"], tools: ["platform_invoke"] }
    }
  ],
  notes: [
    "Save under the board the user means: \"roof jobs\" is the roof board's key (job-view.layout boards lists them, with the library board each came from), not default.",
    "This is the job view assignees open in the field, not the project window's Overview tab (that is arrange_project_overview). Changing it for the whole company or for one person is the user's call: ask when they did not say."
  ]
};
