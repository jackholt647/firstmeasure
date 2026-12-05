import type { HowToEntry } from "../types.js";

// The project Overview's layout (GP-503, docs/architecture/project-overview.md), exercised in
// tests/project-overview-layout.test.ts.
export const arrangeProjectOverview: HowToEntry = {
  id: "arrange_project_overview",
  title: "Change what the project Overview shows",
  use_when: "The user wants their project Overview (the project window's dashboard tab) to show more, less or other tiles, bigger or smaller, or at other stages",
  keywords: ["overview", "dashboard", "tile", "widget", "layout", "project window", "stat", "photos", "wider", "hide", "customize"],
  steps: [
    {
      title: "Read the layout",
      detail: "platform_read project-overview.layout: the layout the person sees (tiles of { key, tile, w (of 4 columns), h (height share 1-4), stages?, config? }), the default, and the tile kinds with what each shows. Tiles fill rows left to right in order; rows share the tab's height; a row's spare columns go to its tiles.",
      refs: { data: ["project-overview.layout"], tools: ["platform_read"] }
    },
    {
      title: "Change it and save the whole layout",
      detail: "Edit the tiles the user asked about and keep the rest. A number from Stats about this project is a stat tile (config { label, metric (a Stats metric spec; never filter by project, the Overview adds it), visual \"number\" or \"ring\" with goal, format }); a platform widget is a widget tile (config { id, version, config }, from platform_widgets with surface project). Save with platform_invoke overview.layout.save { layout }; a problem comes back as a list to fix. The user's open Overview redraws at once.",
      refs: { actions: ["overview.layout.save"], tools: ["platform_invoke", "platform_widgets"] }
    },
    {
      title: "Or put the default back",
      detail: "platform_invoke overview.layout.reset {} drops the person's own layout.",
      refs: { actions: ["overview.layout.reset"], tools: ["platform_invoke"] }
    }
  ],
  notes: [
    "This changes only the person's own Overview, never anyone else's or the organization's default.",
    "A tile shows at the stages it lists (lead, sold, work, done, lost); left out, its kind's own. Keep the header in mind: it already shows the stage and the next step."
  ]
};
