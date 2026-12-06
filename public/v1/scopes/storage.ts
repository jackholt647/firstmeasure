import { createHash } from "node:crypto";

import { badRequest, conflict, notFound, PlatformError } from "../platform/errors.js";
import { getWorkDatabase, type JsonObject } from "../work/storage.js";
import { normalizeWorkPlanBindingKeys } from "../work/bindings.js";
import { scopeTemplateDefinitionSchema, type ScopeTemplateDefinition } from "./schemas.js";
import { defaultScopeLibraryEntries, isIndustryScopeEntry, scopeCopyState, scopeLibraryCopy, scopeLibraryEntries, scopeLibraryEntry } from "./library.js";
import { assertTemplateCategories, isSalesTemplate, templateCategoryIds, withCategoryIds } from "./categories.js";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function parseJson(value: unknown) {
  try {
    return value ? JSON.parse(String(value)) as JsonObject : {};
  } catch {
    return {};
  }
}

function nowIso() {
  return new Date().toISOString();
}

function truthy(value: unknown) {
  if (value === true || value === 1) return true;
  return ["1", "true", "yes", "on"].includes(cleanText(value).toLowerCase());
}

function normalizeScopeFlags(value: unknown) {
  const source = asObject(value);
  const flags: Record<string, boolean> = {};
  for (const [rawId, rawEnabled] of Object.entries(source)) {
    const id = cleanText(rawId);
    if (!id || typeof rawEnabled !== "boolean") continue;
    flags[id] = rawEnabled;
  }
  return flags;
}

async function ensureOrganizationScopeSettings(orgId: string) {
  const db = getWorkDatabase();
  const existing = (await db.prepare("SELECT * FROM organization_scope_settings WHERE organization_id = ?").get(orgId));
  if (existing) return asObject(existing);
  const now = nowIso();
  (await db.prepare(`INSERT INTO organization_scope_settings
    (organization_id, schema_version, revision, flags_json, created_at, updated_at)
    VALUES (?, 1, 1, '{}', ?, ?) ON CONFLICT DO NOTHING`)
    .run(orgId, now, now));
  return asObject((await db.prepare("SELECT * FROM organization_scope_settings WHERE organization_id = ?").get(orgId)));
}

async function organizationScopeSettings(orgId: string) {
  const row = (await ensureOrganizationScopeSettings(orgId));
  return {
    schema_version: Number(row.schema_version || 1),
    revision: Number(row.revision || 1),
    flags: normalizeScopeFlags(parseJson(row.flags_json)),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at)
  };
}

function scopeEnabled(flags: Record<string, boolean>, templateId: string) {
  return Object.prototype.hasOwnProperty.call(flags, templateId) ? flags[templateId] !== false : true;
}

// Organizations whose default templates this process is updating right now. Per organization: updates of
// different organizations run at the same time since store transactions are keyed by organization.
const updatingDefaultTemplates = new Set<string>();

function checksum(definition: ScopeTemplateDefinition) {
  return createHash("sha256").update(JSON.stringify(definition)).digest("hex");
}

function versionId(orgId: string, branchId: string, templateId: string, version: number) {
  const hash = createHash("sha256").update(`${orgId}:${branchId}:${templateId}:${version}`).digest("hex").slice(0, 18);
  return `scope_version_${hash}`;
}

function templateView(row: unknown): JsonObject {
  const value = asObject(row);
  return {
    ...value,
    current_version: Number(value.current_version || 1),
    sort_order: Number(value.sort_order || 0),
    metadata: parseJson(value.metadata_json)
  };
}

function versionView(row: unknown): JsonObject {
  const value = asObject(row);
  return {
    ...value,
    version: Number(value.version || 1),
    definition: withCategoryIds(parseJson(value.definition_json))
  };
}

async function insertVersion(orgId: string, branchId: string, definitionValue: ScopeTemplateDefinition, version: number) {
  const db = getWorkDatabase();
  const definition = scopeTemplateDefinitionSchema.parse(definitionValue);
  const id = versionId(orgId, branchId, definition.id, version);
  const now = nowIso();
  (await db.prepare(`INSERT INTO scope_template_versions (id, organization_id, branch_id, template_id, version, status,
    definition_json, checksum, created_at, published_at) VALUES (?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`)
    .run(id, orgId, branchId, definition.id, version, JSON.stringify(definition), checksum(definition), now, now));
  return (await readScopeTemplateVersion(orgId, branchId, definition.id, version));
}

/**
 * Puts the scope library into an organization's branch (scopes/library.ts): on a branch with no templates, a copy of
 * every default; otherwise a copy of any default it lacks, and the current entry over any untouched copy
 * (`metadata.preset: true`) made from an older one. An edited copy is never touched. Industry scopes are copied
 * only by their CRM pack, but an untouched copy of one follows the library the same way.
 */
export async function ensureDefaultScopeTemplates(orgId: string, branchId = "default") {
  // Every template read comes through here, and the work below holds the organization's lock on the work store, so
  // reads would queue behind each other (the crew job view's first paint, the crew Today list). Look first, without
  // the lock: only an organization that lacks a default or has an untouched copy behind the library takes it.
  if (updatingDefaultTemplates.has(orgId) || !(await defaultScopeTemplatesNeedWork(orgId, branchId))) return;
  return (await getWorkDatabase().transaction(async () => {
  if (updatingDefaultTemplates.has(orgId)) return;
  const db = getWorkDatabase();
  const library = scopeLibraryEntries();
  const defaults = library.filter((entry) => !isIndustryScopeEntry(entry));
  const count = Number(asObject((await db.prepare("SELECT COUNT(*) AS count FROM scope_templates WHERE organization_id = ? AND branch_id = ?").get(orgId, branchId))).count || 0);
  updatingDefaultTemplates.add(orgId);
  try {
    if (count === 0) {
      const now = nowIso();
      let seeded = false;
      await db.transaction(async () => {
        const lockedCount = Number(asObject((await db.prepare("SELECT COUNT(*) AS count FROM scope_templates WHERE organization_id = ? AND branch_id = ?").get(orgId, branchId))).count || 0);
        if (lockedCount === 0) {
          for (const [index, entry] of defaults.entries()) {
            const definition = scopeLibraryCopy(entry);
            (await db.prepare(`INSERT INTO scope_templates (id, organization_id, branch_id, name, description, details, color,
              icon, status, current_version, sort_order, metadata_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)`)
              .run(definition.id, orgId, branchId, definition.name, cleanText(definition.description), cleanText(definition.details),
                cleanText(definition.color), cleanText(definition.icon), librarySortOrder(definition, index), JSON.stringify(definition.metadata || {}), now, now));
            (await insertVersion(orgId, branchId, definition, 1));
          }
          seeded = true;
        }
      
  });
      if (seeded) return;
    }
    // The template row carries its current version's metadata (every save writes both), so one read covers them all.
    const rows = new Map((await db.prepare("SELECT * FROM scope_templates WHERE organization_id = ? AND branch_id = ?").all(orgId, branchId))
      .map((row) => [cleanText(asObject(row).id), templateView(row)] as const));
    for (const entry of library) {
      const template = rows.get(entry.id);
      const index = defaults.indexOf(entry);
      if (!template) {
        if (index >= 0) (await saveScopeTemplate(orgId, branchId, { ...scopeLibraryCopy(entry), sort_order: librarySortOrder(entry.data, index) } as JsonObject, { systemPreset: true }));
        continue;
      }
      if (scopeCopyState(entry, template.metadata) !== "behind") continue;
      try {
        (await saveScopeTemplate(orgId, branchId, { ...scopeLibraryCopy(entry), sort_order: Number(template.sort_order || 0), expected_version: Number(template.current_version) } as JsonObject, { systemPreset: true }));
      } catch (error) {
        if (!(error instanceof PlatformError) || error.code !== "scope_template_version_conflict") throw error;
      }
    }
  } finally {
    updatingDefaultTemplates.delete(orgId);
  }

  }, orgId));
}

/** Whether ensureDefaultScopeTemplates has anything to do: no templates yet, a default missing, or an untouched copy behind. */
async function defaultScopeTemplatesNeedWork(orgId: string, branchId: string) {
  const rows = new Map((await getWorkDatabase().prepare("SELECT id, metadata_json FROM scope_templates WHERE organization_id = ? AND branch_id = ?").all(orgId, branchId))
    .map((row) => [cleanText(asObject(row).id), parseJson(asObject(row).metadata_json)] as const));
  if (!rows.size) return true;
  return scopeLibraryEntries().some((entry) => rows.has(entry.id) ? scopeCopyState(entry, rows.get(entry.id)) === "behind" : !isIndustryScopeEntry(entry));
}

function librarySortOrder(definition: unknown, fallback: number) {
  const value = Number(asObject(definition).sort_order);
  return Number.isInteger(value) ? value : fallback;
}

export async function listScopeTemplates(orgId: string, branchId = "default", options: JsonObject = {}): Promise<JsonObject[]> {
  (await ensureDefaultScopeTemplates(orgId, branchId));
  const settings = (await organizationScopeSettings(orgId));
  const rows = (await getWorkDatabase().prepare(`SELECT * FROM scope_templates WHERE organization_id = ? AND branch_id = ?
    AND (? = 1 OR status <> 'archived') ORDER BY sort_order ASC, name ASC`)
    .all(orgId, branchId, truthy(options.include_archived || options.includeArchived) ? 1 : 0));
  const templates: JsonObject[] = (await Promise.all(rows.map(async (row) => {
    const template = templateView(row);
    const version = (await readScopeTemplateVersion(orgId, branchId, cleanText(template.id), Number(template.current_version)));
    return {
      ...template,
      enabled: scopeEnabled(settings.flags, cleanText(template.id)),
      version: version?.version,
      version_id: version?.id,
      definition: version?.definition || {}
    } as JsonObject;
  })));
  return truthy(options.include_disabled) ? templates : templates.filter((template) => template.enabled !== false);
}

export async function listScopeLibrary(orgId: string, branchId = "default"): Promise<JsonObject[]> {
  const installed = (await listScopeTemplates(orgId, branchId, { include_disabled: true, include_archived: true }));
  return defaultScopeLibraryEntries().map((entry, index) => {
    const definition = structuredClone(entry.data) as unknown as ScopeTemplateDefinition;
    const definitionMetadata = asObject(definition.metadata);
    const launch = asObject(definitionMetadata.field_launch);
    const instances = installed.filter((template) => {
      const templateDefinition = asObject(template.definition);
      const metadata = asObject(templateDefinition.metadata);
      return cleanText(template.id) === definition.id
        || cleanText(metadata.library_template_id || metadata.based_on_preset) === definition.id;
    });
    const enabledInstances = instances.filter((template) => template.status !== "archived" && template.enabled !== false);
    return {
      id: definition.id,
      name: definition.name,
      description: cleanText(definition.description),
      details: cleanText(definition.details),
      color: cleanText(definition.color),
      icon: cleanText(definition.icon),
      category_ids: templateCategoryIds(definition),
      category: cleanText(launch.category) || (isSalesTemplate(definition) ? "Sales" : "Production"),
      keywords: Array.isArray(launch.keywords) ? launch.keywords : [],
      suggested: launch.frequent === true,
      sort_order: index,
      installed_count: instances.length,
      enabled_count: enabledInstances.length,
      installed_scope_ids: instances.map((template) => cleanText(template.id)).filter(Boolean),
      library_revision: entry.revision,
      definition
    };
  });
}

/** How an organization's copies of the scope library stand in a branch (config library `orgCopies.status`). */
export async function scopeLibraryCopyStatus(orgId: string, branchId = "default", ids?: string[]) {
  const rows = new Map((await getWorkDatabase().prepare("SELECT * FROM scope_templates WHERE organization_id = ? AND branch_id = ?").all(orgId, branchId))
    .map((row) => [cleanText(asObject(row).id), templateView(row)] as const));
  return scopeLibraryEntries().filter((entry) => !ids || ids.includes(entry.id)).map((entry) => {
    const template = rows.get(entry.id);
    if (!template) {
      return { id: entry.id, state: "missing" as const, library_revision: entry.revision, ...(isIndustryScopeEntry(entry) ? { detail: "Added by the CRM setup for its industry." } : {}) };
    }
    const metadata = asObject(template.metadata);
    const stamp = asObject(metadata.library_stamp);
    const state = scopeCopyState(entry, metadata);
    const detail = cleanText(template.status) === "archived" ? "In the trash."
      : state === "behind" && !stamp.sha256 ? "Made before the scope library; it upgrades the next time the organization's scopes are read." : "";
    return { id: entry.id, state, library_revision: entry.revision, ...(stamp.revision ? { copy_revision: Number(stamp.revision) } : {}), ...(detail ? { detail } : {}) };
  });
}

/** Puts an organization's copy back to the current library entry, as an untouched copy (config library `orgCopies.reset`). */
export async function resetScopeTemplateToLibrary(orgId: string, branchId: string, templateId: string) {
  const entry = scopeLibraryEntry(templateId);
  if (!entry) throw notFound("scope_template_not_in_library", "That scope template is not in the scope library.");
  const row = (await getWorkDatabase().prepare("SELECT * FROM scope_templates WHERE organization_id = ? AND branch_id = ? AND id = ?").get(orgId, branchId, templateId));
  const sortOrder = row ? Number(templateView(row).sort_order || 0) : librarySortOrder(entry.data, 0);
  return (await saveScopeTemplate(orgId, branchId, { ...scopeLibraryCopy(entry), sort_order: sortOrder } as JsonObject, { systemPreset: true }));
}

/** Copies a library scope template into a branch as an untouched copy, once: an industry pack's scopes (crm/presets.ts). */
export async function installLibraryScopeTemplate(orgId: string, branchId: string, templateId: string) {
  const entry = scopeLibraryEntry(templateId);
  if (!entry) return null;
  return (await saveScopeTemplate(orgId, branchId, scopeLibraryCopy(entry) as unknown as JsonObject, { systemPreset: true }));
}

export async function readScopeTemplate(orgId: string, branchId: string, templateId: string) {
  (await ensureDefaultScopeTemplates(orgId, branchId));
  const row = (await getWorkDatabase().prepare("SELECT * FROM scope_templates WHERE organization_id = ? AND branch_id = ? AND id = ?")
    .get(orgId, branchId, templateId));
  if (!row) throw notFound("scope_template_not_found", "Scope template was not found.");
  const template = templateView(row);
  const version = (await readScopeTemplateVersion(orgId, branchId, templateId, Number(template.current_version)));
  const settings = (await organizationScopeSettings(orgId));
  return {
    ...template,
    enabled: scopeEnabled(settings.flags, templateId),
    version: version?.version,
    version_id: version?.id,
    definition: version?.definition || {}
  };
}

export async function readScopeFlagState(orgId: string, branchId = "default") {
  const settings = (await organizationScopeSettings(orgId));
  const templates = (await listScopeTemplates(orgId, branchId, { include_disabled: true }));
  const flags: Record<string, boolean> = { ...settings.flags };
  const catalog = templates.map((template) => {
    const id = cleanText(template.id);
    const enabled = scopeEnabled(settings.flags, id);
    flags[id] = enabled;
    return {
      id,
      name: cleanText(template.name),
      description: cleanText(template.description),
      details: cleanText(template.details),
      color: cleanText(template.color),
      icon: cleanText(template.icon),
      status: cleanText(template.status || "active") || "active",
      sort_order: Number(template.sort_order || 0),
      version: Number(template.version || template.current_version || 1),
      enabled
    };
  });
  return {
    schema_version: settings.schema_version,
    revision: settings.revision,
    branch_id: branchId,
    flags,
    enabled_scope_ids: catalog.filter((template) => template.enabled).map((template) => template.id),
    catalog,
    created_at: settings.created_at,
    updated_at: settings.updated_at
  };
}

export async function patchScopeFlags(orgId: string, inputValue: JsonObject, branchId = "default") {
  const expectedRevision = Number(inputValue.expected_revision || 0);
  const patch = normalizeScopeFlags(inputValue.flags);
  const knownTemplateIds = new Set((await listScopeTemplates(orgId, branchId, { include_disabled: true, include_archived: true }))
    .map((template) => cleanText(template.id))
    .filter(Boolean));
  const unknownTemplateIds = Object.keys(patch).filter((templateId) => !knownTemplateIds.has(templateId));
  if (unknownTemplateIds.length) {
    throw badRequest("scope_flag_template_not_found", "Scope flags can only reference templates in the requested branch.", {
      template_ids: unknownTemplateIds,
      branch_id: branchId
    });
  }
  const db = getWorkDatabase();
  (await ensureOrganizationScopeSettings(orgId));
  await db.transaction(async () => {
    const current = asObject((await db.prepare("SELECT * FROM organization_scope_settings WHERE organization_id = ?").get(orgId)));
    const currentRevision = Number(current.revision || 1);
    if (!expectedRevision || expectedRevision !== currentRevision) {
      throw conflict("scope_flags_revision_conflict", "Scope flags revision does not match.");
    }
    const flags = { ...normalizeScopeFlags(parseJson(current.flags_json)), ...patch };
    const now = nowIso();
    (await db.prepare(`UPDATE organization_scope_settings SET revision = ?, flags_json = ?, updated_at = ?
      WHERE organization_id = ?`)
      .run(currentRevision + 1, JSON.stringify(flags), now, orgId));
  
  }, orgId);
  return (await readScopeFlagState(orgId, branchId));
}

export async function readScopeTemplateVersion(orgId: string, branchId: string, templateId: string, version?: number) {
  const row = version
    ? (await getWorkDatabase().prepare(`SELECT * FROM scope_template_versions WHERE organization_id = ? AND branch_id = ?
        AND template_id = ? AND version = ?`).get(orgId, branchId, templateId, version))
    : (await getWorkDatabase().prepare(`SELECT * FROM scope_template_versions WHERE organization_id = ? AND branch_id = ?
        AND template_id = ? ORDER BY version DESC LIMIT 1`).get(orgId, branchId, templateId));
  return row ? versionView(row) : null;
}

export async function listScopeTemplateVersions(orgId: string, branchId: string, templateId: string) {
  (await ensureDefaultScopeTemplates(orgId, branchId));
  return (await getWorkDatabase().prepare(`SELECT * FROM scope_template_versions WHERE organization_id = ? AND branch_id = ?
    AND template_id = ? ORDER BY version DESC`).all(orgId, branchId, templateId)).map(versionView);
}

export async function saveScopeTemplate(orgId: string, branchId: string, inputValue: JsonObject, options: { systemPreset?: boolean; publicationAuthorId?: string } = {}) {
  const parsedDefinition = scopeTemplateDefinitionSchema.parse(inputValue);
  // One spelling per event: lifecycle bindings are stored under their hook.
  parsedDefinition.work_plan = normalizeWorkPlanBindingKeys(parsedDefinition.work_plan);
  const conditionIssues = (await import("./dry-run.js")).reviewScopeAutomations(parsedDefinition).filter((issue) => issue.kind === "condition");
  if (conditionIssues.length) {
    throw badRequest("scope_template_conditions", `${conditionIssues[0]!.where}: ${conditionIssues[0]!.message}`, { issues: conditionIssues });
  }
  const { validateScopeProgram } = await import("../work/automations/code.js");
  const validatePrograms = (owner: JsonObject) => {
    for (const entries of Object.values(asObject(owner.automation_bindings))) {
      if (Array.isArray(entries)) for (const binding of entries) {
        if (asObject(binding).automation === "scope.code.run.v1") validateScopeProgram(asObject(binding).input);
      }
    }
    for (const child of (Array.isArray(owner.children) ? owner.children : [])) validatePrograms(asObject(child));
  };
  validatePrograms(parsedDefinition.work_plan);
  for (const node of parsedDefinition.work_plan.root_nodes) validatePrograms(node);
  const db = getWorkDatabase();
  const now = nowIso();
  const expectedVersion = Number(inputValue.expected_version || 0);
  const definitionFields = withCategoryIds({ ...parsedDefinition } as JsonObject);
  delete definitionFields.expected_version;
  if (!options.systemPreset) {
    const prior = (await readScopeTemplateVersion(orgId, branchId, parsedDefinition.id).catch(() => null))?.definition;
    await assertTemplateCategories(orgId, templateCategoryIds(definitionFields), templateCategoryIds(prior || {}));
  }
  await db.transaction(async () => {
    const existing = (await db.prepare("SELECT * FROM scope_templates WHERE organization_id = ? AND branch_id = ? AND id = ?")
      .get(orgId, branchId, parsedDefinition.id));
    const currentVersion = existing ? Number(asObject(existing).current_version || 0) : 0;
    if (existing && expectedVersion && expectedVersion !== currentVersion) {
      throw conflict("scope_template_version_conflict", "Scope template version does not match.");
    }
    const existingMetadata = existing ? parseJson(asObject(existing).metadata_json) : {};
    const definition: ScopeTemplateDefinition = {
      ...definitionFields,
      id: parsedDefinition.id,
      name: parsedDefinition.name,
      work_plan: parsedDefinition.work_plan,
      metadata: options.systemPreset
        ? asObject(parsedDefinition.metadata)
        : {
            ...asObject(parsedDefinition.metadata),
            publication_author_id: options.publicationAuthorId || "",
            ...(existingMetadata.preset === true ? { preset: false, based_on_preset: parsedDefinition.id } : {})
          }
    };
    const nextVersion = currentVersion + 1;
    if (existing) {
      (await db.prepare(`UPDATE scope_templates SET name=?, description=?, details=?, color=?, icon=?, status=?,
        current_version=?, sort_order=?, metadata_json=?, updated_at=? WHERE organization_id=? AND branch_id=? AND id=?`)
        .run(definition.name, cleanText(definition.description), cleanText(definition.details), cleanText(definition.color),
          cleanText(definition.icon), cleanText(definition.status || "active"), nextVersion, Number(definition.sort_order || 0),
          JSON.stringify(definition.metadata || {}), now, orgId, branchId, definition.id));
    } else {
      (await db.prepare(`INSERT INTO scope_templates (id, organization_id, branch_id, name, description, details, color,
        icon, status, current_version, sort_order, metadata_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(definition.id, orgId, branchId, definition.name, cleanText(definition.description), cleanText(definition.details),
          cleanText(definition.color), cleanText(definition.icon), cleanText(definition.status || "active"), nextVersion,
          Number(definition.sort_order || 0), JSON.stringify(definition.metadata || {}), now, now));
    }
    (await insertVersion(orgId, branchId, definition, nextVersion));
  
  }, orgId);
  const savedTemplate=await readScopeTemplate(orgId, branchId, parsedDefinition.id);
  if(savedTemplate)await (await import('../integrations/usage.js')).indexConnectionUses(orgId,`scope:${branchId}:${parsedDefinition.id}`,savedTemplate);
  return savedTemplate;
}

export async function archiveScopeTemplate(orgId: string, branchId: string, templateId: string) {
  const result = (await getWorkDatabase().prepare(`UPDATE scope_templates SET status='archived', updated_at=?
    WHERE organization_id=? AND branch_id=? AND id=?`).run(nowIso(), orgId, branchId, templateId));
  if (!Number(result.changes || 0)) throw notFound("scope_template_not_found", "Scope template was not found.");
  const savedTemplate=await readScopeTemplate(orgId, branchId, templateId);
  if(savedTemplate)await (await import('../integrations/usage.js')).indexConnectionUses(orgId,`scope:${branchId}:${templateId}`,savedTemplate);
  return savedTemplate;
}

export async function setScopeTemplateState(
  orgId: string,
  branchId: string,
  templateId: string,
  inputValue: JsonObject
) {
  const current = (await readScopeTemplate(orgId, branchId, templateId));
  const db = getWorkDatabase();
  const hasTrashed = typeof inputValue.trashed === "boolean";
  const hasEnabled = typeof inputValue.enabled === "boolean";
  if (!hasTrashed && !hasEnabled) {
    throw badRequest("scope_template_state_empty", "Choose whether this board is enabled or in the trash.");
  }

  if (hasTrashed) {
    const nextStatus = inputValue.trashed === true
      ? "archived"
      : cleanText(asObject(current.definition).status || "active") === "draft" ? "draft" : "active";
    (await db.prepare(`UPDATE scope_templates SET status=?, updated_at=?
      WHERE organization_id=? AND branch_id=? AND id=?`)
      .run(nextStatus, nowIso(), orgId, branchId, templateId));
  }

  if (hasEnabled && current.enabled !== inputValue.enabled) {
    const settings = (await organizationScopeSettings(orgId));
    (await patchScopeFlags(orgId, {
      expected_revision: settings.revision,
      flags: { [templateId]: inputValue.enabled }
    }, branchId));
  }

  const template = (await readScopeTemplate(orgId, branchId, templateId));
  await (await import('../integrations/usage.js')).indexConnectionUses(orgId,`scope:${branchId}:${templateId}`,template);
  return {
    template,
    state: {
      enabled: template.enabled !== false,
      trashed: cleanText(asObject(template).status) === "archived"
    }
  };
}

export async function restoreDefaultScopeTemplates(orgId: string, branchId: string, options: { force?: boolean } = {}) {
  return (await getWorkDatabase().transaction(async () => {
  const db = getWorkDatabase();
  const existingCustom = Number(asObject((await db.prepare(`SELECT COUNT(*) AS count FROM scope_templates WHERE organization_id=?
    AND branch_id=? AND json_extract(metadata_json, '$.preset') IS NOT 1`, `SELECT COUNT(*) AS count FROM scope_templates WHERE organization_id=? AND branch_id=? AND (metadata_json::jsonb->>'preset') IS DISTINCT FROM 'true'`).get(orgId, branchId))).count || 0);
  if (existingCustom && options.force !== true) throw conflict("custom_scope_templates_exist", "Default templates cannot be reset while custom templates exist.");
  (await db.prepare("DELETE FROM scope_template_versions WHERE organization_id=? AND branch_id=?").run(orgId, branchId));
  (await db.prepare("DELETE FROM scope_templates WHERE organization_id=? AND branch_id=?").run(orgId, branchId));
  (await ensureDefaultScopeTemplates(orgId, branchId));
  return (await listScopeTemplates(orgId, branchId));

  }, orgId));
}
