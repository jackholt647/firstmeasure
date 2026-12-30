import type { PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import type { CrmField, CrmRow } from "../records.js";
import type { ViewDefinition, ViewLayout } from "../views.js";

/**
 * Kinds of view that read themselves (docs/architecture/feed-views.md). The CRM's own collections build every row in
 * memory; a kind declared here answers a page at a time, checks who may see each thing itself, and has its own browser
 * renderer (public/libraries/view-kinds). Everything else about a view is the same: it is saved, named, pinned, shared,
 * filtered with the one condition contract and put on a dashboard like any other.
 *
 * Adding one: a line here (what it is and how it is drawn), a module with `KindModule`, and a renderer registered with
 * `FirstMateViewKinds.register`.
 */
export type ViewKindId = "photos" | "activity" | "team";
export type KindScope = { project_id?: string; contact_id?: string };
export type KindPageInput = { definition: Partial<ViewDefinition>; search?: string; after?: string; limit?: number; scope?: KindScope };
/** `items` newest first. `next` is empty at the end; a page may be short and still have more. */
export type KindPage = { items: CrmRow[]; next: string } & JsonObject;
export type KindModule = {
  /** Whether this person has it: the organization's switches and their own permissions. */
  offered: (ctx: PlatformAuthContext) => Promise<boolean>;
  fields: (ctx: PlatformAuthContext) => Promise<CrmField[]>;
  page: (ctx: PlatformAuthContext, input: KindPageInput) => Promise<KindPage>;
  /** What the one-tap filters offer. */
  facets?: (ctx: PlatformAuthContext, scope: KindScope) => Promise<JsonObject>;
};
export type ViewKind = { label: string; term: string; icon: string; layouts: ViewLayout[]; defaults: ViewLayout[];
  /** What a new view of this kind starts as. */
  start: Partial<ViewDefinition>; load: () => Promise<KindModule> };

export const VIEW_KINDS: Record<ViewKindId, ViewKind> = {
  photos: { label: "Photos", term: "feed.photos", icon: "fa-images", layouts: ["mosaic", "list"], defaults: ["mosaic", "list"],
    // Satellite pictures are left out by an ordinary rule, so anyone can take it off.
    start: { layout: "mosaic", layouts: ["mosaic", "list"], filter: { match: "all", rules: [{ field: "satellite", operator: "equals", value: false }] }, sort: [{ key: "at", dir: "desc" }] }, load: async () => (await import("./photos.js")).photosKind },
  activity: { label: "Activity", term: "feed.activity", icon: "fa-bolt", layouts: ["list"], defaults: ["list"], start: { layout: "list", layouts: ["list"], sort: [{ key: "at", dir: "desc" }] }, load: async () => (await import("./activity.js")).activityKind },
  team: { label: "Team", term: "feed.team", icon: "fa-users", layouts: ["list"], defaults: ["list"], start: { layout: "list", layouts: ["list"], sort: [{ key: "at", dir: "desc" }] }, load: async () => (await import("./team.js")).teamKind }
};
export const VIEW_KIND_IDS = Object.keys(VIEW_KINDS) as ViewKindId[];
export const isViewKind = (value: unknown): value is ViewKindId => typeof value === "string" && Object.hasOwn(VIEW_KINDS, value);
export async function viewKindOffered(ctx: PlatformAuthContext, id: ViewKindId) {
  return (await VIEW_KINDS[id].load()).offered(ctx).catch(() => false);
}
/** What the browser is told of a kind. */
export const viewKindInfo = (id: ViewKindId) => { const { label, term, icon, layouts, defaults, start } = VIEW_KINDS[id]; return { label, term, icon, layouts, defaults, start, kind: true }; };
