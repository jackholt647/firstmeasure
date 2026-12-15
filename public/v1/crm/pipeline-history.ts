import { conflict } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";

// A pipeline's version history for the CRM's Pipeline view (docs/architecture/crm-overview.md, "Version history").
// Every save of a scope template is a stored version (scope_template_versions); this reads them as who, when and what
// changed in words, and restores one by saving its definition again: the restore is the newest version and history
// is append-only. Automations live in the definition, so a deleted one comes back with its version. The settings a
// Pipeline edit can also change (intake routing, sources, organization rules) keep their own history
// (work/config-versions.ts).

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

type Stage = { id: string; title: string; deps: string[]; automations: Map<string, string> };
function stagesOf(definition: JsonObject): Map<string, Stage> {
  const out = new Map<string, Stage>();
  const visit = (nodes: unknown[]) => nodes.map(object).forEach((node) => {
    if (text(node.terminology_key).endsWith("stage")) {
      const automations = new Map<string, string>();
      for (const [hook, entries] of Object.entries(object(node.automation_bindings))) for (const entry of list(entries).map(object)) automations.set(`${hook}:${text(entry.id)}`, text(entry.title) || text(entry.automation) || text(entry.id));
      for (const entry of list(node.external_triggers).map(object)) automations.set(`trigger:${text(entry.id)}`, text(entry.title) || text(entry.event) || text(entry.id));
      out.set(text(node.id), { id: text(node.id), title: text(node.title), deps: list(node.depends_on).map(text).sort(), automations });
    }
    visit(list(node.children));
  });
  visit(list(object(definition.work_plan).root_nodes));
  return out;
}

/** What changed from one definition to the next, in words. */
export function describeChange(before: JsonObject | null, after: JsonObject): string[] {
  if (!before) return ["Created"];
  const words: string[] = [];
  for (const [key, label] of [["name", "Renamed the pipeline"], ["color", "Changed its colour"], ["icon", "Changed its icon"]] as const) {
    if (text(before[key]) !== text(after[key])) words.push(key === "name" ? `${label} to “${text(after.name)}”` : label);
  }
  const was = stagesOf(before), now = stagesOf(after);
  for (const [id, stage] of now) if (!was.has(id)) words.push(`Added stage “${stage.title}”`);
  for (const [id, stage] of was) if (!now.has(id)) words.push(`Removed stage “${stage.title}”`);
  for (const [id, stage] of now) {
    const old = was.get(id);
    if (!old) continue;
    if (old.title !== stage.title) words.push(`Renamed stage “${old.title}” to “${stage.title}”`);
    if (old.deps.join(",") !== stage.deps.join(",")) words.push(`Changed the arrows into “${stage.title}”`);
    for (const [key, title] of stage.automations) if (!old.automations.has(key)) words.push(`Added automation “${title}” on “${stage.title}”`);
    for (const [key, title] of old.automations) if (!stage.automations.has(key)) words.push(`Removed automation “${title}” from “${stage.title}”`);
  }
  if (!words.length) {
    const strip = (value: JsonObject) => JSON.stringify({ ...value, metadata: undefined });
    words.push(strip(before) === strip(after) ? "No changes" : "Changed automations or settings");
  }
  return words;
}

const comparable = (definition: JsonObject) => JSON.stringify({ ...definition, metadata: { ...object(definition.metadata), publication_author_id: undefined } });

async function names(orgId: string, ids: string[]) {
  const { readDocument } = await import("../platform/storage.js");
  const out = new Map<string, string>();
  for (const id of [...new Set(ids.filter(Boolean))]) {
    const data = object((await readDocument(orgId, "users", id).catch(() => null))?.data);
    out.set(id, text(data.name) || [text(data.first_name), text(data.last_name)].filter(Boolean).join(" ") || text(data.email) || "");
  }
  return out;
}

export async function pipelineVersions(orgId: string, templateId: string) {
  const { listScopeTemplateVersions, readScopeTemplate } = await import("../scopes/storage.js");
  const template = object(await readScopeTemplate(orgId, "default", templateId));
  const rows = (await listScopeTemplateVersions(orgId, "default", templateId)).map(object).sort((a, b) => Number(a.version) - Number(b.version));
  const people = await names(orgId, rows.map((row) => text(object(object(row.definition).metadata).publication_author_id)));
  const seen = new Map<string, number>();
  const versions = rows.map((row, index) => {
    const definition = object(row.definition);
    const author = text(object(definition.metadata).publication_author_id);
    const key = comparable(definition);
    // The same definition as an earlier version, after other changes: a restore.
    const same = seen.get(key);
    const previous = index ? object(rows[index - 1]!.definition) : null;
    seen.set(key, Number(row.version));
    return {
      version: Number(row.version), at: text(row.published_at || row.created_at),
      author_user_id: author, author_name: people.get(author) || "", by: author ? "person" : "system",
      changes: same !== undefined && previous && comparable(previous) !== key ? [`Restored version ${same}`, ...describeChange(previous, definition)] : describeChange(previous, definition)
    };
  }).reverse();
  return { template_id: templateId, current: Number(template.version || 0), versions };
}

/** Saves an old version's definition as the newest version. */
export async function restorePipeline(orgId: string, userId: string, templateId: string, version: number, expectedRevision: number) {
  const { readScopeTemplate, readScopeTemplateVersion, saveScopeTemplate } = await import("../scopes/storage.js");
  const template = object(await readScopeTemplate(orgId, "default", templateId));
  if (Number(template.version || 0) !== expectedRevision) throw conflict("pipeline_changed", "This pipeline changed since it was read. Reload it.", { revision: Number(template.version || 0) });
  const old = object(await readScopeTemplateVersion(orgId, "default", templateId, version));
  const definition = structuredClone(object(old.definition));
  const { withChangeSource } = await import("../history/source.js");
  const saved = await withChangeSource({ kind: "person", user_id: userId, tool: "crm_pipeline_restore" }, async () =>
    object(await saveScopeTemplate(orgId, "default", { ...definition, id: templateId, expected_version: expectedRevision }, { publicationAuthorId: userId })));
  return { ok: true, revision: Number(saved.version || expectedRevision + 1), restored_from: version };
}

/** The history of a setting the Pipeline view can change, in words. */
export async function configVersions(orgId: string, kind: "routing" | "sources" | "rules") {
  const { CONFIG_HISTORY_MODULES, listConfigVersions, listChanges } = await import("../work/config-versions.js");
  const rows = (await listConfigVersions(orgId, "default", CONFIG_HISTORY_MODULES[kind])).sort((a, b) => a.version - b.version);
  const people = await names(orgId, rows.map((row) => row.author_user_id));
  const items = (data: JsonObject) => kind === "routing" ? list(data.rules) : kind === "sources" ? list(data.sources) : list(data.rules);
  const noun = kind === "routing" ? "routing rule" : kind === "sources" ? "source" : "rule";
  const seen = new Map<string, number>();
  const versions = rows.map((row, index) => {
    const previous = index ? rows[index - 1]! : null;
    const same = seen.get(row.checksum);
    seen.set(row.checksum, row.version);
    let changes = row.source === "baseline" ? ["Before history was kept"] : !previous ? ["First saved"] : listChanges(items(previous.data), items(row.data), noun, (item) => text(item.title) || text(item.label) || text(item.name) || text(item.id));
    if (kind === "routing" && previous && text(previous.data.default_template_id) !== text(row.data.default_template_id)) changes.push("Changed where other new leads go");
    if (kind === "routing" && previous && text(previous.data.routing_mode) !== text(row.data.routing_mode)) changes.push(`Routing is now ${text(row.data.routing_mode) === "formula" ? "by rules" : "one default"}`);
    if (!changes.length) changes = ["Changed settings"];
    if (same !== undefined && previous && previous.checksum !== row.checksum) changes = [`Restored version ${same}`, ...changes];
    return { version: row.version, at: row.created_at, author_user_id: row.author_user_id, author_name: people.get(row.author_user_id) || "", by: row.source, changes };
  }).reverse();
  return { kind, current: rows.at(-1)?.version || 0, versions };
}
