import { registerDataProvider } from "../platform/publication/providers.js";
import { invokeAction, registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { systemPublicationContext } from "../platform/publication/context.js";
import { readDocument } from "../platform/storage.js";
import { forbidden } from "../platform/errors.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import type { JsonObject } from "../platform/storage.js";
import { crmSettingsExports, registerCrmSettingsActions } from "./settings-publication.js";

// The `projects` collection and outreach views are not published yet: programs read projects through the projects provider.
type CrmCollection = "opportunities" | "contacts" | "follow_ups" | "appointments";

// records.ts and views.ts load only when a read or write runs: shared bootstrap imports this module, and
// records.ts reaches bootstrap through its own imports, so a static import here would be a cycle.
const CRM_COLLECTIONS: CrmCollection[] = ["opportunities", "contacts", "follow_ups", "appointments"];
const collectionPermission = (collection: CrmCollection) => collection === "contacts" ? "view_contacts" : "view_projects";

// The CRM collections as published data (docs/architecture/crm.md, "Published data"), so a program in a
// scope or an organization rule can read leads, contacts, follow-ups and appointments the way the CRM
// tab shows them, and select from them with the shared selection (where, orderBy, period, limit):
// for example a person's open leads for capacity-aware routing. Rows are the CRM's own rows, nested
// by their dotted keys (cf.assignments.estimator becomes cf.assignments.estimator as a path), limited
// by the caller's branch scope and department access. Reads never write.

const row = { type: "object", required: ["id"], properties: { id: { type: "string" } }, additionalProperties: true };
const DESCRIPTIONS: Record<CrmCollection, string> = {
  opportunities: "Leads and opportunities: one row per project that arrived as a lead or has a sales scope, with its state, scope and stage, source, value, owner fields (cf.<path>), next appointment and follow-up, last touch, outcome and funnel milestones.",
  contacts: "Contacts with what their projects say: relationship, lead, customer, open opportunities, last activity, leads referred and value won.",
  follow_ups: "Open to-dos somebody made and call-list entries: due, overdue, list, attempts, assignees, the project and contact.",
  appointments: "Appointments on projects: start, type, who it is with, confirmation, status and whether it is upcoming."
};

const cache = new WeakMap<PublicationContext, Map<CrmCollection, Promise<JsonObject[]>>>();
let registered = false;
export function registerCrmPublication() {
  if (registered) return;
  registered = true;
  const exports: JsonObject = {};
  for (const collection of CRM_COLLECTIONS) {
    exports[collection] = {
      schema: { type: "array", items: row }, listItemSchema: row, schemaVersion: "1",
      argsSchema: { type: "object", additionalProperties: false },
      access: { scopes: ["organization"], permissions: [collectionPermission(collection)], systemKinds: ["work", "module", "agent"] },
      description: DESCRIPTIONS[collection],
      read: async (ctx: PublicationContext) => {
        // One build per collection per execution: a program's selections share it.
        const built = cache.get(ctx) || new Map<CrmCollection, Promise<JsonObject[]>>();
        cache.set(ctx, built);
        if (!built.has(collection)) built.set(collection, (async () => {
          const [{ collectionFor }, { nestRow }] = await Promise.all([import("./api.js"), import("./views.js")]);
          // Published rows are plain JSON: a field a row has no value for is absent, not undefined.
          return JSON.parse(JSON.stringify((await collectionFor(ctx.auth || null, ctx.organizationId, collection)).rows.map(nestRow))) as JsonObject[];
        })());
        return { value: await built.get(collection)! };
      }
    };
  }
  // Lists and their entries (docs/architecture/list-actions.md, "Lists"): what a program or an agent reads to see
  // who is on a call list, a worklist or a flow list and how far it is. A person reads the lists they may work and
  // the entries whose project they can see; a system caller reads all of the organization's.
  const listsFor = async (ctx: PublicationContext) => {
    const lists = await import("../comms/call-lists.js");
    if (!ctx.auth) return lists.listLists(ctx.organizationId, { include_all: true });
    return (await import("../comms/lists.js")).myLists(ctx.auth);
  };
  exports.lists = {
    schema: { type: "array", items: row }, listItemSchema: row, schemaVersion: "1", argsSchema: { type: "object", additionalProperties: false },
    access: { scopes: ["organization"], permissions: ["view_projects"], systemKinds: ["work", "module", "agent"] },
    description: "Lists people work one entry at a time: key, title, list_kind (call, mixed or flow), flow_id, who works it and counts of pending, done and skipped entries.",
    read: async (ctx: PublicationContext) => ({ value: JSON.parse(JSON.stringify((await listsFor(ctx)).map(list => ({ ...list, id: list.key })))) as JsonObject[] })
  };
  exports.list_entries = {
    schema: { type: "array", items: row }, listItemSchema: row, schemaVersion: "1", argsSchema: { type: "object", additionalProperties: false },
    access: { scopes: ["organization"], permissions: ["view_projects"], systemKinds: ["work", "module", "agent"] },
    description: "Entries of those lists: list_key, state (pending, done or skipped), project_id, contact_id, title, due_at, result, flow_run_id and who worked it.",
    read: async (ctx: PublicationContext) => {
      const [{ listEntries }, { rowAccess }, { listDocuments }] = await Promise.all([import("../comms/call-lists.js"), import("./records.js"), import("../platform/storage.js")]);
      const access = rowAccess(ctx.auth || null);
      const projects = new Map((await listDocuments(ctx.organizationId, "projects")).map(document => [document.id, { id: document.id, ...(document.data as JsonObject) }]));
      const out: JsonObject[] = [];
      for (const list of await listsFor(ctx)) for (const entry of await listEntries(ctx.organizationId, list.key)) {
        const project = entry.project_id ? projects.get(entry.project_id) : null;
        if (entry.project_id && (!project || !access.project(project))) continue;
        out.push({ id: entry.id, list_key: list.key, list_kind: list.list_kind, state: entry.state, subject_type: entry.subject_type, project_id: entry.project_id, contact_id: entry.contact_id,
          title: entry.title, due_at: entry.due_at, priority: entry.priority, result: entry.result, flow_run_id: entry.flow_run_id, worked_by_user_id: entry.worked_by_user_id, completed_at: entry.completed_at, created_at: entry.created_at });
      }
      return { value: JSON.parse(JSON.stringify(out)) as JsonObject[] };
    }
  };
  // What automation did and will do on one lead, and how much went out in a period
  // (crm/automation-activity.ts). A project read needs the caller's access to that project.
  exports.automation_activity = {
    schema: { type: "object", additionalProperties: true }, schemaVersion: "1",
    argsSchema: { type: "object", additionalProperties: false },
    access: {
      scopes: ["project"], permissions: ["view_projects"], systemKinds: ["work", "module", "agent"],
      authorize: async (ctx: PublicationContext, target: { projectId?: string }) => {
        const [{ rowAccess }, project] = await Promise.all([import("./records.js"), readDocument(ctx.organizationId, "projects", String(target.projectId || ""))]);
        if (!rowAccess(ctx.auth || null).project({ ...(project.data as JsonObject), id: project.id })) throw forbidden("crm_project_denied", "You do not have access to that project.");
      }
    },
    description: "Automation on one lead: the cadences running on it with each step's state (sent, held back by its conditions, scheduled and when, stopped), what ended a cadence (the customer replied, its stage finished, the lead was lost), and every automated text, email, call-list entry and to-do with when it ran.",
    read: async (ctx: PublicationContext, ref: { target: { projectId?: string } }) => {
      const { leadAutomationActivity } = await import("./automation-activity.js");
      return { value: JSON.parse(JSON.stringify(await leadAutomationActivity(ctx.organizationId, String(ref.target.projectId || "")))) };
    }
  };
  exports.automation_totals = {
    schema: { type: "object", additionalProperties: true }, schemaVersion: "1",
    argsSchema: { type: "object", additionalProperties: false, properties: { from: { type: "string" }, to: { type: "string" }, template_id: { type: "string" }, stage_id: { type: "string" } } },
    access: { scopes: ["organization"], permissions: ["view_projects"], systemKinds: ["work", "module", "agent"] },
    description: "How many automated texts, emails, call-list entries and to-dos went out in a period (from and to as ISO times; the last 30 days when left out), overall and by pipeline (template_id) and stage (stage_id), over the projects the caller may see.",
    read: async (ctx: PublicationContext, ref: { args?: Record<string, unknown> }) => {
      const [{ automationTotals }, { visibleProjects }] = await Promise.all([import("./automation-activity.js"), import("./api.js")]);
      const args = ref.args || {};
      return { value: JSON.parse(JSON.stringify(await automationTotals(ctx.organizationId, {
        from: String(args.from || ""), to: String(args.to || ""), template_id: String(args.template_id || ""), stage_id: String(args.stage_id || ""),
        visible: await visibleProjects(ctx.auth || null, ctx.organizationId)
      }))) };
    }
  };
  // The figures of the insight widgets (crm/insights.ts), counted once: whoever answers a question reads these.
  const INSIGHT_READS: Record<string, string> = {
    attention: "Leads or projects that need someone: an appointment not confirmed, no next step, longer in their stage than that stage usually takes, nobody assigned. Each reason with its count and first rows; total counts each lead once. view_id follows a view's filter.",
    lead_sources: "Where leads came from in a period (the last 90 days when left out): leads, won, value won and, for who manages the company, what was spent and the cost per lead and per sale, by source and in total.",
    lead_funnel: "How far the leads of a period got: each step with how many reached it and went_on, the share of the step before that reached it too. group compares sources, people, scopes, months, branches, who booked (setter) or who met them (rep).",
    workload: "Who is full and who is free in a period (this week when left out): open leads, to-dos due and overdue, appointments and jobs for each person, or each crew with group crew, day by day, with days off."
  };
  for (const [insight, description] of Object.entries(INSIGHT_READS)) exports[insight] = {
    schema: { type: "object", additionalProperties: true }, schemaVersion: "1",
    argsSchema: { type: "object", additionalProperties: false, properties: {
      view_id: { type: "string", description: "A CRM view: only what it shows. Left out, every lead." },
      period: { description: "A preset (this_week, last_90_days, this_year, all_time...) or { from, through }, both days included." },
      ...(insight === "lead_funnel" ? { group: { type: "string", enum: ["none", "source", "person", "scope", "month", "branch", "setter", "rep"] } } : insight === "workload" ? { group: { type: "string", enum: ["person", "crew"] } } : {}),
      pick: { type: "object", additionalProperties: false, properties: { key: { type: "string" }, column: { type: "string" } }, description: "The rows behind one number instead: key is the reason, source, group or person (total for all), column the number (leads or won; a step's id; leads, todos, overdue, appointments or jobs)." },
      limit: { type: "integer", minimum: 1, maximum: 500 }
    } },
    access: { scopes: ["organization"], permissions: ["view_projects"], systemKinds: ["work", "module", "agent"] },
    description,
    read: async (ctx: PublicationContext, ref: { args?: Record<string, unknown> }) => ({ value: JSON.parse(JSON.stringify(await (await import("./insights.js")).readInsight(ctx.auth || null, ctx.organizationId, { ...(ref.args || {}), insight }))) as JsonObject })
  };
  Object.assign(exports, crmSettingsExports());
  registerDataProvider({ id: "crm", version: "1", apps: ["crm"], exports } as never);

  registerCrmSettingsActions();

  // Writing a lead's fields from a program that works across many leads (routing, a reassignment
  // sweep, a score): one organization-level action that names the project, built on the project
  // custom-field writer, with the caller's own access.
  registerAction({
    id: "crm.leads.update", version: "1", implementation: backendImplementationDigest(), domain: "crm",
    description: "Write declared custom fields on one lead's project: values maps dotted field paths (assignments.estimator, crm.score) to values. For programs that route, reassign or score leads.",
    inputSchema: { type: "object", required: ["project_id", "values"], properties: { project_id: { type: "string", minLength: 1, maxLength: 200 }, values: { type: "object", minProperties: 1, maxProperties: 64, additionalProperties: true } }, additionalProperties: false },
    outputSchema: { type: "object", required: ["id", "revision"], properties: { id: { type: "string" }, revision: { type: "integer" } }, additionalProperties: false },
    policy: { scopes: ["organization"], permissions: ["manage_projects"], systemKinds: ["work", "module", "agent"] },
    effect: "write", executionKinds: ["api", "agent", "module", "work"], idempotency: "required",
    execute: async (ctx: PublicationContext, _target: unknown, input: JsonObject, execution: JsonObject) => {
      const projectId = String(input.project_id);
      const project = await readDocument(ctx.organizationId, "projects", projectId);
      const { rowAccess } = await import("./records.js");
      if (ctx.auth && !rowAccess(ctx.auth).project({ id: projectId, ...(project.data as JsonObject) })) throw forbidden("crm_lead_denied", "This lead is outside your access.");
      const child = systemPublicationContext({ kind: "work", organizationId: ctx.organizationId, projectId, branchId: ctx.branchId, operations: ["custom-fields.project.write"], mode: "command" });
      child.auth = ctx.auth;
      const key = String((execution as JsonObject)?.idempotencyKey || "") || `crm.leads.update:${projectId}:${project.revision}`;
      const written = await invokeAction(child, { action: "custom-fields.project.write", target: { scope: "project", organizationId: ctx.organizationId, projectId } }, { values: input.values, expectedRevision: Number(project.revision) }, { idempotencyKey: `${key}:${projectId}` });
      return written.value as never;
    }
  } as never);
}
