/**
 * The canvassing team (GP-663, docs/architecture/canvassing.md "The team"): who the reps are, the teams they are in,
 * and which of them a manager sees. It adds no list of its own:
 *
 * - A **rep** is anyone in the branch who holds the Canvasser access role, anyone who is a member of a canvassing team
 *   in the branch, and anyone who knocked in the branch in the period. Reps with no knocks are listed with zeros.
 * - A **canvassing team** is an ordinary group of users (docs/architecture/assignee-base.md) whose group type is marked
 *   `canvassing_team` (People › group types). Its leads (`is_lead`) are the people who manage it.
 * - Teams do not nest (groups never do). The hierarchy comes from people: a manager sees the teams they lead, and the
 *   teams led by anyone in those teams, all the way down. A director who leads a team of managers sees every manager's
 *   team, at any depth.
 *
 * Who sees what (`scope`): someone with Manage canvassing who leads no canvassing team in the branch, or who also has
 * Manage company settings, sees everyone (`all`). Someone with Manage canvassing who leads a team sees only their teams
 * (`teams`). Anyone else sees only themselves (`self`). The filter is on the server.
 */
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { DEFAULT_ACCESS_ROLE_IDS } from "../workforce/access.js";
import { canManageCanvassing, requireCanvassing } from "./service.js";
import { knockCountsByUser } from "./store.js";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export type CanvassingTeam = { id: string; name: string; lead_user_ids: string[]; member_user_ids: string[]; parent_team_ids: string[]; depth: number };
export type TeamScope = "all" | "teams" | "self";

/** The group types an organization marked as canvassing teams. Reads only. */
export async function canvassingTeamTypeIds(orgId: string) {
  const { readWorkforceDefinitions } = await import("../workforce/storage.js");
  return new Set((await readWorkforceDefinitions(orgId)).resource_group_kinds
    .map(object).filter((type) => type.canvassing_team === true && text(type.status) !== "archived").map((type) => text(type.id)));
}

type Person = { id: string; name: string; branch_ids: string[]; role_ids: string[]; status: string; archived: boolean };

/** The branch's canvassing teams and the people in the organization, as the assignee base has them. Reads only. */
async function rosterSources(orgId: string, branchId: string) {
  const [{ listAssigneeRecords }, teamTypes] = await Promise.all([import("../assignees/base.js"), canvassingTeamTypeIds(orgId)]);
  const records = await listAssigneeRecords(orgId, ["organization_user", "resource_group"]);
  const people = new Map<string, Person>();
  for (const record of records) {
    if (record.kind !== "organization_user") continue;
    people.set(record.ref.id, {
      id: record.ref.id, name: record.name, branch_ids: record.branch_ids, role_ids: record.role_ids,
      status: text(object(record.record).status) || "active", archived: record.status === "archived"
    });
  }
  const groups = teamTypes.size ? records.filter((record) => record.kind === "resource_group" && record.status === "active"
    && record.type_ids.some((id) => teamTypes.has(id)) && (record.branch_ids.length ? record.branch_ids.includes(branchId) : true)) : [];
  const teams = groups.map((group) => {
    const members = group.members.filter((member) => people.has(member.user_id) && !people.get(member.user_id)!.archived);
    return {
      id: group.ref.id, name: group.name,
      lead_user_ids: members.filter((member) => member.is_lead).map((member) => member.user_id),
      member_user_ids: members.filter((member) => !member.is_lead).map((member) => member.user_id),
      parent_team_ids: [] as string[], depth: 0
    };
  });
  // A team sits under every team its leads are members of.
  for (const team of teams) team.parent_team_ids = teams.filter((other) => other.id !== team.id && team.lead_user_ids.some((id) => other.member_user_ids.includes(id))).map((other) => other.id);
  return { people, teams: teams as CanvassingTeam[] };
}

/** The teams a person leads, and every team led by someone in them, at any depth (a loop is followed once). */
export function teamsUnder(teams: CanvassingTeam[], userId: string) {
  const reached = new Set<string>();
  const leaders = [userId];
  const done = new Set<string>();
  while (leaders.length) {
    const leader = leaders.pop()!;
    if (done.has(leader)) continue;
    done.add(leader);
    for (const team of teams) {
      if (!team.lead_user_ids.includes(leader) || reached.has(team.id)) continue;
      reached.add(team.id);
      leaders.push(...team.member_user_ids);
    }
  }
  return reached;
}

/** Whether a person is in the branch: their own branch or one of their branches (`default` when none is saved). */
const inBranch = (person: Person, branchId: string) => person.branch_ids.includes(branchId);
const onRoster = (person: Person) => !person.archived && !["disabled", "suspended", "archived", "deleted"].includes(person.status.toLowerCase());

/**
 * Per rep since `since`: knocks, doors, conversations (outcomes with `contact`), appointments and their last knock, with
 * zeros for reps who have not knocked; the teams they are in; and the scope the caller sees.
 */
export async function teamToday(ctx: PlatformAuthContext, branchId: string, since: string) {
  const config = await requireCanvassing(ctx.orgId, branchId);
  const contact = new Set(config.outcomes.filter((outcome) => outcome.contact).map((outcome) => outcome.id));
  const appointment = new Set(config.outcomes.filter((outcome) => outcome.appointment).map((outcome) => outcome.id));
  const [rows, { people, teams }] = await Promise.all([knockCountsByUser(ctx.orgId, branchId, since), rosterSources(ctx.orgId, branchId)]);
  const counts = new Map(rows.map((row) => [row.user_id, row]));

  // Who is a rep here: the Canvasser role in this branch, a member of one of its canvassing teams, or a knock in it.
  const reps = new Set<string>(rows.map((row) => row.user_id));
  for (const person of people.values()) if (onRoster(person) && inBranch(person, branchId) && person.role_ids.includes(DEFAULT_ACCESS_ROLE_IDS.canvasser)) reps.add(person.id);
  for (const team of teams) for (const id of team.member_user_ids) if (onRoster(people.get(id)!)) reps.add(id);

  const leads = teamsUnder(teams, ctx.userId);
  const scope: TeamScope = !canManageCanvassing(ctx) ? "self" : leads.size && !hasPermission(ctx, "manage_company_settings") ? "teams" : "all";
  const visibleTeams = scope === "all" ? teams : scope === "teams" ? teams.filter((team) => leads.has(team.id)) : [];
  const visibleTeamIds = new Set(visibleTeams.map((team) => team.id));
  const inVisibleTeam = new Set(visibleTeams.flatMap((team) => team.member_user_ids));
  const visible = [...reps].filter((id) => scope === "all" || (scope === "teams" ? inVisibleTeam.has(id) : id === ctx.userId));

  const peopleOut = visible.map((id) => {
    const row = counts.get(id);
    const person = people.get(id);
    const count = (ids: Set<string>) => Object.entries(row?.outcomes || {}).reduce((sum, [outcome, n]) => sum + (ids.has(outcome) ? n : 0), 0);
    return {
      user_id: id, name: text(person?.name) || id, knocks: row?.knocks || 0, doors: row?.doors || 0,
      conversations: count(contact), appointments: count(appointment), last_knock_at: row?.last_at || "",
      team_ids: visibleTeams.filter((team) => team.member_user_ids.includes(id)).map((team) => team.id),
      ...(person && person.status.toLowerCase() === "invited" ? { invited: true } : {})
    };
  }).sort((a, b) => b.knocks - a.knocks || a.name.localeCompare(b.name));
  // Teams in tree order: each followed by the teams under it, with its depth among the teams this person sees.
  const ordered: CanvassingTeam[] = [];
  const place = (team: CanvassingTeam, depth: number) => {
    if (ordered.some((entry) => entry.id === team.id)) return;
    ordered.push({ ...team, parent_team_ids: team.parent_team_ids.filter((id) => visibleTeamIds.has(id)), depth });
    for (const child of visibleTeams.filter((other) => other.parent_team_ids.includes(team.id)).sort((a, b) => a.name.localeCompare(b.name))) place(child, depth + 1);
  };
  const roots = visibleTeams.filter((team) => !team.parent_team_ids.some((id) => visibleTeamIds.has(id)));
  for (const team of [...roots.sort((a, b) => a.name.localeCompare(b.name)), ...visibleTeams]) place(team, 0);
  // Names of everyone who knocked here in the period, so a door can say who knocked it; their counts stay out of scope.
  const names: Record<string, string> = {};
  for (const row of rows) names[row.user_id] = text(people.get(row.user_id)?.name) || row.user_id;
  return { since, scope, people: peopleOut, teams: ordered, names };
}
