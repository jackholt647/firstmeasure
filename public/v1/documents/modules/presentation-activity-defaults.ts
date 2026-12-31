/**
 * How the time a presentation is looked at is told from the time it is only open, how much a link may send, how long
 * things are kept, and from how many sittings a figure is worth showing, as data (docs/architecture/presentation-visuals.md,
 * "What is recorded"). The config library entry `presentation_activity_defaults/default`; what it leaves out is as here.
 */
import { z } from "zod";
import { libraryEntry } from "../../config-library/library.js";

export const PRESENTATION_ACTIVITY_DEFAULTS_KIND = "presentation_activity_defaults";
export const PRESENTATION_ACTIVITY_DEFAULTS_ID = "default";

/** Signs of somebody there are a touch, a slide, a choice, a video that plays. A stretch with none of up to `gap_s` counts whole; of a longer one only the first `keep_s`. */
const attention = (gap: number, keep: number) => z.object({ gap_s: z.number().int().min(15).max(1800).default(gap), keep_s: z.number().int().min(0).max(600).default(keep) }).strict()
  .refine((value) => value.keep_s <= value.gap_s, "`keep_s` cannot be longer than `gap_s`.");
export const presentationActivityDefaultsSchema = z.object({
  attention: z.object({
    // Beside the customer a slide is talked over for minutes without a touch; alone with a link, two minutes without one is somebody who left.
    in_person: attention(360, 60).default({}), link: attention(120, 30).default({}),
    /** A stay shorter than this is on the way to another slide: its time counts, a look at the slide does not. */
    glance_ms: z.number().int().min(0).max(5000).default(1000),
    /** Somebody back after this long away is a new sitting. */
    new_sitting_s: z.number().int().min(300).max(86_400).default(1800),
    /** A video of another site says nothing while it plays: this much of it counts for each touch. */
    embed_s: z.number().int().min(30).max(1800).default(300)
  }).strict().default({}),
  send: z.object({ every_s: z.number().int().min(5).max(300).default(20) }).strict().default({}),
  /** What one customer's link may send. */
  limits: z.object({
    body_kb: z.number().int().min(4).max(64).default(16), batches_per_minute: z.number().int().min(5).max(200).default(20),
    batches_per_day: z.number().int().min(20).max(5000).default(600), sittings_per_day: z.number().int().min(2).max(500).default(40), parts_per_sitting: z.number().int().min(20).max(5000).default(800)
  }).strict().default({}),
  keep: z.object({
    /** What happened, event by event. */
    events_days: z.number().int().min(7).max(400).default(90),
    /** One summary for each sitting, which a customer's visits are read from. The daily totals are kept. */
    sittings_days: z.number().int().min(90).max(1500).default(730),
    /** How late a device that was offline may still send. */
    late_days: z.number().int().min(1).max(60).default(14)
  }).strict().default({}),
  report: z.object({
    /** A sitting shorter than this is somebody who opened the wrong thing. */
    counts_from_s: z.number().int().min(0).max(60).default(5),
    /** Fewer sittings, or customers, than this and there is no percentage and no comparison, only the count. */
    share_from: z.number().int().min(2).max(100).default(10),
    /** Fewer than this and there is no typical time. */
    typical_from: z.number().int().min(1).max(50).default(5),
    /** Still "looking at it now" this long after the last sign. */
    live_s: z.number().int().min(30).max(900).default(150)
  }).strict().default({})
}).strict().refine((value) => value.keep.late_days < value.keep.events_days && value.keep.events_days < value.keep.sittings_days, "Events are kept longer than a device may be late, and sittings longer than events.");
export type PresentationActivityDefaults = z.infer<typeof presentationActivityDefaultsSchema>;

export const presentationActivityDefaults = (): PresentationActivityDefaults =>
  presentationActivityDefaultsSchema.parse(libraryEntry(PRESENTATION_ACTIVITY_DEFAULTS_KIND, PRESENTATION_ACTIVITY_DEFAULTS_ID)?.data ?? {});
