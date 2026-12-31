import { listAssigneeRecords, listAssigneeTypes } from "../assignees/base.js";
import { addDays, listAvailabilityEntries, localDate, localInstant, resolveAvailability, subjectsFromRecords, weekdayOf } from "../assignees/availability.js";
import { assigneeKey, type AssigneeRecord } from "../assignees/contract.js";
import { userFieldValues } from "../assignees/directory.js";
import { assignmentFromEvent, eventWindow } from "../assignees/roster.js";
import { serviceOf } from "../company-profile/catalog.js";
import { definitions, canReadField, valuesOf } from "../custom_fields/records.js";
import { getValue } from "../custom_fields/contracts.js";
import { listDeclaredCapabilities } from "../labor/capabilities.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { listMeasurementSchemas } from "../platform/publication/measurement-schemas.js";
import type { JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { readScheduleRange, MAX_SCHEDULE_RANGE_DAYS } from "../scheduling/event-store.js";
import { MADE_TODO_SOURCES } from "../work/followups.js";
import { getWorkDatabase } from "../work/storage.js";
import { branchScope, canSeeBranches } from "../workforce/branch-scope.js";
import { resolveOrganizationStructure } from "../workforce/organization-structure.js";
import { readAccessRoleNames, readWorkforceDefinitions, readWorkforceTerminology } from "../workforce/storage.js";
import { DIRECTORY_PERMISSION, PEOPLE_PERMISSIONS } from "./kinds/people.js";
import { crmSources, currentPlan, isOpportunityProject, leadState, projectPhase, rowAccess, type CollectionResult, type CrmField, type CrmRow, type FieldType } from "./records.js";

// The rows of the `people` kind (docs/architecture/crm.md, "People, money and documents"): one per assignee, whatever
// its kind, from the assignee base, with how busy each one is. Every read is of the whole company once; nothing is read
// per person.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const parsed = (value: unknown): string[] => { try { return list(JSON.parse(text(value) || "[]")).map(text).filter(Boolean); } catch { return []; } };
const HOUR = 3_600_000, DAY = 86_400_000;
/** A day on the schedule counts for at most this much when nobody has set working hours: an all-day job is a day's work, not 24 hours. */
const PLAIN_DAY_HOURS = 8;

type Span = [number, number];
function union(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [from, until] of [...spans].sort((a, b) => a[0] - b[0])) { const last = out.at(-1); if (last && from <= last[1]) last[1] = Math.max(last[1], until); else out.push([from, until]); }
  return out;
}
const minus = (spans: Span[], cut: Span): Span[] => spans.flatMap(([from, until]): Span[] => cut[1] <= from || cut[0] >= until ? [[from, until]] : [...(cut[0] > from ? [[from, cut[0]] as Span] : []), ...(cut[1] < until ? [[cut[1], until] as Span] : [])]);
const within = (spans: Span[], [from, until]: Span) => spans.map(([a, b]): Span => [Math.max(a, from), Math.min(b, until)]).filter(([a, b]) => b > a);
const length = (spans: Span[]) => spans.reduce((sum, [from, until]) => sum + until - from, 0);

/** What a viewer may be told about whom: People's own rule for employees, the directory's for groups and companies. */
function access(ctx: PlatformAuthContext | null) {
  if (!ctx) return { people: true, contactDetails: true, others: true, schedule: true, work: true, sees: () => true };
  const manages = hasPermission(ctx, PEOPLE_PERMISSIONS), schedule = hasPermission(ctx, DIRECTORY_PERMISSION), scope = branchScope(ctx);
  return {
    people: manages || schedule, contactDetails: manages, others: schedule || hasPermission(ctx, "view_projects|manage_company_settings"), schedule, work: hasPermission(ctx, "view_projects"),
    // A person always sees themself (workforce/branch-scope.ts scopeUsers).
    sees: (record: AssigneeRecord) => (record.kind === "organization_user" && record.ref.id === ctx.userId) || canSeeBranches(scope, record.branch_ids, record.traits.external_link)
  };
}

// ---- The company's own fields on a person --------------------------------------------------------------------------

const FIELD_TYPES: Record<string, FieldType> = {
  text: "text", textarea: "text", long_text: "text", email: "text", phone: "text", url: "text", number: "number", integer: "number", decimal: "number", percent: "number",
  currency: "money", money: "money", date: "date", datetime: "date", boolean: "bool", checkbox: "bool", select: "select", single_select: "select", multi_select: "multi"
};
const optionsOf = (field: JsonObject) => list(field.options || field.choices).map(option => typeof option === "string" ? { value: option, label: option } : { value: text(object(option).value ?? object(option).id ?? object(option).label), label: text(object(option).label ?? object(option).value) }).filter(option => option.value);
/** The fields a company keeps on its people, and each one's values, as this viewer may read them. */
async function ownFields(ctx: PlatformAuthContext | null, orgId: string, people: AssigneeRecord[]) {
  const fields = new Map<string, CrmField>(), values = new Map<string, JsonObject>(), reader = ctx ? userPublicationContext(ctx) : null;
  // What a person can have depends on their roles, so people with the same roles and no stray values share one answer.
  const homes = new Map<string, Promise<JsonObject[]>>(), worked = new Set<string>();
  await Promise.all(people.map(async person => {
    const record = { ...person.record, id: person.ref.id }, stored = valuesOf(record, "user"), home = JSON.stringify([person.role_ids, Object.keys(stored).sort()]);
    if (!homes.has(home)) homes.set(home, definitions(orgId, "default", "user", record) as Promise<JsonObject[]>);
    const own: JsonObject = {};
    for (const field of await homes.get(home)!) {
      const type = FIELD_TYPES[text(field.type)], path = text(field.path);
      if (!type || field.inferred === true || field.enabled === false || (reader ? !canReadField(reader, field) : field.private === true || !!text(field.read_permission))) {
        // A worked-out field is of whatever type it comes to; it is read by the field service below.
        if (!["formula"].includes(text(field.type)) || (reader && !canReadField(reader, field))) continue;
      }
      const key = `cf.${path}`, options = optionsOf(field), calculated = !!field.calculation || text(field.type) === "formula";
      if (!fields.has(key)) fields.set(key, { key, label: text(field.label) || path, type: type || "number", group: "fields", ...(options.length ? { options } : {}), groupable: type === "bool" || type === "select" || type === "multi" });
      if (calculated) { worked.add(path); continue; }
      const value = getValue(stored, path);
      own[key] = value === undefined || value === null || value === "" ? field.default_value ?? null : value;
    }
    values.set(person.key, own);
  }));
  if (worked.size) {
    const answers = await userFieldValues(orgId, people.map(person => person.ref.id));
    for (const person of people) for (const path of worked) if (fields.has(`cf.${path}`)) values.get(person.key)![`cf.${path}`] = getValue(answers.get(person.ref.id)?.values || {}, path) ?? null;
  }
  return { fields: [...fields.values()].sort((a, b) => a.label.localeCompare(b.label)), values };
}

// ---- How busy ------------------------------------------------------------------------------------------------------

type Load = { open_todos: number; overdue_todos: number; leads: Set<string>; jobs: Set<string>; this_week: Set<string>; next_week: Set<string>; spans: Span[]; next?: { at: number; title: string } };
const noLoad = (): Load => ({ open_todos: 0, overdue_todos: 0, leads: new Set(), jobs: new Set(), this_week: new Set(), next_week: new Set(), spans: [] });

/** Open to-dos and calls to make: the ones the to-dos list shows, with only who they are for. */
async function openTodos(orgId: string) {
  return (await getWorkDatabase().prepare(`SELECT project_id,due_at,assigned_user_ids_json,assigned_resource_group_ids_json FROM work_nodes WHERE organization_id=? AND actionable = 1 AND status IN ('ready','active','pending')
    AND (assigned_user_ids_json <> '[]' OR assigned_resource_group_ids_json <> '[]')
    AND plan_id IN (SELECT id FROM work_plans WHERE organization_id=? AND source_type IN (${MADE_TODO_SOURCES.map(() => "?").join(",")}))`).all(orgId, orgId, ...MADE_TODO_SOURCES)).map(object);
}
/** Everyone a project's own fields name (its estimator, its crew), as assignee keys. */
function namedOn(project: JsonObject) {
  const found = new Set<string>();
  const walk = (value: unknown, depth = 0) => {
    if (depth > 6 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
    const ref = value as JsonObject, type = text(ref.subject_type), id = text(ref.subject_id);
    if (type && id) { found.add(`${type === "user" ? "organization_user" : type}:${id}`); return; }
    for (const item of Object.values(ref)) walk(item, depth + 1);
  };
  walk(project.custom_field_values || project.custom_fields);
  return found;
}

/** The two weeks the schedule is counted over, Monday to Sunday in the company's own days. */
function weeks(timezone: string, now: number): { today: string; first: Span; second: Span } {
  const today = localDate(now, timezone), monday = addDays(today, -((weekdayOf(today) + 6) % 7)), at = (days: number) => localInstant(addDays(monday, days), 0, timezone);
  return { today, first: [at(0), at(7)], second: [at(7), at(14)] };
}

async function loads(ctx: PlatformAuthContext | null, orgId: string, records: AssigneeRecord[], may: ReturnType<typeof access>, timezone: string, now: number) {
  const load = new Map(records.map(record => [record.key, noLoad()])), members = new Map(records.filter(record => record.traits.has_members).map(record => [record.key, record.members.map(member => assigneeKey({ type: "organization_user", id: member.user_id }))]));
  /** Who is meant by an assignee: itself and, for a group, everyone in it. */
  const everyone = (key: string) => [key, ...(members.get(key) || [])];
  const { first, second } = weeks(timezone, now);
  const [sources, todos, schedule] = await Promise.all([
    may.work || may.schedule ? crmSources(orgId) : null, may.work ? openTodos(orgId) : [],
    may.schedule ? readScheduleRange(orgId, first[0], first[0] + (MAX_SCHEDULE_RANGE_DAYS - 1) * DAY) : null
  ]);
  const seen = rowAccess(ctx), visible = new Set((sources?.projects || []).filter(project => !text(project.deleted_at) && !text(project.merged_into) && seen.project(project)).map(project => text(project.id)));

  for (const todo of todos) {
    const projectId = text(todo.project_id);
    if (projectId && !visible.has(projectId)) continue;
    const late = Date.parse(text(todo.due_at)) < now;
    // A crew's to-do is each member's too, as their own to-do list has it; once each.
    const whose = new Set([...parsed(todo.assigned_user_ids_json).map(id => assigneeKey({ type: "organization_user", id })), ...parsed(todo.assigned_resource_group_ids_json).flatMap(id => everyone(assigneeKey({ type: "resource_group", id })))]);
    for (const key of whose) { const own = load.get(key); if (own) { own.open_todos++; if (late) own.overdue_todos++; } }
  }

  if (may.work) for (const project of sources!.projects) {
    const id = text(project.id);
    if (!visible.has(id)) continue;
    const plans = sources!.plansByProject.get(id) || [], current = currentPlan(plans);
    const lead = isOpportunityProject(project, plans) && ["new_lead", "open"].includes(leadState(project)), job = projectPhase(project, current) === "production";
    if (!lead && !job) continue;
    const started = Date.parse(text(current?.started_at || current?.created_at)), onLead = new Set<string>(), onJob = new Set<string>();
    for (const key of namedOn(project)) for (const who of everyone(key)) { onLead.add(who); onJob.add(who); }
    for (const event of list(project.events)) {
      if (text(object(event).deleted_at)) continue;
      const window = eventWindow(event); if (!window) continue;
      // Someone who only sold the job is not on it: for a job, the events since it started count.
      const during = !Number.isFinite(started) || Date.parse(window.until) >= started;
      for (const entry of assignmentFromEvent(event)) if (entry.op !== "remove") for (const who of everyone(assigneeKey(entry.assignee))) { onLead.add(who); if (during) onJob.add(who); }
    }
    if (lead) for (const key of onLead) load.get(key)?.leads.add(id);
    if (job) for (const key of onJob) load.get(key)?.jobs.add(id);
  }

  const place = (eventValue: unknown, projectId: string, projectTitle: string) => {
    const event = object(eventValue), window = eventWindow(event);
    if (!window || text(event.deleted_at)) return;
    const whole: Span = [Date.parse(window.from), Date.parse(window.until)], own = new Map<string, Span[]>();
    // Someone added twice (by name and through their crew) is there once; someone taken off is off, for as long as it says.
    const entries = assignmentFromEvent(event), part = (entry: { from?: string; until?: string }): Span => [Math.max(whole[0], entry.from ? Date.parse(entry.from) : whole[0]), Math.min(whole[1], entry.until ? Date.parse(entry.until) : whole[1])];
    for (const entry of entries) if (entry.op !== "remove") for (const key of everyone(assigneeKey(entry.assignee))) { const span = part(entry); if (span[1] > span[0]) own.set(key, union([...(own.get(key) || []), span])); }
    for (const entry of entries) if (entry.op === "remove") for (const key of everyone(assigneeKey(entry.assignee))) own.set(key, minus(own.get(key) || [], part(entry)));
    const id = projectId || text(event.id);
    for (const [key, spans] of own) {
      const mine = load.get(key); if (!mine || !spans.length) continue;
      if (within(spans, first).length) mine.this_week.add(id);
      if (within(spans, second).length) mine.next_week.add(id);
      mine.spans.push(...within(spans, [first[0], second[1]]));
      const next = spans.map(span => span[0]).filter(at => at >= now).sort((a, b) => a - b)[0];
      // The time is the person's; what it is belongs to its project, so it is named only to someone who sees that.
      if (next !== undefined && (!mine.next || next < mine.next.at)) mine.next = { at: next, title: !projectId || visible.has(projectId) ? text(event.title) || projectTitle : "" };
    }
  };
  for (const project of schedule?.projects || []) for (const event of project.data.events) place(event, text(project.id), text(object(project.data).title || object(project.data).customer_name || object(project.data).address));
  for (const event of schedule?.calendar || []) place({ ...event.data, id: event.id }, "", "");
  return { load, first, second };
}

// ---- The rows ------------------------------------------------------------------------------------------------------

/** A picture's media id, for a profile photo kept as media (platform/api.ts, upload avatar). */
function photoOf(record: JsonObject) {
  const profile = object(record.profile);
  return text(profile.avatar_media_id || record.avatar_media_id) || /\/media\/([^/?]+)\/file/.exec(text(profile.profile_photo || record.profile_photo_url || record.avatar_url))?.[1] || "";
}
/** Whether they can sign in yet, as People says it. */
function accountOf(record: JsonObject, active: boolean) {
  const status = text(record.status || "active").toLowerCase();
  if (["disabled", "suspended"].includes(status) || record.disabled === true) return "suspended";
  if (["invited", "pending"].includes(status) && !text(record.last_login_at)) return "invited";
  return active ? "active" : "inactive";
}

export async function peopleRows(ctx: PlatformAuthContext | null, orgId: string): Promise<CollectionResult> {
  const may = access(ctx), now = Date.now();
  const [everyone, types, roles, definitionsOf, structure, abilities, terminology, timezone, availability] = await Promise.all([
    listAssigneeRecords(orgId), listAssigneeTypes(orgId), readAccessRoleNames(orgId), readWorkforceDefinitions(orgId), resolveOrganizationStructure(orgId), listDeclaredCapabilities(orgId),
    readWorkforceTerminology(orgId), resolveOrganizationTimezone(orgId, "default"), may.schedule ? listAvailabilityEntries(orgId) : []
  ]);
  const records = everyone.filter(record => (record.kind === "organization_user" ? may.people : may.others) && may.sees(record));
  const people = records.filter(record => record.kind === "organization_user");
  const [{ load, first, second }, own] = await Promise.all([loads(ctx, orgId, everyone, may, timezone, now), ownFields(ctx, orgId, people)]);

  // A role, a group type and a company type may share an id, so the last two say which list they are from.
  const typeValue = (record: AssigneeRecord, id: string) => record.traits.has_members ? `group:${id}` : record.traits.external_link ? `company:${id}` : id;
  const typeNames = new Map<string, string>([...roles.map((role): [string, string] => [role.id, role.name]), ...types.types.map((type): [string, string] => [`${type.kind === "resource_group" ? "group" : "company"}:${type.id}`, type.name])]);
  const names = new Map(everyone.map(record => [record.key, record.name])), groupsOf = new Map<string, string[]>();
  for (const group of records) for (const member of group.members) { const key = assigneeKey({ type: "organization_user", id: member.user_id }); groupsOf.set(key, [...(groupsOf.get(key) || []), group.key]); }
  const schemas = new Map(listMeasurementSchemas().map(schema => [schema.id, text((schema as { label?: string; name?: string }).label || (schema as { name?: string }).name) || schema.id]));
  const skillNames = new Map<string, string>(), skillsOf = new Map(abilities.map(item => {
    const skills = [...item.service_ids.map(id => { skillNames.set(id, text(object(serviceOf(id)).label || object(serviceOf(id)).name) || id); return id; }), ...item.schema_ids.map(id => { skillNames.set(`work:${id}`, schemas.get(id) || id); return `work:${id}`; })];
    return [assigneeKey(item.assignee), skills];
  }));
  const subjects = may.schedule ? new Map(subjectsFromRecords(everyone).map(subject => [subject.key, subject])) : new Map();
  const weekOf = (hours: Span[], week: Span, spans: Span[], defined: boolean) => {
    const busy = union(within(spans, week));
    if (defined) return length(hours.flatMap(range => within(busy, range))) / HOUR;
    // Nobody set hours: a day counts for what is on it, up to a plain day's work.
    let total = 0;
    for (let date = localDate(week[0], timezone), from = week[0]; from < week[1]; date = addDays(date, 1)) { const until = localInstant(addDays(date, 1), 0, timezone); total += Math.min(PLAIN_DAY_HOURS, length(within(busy, [from, until])) / HOUR); from = until; }
    return total;
  };
  const rows = records.map((record): CrmRow => {
    const data = record.record, person = record.kind === "organization_user", busy = load.get(record.key)!, typeIds = record.type_ids.map(id => typeValue(record, id));
    const row: CrmRow = {
      id: record.key, assignee_id: record.ref.id, assignee_kind: record.traits.has_members ? "group" : record.traits.external_link ? "company" : "person", person_id: person ? record.ref.id : "",
      name: record.name || record.ref.id, title: text(data.title || data.job_title) || typeIds.map(id => typeNames.get(id) || "").filter(Boolean).join(", "),
      type_ids: typeIds, department_ids: record.department_ids, branch_ids: record.branch_ids, tag_ids: record.tag_ids, account: person ? accountOf(data, record.status === "active") : record.status === "active" ? "active" : "inactive",
      phone: !person || may.contactDetails ? text(data.phone || data.contact_phone) : "", email: !person || may.contactDetails ? text(data.email || data.contact_email) : "",
      member_ids: record.members.map(member => member.user_id), member_count: record.traits.has_members ? record.members.length : null, group_ids: groupsOf.get(record.key) || [],
      skill_ids: skillsOf.get(record.key) || [], profile_media_id: person ? photoOf(data) : "", ...(person ? {} : { avatar_icon: record.traits.has_members ? "fa-user-group" : "fa-building" }), ...(own.values.get(record.key) || {})
    };
    if (may.work) Object.assign(row, { open_todos: busy.open_todos, overdue_todos: busy.overdue_todos, open_leads: busy.leads.size, active_jobs: busy.jobs.size });
    if (may.schedule) {
      const subject = subjects.get(record.key), resolved = subject && availability.length ? resolveAvailability(availability, subject, { from: new Date(first[0]).toISOString(), until: new Date(second[1]).toISOString() }, timezone) : null;
      const hours = (resolved?.available || []).map((range): Span => [Date.parse(range.from), Date.parse(range.until)]), defined = resolved?.hours_defined === true, half = (value: number) => Math.round(value * 2) / 2;
      const off = (resolved?.off || []).filter(item => item.source === "block" && Date.parse(item.from) <= now && now < Date.parse(item.until)).map(item => item.until).sort().at(-1) || "";
      Object.assign(row, {
        hours_this_week: half(weekOf(hours, first, busy.spans, defined)), hours_next_week: half(weekOf(hours, second, busy.spans, defined)), jobs_this_week: busy.this_week.size, jobs_next_week: busy.next_week.size,
        next_appointment_at: busy.next ? new Date(busy.next.at).toISOString() : "", next_appointment_title: busy.next?.title || "", away: !!off, away_until: off
      });
    }
    return row;
  });

  const used = (key: string) => [...new Set(rows.flatMap(row => list(row[key]).map(text)).filter(Boolean))], word = (name: string, fallback: string) => text(object(terminology[name]).singular) || fallback;
  const choices = (key: string, label: (value: string) => string) => used(key).map(value => ({ value, label: label(value) || value })).sort((a, b) => a.label.localeCompare(b.label));
  const departments = new Map(structure.catalog.departments.map(department => [department.id, department.label])), branches = new Map(structure.branches.map(branch => [branch.id, branch.name])), tags = new Map(list(definitionsOf.assignment_tags).map(object).map(tag => [text(tag.id), text(tag.name || tag.label)]));
  const kinds = new Set(rows.map(row => row.assignee_kind));
  const many = (key: string, label: string, options: CrmField["options"], more: Partial<CrmField> = {}): CrmField[] => options!.length ? [{ key, label, type: "multi", options, ...more }] : [];
  const fields: CrmField[] = [
    { key: "name", label: "Name", type: "text", column: true, sub: "title", groupable: false },
    { key: "assignee_kind", label: "Kind", type: "select", options: [{ value: "person", label: "Employee", icon: "fa-user" }, { value: "group", label: word("resource_group", "Crew"), icon: "fa-user-group" }, { value: "company", label: word("organization_connection", "Subcontractor"), icon: "fa-building" }].filter(option => kinds.has(option.value)) },
    { key: "title", label: "Title", type: "text" },
    // Always a field, with nobody in one yet too: it is what a board of people starts with.
    { key: "department_ids", label: "Department", type: "multi", column: true, options: choices("department_ids", id => departments.get(id) || "") },
    ...many("type_ids", "Role or type", choices("type_ids", id => typeNames.get(id) || ""), { column: true }),
    ...(structure.branches.filter(branch => branch.status !== "archived").length > 1 ? many("branch_ids", "Branch", choices("branch_ids", id => branches.get(id) || ""), { term: "branches.branch", column: true }) : []),
    { key: "phone", label: "Phone", type: "text", column: true, groupable: false },
    { key: "email", label: "Email", type: "text", groupable: false },
    { key: "account", label: "Status", type: "select", options: [{ value: "active", label: "Active", color: "#16a34a" }, { value: "invited", label: "Invited", color: "#d97706" }, { value: "suspended", label: "Suspended", color: "#dc2626" }, { value: "inactive", label: "Inactive", color: "#667085" }] },
    ...many("tag_ids", "Tags", choices("tag_ids", id => tags.get(id) || ""), { groupable: false }),
    ...many("skill_ids", "Does", choices("skill_ids", id => skillNames.get(id) || ""), { groupable: false }),
    ...many("group_ids", word("resource_group", "Crew"), choices("group_ids", id => names.get(id) || ""), { term: "workforce.resource_group_singular" }),
    ...(kinds.has("group") ? [
      { key: "member_ids", label: "Members", type: "user", groupable: false, options: choices("member_ids", id => names.get(`organization_user:${id}`) || "") },
      { key: "member_count", label: "Number of members", type: "number", groupable: false }] as CrmField[] : []),
    { key: "person_id", label: "Who", type: "user", groupable: false, options: people.map(person => ({ value: person.ref.id, label: person.name })) },
    ...(may.schedule ? [
      { key: "hours_this_week", label: "Hours this week", type: "number", group: "load", column: true, groupable: false },
      { key: "hours_next_week", label: "Hours next week", type: "number", group: "load", column: true, groupable: false },
      { key: "jobs_this_week", label: "Scheduled this week", type: "number", group: "load", groupable: false },
      { key: "jobs_next_week", label: "Scheduled next week", type: "number", group: "load", groupable: false },
      { key: "next_appointment_at", label: "Next appointment", term: "crm.next_appointment", type: "date", group: "load", column: true, groupable: false },
      { key: "next_appointment_title", label: "Next appointment is", type: "text", group: "load", groupable: false },
      { key: "away", label: "Away now", type: "bool", group: "load" },
      { key: "away_until", label: "Away until", type: "date", group: "load", groupable: false }] as CrmField[] : []),
    ...(may.work ? [
      { key: "open_todos", label: "Open to-dos", type: "number", group: "load", column: true, groupable: false },
      { key: "overdue_todos", label: "Overdue to-dos", type: "number", group: "load", groupable: false },
      { key: "open_leads", label: "Open leads", type: "number", group: "load", column: true, groupable: false },
      { key: "active_jobs", label: "Jobs under way", type: "number", group: "load", column: true, groupable: false }] as CrmField[] : []),
    ...own.fields
  ];
  return { rows, fields, labels: {} };
}
