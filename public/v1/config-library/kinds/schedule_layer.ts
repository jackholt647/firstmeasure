import { z } from "zod";
import type { LibraryKind } from "../contracts.js";
import { libraryEntries } from "../library.js";

/**
 * Schedule layers (docs/architecture/schedule-events.md, "Action events and layers"): groups of event types that are
 * not work, such as sales actions on leads and marketing posts. Each layer is one switch in the Scheduling app's
 * Layers menu, and an organization can limit who sees it by department (`schedule_layer_settings`). Each type is an
 * event type the CRM Schedule widget places on a day; `action` names the unattended path the platform worker runs at
 * the event's start (scheduling/actions.ts `ACTION_RUNNERS`), and `mark` is its icon from the automation marks
 * (libraries/automation-marks/marks.js topics).
 */
export const SCHEDULE_LAYER = "schedule_layer";
export const SCHEDULE_ACTIONS = ["text", "email", "todo", "post"] as const;
export const SCHEDULE_MARKS = ["text", "email", "call", "task", "notify", "document", "payment", "move", "feedback", "post", "other"] as const;

const typeSchema = z.object({
  /** The event type id stored on each event (`event_type_default_id`); unique across every layer. */
  id: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/),
  title: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240).default(""),
  mark: z.enum(SCHEDULE_MARKS),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  action: z.enum(SCHEDULE_ACTIONS),
  /** Who it reaches: the rows of a saved view, one lead (the event sits on its project), or nobody (a post). */
  audiences: z.array(z.enum(["view", "project", "none", "broadcast"])).min(1).max(4),
  /** How long the event is drawn; the action runs at its start. */
  duration_minutes: z.number().int().min(5).max(240).default(30),
  order: z.number().int().min(0).max(1000).default(100)
}).strict();

const schema = z.object({
  title: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(240),
  /** Font Awesome classes for the layer switch. */
  icon: z.string().regex(/^fa-(solid|regular|brands) fa-[a-z0-9-]{1,40}$/),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  order: z.number().int().min(0).max(1000).default(100),
  /**
   * Whether a new Google Calendar connection shares this layer's events (integrations/google-calendar.ts): `follow`
   * shares them by the connection's own choice (events I'm on, or every event I can see), `off` keeps them out until
   * the person switches the layer on in Settings › Connections.
   */
  google_calendar: z.enum(["follow", "off"]).default("follow"),
  types: z.array(typeSchema).min(1).max(20)
}).strict();
export type ScheduleLayer = z.infer<typeof schema>;
export type ScheduleLayerType = z.infer<typeof typeSchema>;

export const scheduleLayerKind: LibraryKind<ScheduleLayer> = {
  kind: SCHEDULE_LAYER,
  title: "Schedule layers",
  description: "Event types that are not work (sales actions on leads, marketing posts), grouped into the layers people switch on and off in Scheduling: copy, colour, icon and the action each runs at its time.",
  idPattern: /^[a-z][a-z0-9_]{1,59}$/,
  schema: schema as unknown as LibraryKind<ScheduleLayer>["schema"],
  titleOf: (data) => data.title,
  validate(data, ctx) {
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const type of data.types) {
      if (seen.has(type.id)) errors.push(`types: ${type.id} is listed twice.`);
      seen.add(type.id);
      if (type.action === "post" && type.audiences.some((audience) => audience !== "none")) errors.push(`types: ${type.id} is a post, which reaches nobody (audiences: ["none"]).`);
      if (type.action !== "post" && type.audiences.includes("none")) errors.push(`types: ${type.id} sends to people, so it needs a view or a lead.`);
      if (type.audiences.includes("broadcast") && !["text", "email"].includes(type.action)) errors.push(`types: ${type.id} reaches a prepared blast, which only a text or an email starts.`);
    }
    // A type id must not be used by another layer.
    for (const other of libraryEntries<ScheduleLayer>(SCHEDULE_LAYER)) {
      if (other.id === ctx.id) continue;
      for (const type of other.data.types || []) if (seen.has(type.id)) errors.push(`types: ${type.id} already belongs to the layer ${other.id}.`);
    }
    return errors;
  }
};
