import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * Inbox views (GP-745): the lists in the Communications inbox's view menu (Inbox, Needs reply, Mine, Missed calls,
 * Upcoming...), the same in the Communications tab and a project's Comms tab. A view is a filter over the one inbox read
 * (`GET /v1/comms/organizations/:orgId/inbox`), never its own list. One entry per view, id = the view id. Pages read them
 * directly (`GET /v1/config-library/read/comms_view`); the menu is drawn by libraries/apps/comms/kit.js.
 */
export const COMMS_VIEW = "comms_view";
export const COMMS_VIEW_CHANNELS = ["email", "sms", "webchat", "call"] as const;

/** Text shown as is, or a `comms` language key with its English (a reworded text needs a new key, or none). */
const text = z.union([
  z.string().trim().min(1).max(40),
  z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,90}$/), text: z.string().trim().min(1).max(40) }).strict()
]);

const schema = z.object({
  label: text,
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/),
  order: z.number().int().min(0).max(1000),
  /** `conversations` (the default) lists conversations and calls; `upcoming` lists messages waiting to go out. */
  source: z.enum(["conversations", "upcoming"]).optional(),
  /** Where it is offered: the Communications tab, a project's Comms tab, or both (the default). */
  surfaces: z.array(z.enum(["portal", "project"])).min(1).max(2).optional(),
  channel: z.enum(COMMS_VIEW_CHANNELS).optional(),
  /** Open or closed; every one when left out. */
  status: z.enum(["open", "closed"]).optional(),
  owner: z.enum(["me", "none"]).optional(),
  snoozed: z.boolean().optional(),
  /** The customer had the last word (or the call was missed). */
  needs_reply: z.boolean().optional(),
  missed: z.boolean().optional()
}).strict();
export type CommsView = z.infer<typeof schema>;

export const commsViewKind: LibraryKind<CommsView> = {
  kind: COMMS_VIEW,
  title: "Inbox views",
  description: "The views of the Communications inbox: which conversations and calls each lists.",
  idPattern: /^[a-z][a-z0-9_]{0,39}$/,
  schema: schema as unknown as LibraryKind<CommsView>["schema"],
  browser: true,
  titleOf: (data) => (typeof data.label === "string" ? data.label : data.label.text)
};
