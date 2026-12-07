import type { LibraryKind } from "../contracts.js";
import { z } from "zod";
import { CREW_JOB_DEFAULT_KEY, CREW_JOB_LAYOUT_KIND, crewJobLayoutSchema, crewJobVariantsSchema, type CrewJobValue } from "../../platform/overview/layout.js";
import { crewJobValueProblems } from "../../platform/overview/checks.js";

/**
 * The platform's crew job layouts (docs/architecture/project-overview.md "The crew job view"): the tiles a crew member
 * sees on a job, by library board (the scope library's id, e.g. `roof_replacement`, `gutters`) and `default` for any
 * job. An organization's own layouts, and one an administrator sets for a person (job-view.layout.save), replace these.
 * Pages read them directly, so `browser: true`.
 */
export const crewJobLayoutKind: LibraryKind<CrewJobValue> = {
  kind: CREW_JOB_LAYOUT_KIND,
  title: "Crew job layout",
  description: "The tiles of the crew job view (the job a crew member opens on their phone), per library board or default: kind, width (of 2 columns), the visit stages each shows at, and optionally the job window's tabs; or variants, each with a when over who is looking and the visit (sales or production).",
  idPattern: /^[a-z][a-z0-9_]{0,79}$/,
  schema: z.union([crewJobLayoutSchema, crewJobVariantsSchema]),
  browser: true,
  titleOf: (_data, id) => id === CREW_JOB_DEFAULT_KEY ? "Default crew job" : `Crew job: ${id}`,
  validate(data) {
    return crewJobValueProblems(data);
  }
};
