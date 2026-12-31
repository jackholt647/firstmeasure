import { createHash } from "node:crypto";
import { libraryEntries } from "../config-library/library.js";
import { CRM_VIEW_DEFAULT, type CrmViewDefault } from "../config-library/kinds/crm_view_default.js";
import type { JsonObject } from "../platform/storage.js";
import { viewKind } from "./kinds/index.js";
import { RETIRED_VIEWS, TAKES_PLACE_OF } from "./retired-views.js";
import { crmViewStore, settleLayout, viewDefinitionSchema, type ViewDefinition } from "./views.js";

// The views a company starts with (docs/architecture/crm.md, "Default views"): config library entries of kind
// `crm_view_default`, copied into the company the first time its views are read. A copy keeps the hash of the entry it
// came from until a person saves it. So a copy nobody changed follows its entry (changed there, changed here; taken out
// there, gone here), a copy someone changed is theirs, and one someone deleted stays deleted.

const text = (value: unknown) => String(value ?? "").trim();
const parse = (value: unknown): JsonObject => { try { return JSON.parse(text(value)) || {}; } catch { return {}; } };

export type DefaultView = CrmViewDefault & { key: string; sha256: string };
/** The default views, in menu order; those of an industry pack only when it is named. */
export function defaultViews(pack?: string): DefaultView[] {
  return entriesFor("view").filter(({ data }) => (data.packs ? !!pack && data.packs.includes(pack) : true))
    .map(({ id, sha256, data }) => ({ ...data, key: id, sha256 }));
}
/** What New view offers to start from, in order. */
export const viewIdeas = (): DefaultView[] => entriesFor("idea").map(({ id, sha256, data }) => ({ ...data, key: id, sha256 }));
const entriesFor = (use: "view" | "idea") => libraryEntries<CrmViewDefault>(CRM_VIEW_DEFAULT)
  .filter(({ data }) => (data.use || "view") === use && viewKind(data.collection))
  .sort((a, b) => a.data.order - b.data.order || a.id.localeCompare(b.id));

const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}` : JSON.stringify(value ?? null);
/** What a view lists and how it arranges it, as one hash: how a default from before the library is told from a changed one. */
export function viewFingerprint(definition: unknown, presetKey = "") {
  const view = viewDefinitionSchema.parse(definition || {});
  // A pipeline's own board names its pipeline; the rest of them are alike.
  const template = presetKey.startsWith("pipeline_") ? presetKey.slice("pipeline_".length) : "";
  const about = canonical([view.filter, view.sort, view.group_by, view.columns, view.overview.widgets, view.segments]);
  return createHash("sha1").update(template ? about.replaceAll(JSON.stringify(template), '"$pipeline"') : about).digest("hex").slice(0, 12);
}

const synced = new Map<string, string>();
/** What the running library says, as one value: when it changes, companies are looked at again. */
const libraryState = () => libraryEntries(CRM_VIEW_DEFAULT).map(entry => entry.sha256).join(",");

/**
 * Brings a company's default views in line with the library: adds the ones it does not have, moves on the copies nobody
 * changed, takes away the ones no longer shipped. Cheap when nothing changed: once per company and library state in a process.
 * `pack` also gives it that industry's own views.
 */
export async function syncDefaultViews(orgId: string, options: { pack?: string } = {}) {
  const state = libraryState();
  if (!options.pack && synced.get(orgId) === state) return { added: 0, updated: 0, removed: 0 };
  const entries = libraryEntries<CrmViewDefault>(CRM_VIEW_DEFAULT).filter(({ data }) => data.use !== "idea");
  // A library with no default views (not loaded, or a store that lost them) never empties anyone's menu.
  if (!entries.length) return { added: 0, updated: 0, removed: 0 };
  const known = new Map(entries.map(entry => [entry.id, entry])), wanted = defaultViews(options.pack);
  const db = crmViewStore(), now = new Date().toISOString();
  const done = await db.transaction(async () => {
    const counts = { added: 0, updated: 0, removed: 0 };
    const rows = await db.prepare("SELECT id,name,preset_key,definition_json,library_sha,deleted_at FROM crm_views WHERE organization_id=? AND preset_key<>''").all(orgId);
    const own = new Map(rows.map(row => [text(row.preset_key), row]));
    for (const view of wanted) {
      if (own.has(view.key)) continue;
      const before = own.get(TAKES_PLACE_OF[view.key] || "");
      if (before && !text(before.deleted_at) && (text(before.library_sha) || !isRetired(text(before.preset_key), text(before.name), parse(before.definition_json)))) continue;
      const definition = settleLayout(viewDefinitionSchema.parse(view.definition));
      await db.prepare(`INSERT INTO crm_views(organization_id,id,collection,name,definition_json,owner_user_id,visibility,role_ids_json,default_role_ids_json,preset_key,library_sha,position,created_at,updated_at) VALUES(?,?,?,?,?,'','everyone','[]',?,?,?,?,?,?)`)
        .run(orgId, `view_${view.key}`, view.collection, view.name, JSON.stringify(definition), view.pinned ? '["*"]' : "[]", view.key, view.sha256, view.order, now, now);
      counts.added++;
    }
    const used = rows.length ? await usedByActions(orgId) : new Set<string>();
    for (const row of rows) {
      if (text(row.deleted_at)) continue;
      const key = text(row.preset_key), sha = text(row.library_sha), entry = known.get(key);
      if (entry?.sha256 === sha) continue;
      // Saved by someone: theirs. A default from before the library has no hash; what it lists says whether it was changed.
      if (sha === "own" || !sha && !isRetired(key, text(row.name), parse(row.definition_json))) continue;
      if (entry && viewKind(entry.data.collection)) {
        const definition = settleLayout(viewDefinitionSchema.parse(entry.data.definition));
        await db.prepare("UPDATE crm_views SET name=?,collection=?,definition_json=?,default_role_ids_json=?,position=?,library_sha=?,revision=revision+1,updated_at=? WHERE organization_id=? AND id=?")
          .run(entry.data.name, entry.data.collection, JSON.stringify(definition), entry.data.pinned ? '["*"]' : "[]", entry.data.order, entry.sha256, now, orgId, text(row.id));
        counts.updated++;
      } else if (!entry && !used.has(text(row.id))) {
        await db.prepare("UPDATE crm_views SET deleted_at=?,updated_at=? WHERE organization_id=? AND id=?").run(now, now, orgId, text(row.id));
        counts.removed++;
      }
    }
    return counts;
  }, orgId);
  synced.set(orgId, state);
  return done;
}

/** A default from before the library (GP-774) that nobody changed. One somebody renamed, filtered or rearranged is theirs now. */
function isRetired(key: string, name: string, definition: JsonObject) {
  const retired = RETIRED_VIEWS[key.startsWith("pipeline_") ? "pipeline_*" : key];
  if (!retired || (retired.names.length && !retired.names.includes(name))) return false;
  try { return retired.as.includes(viewFingerprint(definition, key)); } catch { return false; }
}

/** Views something scheduled still reaches: those stay, whatever the library says. */
async function usedByActions(orgId: string) {
  const rows = await crmViewStore().prepare("SELECT audience_json FROM schedule_actions WHERE organization_id=? AND status='active'").all(orgId);
  return new Set(rows.map(row => text(parse(row.audience_json).view_id)).filter(Boolean));
}

/** For tests: the next read looks at every company again. */
export function forgetSyncedViews() { synced.clear(); }
export type { ViewDefinition };
