import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { libraryEntries, libraryEntry } from "../config-library/library.js";
import { flowDefinitionSchema } from "./contracts.js";
import { listHeads, readVersion } from "./storage.js";

/**
 * Flow launch points (docs/architecture/flows.md, "Launch points", GP-320). A launch point is a place that opens a flow
 * (New › Proposal). It has candidates: what the caller offers (the browser passes them to
 * `FirstMateFlowLaunch.choose`) and every organization flow, or library flow template that plays as it is, whose
 * `metadata.launch_points` lists the point. Which candidate launches is a setting, not a flag: the organization's
 * default (branch module `flow_launch_defaults` on the default branch, written here with who and when, and a history),
 * else the platform's (config library kind `flow_launch_default`, entry id = the point), else the first candidate.
 * On development the development tools audience gets a selector instead (`selector` in the answer).
 *
 * Besides the declared points, every flow is a point of its own, `flow:<flow id>` (GP-324): wherever that flow is
 * opened (a slot item's flow action, a worklist's call script), its candidates are that flow and every flow tagged
 * `flow:<flow id>`. A guided setup is a caller's candidate (`kind: "guided_setup"`): an experience names its point in
 * `launch_point` and the guided runtime offers itself there before it plays (`documents.setup`).
 */
export type LaunchPoint = { id: string; label: string; description: string; candidates_from: Array<"caller" | "organization_flows"> };

/** Declared launch points. A point is code (a place in an app); its candidates and defaults are not. */
export const LAUNCH_POINTS: readonly LaunchPoint[] = [
  { id: "documents.new_proposal", label: "New proposal", description: "Documents › New › Proposal: how a new proposal is built.", candidates_from: ["caller", "organization_flows"] },
  { id: "documents.setup", label: "Set up documents", description: "Set up documents: the first New document. The guided setup, or a flow that sets documents up.", candidates_from: ["caller", "organization_flows"] },
  { id: "appointments.setup", label: "Set up appointments", description: "Set up appointments: Scheduling's first visit or first New appointment. The guided setup, or a flow that sets appointments up.", candidates_from: ["caller", "organization_flows"] },
  { id: "feedback.setup", label: "Set up customer feedback", description: "Set up customer feedback: adding the Feedback app, or its first visit. The guided setup, or the agent that sets feedback up with you (GP-517).", candidates_from: ["caller", "organization_flows"] },
  { id: "operations.suppliers.setup", label: "Set up your suppliers", description: "Set up your suppliers: Choose supplier in Order Materials when there are none, or Materials settings › Suppliers. The guided setup, or the agent that sets suppliers up with you (GP-575).", candidates_from: ["caller", "organization_flows"] },
  { id: "comms.texting.setup", label: "Set up business texting", description: "Set up business texting: wherever texts or calls are set up (Communications, the Call center, the appointment setup, Phone Settings). The step by step registration, or the agent that registers the business with you (GP-676).", candidates_from: ["caller", "organization_flows"] },
  { id: "leads.setup", label: "Set up new leads", description: "Set up new leads: the CRM's first visit (or Automations'). The guided setup, or a flow that sets the CRM's new leads up.", candidates_from: ["caller", "organization_flows"] }
];
/** A flow's own point (`flow:<flow id>`): wherever that flow is opened. */
export const FLOW_POINT = /^flow:([a-z0-9][a-z0-9_.-]{0,79})$/i;
export const FLOW_LAUNCH_DEFAULT_KIND = "flow_launch_default";
export const FLOW_LAUNCH_MODULE = "flow_launch_defaults";
const HISTORY_LIMIT = 200;
export const CANDIDATE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** A declared point, or a flow's own point (`flow:<flow id>`), or null. */
export function findLaunchPoint(id: string): LaunchPoint | null {
  const wanted = text(id);
  const declared = LAUNCH_POINTS.find((entry) => entry.id === wanted);
  if (declared) return declared;
  const flow = FLOW_POINT.exec(wanted)?.[1];
  return flow ? { id: wanted, label: flow, description: `Wherever the flow ${flow} is opened: that flow, or a flow tagged for it.`, candidates_from: ["caller", "organization_flows"] } : null;
}
export function launchPoint(id: string) {
  const point = findLaunchPoint(id);
  if (!point) throw notFound("launch_point_not_found", "There is no launch point with this id.");
  return point;
}

export type LaunchCandidate = { id: string; kind: string; label: string; flow_id: string; source: "organization" | "library"; version: number; style: string; steps: number; description: string; icon: string };

const listsPoint = (definition: unknown, pointId: string) => {
  const points = object(object(definition).metadata).launch_points;
  return Array.isArray(points) && points.some((entry) => text(entry) === pointId);
};
function candidateOf(flowId: string, definition: JsonObject, source: LaunchCandidate["source"], version: number): LaunchCandidate {
  return { id: `flow:${flowId}`, kind: text(definition.kind) || "workflow", label: text(definition.name) || flowId, flow_id: flowId, source, version,
    style: text(object(definition.style).id), steps: Array.isArray(definition.steps) ? definition.steps.length : 0, description: text(definition.description), icon: text(definition.icon) };
}

/** Every flow an organization could launch from a point: its published flows, then library templates that play as they are. */
async function launchableFlows(orgId: string) {
  const heads = await listHeads(orgId);
  const own = new Set(heads.map((head) => head.id));
  const out: Array<{ id: string; definition: JsonObject; source: LaunchCandidate["source"]; version: number }> = [];
  for (const head of heads.filter((entry) => !entry.archived && entry.published_version > 0)) {
    const version = await readVersion(orgId, head.id, head.published_version);
    if (version) out.push({ id: head.id, definition: version.definition as JsonObject, source: "organization", version: version.version });
  }
  // The organization's copy of a template replaces it (flows.md, decision 1), so a template is only offered without one.
  for (const entry of libraryEntries<JsonObject>("flow_template")) {
    if (own.has(entry.id) || entry.data.plays !== true || !object(object(entry.data.definition).metadata).launch_points) continue;
    const parsed = flowDefinitionSchema.safeParse(entry.data.definition);
    if (parsed.success) out.push({ id: entry.id, definition: parsed.data as unknown as JsonObject, source: "library", version: 0 });
  }
  return out;
}

/** The organization's published flows, and library templates that play as they are, that list this point. */
export async function flowCandidates(orgId: string, pointId: string): Promise<LaunchCandidate[]> {
  return (await launchableFlows(orgId)).filter((flow) => listsPoint(flow.definition, pointId)).map((flow) => candidateOf(flow.id, flow.definition, flow.source, flow.version));
}

/**
 * Which points have flow candidates, and their ids (`{ [pointId]: ["flow:<id>", …] }`), for the list route. The browser
 * reads it once (briefly cached) so a launch with one candidate of its own opens at once, with no request per launch.
 */
export async function taggedLaunchPoints(orgId: string) {
  const out: Record<string, string[]> = {};
  for (const flow of await launchableFlows(orgId)) {
    const points = object(flow.definition.metadata).launch_points;
    for (const point of new Set(Array.isArray(points) ? points.map(text) : [])) {
      if (!findLaunchPoint(point)) continue;
      (out[point] ||= []).push(`flow:${flow.id}`);
    }
  }
  return out;
}

type StoredDefault = { candidate_id: string; set_by_user_id: string; set_at: string };
async function readModule(orgId: string) {
  const module = await readBranchModule(orgId, "default", FLOW_LAUNCH_MODULE).catch(() => null);
  const data = object(module?.data);
  return { points: object(data.points) as Record<string, StoredDefault>, history: Array.isArray(data.history) ? data.history as JsonObject[] : [], revision: Number((module as { revision?: number } | null)?.revision || 0) };
}

/** The platform's default for a point (config library), or "". */
export function platformLaunchDefault(pointId: string) {
  return text(libraryEntry<{ candidate_id?: string }>(FLOW_LAUNCH_DEFAULT_KIND, pointId)?.data.candidate_id);
}

/** Which candidate launches: the organization's default, else the platform's, else the first. Only among those offered. */
export function resolveLaunchDefault(candidateIds: string[], defaults: { organization?: string; platform?: string }) {
  const ids = candidateIds.map(text).filter(Boolean);
  for (const id of [text(defaults.organization), text(defaults.platform)]) if (id && ids.includes(id)) return id;
  return ids[0] || "";
}

/**
 * A launch point as a caller sees it: the flow candidates, the defaults and which one launches among `offered` (the
 * caller's candidate ids, in its order, then the flow candidates). `selector`: show the dev-only selector. `demo`: the
 * organization is in demo mode (guidedDevAccess): the browser launches an agentic candidate when one is offered.
 */
export async function readLaunchPoint(auth: PlatformAuthContext, pointId: string, offered: string[] = []) {
  const point = launchPoint(pointId);
  const [candidates, stored] = await Promise.all([point.candidates_from.includes("organization_flows") ? flowCandidates(auth.orgId, point.id) : [], readModule(auth.orgId)]);
  const own = stored.points[point.id];
  const organization = text(own?.candidate_id), platform = platformLaunchDefault(point.id);
  const ids = [...offered.map(text).filter((id) => CANDIDATE_ID.test(id)), ...candidates.map((candidate) => candidate.id)];
  const { guidedDevAccess } = await import("../guided-experiences/dev.js");
  return {
    point, candidates,
    default_id: resolveLaunchDefault(ids, { organization, platform }),
    organization_default: organization ? { candidate_id: organization, set_by_user_id: text(own?.set_by_user_id), set_at: text(own?.set_at) } : null,
    platform_default: platform || null,
    revision: stored.revision,
    ...await guidedDevAccess(auth).then((access) => ({ selector: access.editor, ...("demo" in access && access.demo ? { demo: true } : {}) })),
    can_set_default: hasPermission(auth, "manage_company_settings")
  };
}

/** Sets (or, with null, clears) the organization's default for a point. Company settings; recorded with who and when. */
export async function saveLaunchDefault(auth: PlatformAuthContext, pointId: string, input: { candidate_id: string | null; expected_revision?: number }) {
  if (!hasPermission(auth, "manage_company_settings")) throw forbidden("launch_default_denied", "Choosing what a launch point opens needs company settings access.");
  const point = launchPoint(pointId);
  const next = input.candidate_id === null ? "" : text(input.candidate_id);
  if (next && !CANDIDATE_ID.test(next)) throw badRequest("launch_candidate_invalid", "A candidate id uses letters, numbers, dots, colons, dashes and underscores.");
  const current = await readModule(auth.orgId);
  if (input.expected_revision !== undefined && input.expected_revision !== current.revision) throw conflict("launch_default_changed", "Someone else changed this organization's launch defaults. Reload and try again.");
  const at = new Date().toISOString();
  const points = { ...current.points };
  const before = text(points[point.id]?.candidate_id);
  if (next) points[point.id] = { candidate_id: next, set_by_user_id: auth.userId, set_at: at };
  else delete points[point.id];
  const history = [...current.history, { point_id: point.id, from: before || null, to: next || null, by_user_id: auth.userId, at }].slice(-HISTORY_LIMIT);
  await saveBranchModule(auth.orgId, "default", FLOW_LAUNCH_MODULE, { data: { points, history }, metadata: { kind: "flow_launch_defaults", source: "flows_api" },
    ...(current.revision ? { expected_revision: current.revision } : {}) }, { replace: true });
  return readLaunchPoint(auth, point.id);
}

/** Who changed which default, newest last (the module's history). */
export async function launchDefaultHistory(auth: PlatformAuthContext, pointId: string) {
  const point = launchPoint(pointId);
  return (await readModule(auth.orgId)).history.filter((entry) => text(entry.point_id) === point.id);
}
