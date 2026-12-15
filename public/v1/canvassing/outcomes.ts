/**
 * Canvassing outcomes (docs/architecture/canvassing.md, "Outcomes are data"): what can happen at a knock. The
 * platform's list is the config library entry `canvassing_outcomes/default`; an organization that changed its list
 * keeps it in the branch module `canvassing` (`data.outcomes`) and the library no longer reaches that branch.
 */
import { z } from "zod";

export const CANVASSING_OUTCOMES_KIND = "canvassing_outcomes";
export const CANVASSING_OUTCOMES_ID = "default";

export const canvassingOutcomeSchema = z.object({
  id: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  /** Font Awesome icon name, `fa-door-closed`. */
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/).default("fa-circle"),
  order: z.number().int().min(0).max(1000).default(100),
  /** A conversation happened (the contact rate counts these). */
  contact: z.boolean().default(false),
  /** The door can become a lead. */
  lead_eligible: z.boolean().default(false),
  /** Set by booking an appointment at the door. */
  appointment: z.boolean().default(false),
  /** The homeowner asked not to be knocked again: the door is marked do not knock. */
  do_not_knock: z.boolean().default(false),
  /** The door is due again this many days after the knock; none: not due. */
  revisit_days: z.number().int().min(1).max(730).optional(),
  /** The organization's own tags (Canvassing settings); they change nothing by themselves and travel on the knock event. */
  tags: z.array(z.string().trim().min(1).max(30)).max(12).transform((tags) => [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()]).optional(),
  /** Hidden from the outcome buttons (kept for old knocks). */
  retired: z.boolean().default(false)
}).strict();
export type CanvassingOutcome = z.infer<typeof canvassingOutcomeSchema>;

export const canvassingOutcomeListSchema = z.array(canvassingOutcomeSchema).min(1).max(30).superRefine((outcomes, ctx) => {
  const seen = new Set<string>();
  for (const outcome of outcomes) {
    if (seen.has(outcome.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Outcome ${outcome.id} is listed twice.` });
    seen.add(outcome.id);
  }
  if (!outcomes.some((outcome) => !outcome.retired)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "At least one outcome must not be retired." });
});

export const canvassingOutcomesSchema = z.object({ outcomes: canvassingOutcomeListSchema }).strict();
export type CanvassingOutcomes = z.infer<typeof canvassingOutcomesSchema>;

export function sortOutcomes(outcomes: CanvassingOutcome[]) {
  return [...outcomes].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
