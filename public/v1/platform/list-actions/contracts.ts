import { z } from "zod";

/**
 * List actions (docs/architecture/list-actions.md): something done to a set of leads, projects or contacts. An action
 * is its own object (a config library entry of kind `list_action`, or one an organization made from a flow); a menu
 * names actions by id, so one action can be on several pipelines.
 */
export const LIST_ACTION_KIND = "list_action";
export const LIST_ACTION_SURFACES = ["crm.stage", "crm.view", "crm.selection", "projects.stage", "projects.selection"] as const;
export type ListActionSurface = typeof LIST_ACTION_SURFACES[number];
export const LIST_ACTION_ID = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
const ICON = /^fa-[a-z0-9-]{1,40}$/;

/** Plain text (an organization types it), a language key, or a terminology key (lead, stage, pipeline). */
export const listActionLabelSchema = z.union([
  z.string().trim().min(1).max(60),
  z.object({ key: z.string().regex(/^[a-z0-9-]+\.[a-z0-9_.-]+$/), fallback: z.string().min(1).max(200) }).strict(),
  z.object({ term: z.string().regex(/^[a-z0-9_.-]+$/), fallback: z.string().min(1).max(200) }).strict()
]);
const descriptionSchema = z.union([
  z.string().trim().max(200),
  z.object({ key: z.string().regex(/^[a-z0-9-]+\.[a-z0-9_.-]+$/), fallback: z.string().min(1).max(400) }).strict()
]);

export const listActionRunSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("handler"), handler: z.string().regex(LIST_ACTION_ID) }).strict(),
  z.object({ kind: z.literal("flow"), flow_id: z.string().trim().min(1).max(160), per: z.literal("subject") }).strict(),
  z.object({ kind: z.literal("published_action"), action: z.string().trim().min(1).max(160), input: z.record(z.unknown()).optional() }).strict(),
  z.object({ kind: z.literal("coming_soon"), waitlist: z.string().regex(LIST_ACTION_ID) }).strict()
]);

const placementSchema = z.object({ priority: z.number().int().min(0).max(999).optional(), more: z.boolean().optional() }).strict();

export const listActionSchema = z.object({
  id: z.string().regex(LIST_ACTION_ID),
  label: listActionLabelSchema,
  icon: z.string().regex(ICON),
  description: descriptionSchema.optional(),
  group: z.enum(["bulk", "list"]),
  subjects: z.array(z.enum(["project", "contact"])).min(1).max(2),
  run: listActionRunSchema,
  /** How many subjects it takes (merge: exactly two). Outside the range it is drawn disabled and says why. */
  count: z.object({ min: z.number().int().min(1).optional(), max: z.number().int().min(1).optional() }).strict().optional(),
  /** The registered automation that does the same thing unattended, when one exists. */
  automation: z.string().trim().min(1).max(160).optional(),
  requires: z.object({ capability: z.string().trim().min(1).max(120).optional(), permission: z.string().trim().min(1).max(120).optional() }).strict().optional(),
  /**
   * The guided experience that sets up what this action needs (texting, email). With it, an action whose
   * `requires.capability` is off is listed as `unavailable: "setup"` (drawn enabled, with a Set up pill) instead of left
   * out; running it plays the setup first, then carries on with the same subjects.
   */
  setup: z.object({ experience: z.string().trim().regex(/^[a-z0-9_.-]{1,120}$/) }).strict().optional(),
  /** Platform actions only: the surfaces whose platform default menu lists this action, in `priority` order; `more` puts it behind More. */
  surfaces: z.record(z.enum(LIST_ACTION_SURFACES), placementSchema).optional()
}).strict();
export type ListAction = z.infer<typeof listActionSchema>;
export type CatalogAction = ListAction & { origin: "platform" | "organization"; unavailable?: "permission" | "setup" };

/**
 * One layer of a menu, in the slot overlay's shape (docs/architecture/slots.md, "Overlay"): a patch over the layer
 * below it. `added` links actions the layer below does not list; `changes` hides, reorders or sends behind More.
 */
const menuGroup = z.enum(["menu", "more"]);
export const listActionMenuSchema = z.object({
  added: z.array(z.object({ id: z.string().regex(LIST_ACTION_ID), group: menuGroup.optional(), priority: z.number().int().min(0).max(999).optional() }).strict()).max(60).default([]),
  changes: z.record(z.string().regex(LIST_ACTION_ID), z.object({ hidden: z.boolean().optional(), group: menuGroup.optional(), priority: z.number().int().min(0).max(999).optional() }).strict()).default({})
}).strict();
export type ListActionMenu = z.infer<typeof listActionMenuSchema>;
export type StoredListActionMenu = ListActionMenu & { revision: number };

export type ListActionScope = { template_id?: string; stage_id?: string };
/** The key a menu layer is stored under; the same function is in the browser library. */
export function listActionMenuKey(surface: string, templateId?: string, stageId?: string) {
  const template = String(templateId || "").trim(), stage = String(stageId || "").trim();
  return [surface, ...(template ? ["p", template, ...(stage ? ["s", stage] : [])] : [])].join("|");
}
