import { env } from "../src/config/env.js";
import "./capability_defs.js";
import {
  capabilityValuesForUser,
  capabilityDefinition,
  flattenGroupedValues,
  firstMeasureSignupValues,
  groupCapabilityValues,
  newOrganizationCapabilityValues,
  normalizeCapabilityValue,
  resolveCapabilities,
  valueCapabilities,
  type CapabilityValue,
  type NormalizedCapability
} from "./capabilities.js";
import { FLAG_INTRODUCTIONS_KEY, FLAG_OVERRIDES_KEY } from "./flag-rollouts.js";
import { mutatePlatformConfiguration, readGlobal, type JsonObject } from "./storage.js";
import { libraryData, libraryEntry } from "../config-library/library.js";
import type { LibraryEntry } from "../config-library/contracts.js";
import type { AppFlagDefaultsData } from "../config-library/kinds/app_flag_defaults.js";
import { importPlatformConfigurationOnce, saveLibraryEntry } from "./capability-library.js";
import type { Author } from "../config-library/contracts.js";

/**
 * Legacy app-flags compatibility layer.
 *
 * The capability registry (`capabilities.ts` + `capability_defs.ts`) is the
 * single source of truth. This module derives the historical
 * `group.flag`-shaped registry, defaults, resolution, and API payloads from
 * it so every existing `isAppFlagEnabled(orgId, group, flag)` call site,
 * the stored `data.app_flags` document shape, the internal operator console,
 * and the legacy client module keep working unchanged.
 */

export type AppFlagGroup = string;
export type AppFlagValue = boolean | number | string;
export type AppPlacement = "sidebar" | "more" | "settings" | "hidden";

const APP_PLACEMENTS = new Set<AppPlacement>(["sidebar", "more", "settings", "hidden"]);

export type AppFlagDefinition = {
  group: AppFlagGroup;
  flag: string;
  key: string;
  type: "boolean" | "number" | "select" | "multi_select";
  label: string;
  description: string;
  default: AppFlagValue;
  requires: string[];
  options?: Array<string | [string, string]>;
  min?: number;
  step?: number;
};

export type AppVariantDefinition = {
  family: string;
  key: string;
  label: string;
  description: string;
  requires: string[];
};

const APP_VARIANT_REGISTRY: Record<string, AppVariantDefinition[]> = {
  "firstmeasure.referral_offer": [
    {
      family: "firstmeasure.referral_offer",
      key: "gift_card_50",
      label: "$50 Gift Card",
      description: "Referrer receives a $50 gift card for each qualified signup.",
      requires: ["firstmeasure.referral_program_banner"]
    },
    {
      family: "firstmeasure.referral_offer",
      key: "credits_50",
      label: "$50 Free Credits",
      description: "Referrer receives $50 in FirstMate credits for each qualified signup.",
      requires: ["firstmeasure.referral_program_banner"]
    }
  ]
};

const TEST_APP_FLAG_ADMIN_EMAILS = new Set(["notifications@1m8.ai"]);

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function legacyDefinition(node: NormalizedCapability): Omit<AppFlagDefinition, "key"> {
  return {
    group: node.group,
    flag: node.flag,
    type: node.type || "boolean",
    label: node.label,
    description: node.description,
    default: node.default as AppFlagValue,
    requires: [...(node.parent ? [node.parent] : []), ...node.requires],
    ...(node.options.length ? { options: node.options.map((option) => [...option] as [string, string]) } : {}),
    ...(node.min !== undefined ? { min: node.min } : {}),
    ...(node.step !== undefined ? { step: node.step } : {})
  };
}

function flagRegistry() {
  const entries: Record<string, Omit<AppFlagDefinition, "key">> = {};
  for (const node of valueCapabilities()) entries[node.key] = legacyDefinition(node);
  return entries;
}

function flagGroups(): AppFlagGroup[] {
  return Array.from(new Set(valueCapabilities().map((node) => node.group)));
}

function defaultsByGroup() {
  const defaults: Record<AppFlagGroup, Record<string, AppFlagValue>> = {};
  for (const node of valueCapabilities()) {
    const groupDefaults = defaults[node.group] ?? (defaults[node.group] = {});
    groupDefaults[node.flag] = node.default as AppFlagValue;
  }
  return defaults;
}

function normalizeGroup(value: string): AppFlagGroup | "" {
  const group = cleanText(value).toLowerCase();
  return flagGroups().includes(group) ? group : "";
}

function normalizeVariantKey(family: string, value: unknown) {
  const key = cleanText(value).toLowerCase();
  if (!family || !key) return "";
  return (APP_VARIANT_REGISTRY[family] || []).some((variant) => variant.key === key) ? key : "";
}

export function appFlagDefinitions() {
  return Object.entries(flagRegistry()).map(([key, definition]) => ({
    key,
    ...definition,
    defaultValue: definition.default,
    requires: [...definition.requires],
    options: definition.options ? [...definition.options] : undefined
  })) as AppFlagDefinition[];
}

export function appVariantDefinitions() {
  return Object.values(APP_VARIANT_REGISTRY).flatMap((variants) => variants.map((variant) => ({
    ...variant,
    requires: [...variant.requires]
  }))) as AppVariantDefinition[];
}

export function appFlagDefaults() {
  return JSON.parse(JSON.stringify(defaultsByGroup())) as Record<AppFlagGroup, Record<string, AppFlagValue>> & { firstmeasure: Record<string, AppFlagValue> };
}

export function normalizeFullAppFlags(input: JsonObject = {}) {
  const source = asObject(input.app_flags || input.flags || input);
  const flat = { ...Object.fromEntries(valueCapabilities().map((node) => [node.key, node.default as CapabilityValue])), ...flattenGroupedValues(source) };
  return groupCapabilityValues(flat) as Record<AppFlagGroup, Record<string, AppFlagValue>>;
}

const APP_FLAG_DEFAULTS_KIND = "app_flag_defaults";
/** Only the groups that set something. */
const sparseFlags = (flags: Record<string, Record<string, AppFlagValue>>) => Object.fromEntries(Object.entries(flags).filter(([, values]) => Object.keys(values).length));
const APP_FLAG_DEFAULTS_ID = "new_organization";

/** Flag defaults an operator saved in the platform configuration before they were a library entry come across once. */
function importLegacyAppFlagDefaults() {
  return importPlatformConfigurationOnce(APP_FLAG_DEFAULTS_KIND, (document) => {
    const data = asObject(document.data);
    const flags = normalizeAppFlagInput(asObject(data.app_flags || data.feature_flags || document.app_flags || document.feature_flags));
    const kept = sparseFlags(flags);
    return Object.keys(kept).length ? [{ kind: APP_FLAG_DEFAULTS_KIND, id: APP_FLAG_DEFAULTS_ID, data: { app_flags: kept } }] : [];
  });
}

/** The operator's flag defaults for new organizations (library kind app_flag_defaults), as stored: grouped, sparse. */
export async function readNewOrganizationAppFlagOverrides() {
  await importLegacyAppFlagDefaults();
  return normalizeAppFlagInput(asObject(libraryData<AppFlagDefaultsData>(APP_FLAG_DEFAULTS_KIND, APP_FLAG_DEFAULTS_ID)?.app_flags));
}

/** Saves the operator's flag defaults for new organizations as a new revision of the library entry. */
export async function saveNewOrganizationAppFlagOverrides(input: JsonObject, author: Author) {
  await importLegacyAppFlagDefaults();
  const flags = normalizeAppFlagInput(input);
  const kept = sparseFlags(flags);
  const saved = await saveLibraryEntry(APP_FLAG_DEFAULTS_KIND, APP_FLAG_DEFAULTS_ID, { app_flags: kept }, author);
  // TEMPORARY mirror: the internal PHP console (public/measure/internal/index.php, portalFeatureFlagReadDefaultRecord)
  // still reads config/app_flag_defaults.json directly. Keep writing that document, marked as already imported so it is
  // never read back into the library, until the console reads GET /v1/internal/admin/app-flag-defaults; then delete this.
  const record = appFlagDefaultsRecord(saved.entry as unknown as LibraryEntry<AppFlagDefaultsData>);
  await mutatePlatformConfiguration(APP_FLAG_DEFAULTS_KIND, () => ({ ...record, library_imported_at: new Date().toISOString(), library_mirror: true }));
  return record;
}

function appFlagDefaultsRecord(entry: LibraryEntry<AppFlagDefaultsData> | null) {
  return {
    schema_version: 1,
    id: "app_flag_defaults",
    data: { app_flags: sparseFlags(normalizeAppFlagInput(asObject(entry?.data.app_flags))) },
    revision: entry?.revision ?? 0,
    updated_at: entry?.updated_at || "",
    updated_by: entry?.updated_by || ""
  };
}

/** The operator's flag defaults in the record shape the platform configuration document had (`{data: {app_flags}}`). */
export async function readNewOrganizationAppFlagDefaultsRecord() {
  await importLegacyAppFlagDefaults();
  return appFlagDefaultsRecord(libraryEntry<AppFlagDefaultsData>(APP_FLAG_DEFAULTS_KIND, APP_FLAG_DEFAULTS_ID));
}

/**
 * What a newly registered organization starts with: the signup preset (or the capability defaults), the operator's
 * flag defaults over it, and the signup preset's fixed FirstMeasure start last.
 */
export async function newOrganizationAppFlagDefaults() {
  const overrides = flattenGroupedValues(await readNewOrganizationAppFlagOverrides());
  const start = await newOrganizationCapabilityValues();
  return groupCapabilityValues(firstMeasureSignupValues({ ...start, ...overrides })) as Record<AppFlagGroup, Record<string, AppFlagValue>>;
}

export async function rawAppFlags(orgId: string) {
  const globalDoc = await readGlobal(orgId);
  const data = asObject(globalDoc.data);
  const flat = {
    ...Object.fromEntries(valueCapabilities().map((node) => [node.key, node.default as CapabilityValue])),
    ...flattenGroupedValues(asObject(data.app_flags || data.feature_flags))
  };
  return groupCapabilityValues(flat) as Record<AppFlagGroup, Record<string, AppFlagValue>>;
}

export async function rawAppVariants(orgId: string) {
  const globalDoc = await readGlobal(orgId);
  const data = asObject(globalDoc.data);
  const source = asObject(data.app_variants || data.feature_variants);
  const normalized: Record<string, string | null> = {};
  for (const family of Object.keys(APP_VARIANT_REGISTRY)) {
    const key = normalizeVariantKey(family, source[family]);
    normalized[family] = key || null;
  }
  return normalized;
}

export async function rawAppPlacements(orgId: string) {
  const globalDoc = await readGlobal(orgId);
  const data = asObject(globalDoc.data);
  return normalizeAppPlacementInput(data.app_placements);
}

/**
 * Normalizes the operator-managed app launcher projection. App ids deliberately
 * remain manifest ids (for example `portal.equipment`) so adding a new app does
 * not require a backend registry change.
 */
export function normalizeAppPlacementInput(input: unknown) {
  const source = asObject(input);
  const normalized: Record<string, AppPlacement> = {};
  for (const [rawId, rawPlacement] of Object.entries(source)) {
    const id = cleanText(rawId).toLowerCase();
    const placement = cleanText(rawPlacement).toLowerCase() as AppPlacement;
    if (!/^[a-z0-9][a-z0-9._-]{1,119}$/.test(id) || !APP_PLACEMENTS.has(placement)) continue;
    normalized[id] = placement;
  }
  return normalized;
}

export async function rawAppOrder(orgId: string) {
  const globalDoc = await readGlobal(orgId);
  return normalizeAppOrderInput(asObject(globalDoc.data).app_order);
}

/**
 * The order of the apps pinned to the left column (GP-52): manifest app ids,
 * first is the home app the portal opens on. Pinned apps it does not list
 * follow them in their default order. Data only, beside `app_placements`.
 */
export function normalizeAppOrderInput(input: unknown) {
  const ids = (Array.isArray(input) ? input : []).map((id) => cleanText(id).toLowerCase())
    .filter((id) => /^[a-z0-9][a-z0-9._-]{1,119}$/.test(id));
  return [...new Set(ids)].slice(0, APP_ORDER_LIMIT);
}
const APP_ORDER_LIMIT = 120;

export type ProjectTabPill = "new" | "coming_soon";
export type ProjectTabSettings = { order: string[]; pills: Record<string, ProjectTabPill> };
const PROJECT_TAB_PILLS = new Set<ProjectTabPill>(["new", "coming_soon"]);
const PROJECT_TAB_LIMIT = 64;

export async function rawProjectTabs(orgId: string) {
  const globalDoc = await readGlobal(orgId);
  return normalizeProjectTabsInput(asObject(globalDoc.data).project_tabs);
}

/**
 * The organization's project window tabs (docs/architecture/project-tab-guides.md):
 * `order` lists project tab app ids first (unlisted tabs keep their default order
 * after them) and `pills` puts a "New" or "Coming soon" pill on a tab. Data only;
 * which tabs a person has stays with App experience.
 */
export function normalizeProjectTabsInput(input: unknown): ProjectTabSettings {
  const source = asObject(input);
  const valid = (value: unknown) => /^[a-z0-9][a-z0-9._-]{1,119}$/.test(value as string);
  const order = [...new Set((Array.isArray(source.order) ? source.order : []).map((id) => cleanText(id).toLowerCase()).filter(valid))].slice(0, PROJECT_TAB_LIMIT);
  const pills: Record<string, ProjectTabPill> = {};
  for (const [rawId, rawPill] of Object.entries(asObject(source.pills)).slice(0, PROJECT_TAB_LIMIT)) {
    const id = cleanText(rawId).toLowerCase();
    const pill = cleanText(rawPill).toLowerCase().replace(/[\s-]+/g, "_") as ProjectTabPill;
    if (valid(id) && PROJECT_TAB_PILLS.has(pill)) pills[id] = pill;
  }
  return { order, pills };
}

export function resolveAppFlags(raw: Record<AppFlagGroup, Record<string, AppFlagValue>>) {
  const flat = flattenGroupedValues(raw as JsonObject);
  const resolution = resolveCapabilities(flat);
  const resolvedByKey: Record<string, boolean> = {};
  const disabledReasons: Record<string, string | null> = {};
  const resolved: Record<AppFlagGroup, Record<string, AppFlagValue>> = {};
  for (const group of flagGroups()) resolved[group] = {};
  for (const node of valueCapabilities()) {
    const groupValues = resolved[node.group] ?? (resolved[node.group] = {});
    if (node.type === "boolean") {
      resolvedByKey[node.key] = resolution.effectiveByKey[node.key] === true;
      disabledReasons[node.key] = resolution.reasons[node.key] ?? null;
      groupValues[node.flag] = resolution.effectiveByKey[node.key] === true;
    } else {
      // Legacy behavior: non-boolean flags never appear "resolved" and carry
      // their raw (or default) value through.
      resolvedByKey[node.key] = false;
      disabledReasons[node.key] = null;
      groupValues[node.flag] = resolution.values[node.key] as AppFlagValue;
    }
  }
  return { resolved, resolvedByKey, disabledReasons };
}

export function resolveAppVariants(
  rawVariants: Record<string, string | null>,
  resolvedFlagsByKey: Record<string, boolean>
) {
  const resolved: Record<string, string | null> = {};
  const disabledReasons: Record<string, string | null> = {};
  for (const family of Object.keys(APP_VARIANT_REGISTRY)) {
    const key = normalizeVariantKey(family, rawVariants[family]);
    const variant = (APP_VARIANT_REGISTRY[family] || []).find((entry) => entry.key === key);
    if (!variant) {
      resolved[family] = null;
      disabledReasons[family] = key ? "unknown_variant" : "no_variant";
      continue;
    }
    const missing = variant.requires.find((requirement) => resolvedFlagsByKey[requirement] !== true);
    if (missing) {
      resolved[family] = null;
      disabledReasons[family] = `requires ${missing}`;
      continue;
    }
    resolved[family] = key;
    disabledReasons[family] = null;
  }
  return { resolved, disabledReasons };
}

export async function effectiveAppFlags(orgId: string, userId?: string) {
  const raw = flattenGroupedValues(await rawAppFlags(orgId));
  return resolveAppFlags(groupCapabilityValues(await capabilityValuesForUser(orgId, userId, raw))).resolved;
}

export async function appFlagState(orgId: string, userId?: string) {
  const [raw, rawVariants, appPlacements, appOrder, projectTabs] = await Promise.all([
    rawAppFlags(orgId),
    rawAppVariants(orgId),
    rawAppPlacements(orgId),
    rawAppOrder(orgId),
    rawProjectTabs(orgId)
  ]);
  const resolvedState = resolveAppFlags(groupCapabilityValues(await capabilityValuesForUser(orgId, userId, flattenGroupedValues(raw))));
  const variantState = resolveAppVariants(rawVariants, resolvedState.resolvedByKey);
  return {
    definitions: appFlagDefinitions(),
    variant_definitions: appVariantDefinitions(),
    raw,
    // Setup may sell a configured capability that commercial access has masked.
    available: resolveAppFlags(raw).resolved,
    raw_variants: rawVariants,
    effective: resolvedState.resolved,
    effective_variants: variantState.resolved,
    app_placements: appPlacements,
    app_order: appOrder,
    project_tabs: projectTabs,
    enabled: enabledOnlyAppFlags(resolvedState.resolved),
    disabled_reasons: resolvedState.disabledReasons,
    variant_disabled_reasons: variantState.disabledReasons
  };
}

export function enabledOnlyAppFlags(flags: Record<AppFlagGroup, Record<string, AppFlagValue>>) {
  const enabled: Record<AppFlagGroup, string[]> = {};
  for (const group of flagGroups()) {
    enabled[group] = Object.entries(flags[group] || {})
      .filter(([, value]) => value === true)
      .map(([key]) => key)
      .sort();
  }
  return enabled;
}

export async function isAppFlagEnabled(orgId: string, groupValue: string, flagValue: string) {
  const group = normalizeGroup(groupValue);
  const flag = cleanText(flagValue);
  if (!group || !flag) return false;
  const flags = await effectiveAppFlags(orgId);
  return flags[group]?.[flag] === true;
}

export function containsAppFlagMutation(input: JsonObject = {}) {
  const data = asObject(input.data);
  if (['app_offers', 'app_activations', FLAG_OVERRIDES_KEY, FLAG_INTRODUCTIONS_KEY].some(key => Object.prototype.hasOwnProperty.call(data, key) || Object.prototype.hasOwnProperty.call(input, key))) return true;
  return Object.prototype.hasOwnProperty.call(data, "app_flags")
    || Object.prototype.hasOwnProperty.call(data, "feature_flags")
    || Object.prototype.hasOwnProperty.call(data, "app_variants")
    || Object.prototype.hasOwnProperty.call(data, "feature_variants")
    || Object.prototype.hasOwnProperty.call(data, "app_placements")
    || Object.prototype.hasOwnProperty.call(input, "app_flags")
    || Object.prototype.hasOwnProperty.call(input, "feature_flags")
    || Object.prototype.hasOwnProperty.call(input, "app_variants")
    || Object.prototype.hasOwnProperty.call(input, "feature_variants")
    || Object.prototype.hasOwnProperty.call(input, "app_placements")
    || Object.prototype.hasOwnProperty.call(data, "app_order")
    || Object.prototype.hasOwnProperty.call(input, "app_order")
    || Object.prototype.hasOwnProperty.call(data, "project_tabs")
    || Object.prototype.hasOwnProperty.call(input, "project_tabs");
}

type AppFlagActor = { identity?: JsonObject; organization?: JsonObject; session?: JsonObject; role?: string; orgId?: string };

export function canManageSandboxOrgFlags(input: AppFlagActor) {
  const role = cleanText(input.role).toLowerCase();
  const organization = asObject(input.organization);
  const organizationMetadata = asObject(organization.metadata);
  const sessionMetadata = asObject(asObject(input.session).metadata);
  // Signed in by the sandbox itself, the admin jump, or the Signup Suite's Open (GP-555: Suite-opened orgs could not pin apps).
  const sandboxSession = ["signup_sandbox_instance", "signup_sandbox_admin_jump", "signup_suite_open"].includes(cleanText(sessionMetadata.source))
    && cleanText(sessionMetadata.sandbox_instance_id)
    && sessionMetadata.sandbox_instance_id === organizationMetadata.sandbox_instance_id;
  return !env.isProduction && Boolean(sandboxSession) && organization.id === input.orgId
    && organizationMetadata.sandbox_test_org === true && ["owner", "admin", "super_admin"].includes(role);
}

export function canManageTestAppFlags(input: AppFlagActor) {
  const email = cleanText(asObject(input.identity).email).toLowerCase();
  const role = cleanText(input.role).toLowerCase();
  // Deployment-owned allowlist: organization/profile writes and signup presets
  // cannot turn an ordinary customer organization into a test organization.
  const testOrganizations = new Set((process.env.PLATFORM_TEST_ORG_IDS || "").split(",").map(value => value.trim()).filter(Boolean));
  return testOrganizations.has(cleanText(input.orgId))
    && TEST_APP_FLAG_ADMIN_EMAILS.has(email) && ["owner", "admin", "super_admin"].includes(role);
}

export function canManageOrgAppFlags(input: AppFlagActor) {
  return canManageTestAppFlags(input) || canManageSandboxOrgFlags(input);
}

export function normalizeAppFlagInput(input: JsonObject = {}) {
  const source = asObject(input.app_flags || input.flags || input);
  const normalized: Record<AppFlagGroup, Record<string, AppFlagValue>> = {};
  for (const group of flagGroups()) {
    const groupInput = asObject(source[group]);
    normalized[group] = {};
    for (const [flag, value] of Object.entries(groupInput)) {
      const node = capabilityDefinition(`${group}.${cleanText(flag)}`);
      if (!node?.stores_value) continue;
      normalized[group][node.flag] = normalizeCapabilityValue(node, value);
    }
  }
  return normalized;
}

export function normalizeAppVariantInput(input: JsonObject = {}) {
  const source = asObject(input.app_variants || input.variants || input);
  const normalized: Record<string, string | null> = {};
  for (const family of Object.keys(APP_VARIANT_REGISTRY)) {
    const key = normalizeVariantKey(family, source[family]);
    normalized[family] = key || null;
  }
  return normalized;
}
