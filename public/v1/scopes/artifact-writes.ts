import { PlatformError } from "../platform/errors.js";
import { buildScopeArtifactMap, createScopeArtifact, patchScopeArtifact } from "./artifacts.js";
import { readScopeTemplate, saveScopeTemplate } from "./storage.js";

type Json = Record<string, unknown>;
/** One thing a scope makes: `artifact_id` changes the one there is, `type` with `trigger` adds one. */
export type ScopeArtifactWrite = { expected_version: number; artifact_id?: string | undefined; usage_id?: string | undefined; type?: string | undefined; changes: Json; trigger: Json };

/** Saves one thing a scope makes as a new version of the scope: Settings › Project Scopes and the scopes.item.save action. */
export async function writeScopeArtifact(orgId: string, branchId: string, templateId: string, body: ScopeArtifactWrite, authorId: string) {
  const template = await readScopeTemplate(orgId, branchId, templateId) as Json;
  if (body.expected_version !== Number(template.version)) throw new PlatformError("scope_template_version_conflict", 409, "This scope changed. Reload before saving your edit.");
  const now = template.definition as Json, before = buildScopeArtifactMap(now).artifacts;
  const definition = body.artifact_id
    ? patchScopeArtifact(now, body.artifact_id, body.changes, body.usage_id)
    : createScopeArtifact(now, body.type || "", body.changes, body.trigger);
  const saved = await saveScopeTemplate(orgId, branchId, { ...definition, expected_version: body.expected_version }, { publicationAuthorId: authorId });
  const after = buildScopeArtifactMap(definition).artifacts;
  const original = before.find((item) => item.id === body.artifact_id);
  const sourcePath = original?.edit_targets?.find((item) => item.id === body.usage_id)?.path || original?.source_path;
  const changed = original ? after.find((item) => JSON.stringify(item.source_path) === JSON.stringify(sourcePath) && item.type === original.type)
    : after.find((item) => item.type === body.type && !before.some((old) => old.id === item.id));
  return { template: saved, artifact_id: changed?.id };
}
