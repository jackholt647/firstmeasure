import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * The views a company starts with (GP-774, docs/architecture/crm.md, "Default views"): Leads, To-dos, Projects,
 * Contacts, People and so on. One entry per view, id = its key; crm/presets.ts copies each one into an organization once,
 * and a copy nobody changed follows a later save of its entry. Views of a kind someone may not see are never shown to
 * them, so an entry does not say who it is for. Few and broad: a narrower list of the same things is a one-tap filter
 * (`definition.segments`) inside its view, not another view.
 */
export const CRM_VIEW_DEFAULT = "crm_view_default";

const schema = z.object({
  name: z.string().trim().min(1).max(60),
  /** "view" (or left out) is in every company's menu; "idea" is offered in New view and copied nowhere. */
  use: z.enum(["view", "idea"]).optional(),
  /** The kind of view (crm/kinds). */
  collection: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  /** Its place in the menu; the first is what the Views app opens on. */
  order: z.number().int().min(-100).max(900),
  /** In everyone's menu until they take it out; false lists it under More views. */
  pinned: z.boolean().default(true),
  /** Only for companies set up as one of these (crm/presets.ts INDUSTRY_PACKS); left out, every company. */
  packs: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)).min(1).max(12).optional(),
  /** The view itself, as crm/views.ts stores one: filter, segments, layouts, grouping, columns, overview. */
  definition: z.record(z.unknown())
}).strict();
export type CrmViewDefault = z.infer<typeof schema>;

export const crmViewDefaultKind: LibraryKind<CrmViewDefault> = {
  kind: CRM_VIEW_DEFAULT,
  title: "Default views and ideas",
  description: "The views every company starts with in the Views app with their one-tap filters, and the ideas New view starts from.",
  idPattern: /^[a-z][a-z0-9_]{0,59}$/,
  schema: schema as unknown as LibraryKind<CrmViewDefault>["schema"],
  titleOf: (data) => data.name,
  validate(data, ctx) {
    const segments = Array.isArray(data.definition.segments) ? data.definition.segments as Record<string, unknown>[] : [];
    return [
      ...(data.definition.filter ? ctx.registries.conditions(data.definition.filter, "definition.filter") : []),
      ...segments.flatMap((segment, index) => ctx.registries.conditions(segment?.filter, `definition.segments.${index}.filter`))
    ];
  },
  // Reads the views code, which a save must not load; the tests run it over every entry.
  async deepCheck(data) {
    const [{ viewDefinitionSchema, layoutsOf }, { viewKind }] = await Promise.all([import("../../crm/views.js"), import("../../crm/kinds/index.js")]);
    if (!viewKind(data.collection)) return [`collection: ${data.collection} is not a kind of view.`];
    const parsed = viewDefinitionSchema.safeParse(data.definition);
    if (!parsed.success) return parsed.error.issues.map(issue => `definition.${issue.path.join(".")}: ${issue.message}`);
    return [parsed.data.layout, ...parsed.data.layouts].filter(layout => !layoutsOf(data.collection).includes(layout)).map(layout => `definition: ${data.collection} cannot be drawn as ${layout}.`);
  }
};
