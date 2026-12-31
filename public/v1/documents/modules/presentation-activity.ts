import { z } from "zod";

/**
 * What happens while a presentation is shown (docs/architecture/presentation-visuals.md, "What is recorded"). The
 * player says what happened (`onActivity`); `libraries/doc-present/firstmate-present-activity.js` times it, leaves out
 * the time nobody was there, and posts it in small batches; this is the one vocabulary both sides and the reports use.
 *
 * Time is the page's own clock from the start of the sitting. Nothing typed is ever recorded, and no text from a slide:
 * a report reads names from the presentation as it was published.
 */
export const ACTIVITY_TYPES = ["slide", "open", "close", "action", "choice", "visual", "video", "answer", "draw", "end"] as const;
const ref = z.string().max(160);
export const activityEventSchema = z.object({
  /** Milliseconds since the sitting began. */
  at: z.number().int().min(0).max(24 * 3600_000), type: z.enum(ACTIVITY_TYPES),
  slide: ref.default(""),
  /** The element that was used, and what in it: a pop-up, a layer, an option, a link's kind. */
  node: ref.optional(), what: ref.optional(), value: z.union([ref, z.number(), z.boolean()]).optional(),
  /** `slide`, `open` and `video`: how long it was looked at, with idle time left out. */
  ms: z.number().int().min(0).max(24 * 3600_000).optional(),
  /** The same stay, continued: a long one is sent in pieces, so what was seen is known even if the last piece never comes. */
  more: z.literal(true).optional()
}).strict();
export type ActivityEvent = z.infer<typeof activityEventSchema>;
export const activityBatchSchema = z.object({
  /** Made by the page, one per sitting. */
  sitting: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  /** 1, 2, 3...: a batch sent twice is counted once. */
  part: z.number().int().min(1).max(5000),
  /** Someone of ours with the customer beside them, or the customer alone with a link. A preview is not recorded. */
  how: z.enum(["in_person", "link"]), version: z.string().max(80).optional(),
  /** When the sitting began by the device's clock: one kept offline is counted on its own day. The server holds it to what is possible. */
  began: z.string().datetime().optional(),
  events: z.array(activityEventSchema).min(1).max(200)
}).strict();
export type ActivityBatch = z.infer<typeof activityBatchSchema>;
