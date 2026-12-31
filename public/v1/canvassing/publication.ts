/**
 * Canvassing as published data and actions (docs/architecture/canvassing.md, "Publication"), so agents, organization
 * rules, programs and pay rules use canvassing through the one publication layer:
 *
 * - `canvassing.doors` — the doors of one area or territory, as the map shows them.
 * - `canvassing.knocks` — every knock as a row, selectable by period and rep with declared selections (what pay rules
 *   and "who knocked the most this week" read).
 * - `canvassing.territories` — the branch's territories.
 * - actions `canvassing.knock.record`, `canvassing.door.save`, `canvassing.door.promote`, `canvassing.territory.save`,
 *   each calling the same service writer the routes call, as the person.
 *
 * Who may: the Canvassing app is who may canvass (record knocks, edit their own doors, make a door a lead);
 * `manage_canvassing` is the manager's (other people's doors, territories), checked by the service as for the routes.
 * Reading also suits people who manage canvassing without canvassing themselves (`view_canvassing`,
 * `manage_canvassing`), and the knocks suit whoever runs pay (`manage_payroll`). Reads never write.
 */
import { hasAppAccess, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import { jsonValueSchema, type AccessPolicy, type JsonSchema, type PublicationContext, type SourceRef, type TargetRef } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { rowInSelection, type Selection } from "../platform/publication/select.js";
import { readDocument } from "../platform/storage.js";
import { canAccessDepartmentResource } from "../workforce/department-access.js";

type Obj = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const service = () => import("./service.js");
const store = () => import("./store.js");

/** Most knocks one read answers; a selection that would need more is refused, never shortened. */
export const KNOCK_READ_LIMIT = 5000;
const KNOCK_SCAN_LIMIT = 100_000;
const CANCELED = new Set(["canceled", "cancelled", "no_show", "deleted", "declined"]);

function person(ctx: PublicationContext): PlatformAuthContext {
  if (!ctx.auth) throw forbidden("canvassing_user_required", "Canvassing is read and written as a person.");
  return ctx.auth;
}

function branchOf(ctx: PublicationContext, target?: TargetRef, args?: Obj) {
  return text(args?.branch_id) || text(target?.branchId) || text(ctx.branchId) || "default";
}

/** The app, or a permission that reads canvassing without canvassing (and, for knocks, running pay). */
function readAccess(extra: string[] = []): AccessPolicy {
  return {
    scopes: ["organization"], permissions: [], capabilities: ["canvassing.app"],
    authorize: async (ctx, target) => {
      const auth = person(ctx);
      const { CANVASSING_APP } = await service();
      if (!hasAppAccess(auth, CANVASSING_APP) && !["view_canvassing", "manage_canvassing", ...extra].some((permission) => hasPermission(auth, permission))) {
        throw forbidden("canvassing_reader_denied", "Canvassing is not part of this person's apps.");
      }
      await (await service()).requireCanvassingAppFlag(ctx.organizationId);
      if (target.branchId) await (await service()).requireCanvassing(ctx.organizationId, target.branchId);
    }
  };
}

const str = { type: "string" } as const;
const num = { type: "number" } as const;
const bool = { type: "boolean" } as const;
const strings = { type: "array", items: str } as const;
const rowsOf = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: "array", items: { type: "object", required: ["id"], properties, additionalProperties: false } as JsonSchema
});

// --- Doors ----------------------------------------------------------------------------------------------------------

const DOOR_FIELDS: Record<string, JsonSchema> = {
  id: str, branch_id: str, lat: num, lng: num, address: str, place_id: str, territory_id: str, outcome_id: str, outcome_label: str,
  outcome_at: str, knock_count: num, last_knock_user_id: str, revisit_after: str, do_not_knock: bool, contact_ids: strings, project_id: str,
  notes: str, created_by: str, created_at: str, updated_at: str, archived_at: str, revision: num, hail_in: num, hail_day: str
};

async function doorRows(ctx: PublicationContext, ref: SourceRef) {
  const args = object(ref.args);
  const { listDoors, parseBbox } = await service();
  const territoryId = text(args.territory_id);
  const bbox = text(args.bbox) ? parseBbox(args.bbox) : territoryId ? undefined : { south: -90, west: -180, north: 90, east: 180 };
  const listed = await listDoors(person(ctx), branchOf(ctx, ref.target, args), {
    ...(bbox ? { bbox } : {}), ...(territoryId ? { territoryId } : {}), ...(args.due === true ? { dueBy: new Date().toISOString() } : {}),
    ...(text(args.storm) ? { storm: text(args.storm), minHailIn: Number(args.min_in) || 0 } : {})
  });
  return listed.doors.map((door) => Object.fromEntries(Object.keys(DOOR_FIELDS).filter((field) => (door as Obj)[field] !== undefined).map((field) => [field, (door as Obj)[field]])));
}

// --- Knocks ---------------------------------------------------------------------------------------------------------

const KNOCK_FIELDS: Record<string, JsonSchema> = {
  id: str, assignee_key: str, user_id: str, user_name: str, at: str, branch_id: str, door_id: str, territory_id: str, project_id: str,
  outcome_id: str, outcome_label: str, contact: bool, lead_eligible: bool, appointment: bool, do_not_knock: bool, event_id: str,
  distance_m: { type: ["number", "null"] }, appointment_at: str, appointment_status: str, appointment_sat_at: str, list_id: str, door_kind: str
};

type KnockRange = { branchId?: string; userId?: string; from?: string; through?: string; limit: number };

/** The appointment booked at a knock, as its project's schedule has it now. Sat: its time has passed and it was not canceled. */
async function appointmentOf(orgId: string, projectId: string, eventId: string, projects: Map<string, Obj[]>, now: number) {
  if (!projectId || !eventId) return { appointment_at: "", appointment_status: "", appointment_sat_at: "" };
  if (!projects.has(projectId)) {
    const document = await readDocument(orgId, "projects", projectId).catch(() => null);
    projects.set(projectId, (Array.isArray(object(document?.data).events) ? object(document?.data).events as unknown[] : []).map(object));
  }
  const event = projects.get(projectId)!.find((entry) => text(entry.id) === eventId);
  if (!event) return { appointment_at: "", appointment_status: "missing", appointment_sat_at: "" };
  const status = text(event.status).toLowerCase(), start = text(event.start_at || event.start), end = text(event.end_at || event.end) || start;
  const ended = end && Number.isFinite(Date.parse(end)) && Date.parse(end) <= now;
  return { appointment_at: start, appointment_status: status, appointment_sat_at: ended && !CANCELED.has(status) ? new Date(Date.parse(end)).toISOString() : "" };
}

async function knockRows(ctx: PublicationContext, range: KnockRange) {
  const auth = person(ctx);
  const { queryKnocksWithDoors } = await store();
  const { readCanvassingConfig } = await service();
  const found = await queryKnocksWithDoors(ctx.organizationId, { branchId: range.branchId, userId: range.userId, from: range.from, through: range.through, limit: range.limit + 1 });
  if (found.length > range.limit) throw badRequest("selection_scan_limit", `More than ${range.limit} knocks match; narrow the period or the rep.`);
  const outcomes = new Map<string, Map<string, Obj>>();
  const projects = new Map<string, Obj[]>();
  const names = new Map<string, string>();
  const nameOf = async (userId: string) => {
    if (!userId) return "";
    if (!names.has(userId)) { const user = object((await readDocument(ctx.organizationId, "users", userId).catch(() => null))?.data); names.set(userId, text(user.name || user.display_name || user.email)); }
    return names.get(userId)!;
  };
  const now = Date.now();
  const rows: Obj[] = [];
  for (const knock of found) {
    // A knock is seen by whoever may see its door (department access), as on the map.
    if (!canAccessDepartmentResource(auth, { organization_id: ctx.organizationId, department_ids: knock.door_department_ids })) continue;
    if (!outcomes.has(knock.branch_id)) outcomes.set(knock.branch_id, new Map((await readCanvassingConfig(ctx.organizationId, knock.branch_id)).outcomes.map((outcome) => [outcome.id, outcome as unknown as Obj])));
    const outcome = outcomes.get(knock.branch_id)!.get(knock.outcome_id) || {};
    rows.push({
      id: knock.id, assignee_key: knock.user_id ? `organization_user:${knock.user_id}` : "", user_id: knock.user_id, user_name: await nameOf(knock.user_id), at: knock.at, branch_id: knock.branch_id,
      door_id: knock.door_id, territory_id: knock.door_territory_id, project_id: knock.door_project_id, outcome_id: knock.outcome_id,
      outcome_label: text(outcome.label), contact: outcome.contact === true, lead_eligible: outcome.lead_eligible === true, appointment: outcome.appointment === true,
      do_not_knock: outcome.do_not_knock === true, event_id: knock.event_id, distance_m: knock.distance_m,
      list_id: knock.list_id, door_kind: knock.lead_project_id ? "lead" : "cold",
      ...(await appointmentOf(ctx.organizationId, knock.door_project_id, knock.event_id, projects, now))
    });
  }
  return rows;
}

const endOfDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value;
const instant = (value: unknown) => { const at = text(value); return at && Number.isFinite(Date.parse(at)) ? at : ""; };

/** The rep a selection names in a top-level `all` rule (`user_id` or `assignee_key` equals one person), for the index. */
function selectedUser(selection: Selection) {
  const where = selection.where;
  if (!where || where.match === "any") return "";
  for (const rule of where.rules) {
    if ("rules" in rule || rule.operator !== "equals" || typeof rule.value !== "string" || rule.value.startsWith("$")) continue;
    if (rule.field === "user_id") return rule.value;
    if (rule.field === "assignee_key" && rule.value.startsWith("organization_user:")) return rule.value.slice("organization_user:".length);
  }
  return "";
}

// --- Territories ----------------------------------------------------------------------------------------------------

const TERRITORY_FIELDS: Record<string, JsonSchema> = {
  id: str, branch_id: str, kind: { type: "string", enum: ["turf", "no_knock"] }, name: str, color: str,
  polygon: { type: "array", items: { type: "array", items: num, minItems: 2, maxItems: 2 } }, assignee_refs: strings,
  starts_on: str, ends_on: str, status: str, created_by: str, created_at: str, updated_at: str, revision: num
};

// --- Actions --------------------------------------------------------------------------------------------------------

const point = { type: "object", properties: { lat: num, lng: num }, required: ["lat", "lng"], additionalProperties: false } as const;
const contactInput = { type: "object", properties: { name: str, phone: str, email: str }, additionalProperties: false, description: "Who was spoken to; matched to a contact by phone or email, else a new contact." } as const;

function act(id: string, description: string, input: JsonSchema, permission: "" | "manage_canvassing", execute: (auth: PlatformAuthContext, ctx: PublicationContext, target: TargetRef, input: Obj, execution: { receiptId: string; idempotencyKey?: string }) => Promise<unknown>) {
  registerAction({
    id, version: "1", implementation: backendImplementationDigest(), domain: "canvassing", description,
    inputSchema: input, outputSchema: jsonValueSchema, effect: "write", executionKinds: ["api", "agent", "module", "work"], idempotency: "required",
    // The bundle (permission-bundles.ts) names the permission; the app gate and the switches are checked here and again by the service.
    policy: {
      scopes: ["organization"], permissions: permission ? [permission] : [], app: ["portal.canvassing"], capabilities: ["canvassing.app"],
      authorize: async (ctx, target) => { person(ctx); await (await service()).requireCanvassing(ctx.organizationId, branchOf(ctx, target)); }
    },
    execute: async (ctx, target, value, execution) => JSON.parse(JSON.stringify(await execute(person(ctx), ctx, target, value, execution) ?? null))
  });
}

let registered = false;
export function registerCanvassingPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "canvassing", version: "2", apps: ["canvassing"], exports: {
    doors: {
      description: "Canvassed doors of the branch, as the map shows them: an area (args.bbox \"south,west,north,east\"), a territory (args.territory_id), or, with neither, the whole branch; at most 2,000. args.due: only doors due for a revisit. args.storm (a storm's day YYYY-MM-DD, or \"all\" for the last two years), with args.min_in: only the doors that hail hit, largest first, each with `hail_in` (inches, estimated from radar) and `hail_day`; doors not to be knocked are left out. Each door: location, address, the last knock's outcome (id, label, when, rep), knock count, territory, revisit date, do not knock, its contacts and lead project.",
      schema: rowsOf(DOOR_FIELDS), schemaVersion: "1", access: readAccess(),
      argsSchema: { type: "object", properties: { bbox: str, territory_id: str, due: bool, storm: str, min_in: num, branch_id: str }, additionalProperties: false },
      read: async (ctx, ref) => ({ value: await doorRows(ctx, ref) })
    },
    knocks: {
      description: "Every knock, one row each, newest first: who knocked (`user_id`, `user_name`, `assignee_key` organization_user:<id>), when (`at`), the door, its territory and lead project, the outcome and what it means (`contact`: a conversation; `lead_eligible`; `appointment`: set at the door; `do_not_knock`), the appointment booked (`event_id`, `appointment_at`, `appointment_status`, and `appointment_sat_at`: when it ended, once its time has passed and it was not canceled) how far the rep stood from the door (`distance_m`), the door-knocking list it ticked off (`list_id`) and whether the door was already a lead's house (`door_kind`: lead or cold). Select by period on `at` and by rep (`user_id` or `assignee_key` equals) and it is answered from the index; a read without a selection gives the newest 5,000 (args from, through, user_id, branch_id narrow it). All branches unless args.branch_id.",
      schema: rowsOf(KNOCK_FIELDS), schemaVersion: "1", access: readAccess(["manage_payroll"]),
      units: { distance_m: "metres" },
      argsSchema: { type: "object", properties: { from: str, through: str, user_id: str, branch_id: str }, additionalProperties: false },
      read: async (ctx, ref) => {
        const args = object(ref.args);
        return { value: await knockRows(ctx, { branchId: text(args.branch_id) || undefined, userId: text(args.user_id) || undefined, from: instant(args.from) || undefined, through: instant(args.through) ? endOfDay(text(args.through)) : undefined, limit: KNOCK_READ_LIMIT }) };
      },
      // The period on `at` and one rep go to the index; every row found is then filtered exactly as the host would.
      select: async (ctx, ref, selection) => {
        const args = object(ref.args), onAt = selection.period?.field === "at";
        const rows = await knockRows(ctx, {
          branchId: text(args.branch_id) || undefined, userId: selectedUser(selection) || text(args.user_id) || undefined,
          from: (onAt && instant(selection.period?.from)) || instant(args.from) || undefined,
          through: onAt && selection.period?.through ? endOfDay(selection.period.through) : instant(args.through) ? endOfDay(text(args.through)) : undefined,
          limit: KNOCK_SCAN_LIMIT
        });
        return { items: rows.filter((row) => rowInSelection(row, selection)) };
      }
    },
    territories: {
      description: "The branch's canvassing territories: polygons of [lat, lng] corners, `kind` turf (where to knock) or no_knock (nobody knocks), who they are assigned to (`assignee_refs`, type:id), dates and status. Active ones; args.include_archived for canvassing managers.",
      schema: rowsOf(TERRITORY_FIELDS), schemaVersion: "1", access: readAccess(),
      argsSchema: { type: "object", properties: { include_archived: bool, branch_id: str }, additionalProperties: false },
      read: async (ctx, ref) => {
        const args = object(ref.args);
        const listed = await (await service()).listTerritories(person(ctx), branchOf(ctx, ref.target, args), args.include_archived === true);
        return { value: listed.territories.map((territory) => Object.fromEntries(Object.keys(TERRITORY_FIELDS).map((field) => [field, (territory as Obj)[field]]))) };
      }
    }
  } });

  act("canvassing.knock.record",
    "Record a knock as the person: what happened at a door (`outcome_id`, one of the branch's outcomes from Canvassing settings). Name the door with target.id or `door_id`, or give `door` {lat, lng, address, place_id} to find or make the door at that address. Optional `note`, `contact` taken at the door, `device` {lat, lng, accuracy_m} where the rep stood, `at` (a knock made earlier), `event_id` (the appointment booked at the door, for an appointment outcome). The same `idempotency_key` twice is one knock. Answers the door and the knock.",
    { type: "object", required: ["outcome_id"], additionalProperties: false, properties: {
      outcome_id: str, door_id: str, door: { type: "object", properties: { lat: num, lng: num, address: str, place_id: str }, required: ["lat", "lng"], additionalProperties: false },
      note: str, contact: contactInput, device: { ...point, properties: { ...point.properties, accuracy_m: num } }, at: str, event_id: str, idempotency_key: str, branch_id: str
    } } as JsonSchema, "",
    async (auth, ctx, target, input, execution) => (await service()).recordKnock(auth, branchOf(ctx, target, input), {
      ...input, ...(target.id ? { door_id: target.id } : {}),
      idempotency_key: text(input.idempotency_key) || text(execution.idempotencyKey) || `action:${execution.receiptId}`
    } as never));

  act("canvassing.door.save",
    "Change a door (target.id): its `address`, `notes`, `do_not_knock` or `revisit_after` (empty clears); `archived: true` archives it. Only the rep who added the door or someone with Manage canvassing may; archiving needs Manage canvassing. `expected_revision` refuses the save if the door changed since it was read.",
    { type: "object", additionalProperties: false, properties: { address: str, notes: str, do_not_knock: bool, revisit_after: str, archived: bool, expected_revision: { type: "integer", minimum: 0 } } } as JsonSchema, "",
    async (auth, _ctx, target, input) => {
      if (!target.id) throw badRequest("action_target_id_required", "Name the door with target.id.");
      const svc = await service();
      const { archived, ...patch } = input;
      const saved = Object.keys(patch).length ? await svc.patchDoor(auth, target.id, patch) : null;
      return archived === true ? await svc.archiveDoor(auth, target.id) : saved || await svc.readDoor(auth, target.id);
    });

  act("canvassing.door.promote",
    "Make a door (target.id) a lead, through the same intake as every lead: one lead per door, so doing it again answers the same project. The door's last outcome must be able to become a lead unless `force` is true. Optional `title`, `summary`, and a `contact` to add. The rep credited (the canvasser) is the one whose knock made it a lead; it fills the project's Canvasser field.",
    { type: "object", additionalProperties: false, properties: { title: str, summary: str, contact: contactInput, force: bool } } as JsonSchema, "",
    async (auth, _ctx, target, input) => {
      if (!target.id) throw badRequest("action_target_id_required", "Name the door with target.id.");
      return (await service()).promoteDoor(auth, target.id, input as never);
    });

  act("canvassing.territory.save",
    "Draw or change a territory (Manage canvassing). Without target.id it makes one: `name`, `polygon` of 3 to 500 [lat, lng] corners, `kind` turf (where to knock) or no_knock, `color` #rrggbb, `assignee_refs` (who works it, type:id, such as organization_user:<id> or resource_group:<id>), `starts_on`/`ends_on` (YYYY-MM-DD). With target.id it changes the fields given; `status: archived` retires it. Doors inside take its id.",
    { type: "object", additionalProperties: false, properties: {
      name: str, kind: { type: "string", enum: ["turf", "no_knock"] }, color: str,
      polygon: { type: "array", minItems: 3, maxItems: 500, items: { type: "array", items: num, minItems: 2, maxItems: 2 } },
      assignee_refs: strings, starts_on: str, ends_on: str, status: { type: "string", enum: ["active", "archived"] },
      expected_revision: { type: "integer", minimum: 0 }, branch_id: str
    } } as JsonSchema, "manage_canvassing",
    async (auth, ctx, target, input) => (await service()).saveTerritory(auth, branchOf(ctx, target, input), text(target.id), input as never));
}
