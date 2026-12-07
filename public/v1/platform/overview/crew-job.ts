import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../publication/actions.js";
import { registerDataProvider } from "../publication/providers.js";
import { backendImplementationDigest } from "../publication/implementation.js";
import type { JsonSchema, PublicationContext } from "../publication/contracts.js";
import { badRequest, forbidden, PlatformError } from "../errors.js";
import { hasPermission } from "../auth.js";
import { libraryData, libraryEntries } from "../../config-library/library.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../storage.js";
import { publishRealtimeEvent } from "../realtime.js";
import { evaluateConditions } from "../../work/conditions.js";
import {
  CREW_JOB_COLUMNS, CREW_JOB_CONDITION_FIELDS, CREW_JOB_DEFAULT_KEY, CREW_JOB_KEY_PATTERN, CREW_JOB_LAYOUT_KIND, CREW_JOB_STAGES, crewJobLayoutSchema, crewJobTileCatalog, crewJobVariantsSchema, RETIRED_CREW_JOB_TILES,
  type CrewJobLayout, type CrewJobValue, type CrewJobVariants
} from "./layout.js";
import { crewJobValueProblems, isCrewJobVariants } from "./checks.js";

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
 * - A layout for one person: the same module, `{ people: { userId: { key: layout } } }`. Only an administrator sets
 *   one (an assignee never changes what they see); there is none unless one was set.
 * - Both are changed by `job-view.layout.save` / `.reset` (`person` names someone), which need `manage_company_settings`.
 * - The platform's: config library entries (`default`, and one per library board that has its own, e.g. roofing).
 *
 * What is stored at a key is one layout or variants (`{ version: 1, variants: [{ id, when?, layout }] }`): the first
 * variant whose `when` holds for who is looking and the visit (CREW_JOB_CONDITION_FIELDS, crewJobContext) is the one;
 * when none holds, the key has nothing for this visit and the next source is tried. So a layout differs by role, group
 * or department and by the kind of visit (sales or production), from data alone.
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
const valid = (value: unknown): value is CrewJobValue => !!value && typeof value === "object" && Object.keys(value as object).length > 0 && !crewJobValueProblems(value).length;
const keyOk = (key: string) => CREW_JOB_KEY_PATTERN.test(key);

/** A stored layout without the tiles of retired kinds (RETIRED_CREW_JOB_TILES): those draw nothing, the rest still does. */
function withoutRetired(layout: unknown): unknown {
  if (isCrewJobVariants(layout)) {
    const variants = (layout as { variants: unknown[] }).variants;
    return { ...asObject(layout), variants: variants.map((variant) => ({ ...asObject(variant), layout: withoutRetired(asObject(variant).layout) })) };
  }
  const tiles = asObject(layout).tiles;
  if (!Array.isArray(tiles)) return layout;
  return { ...asObject(layout), tiles: tiles.filter((tile) => !RETIRED_CREW_JOB_TILES.includes(String(asObject(tile).tile))) };
}

/** Layouts by key, keeping only those that still check out (a layout saved before a check tightened is skipped, not drawn). */
function validLayouts(value: unknown): Record<string, CrewJobValue> {
  const out: Record<string, CrewJobValue> = {};
  for (const [key, stored] of Object.entries(asObject(value))) {
    const layout = withoutRetired(stored);
    if (keyOk(key) && valid(layout)) out[key] = layout;
  }
  return out;
}

/** The platform's layout (or variants) for a key (a library board id or `default`), or null. */
export function platformCrewJobLayout(key: string): CrewJobValue | null {
  const data = keyOk(key) ? withoutRetired(libraryData<CrewJobValue>(CREW_JOB_LAYOUT_KIND, key)) : null;
  return valid(data) ? data : null;
}
export function platformCrewJobLayouts(): Record<string, CrewJobValue> {
  return validLayouts(Object.fromEntries(libraryEntries<CrewJobValue>(CREW_JOB_LAYOUT_KIND).map((entry) => [entry.id, entry.data])));
}

/** Who is looking and which visit, as a variant's `when` reads them (CREW_JOB_CONDITION_FIELDS). */
export type CrewJobContext = {
  person?: { id?: string; role_ids?: string[]; group_ids?: string[]; department_ids?: string[]; branch_ids?: string[] };
  visit?: { kind?: string; event_type?: string; department_ids?: string[]; board?: string };
};

const SALES_EVENT_TOKENS = ["sales", "estimate", "consultation"];
/**
 * A visit's kind: `sales` when the event is in one of the organization's sales departments, or (an older event with no
 * departments) its type reads as a sales appointment, the rule the visit workflow has always used; else `production`.
 */
export function visitKind(event: JsonObject, salesDepartmentIds: readonly string[] = []): "sales" | "production" {
  const departments = Array.isArray(event.department_ids) ? event.department_ids.map(text).filter(Boolean) : null;
  if (departments && departments.length && salesDepartmentIds.length) return departments.some((id) => salesDepartmentIds.includes(id)) ? "sales" : "production";
  const eventType = text(event.event_type_default_id || event.type_id || event.kind).toLowerCase();
  return SALES_EVENT_TOKENS.some((token) => eventType.includes(token)) ? "sales" : "production";
}

/** The visit half of the context, from the event and the job's keys (the first is the visit's own board). */
export function crewJobVisitContext(event: JsonObject, keys: readonly string[], salesDepartmentIds: readonly string[] = []): NonNullable<CrewJobContext["visit"]> {
  return {
    kind: visitKind(event, salesDepartmentIds),
    event_type: text(event.event_type_default_id || event.type_id || event.kind),
    department_ids: Array.isArray(event.department_ids) ? event.department_ids.map(text).filter(Boolean) : [],
    board: text(event.scope_template_id || event.scope_id) || text(keys[0])
  };
}

/** The layout a stored value gives in a context: itself, or its first variant whose `when` holds; null when none does. */
export function pickCrewJobLayout(value: CrewJobValue, context: CrewJobContext = {}): { layout: CrewJobLayout; variant?: string } | null {
  if (!isCrewJobVariants(value)) return { layout: value as CrewJobLayout };
  for (const variant of (value as CrewJobVariants).variants) {
    if (!variant.when || !Object.keys(variant.when).length || evaluateConditions(variant.when, context as Record<string, unknown>, { payloadFallback: false })) return { layout: variant.layout, variant: variant.id };
  }
  return null;
}

/**
 * The layout a job shows: for each key in order (most specific first; `default` is added last if missing), the person's
 * own, then the organization's, then the platform's. Pure, so the order is tested without storage.
 */
export function resolveCrewJobLayout(keys: readonly string[], sources: {
  person?: Record<string, unknown>;
  organization?: Record<string, unknown>;
  platform?: (key: string) => CrewJobValue | null;
}, context: CrewJobContext = {}): { layout: CrewJobLayout; source: CrewJobLayoutSource; key: string; variant?: string } {
  const chain = [...new Set([...keys.map(text).filter(keyOk), CREW_JOB_DEFAULT_KEY])];
  const person = validLayouts(sources.person);
  const organization = validLayouts(sources.organization);
  for (const key of chain) {
    const candidates: [CrewJobLayoutSource, CrewJobValue | null | undefined][] = [["person", person[key]], ["organization", organization[key]], ["platform", sources.platform?.(key)]];
    for (const [source, value] of candidates) {
      if (!value || !valid(value)) continue;
      const picked = pickCrewJobLayout(value, context);
      if (picked) return { layout: picked.layout, source, key, ...(picked.variant ? { variant: picked.variant } : {}) };
    }
  }
  return { layout: EMPTY, source: "empty", key: CREW_JOB_DEFAULT_KEY };
}

async function storedLayouts(orgId: string): Promise<JsonObject> {
  try { return asObject((await readBranchModule(orgId, "default", CREW_JOB_LAYOUTS_MODULE)).data); }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return {}; throw error; }
}

export async function organizationCrewJobLayouts(orgId: string): Promise<Record<string, CrewJobValue>> {
  return validLayouts(asObject((await storedLayouts(orgId)).layouts));
}

/** The layouts an administrator set for one person, by key. */
export async function personCrewJobLayouts(orgId: string, userId: string): Promise<Record<string, CrewJobValue>> {
  if (!userId) return {};
  return validLayouts(asObject(asObject((await storedLayouts(orgId)).people)[userId]));
}

/** Everyone who has a layout of their own, with the keys they have one for. */
async function peopleWithLayouts(orgId: string): Promise<Record<string, string[]>> {
  return Object.fromEntries(Object.entries(asObject((await storedLayouts(orgId)).people)).map(([userId, layouts]) => [userId, Object.keys(validLayouts(layouts))] as const).filter(([, keys]) => keys.length > 0));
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
  // A deleted board keeps no layout. Read together: this sits on the job view's first paint.
  const templates = (await Promise.all(candidates.map((id) => readScopeTemplate(orgId, branchId || "default", id).then((template) => template as unknown as JsonObject, () => null))))
    .filter((template): template is JsonObject => !!template);
  const eventBoard = text(event.scope_template_id || event.scope_id);
  const rank = (template: JsonObject) => text(template.id) === eventBoard ? 0 : isSalesTemplate(template.definition) ? 2 : 1;
  const ordered = templates.map((template, index) => ({ template, index })).sort((a, b) => rank(a.template) - rank(b.template) || a.index - b.index).map((entry) => entry.template);
  const own = ordered.map((template) => text(template.id));
  const library = ordered.flatMap((template) => boardKeys(template).slice(1));
  return [...new Set([...own, ...library].filter(keyOk))];
}

/** The layout a person sees on a job, with where it came from and the keys it was looked up by. */
export async function crewJobLayoutFor(orgId: string, userId: string, keys: string[], context: CrewJobContext = {}) {
  const stored = await storedLayouts(orgId);
  const organization = validLayouts(asObject(stored.layouts));
  const person = userId ? validLayouts(asObject(asObject(stored.people)[userId])) : {};
  return { ...resolveCrewJobLayout(keys, { person, organization, platform: platformCrewJobLayout }, context), keys: [...new Set([...keys, CREW_JOB_DEFAULT_KEY])] };
}

/** Saves or drops the organization's layout for a key, or, with `person`, that person's. Administrators only. */
async function writeLayout(ctx: PublicationContext, key: string, layout: CrewJobValue | null, person = "") {
  if (!ctx.auth || !hasPermission(ctx.auth, CREW_JOB_EDIT_PERMISSION)) throw forbidden("crew_job_layout_permission", "Changing what the job view shows needs permission to manage company settings.");
  const stored = await storedLayouts(ctx.organizationId);
  const layouts = validLayouts(stored.layouts);
  const people: Record<string, Record<string, CrewJobValue>> = Object.fromEntries(Object.entries(asObject(stored.people)).map(([userId, value]) => [userId, validLayouts(value)]));
  const target = person ? (people[person] ||= {}) : layouts;
  if (layout) target[key] = layout; else delete target[key];
  for (const [userId, value] of Object.entries(people)) if (!Object.keys(value).length) delete people[userId];
  await saveBranchModule(ctx.organizationId, "default", CREW_JOB_LAYOUTS_MODULE, { data: { layouts, people } }, { replace: true });
  await publishRealtimeEvent({ organization_id: ctx.organizationId, topic: "overview.layout", ...(person ? { user_ids: [person] } : {}), payload: { surface: "crew_job", scope: person ? "person" : "organization", key, ...(person ? { person } : {}) } });
  return { ok: true, scope: person ? "person" : "organization", key, ...(person ? { person } : {}), layout: layout || null };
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
const personSchema = z.string().trim().min(1).max(200).optional().describe("A user id: the layout is for this one person only, instead of the organization. Leave out for everyone.");
const saveInput = z.object({ key: keySchema, layout: z.union([crewJobLayoutSchema, crewJobVariantsSchema]), person: personSchema }).strict();
const resetInput = z.object({ key: keySchema, person: personSchema }).strict();
const checkSave = (value: unknown) => {
  const input = saveInput.safeParse(value);
  if (!input.success) throw badRequest("crew_job_layout_invalid", input.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
  const problems = crewJobValueProblems(input.data.layout);
  if (problems.length) throw badRequest("crew_job_layout_invalid", problems.join(" "));
};
const layoutShape = `{ version: 1, tiles: [{ key, tile, w (1-${CREW_JOB_COLUMNS} columns; a phone shows one), stages? (${CREW_JOB_STAGES.join(", ")}), config? }], tabs? (app ids: the job window shows only these of the person's apps, in this order; never adds one) }`;
const variantsShape = `{ version: 1, variants: [{ id, when? (the one condition contract, reading only ${CREW_JOB_CONDITION_FIELDS.join(", ")}; visit.kind is sales or production), layout }] } (the first variant whose when holds is shown; one with no when is for anyone and goes last)`;

let registered = false;
export function registerCrewJobLayoutPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "job-view", version: "1", apps: ["crew", "projects"], exports: {
    layout: {
      description: `The job view: what an assignee sees when they open a job on their phone (the Visit tab), as tiles stacked top to bottom on one phone screen: ${layoutShape}. A key may instead hold variants that differ by who is looking (role, group, department) and the kind of visit: ${variantsShape}. Layouts are keyed by board (scope template id) or "default"; for a job, each key from the most specific (keys) is tried with a layout an administrator set for that person, then the organization's, then the platform's. With a project target, also the layout this person sees on that job (layout, source, key, variant), chosen for the person and that job's next visit. Also the organization's layouts by key, people who have their own (people: user id to keys), the platform's, the boards (id, name, the library board it was copied from), the tile kinds (tiles) and whether this person may change them (can_edit_organization). An assignee cannot change their own.`,
      schema: { type: "object", additionalProperties: true } as JsonSchema, schemaVersion: "1",
      access: { scopes: ["organization", "project"], permissions: [] },
      read: async (ctx) => {
        const userId = text(ctx.auth?.userId);
        const [organization, person, people, boardList] = await Promise.all([organizationCrewJobLayouts(ctx.organizationId), personCrewJobLayouts(ctx.organizationId, userId), peopleWithLayouts(ctx.organizationId), boards(ctx.organizationId)]);
        const keys = ctx.projectId ? await crewJobKeys(ctx.organizationId, text(ctx.branchId) || "default", ctx.projectId) : [];
        const resolved = resolveCrewJobLayout(keys, { person, organization, platform: platformCrewJobLayout });
        return { value: {
          ...(ctx.projectId ? { project_id: ctx.projectId, layout: resolved.layout, source: resolved.source, key: resolved.key, keys: [...new Set([...keys, CREW_JOB_DEFAULT_KEY])] } : {}),
          organization_layouts: organization, own_layouts: person, people, platform_layouts: platformCrewJobLayouts(),
          boards: boardList, columns: CREW_JOB_COLUMNS, stages: [...CREW_JOB_STAGES], tiles: crewJobTileCatalog(),
          can_edit_organization: !!ctx.auth && hasPermission(ctx.auth, CREW_JOB_EDIT_PERMISSION)
        } };
      }
    }
  } });
  registerDataProvider({ id: "visit", version: "1", apps: ["crew", "projects"], exports: {
    progress: {
      description: "Each field visit's stages on a project (the visit workflow's steps): which are done, by whom and when, the button pressed, the flow run or published action behind it, and the current stage. args: { event_id? } for one visit. Read-only; a manager view reads this, never the event itself.",
      schema: { type: "object", additionalProperties: true } as JsonSchema, schemaVersion: "1",
      argsSchema: { type: "object", properties: { event_id: { type: "string" } }, additionalProperties: false } as JsonSchema,
      access: { scopes: ["project"], permissions: ["view_projects"] },
      read: async (ctx, ref) => {
        const projectId = text(ref.target.projectId || ctx.projectId);
        if (!projectId) throw badRequest("visit_progress_project", "Read visit progress for a project.");
        const { visitProgressForProject } = await import("../../workforce/crew_api.js");
        return { value: await visitProgressForProject(ctx.organizationId, projectId, text(asObject(ref.args).event_id)) };
      }
    }
  } });
  const common = { domain: "workforce", implementation: backendImplementationDigest(), outputSchema: { type: "object", additionalProperties: true }, effect: "write" as const, idempotency: "required" as const, executionKinds: ["api", "agent"] as ExecutionKinds };
  registerAction({ ...common, id: "job-view.layout.save", version: "1",
    description: `Replace the job view layout for one board (key: a scope template id from job-view.layout boards) or for any job (key "default"): { key, layout: ${layoutShape} or variants ${variantsShape}, person? }. Use variants to show sales visits, or one role or group, something different at the same key. Without person it is the organization's, for everyone with no layout of their own; with person (a user id) it is for that one person only. Read job-view.layout first and change it. Tiles stack in order and should fit one phone screen; put what matters most on the job first. Open job views redraw at once. Needs permission to manage company settings.`,
    inputSchema: json(saveInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [CREW_JOB_EDIT_PERMISSION] },
    validateInput: checkSave,
    execute: async (ctx, _target, value) => { const input = saveInput.parse(value); return writeLayout(ctx, input.key, input.layout, input.person || ""); } });
  registerAction({ ...common, id: "job-view.layout.reset", version: "1",
    description: "Drop the job view layout for one board (key): the organization's, or with person, that person's own, so the more general one shows. Needs permission to manage company settings.",
    inputSchema: json(resetInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [CREW_JOB_EDIT_PERMISSION] },
    validateInput: (value) => { resetInput.parse(value); },
    execute: async (ctx, _target, value) => { const input = resetInput.parse(value); return writeLayout(ctx, input.key, null, input.person || ""); } });
}
type ExecutionKinds = ("api" | "agent")[];
