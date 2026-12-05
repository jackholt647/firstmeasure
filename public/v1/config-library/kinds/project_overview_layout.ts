import type { LibraryKind } from "../contracts.js";
import { OVERVIEW_LAYOUT_DEFAULT_ID, OVERVIEW_LAYOUT_KIND, overviewLayoutSchema, type OverviewLayout } from "../../platform/overview/layout.js";
import { overviewLayoutProblems } from "../../platform/overview/checks.js";

/**
 * The project Overview's default layout (GP-503, docs/architecture/project-overview.md): which tiles it shows, how
 * wide and tall, at which stages. A person's own layout (their preferences, through overview.layout.save) replaces it
 * for them. Pages read it directly, so `browser: true`.
 */
export const projectOverviewLayoutKind: LibraryKind<OverviewLayout> = {
  kind: OVERVIEW_LAYOUT_KIND,
  title: "Project overview layout",
  description: "The tiles of the project window's Overview tab: kind, width (of 4 columns), height share, the stages each shows at.",
  idPattern: /^[a-z][a-z0-9_]{0,39}$/,
  schema: overviewLayoutSchema,
  browser: true,
  titleOf: (_data, id) => id === OVERVIEW_LAYOUT_DEFAULT_ID ? "Default overview" : id,
  validate(data) {
    return overviewLayoutProblems(data);
  }
};
