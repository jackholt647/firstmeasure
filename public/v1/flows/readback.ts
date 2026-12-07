import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound, PlatformError } from "../platform/errors.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import { stepBlocks, type FlowDefinition } from "./contracts.js";
import { blockKind } from "./blocks/index.js";
import { listFinishedRuns, readRun, readVersion, type FlowRun } from "./storage.js";

/**
 * A run read back (docs/architecture/flows.md, "Reading a run back"): what was asked and answered in a run, step by
 * step, with who ran it, when, what it was about and how it ended. Read-only; nothing here plays or changes a run.
 *
 * **Who may read a run** is decided by the run itself, never by ids the caller sends (request-security.md rule 3):
 * - the person who ran it;
 * - a run about a project (or a visit, which is one of its events): anyone who may see that project, with its branch and
 *   department rules (`readProjectForAccess`);
 * - a run about a document (an agentic flow's): anyone who may see the document's department;
 * - a run about a contact only: anyone who may see contacts;
 * - anything else (a call's script, a run about nothing): someone who may edit flows.
 * A test run is only its player's and flow editors'. A run the caller may not read answers 404, as if it did not exist.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const missing = () => notFound("flow_run_not_found", "This run does not exist.");
const service = () => import("./service.js");

async function visible(check: () => Promise<unknown>) {
  try { await check(); return true; } catch (error) { if (error instanceof PlatformError && [403, 404].includes(error.statusCode)) return false; throw error; }
}
async function projectVisible(auth: PlatformAuthContext, projectId: string) {
  const { readProjectForAccess } = await import("../projects/access.js");
  return visible(() => readProjectForAccess(auth, projectId, "view_projects"));
}
async function documentVisible(auth: PlatformAuthContext, documentId: string) {
  const [{ readDocumentInstance }, { requireDocumentDepartmentAccess }] = await Promise.all([import("../documents/storage.js"), import("../documents/service.js")]);
  return visible(async () => requireDocumentDepartmentAccess(auth, await readDocumentInstance(auth.orgId, documentId), "view_projects"));
}

/** Whether this person may read this run back (the rules above). */
export async function canReadRun(auth: PlatformAuthContext, run: FlowRun) {
  const { canEditFlows } = await service();
  if (run.started_by === auth.userId || canEditFlows(auth)) return true;
  if (run.test) return false;
  const subject = object(run.subject);
  if (run.project_id) return projectVisible(auth, run.project_id);
  if (text(subject.document_id)) return documentVisible(auth, text(subject.document_id));
  if (run.contact_id) return hasPermission(auth, "view_contacts");
  return false;
}

/** The definition the run played (its pinned version, or the platform template it started on); null when it is gone. */
async function definitionOf(org: string, run: FlowRun): Promise<FlowDefinition | null> {
  const { parseFlow, templateFlow } = await service();
  if (run.flow_version === 0) return templateFlow(run.flow_id)?.definition || null;
  const version = await readVersion(org, run.flow_id, run.flow_version);
  if (!version) return null;
  try { return parseFlow(version.definition); } catch { return null; }
}

type Option = { id: string; label: string };
export type ReadbackAnswer = { key: string; label: string; kind: string; input: string; value: unknown; options?: Option[] };
export type ReadbackStep = { id: string; title: string; answers: ReadbackAnswer[] };

/**
 * One answer as the viewer draws it: the question's words, the block kind and input (so the browser formats a date, an
 * amount or yes/no in the person's language), the stored value and, for a pick, the options' words. A value that is a
 * record (a module's, a document block's) stays as stored; the viewer shows its plain fields.
 */
function answerOf(block: JsonObject, value: unknown): ReadbackAnswer {
  const options = (Array.isArray(block.options) ? block.options : []).map(object).map((option) => ({ id: text(option.id), label: text(option.label) || text(option.id) }));
  const kind = text(block.kind);
  return { key: text(block.key), label: text(block.label) || text(object(block).title) || text(block.key), kind,
    input: kind === "choice" ? "select" : text(block.input) || (kind === "ask" ? "text" : kind), value: value as never, ...(options.length ? { options } : {}) };
}

/** The steps in the order the run went through them (agentic flows: the flow's order), each with what was answered there. */
function stepsOf(definition: FlowDefinition, run: FlowRun): { steps: ReadbackStep[]; other: ReadbackAnswer[] } {
  const order = definition.kind === "agentic" ? definition.steps.map((step) => step.id)
    : [...new Set([...run.path, ...(run.status === "done" ? [run.step_id] : []), ...definition.steps.map((step) => step.id)])];
  const shown = new Set<string>();
  const steps: ReadbackStep[] = [];
  for (const id of order) {
    const step = definition.steps.find((entry) => entry.id === id);
    if (!step) continue;
    const answers = stepBlocks(step).map((entry) => entry.block as unknown as JsonObject)
      .filter((block) => blockKind(text(block.kind))?.collects && text(block.key) && Object.hasOwn(run.answers, text(block.key)) && !shown.has(text(block.key)))
      .map((block) => { shown.add(text(block.key)); return answerOf(block, run.answers[text(block.key)]); })
      .filter((answer) => !empty(answer.value));
    if (answers.length) steps.push({ id: step.id, title: text(step.title) || step.id, answers });
  }
  // Answers the version no longer asks (an older run pushed onto a newer version keeps them): shown under their keys.
  const other = Object.entries(run.answers).filter(([key, value]) => !shown.has(key) && !empty(value))
    .map(([key, value]) => ({ key, label: key.replace(/[_-]+/g, " "), kind: "unknown", input: "unknown", value: value as never }));
  return { steps, other };
}
const empty = (value: unknown) => value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length) || (typeof value === "object" && !Array.isArray(value) && !Object.keys(object(value)).length);

async function personName(org: string, id: string) {
  if (!id) return "";
  const document = await readDocument(org, "users", id).catch(() => null);
  const data = object(document?.data);
  return text(data.name || data.display_name || [data.first_name, data.last_name].filter(Boolean).join(" ") || data.email);
}
async function subjectOf(org: string, run: FlowRun) {
  const subject: JsonObject = {};
  if (run.project_id) {
    const project = object(object(await readDocument(org, "projects", run.project_id).catch(() => null)).data);
    subject.project = { id: run.project_id, title: text(project.title || project.name || project.address) };
    if (run.event_id) {
      const event = (Array.isArray(project.events) ? project.events : []).map(object).find((entry) => text(entry.id) === run.event_id) || {};
      subject.event = { id: run.event_id, title: text(event.title || event.name || event.type), start: text(event.start || event.start_at || event.starts_at || event.date) };
    }
  }
  if (run.contact_id) {
    const contact = object(object(await readDocument(org, "contacts", run.contact_id).catch(() => null)).data);
    subject.contact = { id: run.contact_id, name: text(contact.name || [contact.first_name, contact.last_name].filter(Boolean).join(" ")) };
  }
  return subject;
}

/** A run read back, for someone `canReadRun` allowed. */
export async function readbackOf(org: string, run: FlowRun) {
  const definition = await definitionOf(org, run);
  const { steps, other } = definition ? stepsOf(definition, run) : { steps: [], other: Object.entries(run.answers).filter(([, value]) => !empty(value)).map(([key, value]) => ({ key, label: key.replace(/[_-]+/g, " "), kind: "unknown", input: "unknown", value: value as never })) };
  const outcome = definition?.outcomes.find((entry) => entry.id === run.outcome_id);
  return {
    run: { id: run.id, flow_id: run.flow_id, flow_version: run.flow_version, status: run.status, step_id: run.step_id, started_at: run.started_at, finished_at: run.finished_at, ...(run.test ? { test: true } : {}),
      source: Object.fromEntries(Object.entries({ kind: text(run.source.kind), step_id: text(run.source.step_id), action_id: text(run.source.action_id) }).filter(([, value]) => value)) },
    flow: { id: run.flow_id, name: text(definition?.name) || run.flow_id, kind: text(definition?.kind) || "workflow", icon: text(definition?.icon), color: text(definition?.color), ...(definition ? {} : { gone: true }) },
    by: { id: run.started_by, name: await personName(org, run.started_by) },
    subject: await subjectOf(org, run),
    outcome: outcome ? { id: outcome.id, label: text(outcome.label) || outcome.id, color: text(outcome.color) } : run.outcome_id ? { id: run.outcome_id, label: run.outcome_id, color: "" } : null,
    steps,
    ...(other.length ? { other } : {})
  };
}
export type FlowRunReadback = Awaited<ReturnType<typeof readbackOf>>;

/** A run by id, read back. 404 when it does not exist or the person may not read it. */
export async function readRunReadback(auth: PlatformAuthContext, runId: string) {
  const run = await readRun(auth.orgId, text(runId));
  if (!run || !(await canReadRun(auth, run))) throw missing();
  return readbackOf(auth.orgId, run);
}

export type ReadbackSubject = { flow_id: string; project_id?: string; event_id?: string; contact_id?: string };
/**
 * The latest finished run of a flow about a subject, read back; null when there is none the person may read. The
 * subject is checked first (a project the person cannot see answers 404); each run found is then checked on its own.
 * With no subject: the person's own latest run (or, for flow editors, anyone's).
 */
export async function latestRunReadback(auth: PlatformAuthContext, input: ReadbackSubject) {
  const flowId = text(input.flow_id), projectId = text(input.project_id), eventId = text(input.event_id), contactId = text(input.contact_id);
  if (!flowId) throw badRequest("flow_required", "Name the flow.");
  if (eventId && !projectId) throw badRequest("flow_run_event_project", "A visit is read with its project.");
  if (projectId && !(await projectVisible(auth, projectId))) throw notFound("project_not_found", "This project is not available.");
  if (contactId && !projectId && !hasPermission(auth, "view_contacts")) throw notFound("contact_not_found", "This contact is not available.");
  const { canEditFlows } = await service();
  const mine = !projectId && !contactId && !canEditFlows(auth);
  const runs = await listFinishedRuns(auth.orgId, { flowId, ...(projectId ? { projectId } : {}), ...(eventId ? { eventId } : {}), ...(contactId ? { contactId } : {}), ...(mine ? { startedBy: auth.userId } : {}), limit: 10 });
  for (const run of runs) if (await canReadRun(auth, run)) return readbackOf(auth.orgId, run);
  return null;
}
