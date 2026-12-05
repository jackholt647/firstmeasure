import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * Feed presets (GP-519): the one-tap views along the top of the Feed's "Shown in the feed" menu (All, Media,
 * Sales...). A preset only says which kinds of activity the Feed shows; a person can change what each one shows
 * (Customize), kept in their own preferences (`feed_presets`), over these defaults. One entry per preset, id = the
 * preset id. Pages read them directly (`GET /v1/config-library/read/feed_view_preset`); the menu is drawn by
 * libraries/apps/photos/feed.js.
 */
export const FEED_VIEW_PRESET = "feed_view_preset";

/** The kinds of activity the Feed can show: the ids of the Shown menu's boxes (ACTIVITY_FILTERS in photos/feed.js). */
export const FEED_ACTIVITY_IDS = ["payments", "documents", "engagement", "calls", "messages", "media", "uploads", "project", "scheduling", "field"] as const;

/** Text shown as is, or a `photos` language key with its English (a reworded text needs a new key, or none). */
const text = z.union([
  z.string().trim().min(1).max(60),
  z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,90}$/), text: z.string().trim().min(1).max(60) }).strict()
]);

const schema = z.object({
  label: text,
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/),
  /** Left to right along the top of the menu. */
  order: z.number().int().min(0).max(1000),
  /** The kinds of activity it shows; every other kind is hidden. */
  activity: z.array(z.enum(FEED_ACTIVITY_IDS)).min(1).max(FEED_ACTIVITY_IDS.length)
    .refine((ids) => new Set(ids).size === ids.length, "A kind of activity is listed once.")
}).strict();
export type FeedViewPreset = z.infer<typeof schema>;

export const feedViewPresetKind: LibraryKind<FeedViewPreset> = {
  kind: FEED_VIEW_PRESET,
  title: "Feed presets",
  description: "One-tap views in the Feed's Shown menu: which kinds of activity each shows.",
  idPattern: /^[a-z][a-z0-9_]{0,39}$/,
  schema: schema as unknown as LibraryKind<FeedViewPreset>["schema"],
  browser: true,
  titleOf: (data) => (typeof data.label === "string" ? data.label : data.label.text)
};
