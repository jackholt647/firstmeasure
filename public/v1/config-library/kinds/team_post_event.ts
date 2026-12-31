import { z } from "zod";
import { validateConditions } from "../../work/conditions.js";
import type { LibraryKind } from "../contracts.js";

/**
 * What a company can have posted to its Team page by itself (docs/architecture/feed-views.md, "Posts made by
 * themselves"): a job is finished, a sale is won. An entry says which event it follows, when that counts, how it reads
 * and whether it is on until the company chooses. `channels/team-automatic.ts` writes the posts; the settings page
 * (libraries/apps/settings/feed.js) lists the entries. The entry's id is stored on its posts, so an entry is never
 * renamed to mean something else.
 */
export const TEAM_POST_EVENT = "team_post_event";

/** A text with its `feed_views` language key (a reworded text needs a new key). */
const text = (most: number) => z.object({ key: z.string().regex(/^team_[a-z0-9_]{1,80}$/), text: z.string().trim().min(1).max(most) }).strict();
/** `{person}` and `{project}` are drawn as names; nothing else is filled in. */
const sentence = text(120).refine((value) => [...value.text.matchAll(/\{(\w+)\}/g)].every((match) => ["person", "project"].includes(match[1]!)), "A sentence can hold {person} and {project}.");

const schema = z.object({
  /** Its line in the settings: "Job finished". */
  label: text(40),
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/),
  order: z.number().int().min(0).max(1000),
  /** Whether it is posted until the company chooses. */
  on: z.boolean(),
  /** The work event it follows (work/events.ts). */
  event: z.string().regex(/^[a-z_]+(\.[a-z_]+)+$/),
  /** When the event counts: the one condition contract, over `payload` and the facts team-automatic.ts gathers. */
  conditions: z.unknown().optional().superRefine((value, ctx) => { for (const message of value === undefined ? [] : validateConditions(value)) ctx.addIssue({ code: "custom", message }); }),
  /** One post for each event, project, person, or person's day on a project (later photos join the post). */
  once_per: z.enum(["event", "project", "person", "person_project_day"]),
  /** Said when someone did it, and when nobody in particular did. */
  by: sentence.optional(),
  said: sentence,
  /** What is drawn under the sentence. */
  shows: z.enum(["", "photos", "rating"]).default("")
}).strict();
export type TeamPostEvent = z.infer<typeof schema>;

export const teamPostEventKind: LibraryKind<TeamPostEvent> = {
  kind: TEAM_POST_EVENT,
  title: "Team posts made by themselves",
  description: "What can be posted to a company's Team page by itself: the event, when it counts, how it reads, and whether it is on until the company chooses.",
  idPattern: /^[a-z][a-z0-9_]{1,39}$/,
  schema: schema as unknown as LibraryKind<TeamPostEvent>["schema"],
  titleOf: (data) => data.label.text,
  browser: true
};
