import { registerDataProvider } from "../platform/publication/providers.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { forbidden, notFound } from "../platform/errors.js";

/**
 * Flow runs on the publication layer (docs/architecture/flows.md, "Reading a run back"), so a widget (`flow.run_view`),
 * an overview tile or the person's agent can read back a finished run:
 *
 * - `flows.run_readback`: one run read back, by `run_id`, or the latest finished run of `flow_id` about the target project
 *   (and `event_id`, a visit of it) or `contact_id`. On a project target the run must be about that project. Who may read
 *   a run is decided by the run's own subject (readback.ts `canReadRun`), never by the ids asked for; a run the person
 *   may not read is "missing". Its value is null when the flow has no finished run about the subject yet.
 *
 * A list (every disposition by flow, subject, person and date, for a manager) is left for later: the store has the
 * indexes (`listFinishedRuns`), and it would be a `list` on this export checking each run with `canReadRun`.
 */
const text = (value: unknown) => String(value ?? "").trim();
const person = (ctx: PublicationContext) => {
  if (!ctx.auth) throw forbidden("flow_run_person", "A run is read back as a person.");
  return ctx.auth;
};
const id = { type: "string", maxLength: 160, pattern: "^[A-Za-z0-9_.:@-]+$" };
const answer = { type: "object", additionalProperties: true, required: ["key", "label", "kind", "input"],
  properties: { key: { type: "string" }, label: { type: "string" }, kind: { type: "string" }, input: { type: "string" }, value: {}, options: { type: "array", items: { type: "object", additionalProperties: false, properties: { id: { type: "string" }, label: { type: "string" } } } } } };
const readbackSchema = { type: ["object", "null"], additionalProperties: false, required: ["run", "flow", "by", "subject", "outcome", "steps"], properties: {
  run: { type: "object", additionalProperties: true }, flow: { type: "object", additionalProperties: true }, by: { type: "object", additionalProperties: true },
  subject: { type: "object", additionalProperties: true }, outcome: { type: ["object", "null"], additionalProperties: true },
  steps: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "title", "answers"], properties: { id: { type: "string" }, title: { type: "string" }, answers: { type: "array", items: answer } } } },
  other: { type: "array", items: answer } } };

const playableSchema = { type: ["object", "null"], additionalProperties: false, required: ["flow_id", "name", "icon", "color", "kind", "window", "steps"], properties: {
  flow_id: { type: "string" }, name: { type: "string" }, icon: { type: "string" }, color: { type: "string" }, kind: { type: "string" }, window: { type: "boolean" },
  steps: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "title"], properties: { id: { type: "string" }, title: { type: "string" } } } } } };
/**
 * A flow its app plays in its own window (a host: the booking_dialog style's New appointment, the event_editor style's
 * appointment editor) keeps that app's own rules: who may book appointments, who may see the schedule (the editor is
 * read-only without schedule editing, and its writers check every save). Any other flow is played as a run, by
 * whoever may play it (runs.ts `requirePlayer`).
 */
const HOSTED: Record<string, { permission: string; capability: string; denied: string }> = {
  booking_dialog: { permission: "manage_schedule|manage_projects", capability: "scheduling.appointment_slots", denied: "Booking appointments needs schedule or project access." },
  event_editor: { permission: "view_schedule|manage_schedule|view_projects|manage_projects", capability: "platform.scheduling", denied: "Opening appointments needs schedule or project access." }
};
export const hostedFlow = (definition: { style?: { id?: string } | null }) => Object.hasOwn(HOSTED, text(definition.style?.id));
export async function readPlayableFlow(auth: import("../platform/auth.js").PlatformAuthContext, flowId: string, projectId = "") {
  const { readFlow } = await import("./service.js");
  const flow = await readFlow(auth.orgId, flowId);
  const definition = flow.definition;
  if (definition.kind === "agentic") throw forbidden("flow_play_agentic", "An agentic flow opens in its own workspace, not here.");
  if (hostedFlow(definition)) {
    const { hasPermission, requireCapability } = await import("../platform/auth.js");
    const rule = HOSTED[text(definition.style?.id)];
    if (!hasPermission(auth, rule.permission)) throw forbidden("flows_play_denied", rule.denied);
    await requireCapability(auth, rule.capability);
  } else {
    if (definition.audience !== "staff") throw forbidden("flow_play_audience", "Only staff flows are played here.");
    await (await import("./runs.js")).requirePlayer(auth, { definition, project_id: projectId });
  }
  return { flow_id: flow.id, name: text(flow.name), icon: text(definition.icon), color: text(definition.color), kind: text(definition.kind), window: hostedFlow(definition),
    steps: (definition.steps || []).map((step) => ({ id: text(step.id), title: text(step.title) })) };
}

let registered = false;
export function registerFlowRunPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "flows", version: "1", apps: ["projects", "contacts", "crm", "sales", "crew"], exports: {
    run_readback: {
      description: "A finished flow run read back: the flow (name, kind), who ran it (by) and when (run.started_at, run.finished_at), what it was about (subject: project, event (a visit), contact), the outcome, and the answers step by step (steps: [{ title, answers: [{ label, input, value, options }] }]). args: { run_id } for one run, or { flow_id, event_id?, contact_id? } for the latest finished run of that flow about the target project (or, on an organization target, about contact_id, else your own). Null when there is none yet. The flow.run_view widget draws it.",
      schema: readbackSchema, schemaVersion: "1",
      argsSchema: { type: "object", additionalProperties: false, properties: { run_id: id, flow_id: id, event_id: id, contact_id: id } },
      access: { scopes: ["organization", "project"], permissions: [] },
      read: async (ctx, ref) => {
        const auth = person(ctx), args = ref.args || {};
        const { latestRunReadback, readRunReadback } = await import("./readback.js");
        const projectId = ref.target.scope === "project" ? text(ref.target.projectId) : "";
        if (text(args.run_id)) {
          const readback = await readRunReadback(auth, text(args.run_id));
          const about = readback.subject as { project?: { id?: string } };
          // A project target reads only that project's runs (the widget on one project never shows another's).
          if (projectId && text(about.project?.id) !== projectId) throw notFound("flow_run_not_found", "This run does not exist.");
          return { value: readback };
        }
        // Nothing named: nothing to read (the widget runtime's first read, before the widget reads with its own config).
        if (!text(args.flow_id)) return { value: null };
        return { value: await latestRunReadback(auth, { flow_id: text(args.flow_id), ...(projectId ? { project_id: projectId } : {}),
          ...(text(args.event_id) ? { event_id: text(args.event_id) } : {}), ...(text(args.contact_id) ? { contact_id: text(args.contact_id) } : {}) }) };
      }
    },
    playable: {
      description: "One flow this person may play (args.flow_id, optionally about args.project_id): its name, icon, colour, kind and steps, and `window` when it plays only in its own window (a flow its app hosts, such as New appointment or an appointment's editor). Null when nothing is named. The flow.play widget reads it; the assistant plays a flow with flows_play.",
      schema: playableSchema, schemaVersion: "1",
      argsSchema: { type: "object", additionalProperties: false, properties: { flow_id: id, project_id: id } },
      access: { scopes: ["organization"], permissions: [] },
      read: async (ctx, ref) => {
        const args = ref.args || {};
        if (!text(args.flow_id)) return { value: null };
        return { value: await readPlayableFlow(person(ctx), text(args.flow_id), text(args.project_id)) };
      }
    }
  } });
}
