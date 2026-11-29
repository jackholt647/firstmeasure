import { z } from "zod";
import { CANDIDATE_ID, FLOW_LAUNCH_DEFAULT_KIND, LAUNCH_POINTS } from "../../flows/launch-points.js";
import type { LibraryKind } from "../contracts.js";

/**
 * The platform's default candidate for a flow launch point (docs/architecture/flows.md, "Launch points", GP-320). The
 * entry id is a declared launch point (`flows/launch-points.ts`); `candidate_id` is what launches for an organization
 * that has not chosen its own: a caller's candidate id (`agentic`, `stepped`) or `flow:<flow id>`. A candidate the
 * caller does not offer is skipped, so the first one offered launches.
 */
export const flowLaunchDefaultSchema = z.object({
  candidate_id: z.string().trim().regex(CANDIDATE_ID, "A candidate id uses letters, numbers, dots, colons, dashes and underscores."),
  note: z.string().trim().max(400).default("")
}).strict();
export type FlowLaunchDefault = z.infer<typeof flowLaunchDefaultSchema>;

export const flowLaunchDefaultKind: LibraryKind<FlowLaunchDefault> = {
  kind: FLOW_LAUNCH_DEFAULT_KIND,
  title: "Flow launch defaults",
  description: "Which candidate a flow launch point (New › Proposal) opens for an organization that has not chosen one. The entry id is the launch point.",
  idPattern: /^[a-z0-9_]+(\.[a-z0-9_]+)+$/,
  schema: flowLaunchDefaultSchema as unknown as z.ZodType<FlowLaunchDefault>,
  titleOf: (data, id) => `${id} → ${data.candidate_id}`,
  validate(_data, ctx) {
    return LAUNCH_POINTS.some((point) => point.id === ctx.id) ? [] : [`There is no launch point "${String(ctx.id)}". Points: ${LAUNCH_POINTS.map((point) => point.id).join(", ")}.`];
  }
};
