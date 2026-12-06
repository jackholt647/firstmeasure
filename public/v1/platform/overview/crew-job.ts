import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../publication/actions.js";
import { registerDataProvider } from "../publication/providers.js";
import { backendImplementationDigest } from "../publication/implementation.js";
import type { JsonSchema, PublicationContext } from "../publication/contracts.js";
import { badRequest, forbidden, PlatformError } from "../errors.js";
import { hasPermission } from "../auth.js";
import { libraryData, libraryEntries } from "../../config-library/library.js";
import { patchIdentity, readBranchModule, readIdentity, saveBranchModule, type JsonObject } from "../storage.js";
import { publishRealtimeEvent } from "../realtime.js";
import {
  CREW_JOB_COLUMNS, CREW_JOB_DEFAULT_KEY, CREW_JOB_KEY_PATTERN, CREW_JOB_LAYOUT_KIND, CREW_JOB_STAGES, crewJobLayoutSchema, crewJobTileCatalog,
  type CrewJobLayout
} from "./layout.js";
import { overviewLayoutProblems } from "./checks.js";

/**
 * The crew job view's layout (docs/architecture/project-overview.md "The crew job view"): the job window a crew member
 * opens, drawn from the same kind of layout as the project Overview, on the `crew_job` surface.
 *
 * A layout is keyed by board: a scope template id, or `default` for any job. A visit's keys, most specific first, are its
 * event's board, the project's boards (production before sales, newest first), the library boards those were copied
 * from, then `default` (crewJobKeys). For each key in turn, the person's own layout, then the organization's, then the
 * platform's (config library kind `crew_job_layout`) is taken; the first that exists wins (resolveCrewJobLayout). So a
 * roof job shows the organization's roof layout before anyone's general one.
 *
 * - The organization's layouts: branch module `crew_job_layouts` on the default branch, `{ layouts: { key: layout } }`.
 *   Changed by `job-view.layout.save` / `.reset`, which need `manage_company_settings`.
 * - The person's own: `overview_layouts.crew_job.<key>` in their preferences, beside the Overview's
 *   `overview_layouts.project`. Changed by `job-view.layout.save_own` / `.reset_own`, which need no permission.
 * - The platform's: config library entries (`default`, and one per library board that has its own, e.g. roofing).
 *
 * Every save goes through the Overview's checks (checks.ts, surface `crew_job`) and tells open job views on the realtime
 * topic `overview.layout` (surface `crew_job`), which redraw at once.
 */
export const CREW_JOB_LAYOUTS_MODULE = "crew_job_layouts";
export const CREW_JOB_EDIT_PERMISSION = "manage_company_settings";
export type CrewJobLayoutSource = "person" | "organization" | "platform" | "empty";

const text = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const EMPTY: CrewJobLayout = { version: 1, tiles: [] };
const valid = (value: unknown): value is CrewJobLayout => !!value && typeof value === "object" && Object.keys(value as object).length > 0 && !overviewLayoutProblems(value, "crew_job").length;
const keyOk = (key: string) => CREW_JOB_KEY_PATTERN.test(key);

/** Layouts by key, keeping only those that still check out (a layout saved before a check tightened is skipped, not drawn). */
function validLayouts(value: unknown): Record<string, CrewJobLayout> {
  const out: Record<string, CrewJobLayout> = {};
  for (const [key, layout] of Object.entries(asObject(value))) if (keyOk(key) && valid(layout)) out[key] = layout;
  return out;
}

/** The platform's layout for a key (a library board id or `default`), or null. */
export function platformCrewJobLayout(key: string): CrewJobLayout | null {
  const data = keyOk(key) ? libraryData<CrewJobLayout>(CREW_JOB_LAYOUT_KIND, key) : null;
  return valid(data) ? data : null;
}
export function platformCrewJobLayouts(): Record<string, CrewJobLayout> {
  return validLayouts(Object.fromEntries(libraryEntries<CrewJobLayout>(CREW_JOB_LAYOUT_KIND).map((entry) => [entry.id, entry.data])));
}

/**
 * The layout a job shows: for each key in order (most specific first; `default` is added last if missing), the person's
 * own, then the organization's, then the platform's. Pure, so the order is tested without storage.
 */
export function resolveCrewJobLayout(keys: readonly string[], sources: {
  person?: Record<string, unknown>;
  organization?: Record<string, unknown>;
  platform?: (key: string) => CrewJobLayout | null;
}): { layout: CrewJobLayout; source: CrewJobLayoutSource; key: string } {
  const chain = [...new Set([...keys.map(text).filter(keyOk), CREW_JOB_DEFAULT_KEY])];
  const person = validLayouts(sources.person);
  const organization = validLayouts(sources.organization);
  for (const key of chain) {
    if (person[key]) return { layout: person[key]!, source: "person", key };
    if (organization[key]) return { layout: organization[key]!, source: "organization", key };
    const platform = sources.platform?.(key);
    if (platform && valid(platform)) return { layout: platform, source: "platform", key };
  }
  return { layout: EMPTY, source: "empty", key: CREW_JOB_DEFAULT_KEY };
}

export async function organizationCrewJobLayouts(orgId: string): Promise<Record<string, CrewJobLayout>> {
  try { return validLayouts(asObject(asObject((await readBranchModule(orgId, "default", CREW_JOB_LAYOUTS_MODULE)).data).layouts)); }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return {}; throw error; }
}

export async function personCrewJobLayouts(identityId: string): Promise<Record<string, CrewJobLayout>> {
  if (!identityId) return {};
  const identity = asObject(await readIdentity(identityId).catch(() => null));
  return validLayouts(asObject(asObject(asObject(identity.preferences).overview_layouts).crew_job));
}

/** A scope template's board key and the library board it was copied from, read from its definition. */
export function boardKeys(template: JsonObject): string[] {
  const metadata = asObject(asObject(template.definition).metadata);
  return [text(template.id), text(metadata.library_template_id || metadata.based_on_preset)].filter(Boolean);
}

/**
 * The keys a job's layout is looked up by, most specific first: the visit's own board, the project's boards (production
 * before sales, the newest first), then the library boards each was copied from. `default` is added by the resolver.
 */
export async function crewJobKeys(orgId: string, branchId: string, projectId: string, event: JsonObject = {}): Promise<string[]> {
  const [{ listPlanRecords }, { readScopeTemplate }, { isSalesTemplate }] = await Promise.all([
    import("../../work/storage.js"), import("../../scopes/storage.js"), import("../../scopes/categories.js")
  ]);
  const planIds = projectId ? (await listPlanRecords(orgId, { project_id: projectId }).catch(() => [])).map((plan) => text(asObject(plan).template_id)).reverse() : [];
  const candidates = [...new Set([text(event.scope_template_id || event.scope_id), ...planIds].filter(Boolean))];
  const templates: JsonObject[] = [];
  for (const id of candidates) {
    try { templates.push(await readScopeTemplate(orgId, branchId || "default", id) as unknown as JsonObject); }
    catch { /* a deleted board keeps no layout */ }
  }
  const eventBoard = text(event.scope_template_id || event.scope_id);
  const rank = (template: JsonObject) => text(template.id) === eventBoard ? 0 : isSalesTemplate(template.definition) ? 2 : 1;
  const ordered = templates.map((template, index) => ({ template, index })).sort((a, b) => rank(a.template) - rank(b.template) || a.index - b.index).map((entry) => entry.template);
  const own = ordered.map((template) => text(template.id));
  const library = ordered.flatMap((template) => boardKeys(template).slice(1));
  return [...new Set([...own, ...library].filter(keyOk))];
}

/** The layout a person sees on a job, with where it came from and the keys it was looked up by. */
export async function crewJobLayoutFor(orgId: string, identityId: string, keys: string[]) {
  const [person, organization] = await Promise.all([personCrewJobLayouts(identityId), organizationCrewJobLayouts(orgId)]);
  return { ...resolveCrewJobLayout(keys, { person, organization, platform: platformCrewJobLayout }), keys: [...new Set([...keys, CREW_JOB_DEFAULT_KEY])] };
}

async function writeOrganizationLayout(ctx: PublicationContext, key: string, layout: CrewJobLayout | null) {
  if (!ctx.auth || !hasPermission(ctx.auth, CREW_JOB_EDIT_PERMISSION)) throw forbidden("crew_job_layout_permission", "Changing the organization's job view layout needs permission to manage company settings.");
  const layouts = await organizationCrewJobLayouts(ctx.organizationId);
  if (layout) layouts[key] = layout; else delete layouts[key];
  await saveBranchModule(ctx.organizationId, "default", CREW_JOB_LAYOUTS_MODULE, { data: { layouts } }, { replace: true });
  await publishRealtimeEvent({ organization_id: ctx.organizationId, topic: "overview.layout", payload: { surface: "crew_job", scope: "organization", key } });
  return { ok: true, scope: "organization", key, layout: layout || null };
}

async function writeOwnLayout(ctx: PublicationContext, key: string, layout: CrewJobLayout | null) {
  if (!ctx.auth?.identityId) throw forbidden("crew_job_layout_person", "A person's own job view layout belongs to a person; ask as them.");
  const identity = asObject(await readIdentity(ctx.auth.identityId));
  const preferences = asObject(identity.preferences);
  const overview = { ...asObject(preferences.overview_layouts) };
  const own = { ...asObject(overview.crew_job) };
  if (layout) own[key] = layout; else delete own[key];
  if (Object.keys(own).length) overview.crew_job = own; else delete overview.crew_job;
  await patchIdentity(ctx.auth.identityId, { preferences: { ...preferences, overview_layouts: overview } });
  await publishRealtimeEvent({ organization_id: ctx.organizationId, topic: "overview.layout", user_ids: [ctx.auth.userId], payload: { surface: "crew_job", scope: "person", key } });
  return { ok: true, scope: "person", key, layout: layout || null };
}

async function boards(orgId: string) {
  const { listScopeTemplates } = await import("../../scopes/storage.js");
  const { isSalesTemplate } = await import("../../scopes/categories.js");
  const templates = await listScopeTemplates(orgId, "default").catch(() => [] as JsonObject[]);
  return templates.filter((template) => template.enabled !== false && text(template.status) !== "archived").map((template) => {
    const [id, library] = boardKeys(template);
    return { id: id!, name: text(template.name) || id!, library_board: library || "", sales: isSalesTemplate(template.definition) };
  }).filter((board) => keyOk(board.id));
}

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const keySchema = z.string().regex(CREW_JOB_KEY_PATTERN).describe("The board (scope template id) the layout is for, or \"default\" for any job.");
const saveInput = z.object({ key: keySchema, layout: crewJobLayoutSchema }).strict();
const resetInput = z.object({ key: keySchema }).strict();
const checkSave = (value: unknown) => {
  const input = saveInput.safeParse(value);
  if (!input.success) throw badRequest("crew_job_layout_invalid", input.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
  const problems = overviewLayoutProblems(input.data.layout, "crew_job");
  if (problems.length) throw badRequest("crew_job_layout_invalid", problems.join(" "));
};
const layoutShape = `{ version: 1, tiles: [{ key, tile, w (1-${CREW_JOB_COLUMNS} columns; a phone shows one), stages? (${CREW_JOB_STAGES.join(", ")}), config? }] }`;

let registered = false;
export function registerCrewJobLayoutPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "job-view", version: "1", apps: ["crew", "projects"], exports: {
    layout: {
      description: `The job view: what an assignee sees when they open a job on their phone (the Visit tab), as tiles stacked top to bottom: ${layoutShape}. Layouts are keyed by board (scope template id) or "default"; for a job, each key from the most specific (keys) is tried with the person's own, then the organization's, then the platform's layout. With a project target, also the layout this person sees on that job (layout, source, key). Also the organization's layouts by key, the platform's, the boards (id, name, the library board it was copied from), the tile kinds (tiles) and whether this person may change the organization's (can_edit_organization).`,
      schema: { type: "object", additionalProperties: true } as JsonSchema, schemaVersion: "1",
      access: { scopes: ["organization", "project"], permissions: [] },
      read: async (ctx) => {
        const identityId = text(ctx.auth?.identityId);
        const [organization, person, boardList] = await Promise.all([organizationCrewJobLayouts(ctx.organizationId), personCrewJobLayouts(identityId), boards(ctx.organizationId)]);
        const keys = ctx.projectId ? await crewJobKeys(ctx.organizationId, text(ctx.branchId) || "default", ctx.projectId) : [];
        const resolved = resolveCrewJobLayout(keys, { person, organization, platform: platformCrewJobLayout });
        return { value: {
          ...(ctx.projectId ? { project_id: ctx.projectId, layout: resolved.layout, source: resolved.source, key: resolved.key, keys: [...new Set([...keys, CREW_JOB_DEFAULT_KEY])] } : {}),
          organization_layouts: organization, own_layouts: person, platform_layouts: platformCrewJobLayouts(),
          boards: boardList, columns: CREW_JOB_COLUMNS, stages: [...CREW_JOB_STAGES], tiles: crewJobTileCatalog(),
          can_edit_organization: !!ctx.auth && hasPermission(ctx.auth, CREW_JOB_EDIT_PERMISSION)
        } };
      }
    }
  } });
  const common = { domain: "workforce", implementation: backendImplementationDigest(), outputSchema: { type: "object", additionalProperties: true }, effect: "write" as const, idempotency: "required" as const, executionKinds: ["api", "agent"] as ExecutionKinds };
  registerAction({ ...common, id: "job-view.layout.save", version: "1",
    description: `Replace the organization's job view layout for one board (key: a scope template id from job-view.layout boards) or for any job (key "default"), for everyone in the organization who has no layout of their own for it: { key, layout: ${layoutShape} }. Read job-view.layout first and change it. Tiles stack in order. Open job views redraw at once. Needs permission to manage company settings.`,
    inputSchema: json(saveInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [CREW_JOB_EDIT_PERMISSION] },
    validateInput: checkSave,
    execute: async (ctx, _target, value) => { const input = saveInput.parse(value); return writeOrganizationLayout(ctx, input.key, input.layout); } });
  registerAction({ ...common, id: "job-view.layout.reset", version: "1",
    description: "Drop the organization's job view layout for one board (key), so that board falls back to the organization's or the platform's more general one. Needs permission to manage company settings.",
    inputSchema: json(resetInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [CREW_JOB_EDIT_PERMISSION] },
    validateInput: (value) => { resetInput.parse(value); },
    execute: async (ctx, _target, value) => writeOrganizationLayout(ctx, resetInput.parse(value).key, null) });
  registerAction({ ...common, id: "job-view.layout.save_own", version: "1",
    description: `Replace this person's own job view layout for one board (key) or any job ("default"): { key, layout: ${layoutShape} }. Changes only their own job view; it wins over the organization's for that board.`,
    inputSchema: json(saveInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [] },
    validateInput: checkSave,
    execute: async (ctx, _target, value) => { const input = saveInput.parse(value); return writeOwnLayout(ctx, input.key, input.layout); } });
  registerAction({ ...common, id: "job-view.layout.reset_own", version: "1",
    description: "Drop this person's own job view layout for one board (key); they see the organization's again.",
    inputSchema: json(resetInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [] },
    validateInput: (value) => { resetInput.parse(value); },
    execute: async (ctx, _target, value) => writeOwnLayout(ctx, resetInput.parse(value).key, null) });
}
type ExecutionKinds = ("api" | "agent")[];
