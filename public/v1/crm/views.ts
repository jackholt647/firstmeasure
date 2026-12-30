import { isPoolKind } from "../platform/dashboards/pool.js";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { env } from "../src/config/env.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import type { JsonObject } from "../platform/storage.js";
import { evaluateConditions, validateConditions } from "../work/conditions.js";
import { branchScope } from "../workforce/branch-scope.js";
import { relevantDepartmentContext } from "../workforce/department-access.js";
import { VIEW_KINDS, VIEW_KIND_IDS, isViewKind, viewKindOffered, type ViewKindId } from "./kinds/index.js";
import { CRM_COLLECTIONS, type CollectionResult, type CrmCollection, type CrmField, type CrmRow } from "./records.js";

// Saved views and the view query (docs/architecture/crm.md, "Views"). A view is a
// collection, a filter in the one condition contract, a display, and who sees it. Pins
// and hidden views are per person; a preset installs views once by a stable key and
// never overwrites a person's edits.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown) => [...new Set(list(value).map(text).filter(Boolean))];
const now = () => new Date().toISOString();
const parse = (value: unknown, fallback: unknown) => { try { return JSON.parse(text(value)) ?? fallback; } catch { return fallback; } };

// The CRM store: saved views and pins, source spend, and recorded results. Raise
// schemaVersion with every table or column change, or Postgres hosts never run it.
// (3 added crm_scheduled_actions.audience_json on dev on 2026-12-14; it is unused now. Never lower this number.
// 4 added schedule_actions, schedule_action_runs and schedule_layer_settings; crm_scheduled_actions is no longer read.)
let database: SqlStore | undefined;
export function crmViewStore() {
  return database ??= openSqlStore({ id: "crm", filename: path.resolve(env.platformStorageRoot, "crm.sqlite"), schemaVersion: 5, initialize: async db => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS crm_views (
        organization_id TEXT NOT NULL, id TEXT NOT NULL, collection TEXT NOT NULL, name TEXT NOT NULL,
        definition_json TEXT NOT NULL DEFAULT '{}', owner_user_id TEXT NOT NULL DEFAULT '',
        visibility TEXT NOT NULL DEFAULT 'private', role_ids_json TEXT NOT NULL DEFAULT '[]', default_role_ids_json TEXT NOT NULL DEFAULT '[]',
        preset_key TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
        deleted_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS crm_views_org ON crm_views(organization_id, deleted_at, position);
      CREATE TABLE IF NOT EXISTS crm_view_prefs (
        organization_id TEXT NOT NULL, user_id TEXT NOT NULL, view_id TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, user_id, view_id)
      );
      CREATE TABLE IF NOT EXISTS crm_source_spend (
        organization_id TEXT NOT NULL, id TEXT NOT NULL, source_id TEXT NOT NULL,
        period_start TEXT NOT NULL, period_end TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0,
        note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS crm_source_spend_source ON crm_source_spend(organization_id, source_id, period_start);
      CREATE TABLE IF NOT EXISTS crm_results (
        organization_id TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL DEFAULT '', contact_id TEXT NOT NULL DEFAULT '',
        outcome_id TEXT NOT NULL, action TEXT NOT NULL DEFAULT '', channel TEXT NOT NULL DEFAULT 'call', note TEXT NOT NULL DEFAULT '',
        follow_up_at TEXT NOT NULL DEFAULT '', source_row TEXT NOT NULL DEFAULT '', actor_user_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS crm_results_project ON crm_results(organization_id, project_id, created_at);
      CREATE TABLE IF NOT EXISTS crm_scheduled_actions (
        organization_id TEXT NOT NULL, id TEXT NOT NULL, view_id TEXT NOT NULL, action_id TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}', label TEXT NOT NULL DEFAULT '', when_json TEXT NOT NULL DEFAULT '{}', time_zone TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1,
        last_run_json TEXT NOT NULL DEFAULT '', next_run_at TEXT NOT NULL DEFAULT '', lease_until TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS crm_scheduled_actions_due ON crm_scheduled_actions(enabled, next_run_at);
      CREATE INDEX IF NOT EXISTS crm_scheduled_actions_view ON crm_scheduled_actions(organization_id, view_id);
      CREATE TABLE IF NOT EXISTS schedule_actions (
        organization_id TEXT NOT NULL, id TEXT NOT NULL, layer_id TEXT NOT NULL, type_id TEXT NOT NULL, action_id TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}', audience_json TEXT NOT NULL DEFAULT '{}', label TEXT NOT NULL DEFAULT '',
        project_id TEXT NOT NULL DEFAULT '', event_id TEXT NOT NULL DEFAULT '', series_id TEXT NOT NULL DEFAULT '', repeat_json TEXT NOT NULL DEFAULT '',
        time_zone TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', created_by TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1, title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS schedule_actions_active ON schedule_actions(status, organization_id);
      CREATE TABLE IF NOT EXISTS schedule_action_runs (
        organization_id TEXT NOT NULL, event_id TEXT NOT NULL, action_ref TEXT NOT NULL, due_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running', result_json TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, finished_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (organization_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS social_post_drafts (
        organization_id TEXT NOT NULL, user_id TEXT NOT NULL, slot TEXT NOT NULL,
        post_json TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY (organization_id, user_id, slot)
      );
      CREATE TABLE IF NOT EXISTS schedule_layer_settings (
        organization_id TEXT NOT NULL, layer_id TEXT NOT NULL, department_ids_json TEXT NOT NULL DEFAULT '[]',
        updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
        PRIMARY KEY (organization_id, layer_id)
      );
    `);
  } });
}

const sortSchema = z.object({ key: z.string().trim().min(1).max(200), dir: z.enum(["asc", "desc"]).default("asc") }).strict();
/** The overview's widget kinds and the styles each draws (docs/architecture/crm-overview.md). "" = the kind's default. */
export const OVERVIEW_WIDGET_STYLES = {
  pipeline: ["board", "flowchart"], schedule: ["timeline", "agenda"], summary: ["stats"], list: ["compact"], automations: ["words"],
  /** The rows on a map with a collapsible list beside it (GP-700, libraries/apps/crm/map-widget.js); projects and leads. */
  map: ["tray"],
  /** The rows as tiles, as the view's tiles setting draws them, and as a board of stage columns (GP-700). */
  tiles: ["cards"], board: ["columns"]
} as const;
export type OverviewWidgetKind = keyof typeof OVERVIEW_WIDGET_STYLES;
export const OVERVIEW_WIDGET_KINDS = Object.keys(OVERVIEW_WIDGET_STYLES) as OverviewWidgetKind[];
/** An empty `widgets` list means this arrangement; it is never stored until someone changes it. */
export const DEFAULT_OVERVIEW_WIDGETS = [
  { id: "w1", kind: "pipeline", style: "board", span: 12 },
  { id: "w2", kind: "schedule", style: "timeline", span: 12 },
  { id: "w3", kind: "summary", style: "stats", span: 6 },
  { id: "w4", kind: "list", style: "compact", span: 6 }
] as const;
/** A widget of the overview: any kind of the shared dashboard pool (docs/architecture/dashboards.md). A CRM kind's
 *  fields are the ones below; another family's (a stats chart's metric, format, time_preset) are kept as written. */
export const overviewWidgetSchema = z.object({
  id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/),
  kind: z.string().trim().refine(isPoolKind, { message: "Unknown widget kind: use dashboard_kinds for the kinds." }),
  title: z.string().trim().max(120).optional(),
  /** Unknown styles fall back to the kind's default when drawn; stored as written. */
  style: z.string().trim().max(40).default(""),
  /** Columns of 12 (docs/architecture/dashboards.md); views saved before columns say "full" (12) or "half" (6). */
  span: z.union([z.enum(["full", "half"]), z.number().int().min(1).max(12)]).default(12)
    .transform(value => value === "full" ? 12 : value === "half" ? 6 : value),
  /** Collapsed to its header bar; its height goes to the other rows. */
  minimized: z.boolean().optional(),
  options: z.record(z.unknown()).optional()
}).passthrough().refine((widget) => JSON.stringify(widget).length <= 20_000, { message: "A widget is at most 20 KB." });
export const overviewSchema = z.object({
  widgets: z.array(overviewWidgetSchema).max(12).default([])
}).strict().superRefine((value, issue) => {
  const seen = new Set<string>();
  for (const widget of value.widgets) {
    if (seen.has(widget.id)) issue.addIssue({ code: z.ZodIssueCode.custom, message: `Two widgets are called "${widget.id}".`, path: ["widgets"] });
    seen.add(widget.id);
  }
});
/** Every layout a view can be drawn in. `map` (projects and leads on a map, the CRM header floating over it) and `tiles` (a card per row): GP-700. */
/** `pipeline` (GP-717): the overview's pipeline widget over the whole view. */
export const VIEW_LAYOUTS = ["list", "board", "calendar", "overview", "map", "tiles", "pipeline", "assistant", "mosaic"] as const;
export type ViewLayout = typeof VIEW_LAYOUTS[number];
/** The layouts each collection can be drawn in, in the order the layout switch offers them (app.js renderHeader). */
const kindLayouts = (key: "layouts" | "defaults") => Object.fromEntries(VIEW_KIND_IDS.map(id => [id, VIEW_KINDS[id][key]])) as Record<ViewKindId, ViewLayout[]>;
export const COLLECTION_LAYOUTS: Record<CrmCollection, ViewLayout[]> = {
  ...kindLayouts("layouts"),
  opportunities: ["overview", "list", "board", "pipeline", "tiles", "map"],
  projects: ["overview", "list", "board", "pipeline", "tiles", "map"],
  contacts: ["overview", "list", "board", "pipeline", "tiles"],
  follow_ups: ["overview", "list", "board"],
  appointments: ["overview", "list", "calendar", "board"],
  outreach: ["overview"],
  assistant: ["assistant"]
};
/** The layouts a view of each collection offers when it does not say (GP-735; app.js defaultLayouts): the ones that suit most views of it, not every one. */
const DEFAULT_LAYOUTS: Record<CrmCollection, ViewLayout[]> = {
  ...kindLayouts("defaults"),
  opportunities: ["list", "board"],
  projects: ["list", "board", "map"],
  contacts: ["list", "tiles"],
  follow_ups: ["list"],
  appointments: ["list", "calendar"],
  outreach: ["overview"],
  assistant: ["assistant"]
};
/**
 * The layouts a view offers in its switch, in order (GP-715): its own `layouts`, else the one it opens on and its
 * collection's usual ones (GP-735). Every layout is offered only by a view that lists every one.
 */
export function offeredLayouts(collection: CrmCollection, definition: Pick<ViewDefinition, "layout" | "layouts">): ViewLayout[] {
  const all = COLLECTION_LAYOUTS[collection] || ["list"];
  const own = definition.layouts.filter(layout => all.includes(layout));
  return own.length ? own : [...new Set([definition.layout, ...(DEFAULT_LAYOUTS[collection] || ["list"])])].filter(layout => all.includes(layout));
}
export const viewDefinitionSchema = z.object({
  filter: z.object({}).passthrough().default({ match: "all", rules: [] }),
  sort: z.array(sortSchema).max(4).default([]),
  group_by: z.string().trim().max(200).default(""),
  /** The layout the view is drawn in now; a saved view opens on it. One of `layouts` when the view lists them. */
  layout: z.enum(VIEW_LAYOUTS).default("list"),
  /**
   * The layouts (sub-views) the view offers in its layout switch, in order, the first being its primary (GP-715). Empty,
   * nobody chose: a view is read with its collection's usual ones (offeredLayouts, GP-735). One, no switch at all.
   */
  layouts: z.array(z.enum(VIEW_LAYOUTS)).max(VIEW_LAYOUTS.length).default([]).transform(list => [...new Set(list)]),
  /** The overview layout's widgets (docs/architecture/crm-overview.md); kept when the layout changes. */
  overview: overviewSchema.default({ widgets: [] }),
  /** The pipeline layout's own style and options (the pipeline widget's: Board or Flowchart, Open hand-offs, its
   *  board layout), apart from any pipeline widget on the overview; kept when the layout changes. */
  pipeline: z.object({
    style: z.string().trim().max(40).default(""),
    options: z.record(z.unknown()).optional()
  }).strict().refine((value) => JSON.stringify(value).length <= 20_000, { message: "The pipeline's settings are at most 20 KB." }).optional(),
  columns: z.array(z.string().trim().min(1).max(200)).max(40).default([]),
  /**
   * What a tile shows (GP-700, crm/layouts.js): its picture (the project's cover photo, an icon, or initials), up to four
   * fields as pills and one field as a line of text. Left out, the collection's defaults.
   */
  tiles: z.object({
    image: z.enum(["cover", "icon", "initials"]).optional(),
    pills: z.array(z.string().trim().min(1).max(200)).max(4).optional(),
    text: z.string().trim().max(200).optional(),
    /** How big a tile or picture is, 1 (small) to 5 (large): the size slider (GP-776). Left out, 3. */
    size: z.number().int().min(1).max(5).optional()
  }).strict().optional(),
  /**
   * Whether the page's assistant opens with the view (GP-732, docs/architecture/assistant-dock.md), until a person closes
   * it there. Left out (or false), the assistant is as the person left it in the CRM.
   */
  assistant_open: z.boolean().optional(),
  search: z.string().max(200).default(""),
  description: z.string().max(1000).default(""),
  icon: z.string().max(60).default(""),
  /** "ai" when the assistant made the view (FM-551). It stays with the view through later edits by hand. */
  origin: z.enum(["", "ai"]).default(""),
  /** The New view suggestion it was started from (crm/suggestions.ts), so a pinned suggestion finds its view again. */
  suggestion: z.string().trim().max(60).default("")
}).strict();
export type ViewDefinition = z.infer<typeof viewDefinitionSchema>;
/** A view that lists its layouts is drawn in one of them: a layout it does not offer becomes its primary (GP-715). */
export function settleLayout<T extends Pick<ViewDefinition, "layout" | "layouts">>(definition: T): T {
  if (definition.layouts.length && !definition.layouts.includes(definition.layout)) definition.layout = definition.layouts[0]!;
  return definition;
}
const viewInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  collection: z.enum(CRM_COLLECTIONS as [CrmCollection, ...CrmCollection[]]),
  definition: viewDefinitionSchema.default({}),
  visibility: z.enum(["private", "roles", "everyone"]).default("private"),
  role_ids: z.array(z.string().trim().min(1).max(120)).max(40).default([]),
  default_role_ids: z.array(z.string().trim().min(1).max(120)).max(40).default([]),
  position: z.number().int().min(0).max(100000).optional(),
  expected_revision: z.number().int().positive().optional()
}).strict();

export type CrmView = {
  id: string; collection: CrmCollection; name: string; definition: ViewDefinition; owner_user_id: string;
  visibility: "private" | "roles" | "everyone"; role_ids: string[]; default_role_ids: string[]; preset_key: string;
  position: number; revision: number; created_at: string; updated_at: string;
};

function viewFromRow(row: JsonObject): CrmView {
  const collection = text(row.collection) as CrmCollection, definition = viewDefinitionSchema.parse(parse(row.definition_json, {}));
  // A view always says which layouts it offers (GP-735), so nothing that reads one needs the defaults.
  if (!definition.layouts.length) definition.layouts = offeredLayouts(collection, definition);
  return {
    id: text(row.id), collection, name: text(row.name),
    definition, owner_user_id: text(row.owner_user_id),
    visibility: (text(row.visibility) || "private") as CrmView["visibility"], role_ids: strings(parse(row.role_ids_json, [])),
    default_role_ids: strings(parse(row.default_role_ids_json, [])), preset_key: text(row.preset_key),
    position: Number(row.position || 0), revision: Number(row.revision || 1), created_at: text(row.created_at), updated_at: text(row.updated_at)
  };
}

export function viewerRoles(ctx: PlatformAuthContext) {
  return strings([...(ctx.accessProfile?.access_role_ids || []), ctx.role]);
}
export function canManageSharedViews(ctx: PlatformAuthContext) {
  return hasPermission(ctx, "manage_company_settings");
}
function canSee(ctx: PlatformAuthContext, view: CrmView) {
  if (view.visibility === "everyone") return true;
  if (view.visibility === "private") return view.owner_user_id === ctx.userId;
  const roles = viewerRoles(ctx);
  return view.owner_user_id === ctx.userId || view.role_ids.some(id => roles.includes(id)) || canManageSharedViews(ctx);
}
function canEdit(ctx: PlatformAuthContext, view: CrmView) {
  if (view.visibility === "private") return view.owner_user_id === ctx.userId;
  return canManageSharedViews(ctx) || (view.owner_user_id === ctx.userId && !view.preset_key);
}
export function collectionPermission(collection: string) {
  // The assistant acts as the person using it, so its view needs no permission of its own (assistantOffered says whether there is one).
  if (collection === "assistant" || isViewKind(collection)) return "";
  // Outreach reaches people (contacts); its views list no rows of their own.
  return collection === "contacts" || collection === "outreach" ? "view_contacts" : "view_projects";
}

/** Whether this person may use a collection: its permission, and for the assistant's views the assistant itself. */
export async function collectionOffered(ctx: PlatformAuthContext, collection: string) {
  if (isViewKind(collection)) return viewKindOffered(ctx, collection);
  return collection === "assistant" ? can(ctx, "apps.assistant").catch(() => false) : hasPermission(ctx, collectionPermission(collection));
}

function assertFilter(definition: ViewDefinition) {
  const issues = validateConditions(definition.filter, "view filter");
  if (issues.length) throw badRequest("crm_view_filter_invalid", issues[0]!, { issues });
}

export async function listViews(ctx: PlatformAuthContext) {
  const db = crmViewStore();
  const rows = (await db.prepare("SELECT * FROM crm_views WHERE organization_id=? AND deleted_at='' ORDER BY position, created_at").all(ctx.orgId)).map(viewFromRow);
  const prefs = new Map((await db.prepare("SELECT view_id,pinned,hidden,position FROM crm_view_prefs WHERE organization_id=? AND user_id=?").all(ctx.orgId, ctx.userId))
    .map(row => [text(row.view_id), { pinned: Number(row.pinned) === 1, hidden: Number(row.hidden) === 1, position: Number(row.position || 0) }]));
  const roles = viewerRoles(ctx);
  // Where the assistant or a kind of view (Photos, Team) is off, its views are not listed; they are back when it is.
  const asked = [...new Set(rows.map(view => view.collection))].filter((collection): collection is "assistant" | ViewKindId => collection === "assistant" || isViewKind(collection));
  const off = new Set<string>((await Promise.all(asked.map(async collection => await collectionOffered(ctx, collection) ? "" : collection))).filter(Boolean));
  return rows.filter(view => canSee(ctx, view) && !off.has(view.collection)).map(view => {
    const pref = prefs.get(view.id);
    // "*" makes a view everyone's default (a pinned preset).
    const isDefault = view.default_role_ids.some(id => id === "*" || roles.includes(id));
    return {
      ...view, editable: canEdit(ctx, view), is_default: isDefault,
      pinned: pref ? pref.pinned && !pref.hidden : isDefault, hidden: pref?.hidden === true,
      pin_position: pref?.position ?? view.position
    };
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.pin_position - b.pin_position || a.name.localeCompare(b.name));
}

export async function readView(ctx: PlatformAuthContext, id: string) {
  const row = await crmViewStore().prepare("SELECT * FROM crm_views WHERE organization_id=? AND id=? AND deleted_at=''").get(ctx.orgId, text(id));
  if (!row) throw notFound("crm_view_not_found", "That view no longer exists.");
  const view = viewFromRow(row);
  if (!canSee(ctx, view)) throw notFound("crm_view_not_found", "That view no longer exists.");
  return view;
}

export async function saveView(ctx: PlatformAuthContext, id: string, value: unknown) {
  const parsed = viewInputSchema.safeParse(value);
  if (!parsed.success) throw badRequest("crm_view_invalid", parsed.error.issues.map(issue => issue.message).join(" "), { errors: parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`) });
  const input = parsed.data;
  settleLayout(input.definition);
  assertFilter(input.definition);
  if (input.visibility !== "private" && !canManageSharedViews(ctx)) throw forbidden("crm_view_share_denied", "Only someone who manages company settings can share a view.");
  if (input.default_role_ids.length && !canManageSharedViews(ctx)) throw forbidden("crm_view_default_denied", "Only someone who manages company settings can make a view a role's default.");
  const db = crmViewStore(), time = now();
  return await db.transaction(async () => {
    const existing = id ? await db.prepare("SELECT * FROM crm_views WHERE organization_id=? AND id=? AND deleted_at=''").get(ctx.orgId, id) : null;
    if (id && !existing) throw notFound("crm_view_not_found", "That view no longer exists.");
    if (existing) {
      const view = viewFromRow(existing);
      if (!canEdit(ctx, view)) throw forbidden("crm_view_edit_denied", "You can save your changes as a new view.");
      if (input.expected_revision && input.expected_revision !== view.revision) throw conflict("crm_view_changed", "Someone changed this view. Reload it before saving.");
      // A view the assistant made stays marked as one when a person edits it.
      if (view.definition.origin) input.definition.origin = view.definition.origin;
      // So does the suggestion it started from, which the browser does not send back.
      if (view.definition.suggestion && !input.definition.suggestion) input.definition.suggestion = view.definition.suggestion;
      await db.prepare(`UPDATE crm_views SET name=?,collection=?,definition_json=?,visibility=?,role_ids_json=?,default_role_ids_json=?,position=?,revision=revision+1,updated_at=? WHERE organization_id=? AND id=?`)
        .run(input.name, input.collection, JSON.stringify(input.definition), input.visibility, JSON.stringify(input.role_ids), JSON.stringify(input.default_role_ids), input.position ?? view.position, time, ctx.orgId, id);
      return viewFromRow((await db.prepare("SELECT * FROM crm_views WHERE organization_id=? AND id=?").get(ctx.orgId, id))!);
    }
    const viewId = `view_${randomBytes(8).toString("hex")}`;
    const position = input.position ?? Number(object(await db.prepare("SELECT COALESCE(MAX(position),0)+1 AS p FROM crm_views WHERE organization_id=?").get(ctx.orgId)).p || 0);
    await db.prepare(`INSERT INTO crm_views(organization_id,id,collection,name,definition_json,owner_user_id,visibility,role_ids_json,default_role_ids_json,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(ctx.orgId, viewId, input.collection, input.name, JSON.stringify(input.definition), ctx.userId, input.visibility, JSON.stringify(input.role_ids), JSON.stringify(input.default_role_ids), position, time, time);
    await db.prepare("INSERT INTO crm_view_prefs(organization_id,user_id,view_id,pinned,hidden,position,updated_at) VALUES(?,?,?,1,0,?,?) ON CONFLICT(organization_id,user_id,view_id) DO UPDATE SET pinned=1,hidden=0,updated_at=excluded.updated_at")
      .run(ctx.orgId, ctx.userId, viewId, position, time);
    return viewFromRow((await db.prepare("SELECT * FROM crm_views WHERE organization_id=? AND id=?").get(ctx.orgId, viewId))!);
  }, ctx.orgId);
}

export async function deleteView(ctx: PlatformAuthContext, id: string) {
  const view = await readView(ctx, id);
  if (!canEdit(ctx, view)) throw forbidden("crm_view_edit_denied", "You can hide this view instead.");
  await crmViewStore().prepare("UPDATE crm_views SET deleted_at=?,updated_at=? WHERE organization_id=? AND id=?").run(now(), now(), ctx.orgId, view.id);
  return { id: view.id, deleted: true };
}

export async function setViewPreference(ctx: PlatformAuthContext, id: string, value: unknown) {
  const input = z.object({ pinned: z.boolean().optional(), hidden: z.boolean().optional(), position: z.number().int().min(0).max(100000).optional() }).strict().parse(value);
  const view = await readView(ctx, id);
  const db = crmViewStore();
  const prior = object(await db.prepare("SELECT * FROM crm_view_prefs WHERE organization_id=? AND user_id=? AND view_id=?").get(ctx.orgId, ctx.userId, view.id));
  const pinned = input.pinned ?? (Object.keys(prior).length ? Number(prior.pinned) === 1 : false);
  const hidden = input.hidden ?? Number(prior.hidden || 0) === 1;
  await db.prepare(`INSERT INTO crm_view_prefs(organization_id,user_id,view_id,pinned,hidden,position,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(organization_id,user_id,view_id) DO UPDATE SET pinned=excluded.pinned,hidden=excluded.hidden,position=excluded.position,updated_at=excluded.updated_at`)
    .run(ctx.orgId, ctx.userId, view.id, pinned ? 1 : 0, hidden ? 1 : 0, input.position ?? Number(prior.position ?? view.position), now());
  return { id: view.id, pinned, hidden };
}

/** Views a preset ships, installed once by key; a person's later edits are kept. */
export type PresetView = { key: string; name: string; collection: CrmCollection; definition: Partial<ViewDefinition>; pinned?: boolean; default_role_ids?: string[];
  /** Where it sits among the views; defaults to its place in the list installed. */
  position?: number };

/**
 * A preset view's default name changed: views installed under the old name take the new one. A view someone renamed
 * (its name is no longer the old default) is left as they named it.
 */
export async function renamePresetViews(orgId: string, renames: { key: string; from: string; to: string }[]) {
  let renamed = 0;
  for (const rename of renames) {
    const result = await crmViewStore().prepare("UPDATE crm_views SET name=?,revision=revision+1,updated_at=? WHERE organization_id=? AND preset_key=? AND name=? AND deleted_at=''")
      .run(rename.to, now(), orgId, rename.key, rename.from);
    renamed += result.changes;
  }
  return renamed;
}

/**
 * A setting added to a preset view after organizations had it: views of that preset that do not have the setting get
 * it. A view that has its own value keeps it, and so does one whose settings named in `when` were changed from these.
 * An empty list is the schema's default, never a choice (every layout is saved as the whole list, GP-735), so it counts
 * as not set.
 */
export async function addToPresetViews(orgId: string, additions: { key: string; definition: Partial<ViewDefinition>; when?: Record<string, unknown> }[]) {
  let changed = 0;
  const db = crmViewStore();
  // A view's additions are read against what was stored and written once, so one does not hide the next behind defaults.
  for (const key of [...new Set(additions.map(addition => addition.key))]) {
    for (const row of await db.prepare("SELECT id,definition_json FROM crm_views WHERE organization_id=? AND preset_key=? AND deleted_at=''").all(orgId, key)) {
      const stored = object(parse(row.definition_json, {}));
      const unset = (value: unknown) => value === undefined || (Array.isArray(value) && !value.length);
      const missing: JsonObject = {};
      for (const addition of additions.filter(addition => addition.key === key)) {
        if (Object.entries(addition.when || {}).some(([name, value]) => JSON.stringify(stored[name]) !== JSON.stringify(value))) continue;
        const added = Object.fromEntries(Object.entries(addition.definition).filter(([name]) => unset(stored[name]) && missing[name] === undefined));
        if (!Object.keys(added).length) continue;
        Object.assign(missing, added);
        changed++;
      }
      if (!Object.keys(missing).length) continue;
      const definition = settleLayout(viewDefinitionSchema.parse({ ...stored, ...missing }));
      await db.prepare("UPDATE crm_views SET definition_json=?,revision=revision+1,updated_at=? WHERE organization_id=? AND id=?").run(JSON.stringify(definition), now(), orgId, text(row.id));
    }
  }
  return changed;
}

/**
 * A preset view's defaults changed: copies nobody has saved (revision 1) that still hold the old values take the new
 * ones. Any save, and this replacement itself, moves the revision on, so it happens once and never undoes a choice.
 */
export async function replacePresetDefaults(orgId: string, changes: { key: string; from: Partial<ViewDefinition>; to: Partial<ViewDefinition> }[]) {
  let changed = 0;
  const db = crmViewStore();
  for (const change of changes) {
    for (const row of await db.prepare("SELECT id,definition_json FROM crm_views WHERE organization_id=? AND preset_key=? AND revision=1 AND deleted_at=''").all(orgId, change.key)) {
      const stored = object(parse(row.definition_json, {}));
      if (Object.entries(change.from).some(([name, value]) => JSON.stringify(stored[name]) !== JSON.stringify(value))) continue;
      const definition = settleLayout(viewDefinitionSchema.parse({ ...stored, ...change.to }));
      const result = await db.prepare("UPDATE crm_views SET definition_json=?,revision=revision+1,updated_at=? WHERE organization_id=? AND id=? AND revision=1").run(JSON.stringify(definition), now(), orgId, text(row.id));
      changed += result.changes;
    }
  }
  return changed;
}

/** Adds the preset views an organization does not have yet. A preset someone deleted stays deleted. */
export async function installPresetViews(orgId: string, presets: PresetView[]) {
  const db = crmViewStore(), time = now();
  let installed = 0;
  for (const [index, preset] of presets.entries()) {
    const exists = await db.prepare("SELECT id FROM crm_views WHERE organization_id=? AND preset_key=?").get(orgId, preset.key);
    if (exists) continue;
    const definition = settleLayout(viewDefinitionSchema.parse(preset.definition || {}));
    assertFilter(definition);
    await db.prepare(`INSERT INTO crm_views(organization_id,id,collection,name,definition_json,owner_user_id,visibility,role_ids_json,default_role_ids_json,preset_key,position,created_at,updated_at) VALUES(?,?,?,?,?,'','everyone','[]',?,?,?,?,?)`)
      .run(orgId, `view_${preset.key}`, preset.collection, preset.name, JSON.stringify(definition), JSON.stringify(preset.pinned ? ["*"] : preset.default_role_ids || []), preset.key, preset.position ?? index, time, time);
    installed++;
  }
  return installed;
}

// ---- The query -------------------------------------------------------------

/** $me, $my_branches and $my_departments become the viewer's own values before the filter runs. */
export function resolveRelativeValues(filter: unknown, ctx: PlatformAuthContext | null): unknown {
  if (!ctx) return filter;
  const scope = branchScope(ctx), departments = relevantDepartmentContext(ctx);
  const swap = (value: unknown): unknown => {
    if (value === "$me") return ctx.userId;
    if (value === "$my_branches") return scope.own_branch_ids;
    if (value === "$my_departments") return departments.member_department_ids;
    if (Array.isArray(value)) return value.flatMap(v => { const s = swap(v); return Array.isArray(s) ? s : [s]; });
    return value;
  };
  const walk = (node: unknown): unknown => {
    const n = object(node);
    if (Array.isArray(n.rules) || Array.isArray(n.conditions)) return { ...n, ...(Array.isArray(n.rules) ? { rules: list(n.rules).map(walk) } : {}), ...(Array.isArray(n.conditions) ? { conditions: list(n.conditions).map(walk) } : {}) };
    if (text(n.field || n.path)) return { ...n, value: swap(n.value) };
    return node;
  };
  return walk(filter);
}

const nestedRows = new WeakMap<CrmRow, JsonObject>();
/** nestRow, once per row however many views are asked about it (/counts). For reading only. */
function nestedRow(row: CrmRow) { let nested = nestedRows.get(row); if (!nested) nestedRows.set(row, nested = nestRow(row)); return nested; }

/** A flat row as nested paths, so `cf.assignments.estimator` and `milestone.set` read as the condition contract expects. */
export function nestRow(row: CrmRow) {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(row)) {
    const parts = key.split(".");
    let node = out;
    for (const part of parts.slice(0, -1)) { if (!node[part] || typeof node[part] !== "object" || Array.isArray(node[part])) node[part] = {}; node = node[part] as JsonObject; }
    node[parts[parts.length - 1]!] = value;
  }
  return out;
}

function comparable(field: CrmField | undefined, value: unknown) {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return null;
  if (!field) return text(value).toLowerCase();
  if (field.type === "number" || field.type === "money") { const n = Number(value); return Number.isFinite(n) ? n : null; }
  if (field.type === "date") { const t = Date.parse(text(value)); return Number.isFinite(t) ? t : null; }
  if (field.type === "bool") return value === true ? 1 : 0;
  if (field.type === "select" && field.options?.length) { const i = field.options.findIndex(o => o.value === text(value)); return i >= 0 ? i : text(value).toLowerCase(); }
  return text(Array.isArray(value) ? value[0] : value).toLowerCase();
}

export type QueryInput = { definition: Partial<ViewDefinition>; search?: string; offset?: number; limit?: number };

/** Whether a stored filter names a path with a dot (`cf.owner`, `milestone.set`); only those need rows as nested objects. */
function readsNestedPaths(filter: unknown): boolean {
  const n = object(filter);
  // The map form ({ "a.b": value }) and anything else that is not plainly a group of rules is read nested.
  if (!Array.isArray(n.rules) && !Array.isArray(n.conditions)) return text(n.field || n.path) ? text(n.field || n.path).includes(".") : Object.keys(n).length > 0;
  return [...list(n.rules), ...list(n.conditions)].some(readsNestedPaths);
}

/** The rows a view keeps (its filter and search), unsorted, with the parsed definition. */
export function matchingRows(result: CollectionResult, input: Pick<QueryInput, "definition" | "search">, ctx: PlatformAuthContext | null) {
  const definition = viewDefinitionSchema.parse({ ...input.definition, search: input.search ?? input.definition.search ?? "" });
  assertFilter(definition);
  const keeps = rowMatcher(result, definition, ctx);
  return { rows: result.rows.filter(keeps), definition };
}

/** Whether a view keeps a row: its filter (with the viewer's own values) and its search. */
export function rowMatcher(result: CollectionResult, definition: ViewDefinition, ctx: PlatformAuthContext | null) {
  const filter = resolveRelativeValues(definition.filter, ctx);
  const needle = definition.search.toLowerCase();
  const textKeys = result.fields.filter(f => f.type === "text").map(f => f.key);
  const nested = readsNestedPaths(filter);
  return (row: CrmRow) => evaluateConditions(filter, nested ? nestedRow(row) : row, { caseInsensitive: true, payloadFallback: false })
    && (!needle || textKeys.some(key => text(row[key]).toLowerCase().includes(needle)));
}

type FieldMap = Map<string, CrmField>;
const fieldMap = (result: CollectionResult): FieldMap => new Map(result.fields.map(f => [f.key, f]));

/** Rows in the view's order. Each sort value is worked out once per row. */
function sortRows(rows: CrmRow[], result: CollectionResult, definition: ViewDefinition, fields: FieldMap) {
  const sort = definition.sort.length ? definition.sort : [{ key: result.fields.find(f => f.type === "date")?.key || "id", dir: "desc" as const }];
  const keyed = rows.map(row => ({ row, id: text(row.id), keys: sort.map(s => comparable(fields.get(s.key), row[s.key])) }));
  keyed.sort((a, b) => {
    for (let i = 0; i < sort.length; i++) {
      const x = a.keys[i]!, y = b.keys[i]!;
      if (x === y) continue;
      if (x === null) return 1; if (y === null) return -1;
      const order = x < y ? -1 : 1;
      return sort[i]!.dir === "desc" ? -order : order;
    }
    return a.id.localeCompare(b.id);
  });
  return keyed.map(k => k.row);
}

export type QueryGroup = { value: string; label: string; color?: string; icon?: string; count: number; value_cents: number;
  /** An end of the pipeline (crm/ends.ts), drawn after its stages. `window_days`: it holds only what ended in that many days. */
  end?: "cancelled" | "lost"; window_days?: number; from?: string[] };

const groupValue = (row: CrmRow, key: string) => { const v = row[key]; return Array.isArray(v) ? text(v[0]) : typeof v === "boolean" ? String(v) : text(v); };
const valueKeyOf = (fields: FieldMap) => fields.has("value_cents") ? "value_cents" : "";
const sumOf = (rows: CrmRow[], valueKey: string) => valueKey ? rows.reduce((sum, r) => sum + Number(r[valueKey] || 0), 0) : 0;

/** The view's groups with every matching row counted, a select field's options first and in their order. */
function groupsOf(rows: CrmRow[], definition: ViewDefinition, fields: FieldMap): QueryGroup[] {
  if (!definition.group_by) return [];
  const field = fields.get(definition.group_by), valueKey = valueKeyOf(fields);
  const byValue = new Map<string, { count: number; value_cents: number }>();
  for (const option of field?.options || []) byValue.set(option.value, { count: 0, value_cents: 0 });
  for (const row of rows) {
    const g = groupValue(row, definition.group_by), entry = byValue.get(g) || { count: 0, value_cents: 0 };
    entry.count++; if (valueKey) entry.value_cents += Number(row[valueKey] || 0);
    byValue.set(g, entry);
  }
  const options = new Map((field?.options || []).map(o => [o.value, o] as const).reverse());
  const label = (value: string) => options.get(value)?.label || (field?.type === "bool" ? (value === "true" ? "Yes" : "No") : value || "None");
  return [...byValue].map(([value, entry]) => { const option = options.get(value); return { value, label: label(value), color: option?.color, ...(option?.icon ? { icon: option.icon } : {}), ...entry }; })
    .filter(g => g.count > 0 || options.has(g.value));
}

export function runQuery(result: CollectionResult, input: QueryInput, ctx: PlatformAuthContext | null) {
  const { rows: matched, definition } = matchingRows(result, input, ctx);
  const fields = fieldMap(result);
  const rows = sortRows(matched, result, definition, fields);
  const offset = Math.max(0, Number(input.offset) || 0), limit = Math.min(1000, Math.max(1, Number(input.limit) || 100));
  return {
    total: rows.length, offset, limit, rows: rows.slice(offset, offset + limit), groups: groupsOf(rows, definition, fields) as { value: string; label: string; color?: string; icon?: string; count: number; value_cents: number }[],
    value_cents: sumOf(rows, valueKeyOf(fields)),
    fields: result.fields, labels: result.labels, definition
  };
}

// ---- A page of a view (docs/architecture/crm.md, "What a query sends") --------

/** The most rows one grouped page carries, however many groups the view has. */
export const PAGE_ROW_CAP = 400;
export type PageInput = QueryInput & {
  /** The first rows of each group rather than of the whole list. */
  per_group?: number;
  /** Another number of rows for some groups, by value: the depth a person has already scrolled to, 0 for a collapsed one. */
  group_limits?: Record<string, number>;
  /** One group's rows from `offset`: its next page. */
  group?: string;
  /** Only these keys of each row (its id always). `@columns`: the columns the collection shows by itself, and their second lines. */
  row_fields?: string[];
  /** The key of the field list the caller already holds: the list is left out when it has not changed. */
  fields_key?: string;
};
export type PageEnds = { of: (row: CrmRow) => string; groups: Omit<QueryGroup, "count" | "value_cents">[]; extra: CrmRow[] };

const DAY = 86_400_000;
/** The overview's numbers, over every row of the view rather than the ones sent. */
function summaryOf(rows: CrmRow[], keys: string[] | undefined) {
  const since = Date.now() - 30 * DAY;
  const recent = (key: string) => rows.filter(row => Date.parse(text(row[key])) >= since).length;
  // Only a request that asked for the days had them read (readsFor).
  const days = keys && !keys.includes("days_in_stage") ? [] : rows.map(row => row.days_in_stage).filter(value => value !== null && value !== undefined && Number.isFinite(Number(value))).map(Number);
  return { created_30d: recent("created_at"), won_30d: recent("won_at"), lost_30d: recent("lost_at"), avg_days_in_stage: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null };
}

function pick(row: CrmRow, keys: string[]): CrmRow {
  const out: CrmRow = { id: row.id };
  for (const key of keys) if (Object.hasOwn(row, key)) out[key] = row[key];
  return out;
}

/**
 * What a layout draws of a view: the same rows, order, counts and sums as `runQuery`, but only the first rows of each
 * group (or the next page of one) and only the fields asked for. Counts and sums are always of every matching row.
 */
export async function runPage(result: CollectionResult, input: PageInput, ctx: PlatformAuthContext | null, options: { ends?: (matched: CrmRow[], definition: ViewDefinition) => Promise<PageEnds | null> } = {}) {
  const { rows: matched, definition } = matchingRows(result, input, ctx);
  const fields = fieldMap(result), valueKey = valueKeyOf(fields);
  const ends = options.ends ? await options.ends(matched, definition) : null;
  const endOf = ends ? ends.of : () => "";
  const all = sortRows(ends?.extra.length ? [...matched, ...ends.extra] : matched, result, definition, fields);
  const ended = ends ? all.filter(row => endOf(row)) : [], staying = ended.length ? all.filter(row => !endOf(row)) : all;
  const groups = [...groupsOf(staying, definition, fields), ...(ends?.groups || []).map((group): QueryGroup => {
    const own = ended.filter(row => endOf(row) === group.value);
    return { ...group, count: own.length, value_cents: sumOf(own, valueKey) };
  })];
  const keyOf = (row: CrmRow) => endOf(row) || groupValue(row, definition.group_by);
  const offset = Math.max(0, Number(input.offset) || 0), limit = Math.min(1000, Math.max(1, Number(input.limit) || 100));
  let rows: CrmRow[];
  if (input.group !== undefined && definition.group_by) rows = all.filter(row => keyOf(row) === input.group).slice(offset, offset + limit);
  else if (input.per_group && definition.group_by) {
    // Each group's share, in the order the groups are drawn, until the page is full.
    let left = PAGE_ROW_CAP;
    const share = new Map<string, number>();
    for (const group of groups) {
      const asked = input.group_limits?.[group.value];
      const take = Math.min(group.count, asked ?? input.per_group, asked === undefined ? left : 1000);
      share.set(group.value, take); left = Math.max(0, left - take);
    }
    rows = all.filter(row => { const key = keyOf(row), n = share.get(key) || 0; if (n <= 0) return false; share.set(key, n - 1); return true; });
  } else rows = staying.slice(offset, offset + limit);
  const keys = input.row_fields?.flatMap(key => key === "@columns" ? result.fields.filter(field => field.column).flatMap(field => field.sub ? [field.key, field.sub] : [field.key]) : [key]);
  const send = (row: CrmRow) => { const out = keys ? pick(row, keys) : row, end = endOf(row); return end ? { ...out, _end: end } : out; };
  const fields_key = createHash("sha1").update(JSON.stringify([result.fields, result.labels])).digest("base64url").slice(0, 16);
  return {
    // The rows of the view. A lead that ended lately and is only drawn in an end is not one of them.
    total: matched.length, offset, limit, rows: rows.map(send), groups, value_cents: sumOf(matched, valueKey), summary: summaryOf(matched, keys),
    fields_key, ...(input.fields_key === fields_key ? {} : { fields: result.fields, labels: result.labels }), definition
  };
}

/** Row keys that take a read of their own, by the read. Everything else comes with the projects, plans and contacts. */
const READS: Record<"milestones" | "touches" | "follow_ups" | "stage_times", (name: string) => boolean> = {
  milestones: name => name === "milestone" || name.startsWith("milestone."),
  touches: name => name === "last_touch_at",
  follow_ups: name => name === "next_follow_up_at",
  stage_times: name => name === "stage_entered_at" || name === "days_in_stage"
};
export type CrmReads = Record<keyof typeof READS, boolean>;
/**
 * The optional reads a request needs: those behind a field it returns, or that its filter, sort or grouping names. Any
 * text in the filter counts as a name, so a condition written in a shape this does not know still gets its data.
 */
export function readsFor(definition: Partial<ViewDefinition>, rowFields: string[] | undefined): CrmReads | undefined {
  if (!rowFields) return undefined;
  const names = [...rowFields, text(definition.group_by), ...(definition.sort || []).map(s => text(s.key))];
  const walk = (node: unknown) => {
    if (typeof node === "string") names.push(node.trim());
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) { names.push(key); walk(value); }
  };
  walk(definition.filter);
  return Object.fromEntries(Object.entries(READS).map(([read, uses]) => [read, names.some(uses)])) as CrmReads;
}
