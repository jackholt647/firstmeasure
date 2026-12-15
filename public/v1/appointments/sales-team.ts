import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../platform/publication/actions.js";
import { registerDataProvider } from "../platform/publication/providers.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError, badRequest, forbidden } from "../platform/errors.js";
import { listDocuments, readBranchModule } from "../platform/storage.js";
import { readCompanyProfile } from "../company-profile/profile.js";
import { serviceOf } from "../company-profile/catalog.js";
import { APPOINTMENT_KINDS, applyAppointmentSetup, ensureSalesDepartment, noSales, readAppointmentSetup } from "./setup.js";
import { DEFAULT_ACCESS_ROLE_IDS } from "../workforce/access.js";
import { startInvitedPeopleAs } from "../workforce/user-publication.js";

/**
 * The salesperson setup (GP-144, guided experience `sales.team.setup`, docs/architecture/guided-experiences.md "Who
 * sells"): who the company's salespeople are and which of the work it does each may sell. It adds no list of its own.
 * A salesperson is a member of the Sales department, the department a sales appointment type asks for
 * (`requirementsFor`), so the New appointment dialog and the planner find them at once; the setup adds and removes
 * direct members only (someone in it through a role or a group stays, and is shown as such). What each may sell is the
 * company profile services in their assignee capabilities (`labor/capabilities.ts`), where the workforce setup keeps
 * what each crew does; every one the company does until the person says otherwise.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const SALES_KINDS = new Set(APPOINTMENT_KINDS.filter((entry) => entry.category === "sales").map((entry) => entry.id));
const userKey = (id: string) => `organization_user:${id}`;

type DepartmentLike = { id: string; label: string; status?: string; branch_id?: string };
type PresetLike = { id: string; configuration?: { event_type_id?: string; requirements?: { department_id?: string }[] } };
/** Whether an appointment type (catalog preset) is a sales appointment: a sales kind's id or the sales event type. */
export function isSalesPreset(preset: PresetLike) {
  return SALES_KINDS.has(preset.id) || preset.configuration?.event_type_id === "sales_appointment";
}
/**
 * The departments that hold a branch's salespeople: those its sales appointment types ask for, then the one the
 * appointment setup makes (`sales`, `sales_<branch>`, or one named Sales). Pure, so the booking preview can tell a
 * requirement for a salesperson from any other (GP-144).
 */
export function salesDepartmentIds(departments: DepartmentLike[], presets: PresetLike[]) {
  const active = departments.filter((entry) => entry.status !== "archived");
  const ids: string[] = [];
  const add = (id: string) => { if (id && !ids.includes(id) && active.some((entry) => entry.id === id)) ids.push(id); };
  for (const preset of presets) {
    if (!isSalesPreset(preset)) continue;
    for (const requirement of preset.configuration?.requirements || []) add(text(requirement.department_id));
  }
  for (const entry of active) if (entry.id === "sales" || entry.id.startsWith("sales_") || entry.label.trim().toLowerCase() === "sales") add(entry.id);
  return ids;
}

async function branchPresets(orgId: string, branchId: string): Promise<PresetLike[]> {
  try { return (object(object((await readBranchModule(orgId, branchId, "scheduling"))?.data).appointment_catalog).presets as PresetLike[] | undefined) || []; }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return []; throw error; }
}
/** The branch's Sales department, or null while it has none. */
async function salesDepartment(orgId: string, branchId: string) {
  const { readOrganizationDepartments } = await import("../workforce/departments.js");
  const [catalog, presets] = await Promise.all([readOrganizationDepartments(orgId), branchPresets(orgId, branchId)]);
  const here = catalog.departments.filter((entry) => entry.branch_id === branchId);
  const id = salesDepartmentIds(here, presets)[0];
  return { catalog, department: id ? here.find((entry) => entry.id === id)! : null };
}

/** The organization's people who can sell, with whether they have joined yet (`invited`). */
async function organizationPeople(orgId: string) {
  return (await listDocuments(orgId, "users")).map((document) => {
    const data = object(document.data);
    return { id: text(document.id), name: text(data.name) || text(data.email) || text(document.id), email: text(data.email).toLowerCase(), status: text(data.status) || "active", deleted: data.deleted === true };
  }).filter((user) => user.id && !user.deleted && user.status !== "disabled" && user.status !== "archived")
    .map(({ id, name, email, status }) => ({ id, name, email, status: status === "invited" || status === "pending" ? "invited" : "active" })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readSalesTeamSetup(orgId: string, branchId: string, auth: PlatformAuthContext | null) {
  const [{ department }, profile, people, { resolveOrganizationStructure }, { listDeclaredCapabilities }] = await Promise.all([
    salesDepartment(orgId, branchId), readCompanyProfile(orgId), organizationPeople(orgId), import("../workforce/organization-structure.js"), import("../labor/capabilities.js")]);
  const declared = new Map((await listDeclaredCapabilities(orgId)).filter((row) => row.assignee.type === "organization_user").map((row) => [row.assignee.id, row.service_ids]));
  const structure = department ? await resolveOrganizationStructure(orgId) : null;
  const known = new Map(people.map((person) => [person.id, person]));
  const salespeople = !department || !structure ? [] : structure.users.filter((user) => user.department_ids.includes(department.id) && known.has(user.id)).map((user) => {
    const sources = user.sources.filter((source) => source.department_id === department.id);
    // Only a direct member is the setup's to take off; one in through a role or a group stays.
    const via = sources.some((source) => source.kind === "direct") ? "direct" : sources.some((source) => source.kind === "role") ? "role" : "group";
    return { user_id: user.id, name: known.get(user.id)!.name, via, service_ids: declared.get(user.id) ?? null };
  });
  const may = (permission: string) => !!auth && hasPermission(auth, permission);
  return {
    services: profile.services.map((entry) => ({ id: entry.id, label: serviceOf(entry.id)!.label })),
    services_answered: profile.answered.services,
    department: department ? { id: department.id, label: department.label } : null,
    people, salespeople,
    sales_team: profile.sales_team, no_sales: noSales(profile),
    you: text(auth?.userId) || null,
    can: { add_people: may("manage_company_users|manage_users"), invite: may("manage_company_users|manage_users") }
  };
}

export const salesTeamInputSchema = z.object({
  /** Everyone who sells, each with the company profile services they may sell. Direct members left out are taken off. */
  salespeople: z.array(z.object({ user_id: z.string().trim().min(1).max(200), service_ids: z.array(z.string().trim().min(1).max(80)).max(80) }).strict()).max(100)
}).strict();

/** Saves who sells (the Sales department's direct members) and what each may sell (their capabilities' services). */
export async function applySalesTeamSetup(auth: PlatformAuthContext, input: unknown) {
  const parsed = salesTeamInputSchema.parse(input);
  const branchId = text(auth.branchId) || "default";
  const profile = await readCompanyProfile(auth.orgId);
  for (const row of parsed.salespeople) for (const id of row.service_ids) if (!serviceOf(id)) throw badRequest("sales_service_unknown", `${id} is not a kind of work in the company profile catalog.`);
  const people = new Set((await organizationPeople(auth.orgId)).map((person) => person.id));
  const unknown = parsed.salespeople.filter((row) => !people.has(row.user_id)).map((row) => row.user_id);
  if (unknown.length) throw badRequest("sales_person_unknown", `${unknown.join(", ")} is not someone in this organization.`);
  if (!(await salesDepartment(auth.orgId, branchId)).department && !(await ensureSalesDepartment(auth))) throw badRequest("sales_department_missing", "Your company said it does no sales appointments. Change that in the company profile first.");
  const { catalog, department } = await salesDepartment(auth.orgId, branchId);
  if (!department) throw badRequest("sales_department_missing", "There is no Sales department in this branch.");
  // Someone added here who has not joined yet starts as a Salesperson (GP-188), not with every app.
  await startInvitedPeopleAs(auth.orgId, parsed.salespeople.map((row) => row.user_id), [DEFAULT_ACCESS_ROLE_IDS.salesperson]);

  // Who is in the department: direct members added and taken off; members through a role or a group are kept.
  const wanted = new Set(parsed.salespeople.map((row) => userKey(row.user_id)));
  const kept = department.subject_keys.filter((key) => !key.startsWith("organization_user:") || wanted.has(key));
  const { resolveOrganizationStructure } = await import("../workforce/organization-structure.js");
  const already = new Set((await resolveOrganizationStructure(auth.orgId)).users.filter((user) => user.department_ids.includes(department.id) && user.sources.some((source) => source.department_id === department.id && source.kind !== "direct")).map((user) => userKey(user.id)));
  const subjectKeys = [...new Set([...kept, ...[...wanted].filter((key) => !already.has(key))])];
  if (subjectKeys.length !== department.subject_keys.length || subjectKeys.some((key) => !department.subject_keys.includes(key))) {
    const { saveDepartmentSettings } = await import("../workforce/departments.js");
    const departments = catalog.departments.map((entry) => entry.id === department.id ? { ...entry, subject_keys: subjectKeys } : entry);
    await saveDepartmentSettings(auth, { departments, terminology: catalog.terminology, revision: catalog.revision, ...(catalog.revision ? {} : { legacy_token: catalog.legacy_token }) });
  }

  // What each may sell: the services given replace the ones saved before; the rest of their capabilities stay.
  const { listDeclaredCapabilities, saveCapabilities, serviceTags } = await import("../labor/capabilities.js");
  const declared = new Map((await listDeclaredCapabilities(auth.orgId)).filter((row) => row.assignee.type === "organization_user").map((row) => [row.assignee.id, row]));
  for (const row of parsed.salespeople) {
    const service_ids = [...new Set(row.service_ids)];
    const current = declared.get(row.user_id);
    if (current && [...current.service_ids].sort().join(",") === [...service_ids].sort().join(",")) continue;
    await saveCapabilities(auth.orgId, { assignee: { type: "organization_user", id: row.user_id }, schema_ids: current?.schema_ids || [], service_ids, service_tags: serviceTags(current?.service_tags || {}, service_ids), item_ids: current?.item_ids || [], excluded_item_ids: current?.excluded_item_ids || [], ...(current ? { expected_revision: current.revision } : {}) }, auth);
  }
  return readSalesTeamSetup(auth.orgId, branchId, auth);
}

// ── Any other role a type needs (GP-176) ──────────────────────────────
/**
 * Who a staffing gap needs (GP-176), so the New appointment dialog offers the setup that adds them: `teams` (a crew or a
 * subcontractor: the workforce setup), `sales` (a salesperson: the salesperson setup above), `technician` (one person
 * who does repairs and service: the type's who-goes answer names a repair technician, GP-85) or `people` (someone of
 * the requirement's department). Technicians and people are added with the team setup (`team.setup`) below.
 */
export type StaffRole = "sales" | "technician" | "people" | "teams";
export async function staffRoles(orgId: string, departments: DepartmentLike[], presets: PresetLike[]) {
  const sales = new Set(salesDepartmentIds(departments, presets));
  const setup = await readAppointmentSetup(orgId).catch(() => null);
  const technicians = new Set((setup?.kinds || []).filter((entry) => entry.attendees.includes("technician")).map((entry) => entry.id));
  return (gap: { subject_type: string; department_id?: string | null }, config: { event_type_id?: string; preset_id?: string }, presetId = config.preset_id): StaffRole => {
    if (gap.subject_type !== "organization_user") return "teams";
    if (config.event_type_id === "sales_appointment" || (!!gap.department_id && sales.has(gap.department_id))) return "sales";
    return presetId && technicians.has(presetId) ? "technician" : "people";
  };
}

type TeamAssignee = { type: "resource_group" | "organization_connection"; id: string };
const teamKey = (team: TeamAssignee) => `${team.type}:${team.id}`;
/** A branch department by id, active, or null. */
async function branchDepartment(orgId: string, branchId: string, departmentId: string) {
  const { readOrganizationDepartments } = await import("../workforce/departments.js");
  const catalog = await readOrganizationDepartments(orgId);
  const department = catalog.departments.find((entry) => entry.id === departmentId && entry.branch_id === branchId && entry.status !== "archived") || null;
  return { catalog, department };
}
/** The work a type is for (GP-141), of the work the company does: what someone the setup adds does to start with. */
function typeWork(presetId: string, services: string[]) {
  const kind = APPOINTMENT_KINDS.find((entry) => entry.id === presetId);
  const work = (kind?.work || []).filter((id) => services.includes(id));
  return work;
}

/**
 * The team setup (GP-176, guided experience `team.setup`): who goes to a type whose staffing nobody can meet, for any
 * role but a salesperson (the salesperson setup has its own). Its people are the department's members, as for sales:
 * direct members added and taken off, members through a role or a group kept and shown. What each does is the company
 * profile services in their capabilities. Crews and outside companies are marked as able to do the type's work: its
 * services in their capabilities and a direct place in the department; and the type's who-goes answer then takes
 * crews or subcontractors too, so the booking can go to them (a subcontractor is chosen by whoever books it).
 */
export async function readTeamSetup(orgId: string, branchId: string, auth: PlatformAuthContext | null, args: { department_id: string; preset_id?: string; role?: string }) {
  const [{ department }, profile, people, { resolveOrganizationStructure }, { listDeclaredCapabilities }, { listAssigneeRecords }, setup] = await Promise.all([
    branchDepartment(orgId, branchId, text(args.department_id)), readCompanyProfile(orgId), organizationPeople(orgId), import("../workforce/organization-structure.js"), import("../labor/capabilities.js"), import("../assignees/base.js"), readAppointmentSetup(orgId).catch(() => null)]);
  const declared = new Map((await listDeclaredCapabilities(orgId)).map((row) => [`${row.assignee.type}:${row.assignee.id}`, row.service_ids]));
  const structure = department ? await resolveOrganizationStructure(orgId) : null;
  const known = new Map(people.map((person) => [person.id, person]));
  const members = !department || !structure ? [] : structure.users.filter((user) => user.department_ids.includes(department.id) && known.has(user.id)).map((user) => {
    const sources = user.sources.filter((source) => source.department_id === department.id);
    const via = sources.some((source) => source.kind === "direct") ? "direct" : sources.some((source) => source.kind === "role") ? "role" : "group";
    return { user_id: user.id, name: known.get(user.id)!.name, via, service_ids: declared.get(userKey(user.id)) ?? null };
  });
  const services = profile.services.map((entry) => entry.id);
  const presetId = text(args.preset_id);
  const work = typeWork(presetId, services);
  const kind = setup?.kinds.find((entry) => entry.id === presetId);
  // A crew or an outside company is able when it does the type's work (or, for a type with none, is in the department).
  const teams = !department ? [] : (await listAssigneeRecords(orgId, ["resource_group", "organization_connection"])).filter((row) => row.status === "active" && (!row.branch_ids?.length || row.branch_ids.includes(branchId))).map((row) => {
    const saved = declared.get(row.key) || [];
    const direct = department.subject_keys.includes(row.key);
    return { type: row.kind as TeamAssignee["type"], id: row.ref.id, name: row.name, able: work.length ? work.every((id) => saved.includes(id)) && (direct || row.department_ids.includes(department.id)) : direct };
  }).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  const may = (permission: string) => !!auth && hasPermission(auth, permission);
  return {
    role: args.role === "technician" || kind?.attendees.includes("technician") ? "technician" as const : "people" as const,
    type: presetId ? { id: presetId, label: kind?.label || APPOINTMENT_KINDS.find((entry) => entry.id === presetId)?.label.text || presetId, work, attendees: kind ? [...kind.attendees] : null } : null,
    services: profile.services.map((entry) => ({ id: entry.id, label: serviceOf(entry.id)!.label })),
    department: department ? { id: department.id, label: department.label } : null,
    people, members, teams,
    you: text(auth?.userId) || null,
    can: { add_people: may("manage_company_users|manage_users"), invite: may("manage_company_users|manage_users") }
  };
}

export const teamSetupArgsSchema = z.object({ department_id: z.string().trim().min(1).max(120), preset_id: z.string().trim().min(1).max(120).optional(), role: z.enum(["technician", "people"]).optional() }).strict();
export const teamSetupInputSchema = teamSetupArgsSchema.extend({
  /** Everyone of the role, each with the company profile services they do. Direct members left out are taken off. */
  members: z.array(z.object({ user_id: z.string().trim().min(1).max(200), service_ids: z.array(z.string().trim().min(1).max(80)).max(80) }).strict()).max(200),
  /** The crews and outside companies able to do the type's work; the ones left out are not any more. */
  teams: z.array(z.object({ type: z.enum(["resource_group", "organization_connection"]), id: z.string().trim().min(1).max(200) }).strict()).max(200).default([])
}).strict();

export async function applyTeamSetup(auth: PlatformAuthContext, input: unknown) {
  const parsed = teamSetupInputSchema.parse(input);
  const branchId = text(auth.branchId) || "default";
  const before = await readTeamSetup(auth.orgId, branchId, auth, parsed);
  if (!before.department) throw badRequest("team_department_missing", "That department is not in this branch any more.");
  for (const row of parsed.members) for (const id of row.service_ids) if (!serviceOf(id)) throw badRequest("team_service_unknown", `${id} is not a kind of work in the company profile catalog.`);
  const people = new Set(before.people.map((person) => person.id));
  const unknown = parsed.members.filter((row) => !people.has(row.user_id)).map((row) => row.user_id);
  if (unknown.length) throw badRequest("team_person_unknown", `${unknown.join(", ")} is not someone in this organization.`);
  const teams = new Map(before.teams.map((team) => [teamKey(team), team]));
  const strangers = parsed.teams.filter((team) => !teams.has(teamKey(team))).map((team) => team.id);
  if (strangers.length) throw badRequest("team_assignee_unknown", `${strangers.join(", ")} is not a crew or outside company here.`);

  // The department's direct members: people as given; crews and companies marked able added, unmarked taken off.
  const { catalog, department } = await branchDepartment(auth.orgId, branchId, parsed.department_id);
  if (!department) throw badRequest("team_department_missing", "That department is not in this branch any more.");
  // Someone added here who has not joined yet starts as one person sent to the work (GP-188): a Repairman, with the
  // apps of assigned work, not every app.
  await startInvitedPeopleAs(auth.orgId, parsed.members.map((row) => row.user_id), [DEFAULT_ACCESS_ROLE_IDS.repairman]);
  const wanted = new Set([...parsed.members.map((row) => userKey(row.user_id)), ...parsed.teams.map(teamKey)]);
  const { resolveOrganizationStructure } = await import("../workforce/organization-structure.js");
  const already = new Set((await resolveOrganizationStructure(auth.orgId)).users.filter((user) => user.department_ids.includes(department.id) && user.sources.some((source) => source.department_id === department.id && source.kind !== "direct")).map((user) => userKey(user.id)));
  const kept = department.subject_keys.filter((key) => wanted.has(key) || !(key.startsWith("organization_user:") || teams.has(key)));
  const subjectKeys = [...new Set([...kept, ...[...wanted].filter((key) => !already.has(key))])];
  if (subjectKeys.length !== department.subject_keys.length || subjectKeys.some((key) => !department.subject_keys.includes(key))) {
    const { saveDepartmentSettings } = await import("../workforce/departments.js");
    const departments = catalog.departments.map((entry) => entry.id === department.id ? { ...entry, subject_keys: subjectKeys } : entry);
    await saveDepartmentSettings(auth, { departments, terminology: catalog.terminology, revision: catalog.revision, ...(catalog.revision ? {} : { legacy_token: catalog.legacy_token }) });
  }

  // What each does: a person's services as given; a crew or company marked able gains the type's work, one unmarked
  // loses it. The rest of their capabilities stay.
  const { listDeclaredCapabilities, saveCapabilities, serviceTags } = await import("../labor/capabilities.js");
  const declared = new Map((await listDeclaredCapabilities(auth.orgId)).map((row) => [`${row.assignee.type}:${row.assignee.id}`, row]));
  const work = before.type?.work || [];
  const changes: { assignee: { type: "organization_user" | TeamAssignee["type"]; id: string }; service_ids: string[] }[] = parsed.members.map((row) => ({ assignee: { type: "organization_user", id: row.user_id }, service_ids: [...new Set(row.service_ids)] }));
  if (work.length) for (const team of before.teams) {
    const current = declared.get(teamKey(team))?.service_ids || [];
    const able = wanted.has(teamKey(team));
    const service_ids = able ? [...new Set([...current, ...work])] : current.filter((id) => !work.includes(id));
    changes.push({ assignee: { type: team.type, id: team.id }, service_ids });
  }
  for (const change of changes) {
    const current = declared.get(`${change.assignee.type}:${change.assignee.id}`);
    if ((current ? [...current.service_ids].sort().join(",") : null) === [...change.service_ids].sort().join(",") || (!current && !change.service_ids.length && change.assignee.type !== "organization_user")) continue;
    await saveCapabilities(auth.orgId, { assignee: change.assignee, schema_ids: current?.schema_ids || [], service_ids: change.service_ids, service_tags: serviceTags(current?.service_tags || {}, change.service_ids), item_ids: current?.item_ids || [], excluded_item_ids: current?.excluded_item_ids || [], ...(current ? { expected_revision: current.revision } : {}) }, auth);
  }

  // A crew or a company able to do it can go to it: the type's who-goes answer takes them too.
  const attendees = before.type?.attendees;
  if (attendees && parsed.preset_id) {
    const add = [...(parsed.teams.some((team) => team.type === "resource_group") && !attendees.includes("crews") ? ["crews" as const] : []), ...(parsed.teams.some((team) => team.type === "organization_connection") && !attendees.includes("subcontractors") ? ["subcontractors" as const] : [])];
    const kind = (await readAppointmentSetup(auth.orgId)).kinds.find((entry) => entry.id === parsed.preset_id);
    if (add.length && kind) await applyAppointmentSetup(auth, { appointment_types: [{ id: kind.id, reminder: kind.reminder, on_my_way: kind.on_my_way, attendees: [...kind.attendees, ...add] }] });
  }
  return readTeamSetup(auth.orgId, branchId, auth, parsed);
}

// ── Publication ─────────────────────────────────────────────────────────
const copy = z.object({ key: z.string(), text: z.string() }).strict();
const statusSchema = z.object({
  services: z.array(z.object({ id: z.string(), label: copy }).strict()),
  services_answered: z.boolean(),
  department: z.object({ id: z.string(), label: z.string() }).strict().nullable(),
  people: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), status: z.enum(["active", "invited"]) }).strict()),
  salespeople: z.array(z.object({ user_id: z.string(), name: z.string(), via: z.enum(["direct", "role", "group"]), service_ids: z.array(z.string()).nullable() }).strict()),
  sales_team: z.string().nullable(), no_sales: z.boolean(),
  /** The person reading (GP-176), so the list can say which one is them. */
  you: z.string().nullable(),
  can: z.object({ add_people: z.boolean(), invite: z.boolean() }).strict()
}).strict();
const teamStatusSchema = z.object({
  role: z.enum(["technician", "people"]),
  type: z.object({ id: z.string(), label: z.string(), work: z.array(z.string()), attendees: z.array(z.string()).nullable() }).strict().nullable(),
  services: z.array(z.object({ id: z.string(), label: copy }).strict()),
  department: z.object({ id: z.string(), label: z.string() }).strict().nullable(),
  people: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), status: z.enum(["active", "invited"]) }).strict()),
  members: z.array(z.object({ user_id: z.string(), name: z.string(), via: z.enum(["direct", "role", "group"]), service_ids: z.array(z.string()).nullable() }).strict()),
  teams: z.array(z.object({ type: z.enum(["resource_group", "organization_connection"]), id: z.string(), name: z.string(), able: z.boolean() }).strict()),
  /** The person reading (GP-176), so the list can say which one is them. */
  you: z.string().nullable(),
  can: z.object({ add_people: z.boolean(), invite: z.boolean() }).strict()
}).strict();
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const readAccess: AccessPolicy = { scopes: ["organization"], permissions: ["view_projects"], systemKinds: ["work", "module", "agent"] };
const person = (ctx: PublicationContext) => { if (!ctx.auth) throw forbidden("sales_team_setup_person", "The salesperson setup is answered by a person."); return ctx.auth; };

let registered = false;
export function registerSalesTeamSetupPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "sales-team-setup", version: "1", apps: ["scheduling"], exports: {
    status: { description: "Who sells at the organization: the people in the branch's Sales department (`salespeople`; `via` says whether they are in it directly, through a role or through a group) and, for each, the company profile services they may sell (`service_ids`, null while nothing was said: then every one), with the services the company does, the Sales department (null while there is none), the organization's people who could be added and whether the person may add and invite people (`can`).",
      schema: json(statusSchema), schemaVersion: "1", access: readAccess,
      read: async (ctx) => ({ value: await readSalesTeamSetup(ctx.organizationId, text(ctx.branchId || ctx.auth?.branchId) || "default", ctx.auth) }) }
  } });
  registerAction({ id: "sales.team.setup.apply", version: "1", domain: "scheduling", implementation: backendImplementationDigest(),
    description: "Save who sells: the people given become the Sales department's direct members, so sales appointments can go to them (direct members left out are taken off; anyone in it through a role or a group stays), and each one's `service_ids`, the company profile services they may sell, replace the services in their assignee capabilities. Makes the Sales department when the branch has none. Add someone new first with workforce.users.add.",
    inputSchema: json(salesTeamInputSchema) as Record<string, unknown>, outputSchema: json(statusSchema) as Record<string, unknown>,
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["platform.scheduling"] },
    validateInput: (value) => { salesTeamInputSchema.parse(value); },
    execute: (ctx, _target, value) => applySalesTeamSetup(person(ctx), value) });
  registerDataProvider({ id: "team-setup", version: "1", apps: ["scheduling"], exports: {
    status: { description: "Who goes to a type in one role, for a department (`args.department_id`) and optionally the type (`preset_id`): the department's people (`members`; `via` says direct, through a role or a group) with the company profile services each does (null while nothing was said), the crews and outside companies with whether they are able to do the type's work (`able`), the type's work and who-goes answer, the organization's people who could be added and whether the person may add and invite people. `role` is technician when the type goes to a repair technician.",
      schema: json(teamStatusSchema), schemaVersion: "1", access: readAccess, argsSchema: json(teamSetupArgsSchema),
      read: async (ctx, ref) => ({ value: await readTeamSetup(ctx.organizationId, text(ctx.branchId || ctx.auth?.branchId) || "default", ctx.auth, teamSetupArgsSchema.parse(ref.args || {})) }) }
  } });
  registerAction({ id: "team.setup.apply", version: "1", domain: "scheduling", implementation: backendImplementationDigest(),
    description: "Save who goes to a type in one role, such as repair technicians: the people given become the department's direct members (direct members left out are taken off; anyone in it through a role or a group stays) with their `service_ids` as the services in their capabilities; the crews and outside companies in `teams` are able to do the type's work (its services added to their capabilities, a direct place in the department) and the ones left out are not; and when any is able, the type's who-goes answer takes crews or subcontractors too. Add someone new first with workforce.users.add.",
    inputSchema: json(teamSetupInputSchema) as Record<string, unknown>, outputSchema: json(teamStatusSchema) as Record<string, unknown>,
    effect: "write", idempotency: "required", executionKinds: ["api", "agent", "module"],
    policy: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: ["platform.scheduling"] },
    validateInput: (value) => { teamSetupInputSchema.parse(value); },
    execute: (ctx, _target, value) => applyTeamSetup(person(ctx), value) });
}
