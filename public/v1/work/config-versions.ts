import { createHash } from "node:crypto";
import { conflict, notFound } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { getWorkDatabase } from "./storage.js";

// Append-only history of an organization's settings that are stored as one branch module and are changed from the
// CRM's Pipeline view: intake routing, the lead source catalog and the organization's automation rules (new-lead
// rules among them). Scope templates keep their own history (scope_template_versions). Each save through the
// module's own writer appends a version; a restore saves the old data through that same writer, so it is a new
// version and nothing in history is changed (docs/architecture/crm-overview.md, "Version history").

export const CONFIG_HISTORY_MODULES = {
  routing: "intake_routing",
  sources: "crm_sources",
  rules: "automation_rules"
} as const;
export type ConfigHistoryKind = keyof typeof CONFIG_HISTORY_MODULES;

const text = (value: unknown) => String(value ?? "").trim();
const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as JsonObject)[key])}`).join(",")}}` : JSON.stringify(value ?? null);
export const contentChecksum = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex").slice(0, 24);

type Row = { version: number; data: JsonObject; checksum: string; author_user_id: string; source: string; created_at: string };
const fromRow = (row: JsonObject): Row => ({ version: Number(row.version), data: JSON.parse(text(row.data_json) || "{}"), checksum: text(row.checksum), author_user_id: text(row.author_user_id), source: text(row.source), created_at: text(row.created_at) });

/**
 * Records a save. The first save of a module that already held something records that first, as the version
 * history starts from (with no author), so the state before the first edit can be restored. An unchanged save
 * records nothing.
 */
export async function recordConfigVersion(orgId: string, branchId: string, moduleId: string, input: { before?: unknown; after: unknown; author_user_id?: string }) {
  const db = getWorkDatabase();
  const { currentChangeSource } = await import("../history/source.js");
  const source = currentChangeSource();
  const branch = text(branchId) || "default";
  await db.transaction(async () => {
    const last = await db.prepare("SELECT version, checksum FROM config_versions WHERE organization_id = ? AND branch_id = ? AND module_id = ? ORDER BY version DESC LIMIT 1").get(orgId, branch, moduleId) as JsonObject | undefined;
    let version = Number(last?.version || 0);
    const insert = async (data: unknown, author: string, kind: string) => {
      version += 1;
      await db.prepare(`INSERT INTO config_versions (organization_id, branch_id, module_id, version, data_json, checksum, author_user_id, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(orgId, branch, moduleId, version, JSON.stringify(data ?? {}), contentChecksum(data ?? {}), author, kind, new Date().toISOString());
    };
    // Before the first save the module held its defaults (`before` is what its reader gave then).
    if (!last && input.before !== undefined && input.before !== null && contentChecksum(input.before) !== contentChecksum(input.after)) await insert(input.before, "", "baseline");
    const lastChecksum = version === Number(last?.version || 0) ? text(last?.checksum) : contentChecksum(input.before);
    if (lastChecksum === contentChecksum(input.after) && version) return;
    await insert(input.after, text(input.author_user_id) || text(source.user_id), text(source.tool) || (input.author_user_id && source.kind === "system" ? "person" : source.kind));
  }, orgId);
}

export async function listConfigVersions(orgId: string, branchId: string, moduleId: string) {
  return (await getWorkDatabase().prepare("SELECT * FROM config_versions WHERE organization_id = ? AND branch_id = ? AND module_id = ? ORDER BY version DESC LIMIT 200")
    .all(orgId, text(branchId) || "default", moduleId) as JsonObject[]).map(fromRow);
}

export async function readConfigVersion(orgId: string, branchId: string, moduleId: string, version: number) {
  const row = await getWorkDatabase().prepare("SELECT * FROM config_versions WHERE organization_id = ? AND branch_id = ? AND module_id = ? AND version = ?")
    .get(orgId, text(branchId) || "default", moduleId, version) as JsonObject | undefined;
  if (!row) throw notFound("config_version_not_found", "That version is not in the history.");
  return fromRow(row);
}

/** The latest version number, which a restore names as `expected_version`. */
export async function latestConfigVersion(orgId: string, branchId: string, moduleId: string) {
  const row = await getWorkDatabase().prepare("SELECT MAX(version) AS v FROM config_versions WHERE organization_id = ? AND branch_id = ? AND module_id = ?").get(orgId, text(branchId) || "default", moduleId) as JsonObject | undefined;
  return Number(row?.v || 0);
}

/** Saves an old version through the module's own writer: the restore is the newest version. */
export async function restoreConfigVersion(orgId: string, kind: ConfigHistoryKind, version: number, expectedVersion: number) {
  const moduleId = CONFIG_HISTORY_MODULES[kind];
  if (await latestConfigVersion(orgId, "default", moduleId) !== expectedVersion) throw conflict("config_changed", "This changed since it was read. Reload it.", { version: await latestConfigVersion(orgId, "default", moduleId) });
  const { data } = await readConfigVersion(orgId, "default", moduleId, version);
  if (kind === "routing") {
    const { readIntakeRouting, saveIntakeRouting } = await import("../scopes/router.js");
    const current = await readIntakeRouting(orgId, "default");
    await saveIntakeRouting(orgId, "default", { expected_revision: Number((current as JsonObject).revision || 0), data });
  } else if (kind === "sources") {
    const { saveSourceCatalog } = await import("../crm/sources.js");
    await saveSourceCatalog(orgId, data);
  } else {
    const { readAutomationRules, saveAutomationRules } = await import("./rules.js");
    const { currentChangeSource } = await import("../history/source.js");
    const current = await readAutomationRules(orgId, "default");
    await saveAutomationRules(orgId, "default", { expected_revision: current.revision, data }, { authorUserId: text(currentChangeSource().user_id) });
  }
  return { version: await latestConfigVersion(orgId, "default", moduleId), restored_from: version };
}

/** Plain-English differences between two lists of records with ids (rules, sources). */
export function listChanges(before: unknown[], after: unknown[], noun: string, name: (item: JsonObject) => string) {
  const byId = (items: unknown[]) => new Map(items.map((item) => [text((item as JsonObject).id), item as JsonObject]));
  const was = byId(before), now = byId(after), words: string[] = [];
  for (const [id, item] of now) if (!was.has(id)) words.push(`Added ${noun} “${name(item)}”`);
  for (const [id, item] of was) if (!now.has(id)) words.push(`Removed ${noun} “${name(item)}”`);
  for (const [id, item] of now) if (was.has(id) && contentChecksum(item) !== contentChecksum(was.get(id))) words.push(`Changed ${noun} “${name(item)}”`);
  const order = (map: Map<string, JsonObject>) => [...map.keys()].filter((id) => was.has(id) && now.has(id)).join(",");
  if (!words.length && order(was) !== order(now)) words.push(`Reordered ${noun}s`);
  return words;
}
