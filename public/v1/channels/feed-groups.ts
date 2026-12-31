import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { conflict, forbidden, notFound } from "../platform/errors.js";
import { readDocument, upsertDocument } from "../platform/storage.js";
import { resolveOrganizationStructure } from "../workforce/organization-structure.js";

import { canManageFeed, canViewAllFeedDepartments } from "./feed-permissions.js";
import { listWorkEventDefinitions, workEventDefinition } from "../work/events.js";
import { eventGroups } from "../platform/notification_catalog.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { libraryEntries, libraryEntry } from "../config-library/library.js";
import { TEAM_POST_EVENT, type TeamPostEvent } from "../config-library/kinds/team_post_event.js";

/**
 * The company's Team settings (docs/architecture/feed-views.md, "Team"). `automatic` holds only what the company chose;
 * what it has not chosen follows the config library entry (`team_post_event`), so a better default reaches it.
 */
const settingsSchema = z.object({
  /** Team posts: the Team view, its widget and the assistant's posting. On until the organization turns it off (GP-776). */
  enabled: z.boolean().default(true),
  who_can_post: z.enum(["everyone", "managers"]).default("everyone"),
  automatic: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/), z.boolean()).default({})
});
const saveSchema = settingsSchema.partial().extend({ revision: z.number().int().nonnegative() }).strict();
export type TeamSettings = z.infer<typeof settingsSchema> & { revision: number };

/** What can be posted by itself, in order, with whether this company has it on. */
export function teamPostEvents(settings: Pick<TeamSettings, "automatic">) {
  return libraryEntries<TeamPostEvent>(TEAM_POST_EVENT).map(({ id, data }) => ({ ...data, id, on: settings.automatic[id] ?? data.on })).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export async function feedGroupDirectory(orgId: string) {
  const structure = await resolveOrganizationStructure(orgId);
  const userDepartments = Object.fromEntries(structure.users.map(user => [user.id, user.department_ids]));
  return { departments: structure.catalog.departments.filter(department => department.status === "active").map(({ id, label, color }) => ({ id, label, color })), user_departments: userDepartments };
}

export function allowedFeedDepartments(directory: Awaited<ReturnType<typeof feedGroupDirectory>>, userId: string) {
  return directory.user_departments[userId] || [];
}

export function requireFeedDepartment(directory: Awaited<ReturnType<typeof feedGroupDirectory>>, userId: string, departmentId: string, ctx?: PlatformAuthContext) {
  if (!directory.departments.some(department => department.id === departmentId)) throw notFound("feed_department_missing", "This department does not exist.");
  if (!(ctx && canViewAllFeedDepartments(ctx)) && !allowedFeedDepartments(directory, userId).includes(departmentId)) throw forbidden("feed_department_denied", "You are not a member of this department.");
}

export async function readFeedPostSettings(orgId: string): Promise<TeamSettings> {
  const stored = await readDocument(orgId, "organization_feed_settings", "posts").catch((error: { statusCode?: number }) => {
    if (error.statusCode === 404) return null;
    throw error;
  });
  return { ...settingsSchema.parse(stored?.data || {}), revision: Number(stored?.revision || 0) };
}

/** Whether this organization has Team posts. */
export async function teamPostsEnabled(orgId: string) { return (await readFeedPostSettings(orgId)).enabled; }

/** The settings as their page and the assistant read them. */
export async function feedSettingsView(orgId: string) {
  const settings = await readFeedPostSettings(orgId);
  return { settings, automatic: teamPostEvents(settings).map(({ id, label, icon, on }) => ({ id, label, icon, on })) };
}

/** Saves what the input names and leaves the rest. */
export async function saveFeedPostSettings(ctx: PlatformAuthContext, input: unknown) {
  if (!canManageFeed(ctx)) throw forbidden("feed_settings_denied", "Feed manager permission is required.");
  const { revision, ...patch } = saveSchema.parse(input);
  const { revision: held, ...current } = await readFeedPostSettings(ctx.orgId);
  if (held !== revision) throw conflict("feed_settings_stale", "Feed settings changed. Reload before saving.");
  const unknown = Object.keys(patch.automatic || {}).find(id => !(id in current.automatic) && !libraryEntry(TEAM_POST_EVENT, id));
  if (unknown) throw notFound("team_post_event_missing", `There is no "${unknown}" post to turn on or off.`);
  const data = { ...current, ...patch, automatic: { ...current.automatic, ...(patch.automatic || {}) } };
  try {
    await upsertDocument(ctx.orgId, "organization_feed_settings", { id: "posts", data, expected_revision: revision }, { replace: true, createOnly: revision === 0 });
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) throw conflict("feed_settings_stale", "Feed settings changed. Reload before saving.");
    throw error;
  }
  return feedSettingsView(ctx.orgId);
}

/** The kinds of activity the Feed's catalog names. */
export function feedActivityOptions(extraTypes: string[] = []) {
  const labels: Record<string, string> = {"proposal.signed":"Proposal signed", "contract.signed":"Contract signed", "project.event.completed":"Scheduled event completed", "work.node.completed":"Task or stage completed", "work.plan.completed":"Scope completed", "work.plan.started":"Scope started", "work.plan.stage_manually_set":"Stage moved manually"};
  const types = listWorkEventDefinitions().filter(event => event.visibility === "activity").map(event => event.name);
  // Keep legacy selections compatible while canonical signing uses document.signed.
  return [...new Set([...types,"proposal.signed","contract.signed",...extraTypes.filter(Boolean)])].sort().map(type => ({ type, label: labels[type] || type.split(/[._]/).map(part => part[0]?.toUpperCase() + part.slice(1)).join(" "), description:workEventDefinition(type).description, group:workEventDefinition(type).notification.group }));
}

export async function configuredFeedActivityOptions(ctx: PlatformAuthContext, observed: string[], saved: string[] = []) {
  const existing = new Set([...observed,...saved]);
  const enabled = new Map<string, Promise<boolean>>();
  return (await Promise.all(feedActivityOptions([...existing]).map(async option => {
    const app = eventGroups[option.type.split('.')[0]!]?.app;
    if (!app) return option;
    if (!enabled.has(app)) enabled.set(app,isAppFlagEnabled(ctx.orgId,'apps',app));
    return await enabled.get(app) || existing.has(option.type) ? option : null;
  }))).filter((option): option is NonNullable<typeof option> => option !== null);
}
