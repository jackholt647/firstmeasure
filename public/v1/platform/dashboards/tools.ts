// The assistant's dashboard tools (docs/architecture/dashboards.md, "The assistant"): one family for every dashboard.
//
// dashboard_kinds lists the whole pool with each kind's scope (the assistant sees every kind, whatever a dashboard's
// picker offers); dashboard_list / dashboard_read / dashboard_add_widget / dashboard_update_widget /
// dashboard_remove_widget work on any dashboard the person may edit, each through its host's own published save path
// and permission checks (a host adapter below); dashboard_show_widget draws any kind once in the conversation.
// The CRM's crm_save_view and Stats' add_widget_to_view / update_widget / render_widget keep working beside these.
//
// A new dashboard host (the calendar day view, the project Overview) adds an adapter to HOSTS: what it provides, how
// to list, read and write its dashboards, and who may.
import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, parseJsonArg, toolError, type JsonObject } from "../../agents/util.js";
import { authorizePanelWidget } from "../../agents/platform_tools.js";
import { MAX_PANELS_PER_TURN, panelEnvelope, panelsFrom } from "../../agents/panels.js";
import { can, hasPermission, type PlatformAuthContext } from "../auth.js";
import { DEFAULT_OVERVIEW_WIDGETS, listViews, readView, saveView } from "../../crm/views.js";
import { listViewRecords, readViewRecord } from "../../stats/storage.js";
import { presentStatsWidget, saveStatsViewWidgets } from "../../stats/assistant.js";
import { describePool, familyOf, isPoolKind, offeredKinds, poolKind, resolveScope, type Scope } from "./pool.js";

type Widget = JsonObject & { id: string; kind: string };
type Board = { id: string; title: string; editable: boolean; scope: JsonObject; widgets: Widget[] };
export type DashboardHost = {
  id: string;
  title: string;
  /** The scopes its dashboards provide (the picker's filter, and what a widget there takes). */
  provides: Scope[];
  max: number;
  /** true, or why this person or this assistant cannot use it here. */
  allowed(run: AgentRun, write: boolean): Promise<true | string>;
  list(run: AgentRun): Promise<Omit<Board, "widgets">[]>;
  read(run: AgentRun, id: string): Promise<Board | null>;
  /** Saves the whole widget list through the host's own save path; errors in the person's words. */
  write(run: AgentRun, id: string, widgets: Widget[], note: string): Promise<{ ok: true } | { ok: false; errors: string[] }>;
};

const user = (run: AgentRun): PlatformAuthContext | null => run.ctx || null;

/** The CRM overview: a saved CRM view's `overview.widgets`, saved with saveView (its owner, or who manages shared views). */
const crmHost: DashboardHost = {
  id: "crm", title: "CRM overview", provides: ["organization", "crm_view"], max: 12,
  async allowed(run) {
    const ctx = user(run);
    if (!ctx) return "A signed-in user is required to work with CRM views.";
    if (!(await can(ctx, "crm.views").catch(() => false))) return "CRM views are turned off for this company.";
    return hasPermission(ctx, "view_projects") || hasPermission(ctx, "view_contacts") ? true : "You cannot see CRM views.";
  },
  async list(run) {
    return (await listViews(user(run)!)).map((view) => ({ id: view.id, title: view.name, editable: !!view.editable, scope: { organization: run.orgId, crm_view: view.id } }));
  },
  async read(run, id) {
    const view = await readView(user(run)!, id).catch(() => null);
    if (!view) return null;
    const editable = (await listViews(user(run)!)).find((entry) => entry.id === id)?.editable === true;
    const own = asArray(view.definition.overview?.widgets).map(asObject);
    // An empty list is the default arrangement the overview shows; changing it starts from that.
    const widgets = (own.length ? own : DEFAULT_OVERVIEW_WIDGETS.map((widget) => ({ ...widget }))) as Widget[];
    return { id: view.id, title: view.name, editable, scope: { organization: run.orgId, crm_view: view.id }, widgets };
  },
  async write(run, id, widgets) {
    const ctx = user(run)!;
    const view = await readView(ctx, id);
    try {
      await saveView(ctx, id, {
        name: view.name, collection: view.collection, visibility: view.visibility, role_ids: view.role_ids, default_role_ids: view.default_role_ids,
        definition: { ...view.definition, overview: { widgets } }, expected_revision: view.revision
      });
      return { ok: true };
    } catch (error) {
      const issues = asArray(asObject(asObject(error).details).errors).map(cleanText).filter(Boolean);
      return { ok: false, errors: issues.length ? issues : [cleanText(asObject(error).message) || "The view could not be saved."] };
    }
  }
};

/** A Stats view: its `widgets` (a stats chart's kind is its `type`), saved through the Stats save path. */
export function statsHost(gate?: AgentTool["gate"]): DashboardHost {
  return {
    id: "stats", title: "Stats dashboard", provides: ["organization", "period"], max: 24,
    async allowed(run, write) {
      const gated = gate ? gate(run) : true;
      if (gated !== true) return gated;
      const ctx = user(run);
      if (!ctx) return "A signed-in user is required to work with Stats dashboards.";
      return hasPermission(ctx, write ? "manage_stats" : "view_stats") ? true : write ? "You cannot change Stats dashboards." : "You cannot see Stats.";
    },
    async list(run) {
      const write = (await this.allowed(run, true)) === true;
      return (await listViewRecords(run.orgId)).map((view) => ({ id: cleanText(view.id), title: cleanText(view.title), editable: write, scope: { organization: run.orgId, period: cleanText(asObject(view.definition).time_default) || "this_month" } }));
    },
    async read(run, id) {
      const view = await readViewRecord(run.orgId, id);
      if (!view) return null;
      const definition = asObject(view.definition);
      const widgets = asArray(definition.widgets).map(asObject).map(({ type, ...rest }) => ({ ...rest, id: cleanText(rest.id), kind: cleanText(type) })) as Widget[];
      return { id: cleanText(view.id), title: cleanText(view.title), editable: (await this.allowed(run, true)) === true, scope: { organization: run.orgId, period: cleanText(definition.time_default) || "this_month" }, widgets };
    },
    async write(run, id, widgets, note) {
      const result = await saveStatsViewWidgets(run, id, widgets.map(({ kind, ...rest }) => ({ ...rest, type: kind })), note);
      return result.ok ? { ok: true } : { ok: false, errors: result.errors };
    }
  };
}

// ---- Widgets --------------------------------------------------------------------------------------------------------
const LAYOUT_FIELDS = ["id", "kind", "style", "span", "minimized", "title", "options"];
/** A widget the assistant wrote, as the dashboards keep it: kind, layout fields, then the kind's own fields. */
function widgetFrom(raw: JsonObject): Widget | string {
  const kind = cleanText(raw.kind || raw.type);
  if (!isPoolKind(kind)) return `Unknown kind '${kind}'. dashboard_kinds lists them.`;
  const { type: _type, ...rest } = raw;
  const widget: JsonObject = { ...rest, kind };
  if (widget.span !== undefined) { const span = Math.round(Number(widget.span)); if (!Number.isFinite(span) || span < 1 || span > 12) return "span is a whole number of columns from 1 to 12."; widget.span = span; }
  if (widget.options !== undefined && (typeof widget.options !== "object" || Array.isArray(widget.options) || widget.options === null)) return "options is an object.";
  if (JSON.stringify(widget).length > 20_000) return "A widget is at most 20 KB.";
  return widget as Widget;
}
const newId = (widgets: Widget[], kind: string) => { const ids = new Set(widgets.map((w) => w.id)); let n = widgets.length + 1; while (ids.has(`${kind}_${n}`)) n += 1; return `${kind}_${n}`; };
function describeWidget(widget: Widget, scope: JsonObject) {
  const decl = poolKind(widget.kind);
  const resolved = resolveScope(decl, widget, scope);
  return { ...widget, scope_from: resolved.from, ...(resolved.missing.length ? { needs: resolved.missing, note: `Shows "not connected" until it has ${resolved.missing.join(", ")}: set ${resolved.missing.map((s) => decl?.own[s]).filter(Boolean).join(", ") || "it"} on the widget.` } : {}) };
}
function placeAt(widgets: Widget[], widget: Widget, args: JsonObject): Widget[] | string {
  const next = widgets.slice();
  const anchorId = cleanText(args.before_widget_id) || cleanText(args.after_widget_id);
  let at = next.length;
  if (anchorId) {
    const anchor = next.findIndex((entry) => entry.id === anchorId);
    if (anchor < 0) return `No widget '${anchorId}' to put it beside. Its widgets: ${next.map((entry) => entry.id).join(", ") || "(none)"}.`;
    at = cleanText(args.before_widget_id) ? anchor : anchor + 1;
  } else if (args.position !== undefined && args.position !== null && cleanText(args.position) !== "") {
    const position = Number(args.position);
    if (!Number.isFinite(position)) return "position is a number: 0 is first.";
    at = Math.max(0, Math.min(next.length, Math.floor(position)));
  }
  next.splice(at, 0, widget);
  return next;
}

// ---- The tools ------------------------------------------------------------------------------------------------------
const string = { type: "string" };
const where = { host: { type: "string", description: "The dashboard's host: crm (a CRM view's overview) or stats (a Stats dashboard). dashboard_list gives both." }, dashboard_id: { type: "string", description: "The dashboard's id from dashboard_list (a CRM view id, a Stats view id)." } };
const move = { before_widget_id: string, after_widget_id: string, position: { type: "number", description: "Its place in the order, 0 first." } };

/** Draws one widget of the pool in the conversation, with its own live data (also photos_find, crm/kinds/assistant.ts). */
export async function showPoolWidget(run: AgentRun, widget: JsonObject & { kind: string }, scope: JsonObject): Promise<JsonObject> {
  const resolved = resolveScope(poolKind(widget.kind), widget, { ...scope, organization: run.orgId });
  if (resolved.missing.length) return toolError(`A ${widget.kind} needs ${resolved.missing.join(", ")}: give it in scope or on the widget (${resolved.missing.map((s) => poolKind(widget.kind)?.own[s]).filter(Boolean).join(", ")}).`);
  if (panelsFrom(run.renders).length >= MAX_PANELS_PER_TURN) return toolError("Display at most four panels per response.");
  const panelWidget = await authorizePanelWidget(run, { id: "dashboard.widget", version: "1", target: { scope: "organization", organizationId: run.orgId }, config: { kind: widget.kind, widget, scope: resolved.scope } });
  const panel = panelEnvelope({ title: cleanText(widget.title) || poolKind(widget.kind)?.title || widget.kind }, [panelWidget]);
  run.renders.push(panel);
  const figures = await figuresOf(run, widget as unknown as Widget, resolved.scope);
  return { ok: true, status: "presentation_requested", panel_id: panel.id, kind: widget.kind, scope: resolved.scope, ...(figures ? { figures } : {}) };
}

export function dashboardTools(options: { statsGate?: AgentTool["gate"] } = {}): AgentTool[] {
  const HOSTS: DashboardHost[] = [crmHost, statsHost(options.statsGate)];
  const hostOf = (id: unknown) => HOSTS.find((host) => host.id === cleanText(id)) || null;
  async function open(run: AgentRun, args: JsonObject, write: boolean): Promise<{ host: DashboardHost; board: Board } | JsonObject> {
    const host = hostOf(args.host);
    if (!host) return toolError(`host is one of ${HOSTS.map((h) => h.id).join(", ")}.`);
    const allowed = await host.allowed(run, write);
    if (allowed !== true) return toolError(allowed);
    const board = await host.read(run, cleanText(args.dashboard_id));
    if (!board) return toolError("That dashboard was not found: dashboard_list gives the ids.");
    if (write && !board.editable) return toolError("This person cannot change that dashboard. A CRM view can be changed by its owner, or a shared one by who manages shared views; they can save it as their own view first.");
    return { host, board };
  }
  async function save(run: AgentRun, host: DashboardHost, board: Board, widgets: Widget[], note: string, extra: JsonObject = {}) {
    if (widgets.length > host.max) return toolError(`A ${host.title} holds at most ${host.max} widgets.`);
    const saved = await host.write(run, board.id, widgets, note);
    if (!saved.ok) return { ok: false, errors: saved.errors };
    if (host.id === "crm") run.changeLog.push(note);
    return { ok: true, host: host.id, dashboard_id: board.id, dashboard: board.title, ...extra };
  }
  const read = (tool: AgentTool): AgentTool => ({ publication: { effect: "read" as const }, ...tool });
  return [
    read({
      name: "dashboard_kinds",
      description: "Every kind of dashboard widget there is (one pool for all dashboards: CRM overviews, Stats dashboards and others), with its scope: takes (what it takes from the dashboard it sits on), needs (what it cannot draw without) and own (the widget field where it carries its own value instead, e.g. a pipeline's options.view_id, a chart's time_preset). Any kind may go on any dashboard; a person's add-widget picker only offers the kinds whose scope fits (offered_by_host). Stats chart kinds take their fields as render_widget describes.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        return { ...describePool(), offered_by_host: Object.fromEntries(HOSTS.map((host) => [host.id, { provides: host.provides, offered: offeredKinds(host.provides, host.id) }])) };
      }
    }),
    read({
      name: "dashboard_list",
      description: "The dashboards this person can open, from every host (CRM views, whose overview is a dashboard, and Stats dashboards), with what each provides and whether they may change it.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute(run) {
        const out: JsonObject[] = [];
        for (const host of HOSTS) {
          if ((await host.allowed(run, false)) !== true) continue;
          for (const board of await host.list(run)) out.push({ host: host.id, dashboard_id: board.id, title: board.title, editable: board.editable, provides: host.provides });
        }
        return { dashboards: out };
      }
    }),
    read({
      name: "dashboard_read",
      description: "One dashboard's widgets in order, each with where its scope comes from (scope_from) and what it still needs. Read before changing one.",
      parameters: { type: "object", properties: { ...where }, required: ["host", "dashboard_id"], additionalProperties: false },
      async execute(run, args) {
        const opened = await open(run, args, false);
        if (!("board" in opened)) return opened;
        const { host, board } = opened as { host: DashboardHost; board: Board };
        return { host: host.id, dashboard_id: board.id, title: board.title, editable: board.editable, provides: board.scope, widgets: board.widgets.map((widget) => describeWidget(widget, board.scope)) };
      }
    }),
    {
      name: "dashboard_add_widget",
      description: "Put one widget of any kind (dashboard_kinds) on a dashboard, keeping every other: { kind, title?, style?, span? (1-12 columns), options?, ...the kind's own fields (a stats chart's metric, format, time_preset) }. A kind that needs a scope the dashboard does not provide carries its own (a pipeline on a Stats dashboard: options.view_id). Place it with before_widget_id / after_widget_id / position; default last. Only when the person asked or said yes.",
      parameters: { type: "object", properties: { ...where, widget: { type: "string", description: "The widget as a JSON string." }, ...move }, required: ["host", "dashboard_id", "widget"], additionalProperties: false },
      async execute(run, args) {
        const opened = await open(run, args, true);
        if (!("board" in opened)) return opened;
        const { host, board } = opened as { host: DashboardHost; board: Board };
        const widget = widgetFrom(parseJsonArg(args.widget, "widget"));
        if (typeof widget === "string") return toolError(widget);
        if (!cleanText(widget.id) || board.widgets.some((entry) => entry.id === widget.id)) widget.id = newId(board.widgets, widget.kind);
        const widgets = placeAt(board.widgets, widget, args);
        if (typeof widgets === "string") return toolError(widgets);
        return save(run, host, board, widgets, `Added ${cleanText(widget.title) || poolKind(widget.kind)?.title || widget.kind} to "${board.title}".`, { widget: describeWidget(widget, board.scope) });
      }
    },
    {
      name: "dashboard_update_widget",
      description: "Change one widget on a dashboard by id, keeping every field not given: changes is a JSON object of fields (kind, style, span, title, minimized, options, or the kind's own; null removes a field). options given in changes are merged into its options. Moves it with before_widget_id / after_widget_id / position.",
      parameters: { type: "object", properties: { ...where, widget_id: string, changes: { type: "string", description: "The fields to change as a JSON string; {} to only move it." }, ...move }, required: ["host", "dashboard_id", "widget_id"], additionalProperties: false },
      async execute(run, args) {
        const opened = await open(run, args, true);
        if (!("board" in opened)) return opened;
        const { host, board } = opened as { host: DashboardHost; board: Board };
        const index = board.widgets.findIndex((entry) => entry.id === cleanText(args.widget_id));
        if (index < 0) return toolError(`No widget '${cleanText(args.widget_id)}' there. Its widgets: ${board.widgets.map((w) => `${w.id} (${w.kind})`).join(", ") || "(none)"}.`);
        const changes = cleanText(args.changes) ? parseJsonArg(args.changes, "changes") : {};
        if ("id" in changes) return toolError("A widget keeps its id.");
        const next: JsonObject = { ...board.widgets[index] };
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) delete next[key];
          else if (key === "options" && typeof value === "object" && !Array.isArray(value)) next.options = Object.fromEntries(Object.entries({ ...asObject(next.options), ...asObject(value) }).filter(([, v]) => v !== null));
          else next[key] = value;
        }
        const widget = widgetFrom(next);
        if (typeof widget === "string") return toolError(widget);
        const rest = board.widgets.filter((_, i) => i !== index);
        const anchored = cleanText(args.before_widget_id) || cleanText(args.after_widget_id) || (args.position !== undefined && args.position !== null && cleanText(args.position) !== "");
        const widgets = anchored ? placeAt(rest, widget, args) : [...rest.slice(0, index), widget, ...rest.slice(index)];
        if (typeof widgets === "string") return toolError(widgets);
        return save(run, host, board, widgets, `Changed ${cleanText(widget.title) || widget.id} on "${board.title}".`, { widget: describeWidget(widget, board.scope) });
      }
    },
    {
      name: "dashboard_remove_widget",
      description: "Take one widget off a dashboard by id. Only when the person asked.",
      parameters: { type: "object", properties: { ...where, widget_id: string }, required: ["host", "dashboard_id", "widget_id"], additionalProperties: false },
      async execute(run, args) {
        const opened = await open(run, args, true);
        if (!("board" in opened)) return opened;
        const { host, board } = opened as { host: DashboardHost; board: Board };
        const widget = board.widgets.find((entry) => entry.id === cleanText(args.widget_id));
        if (!widget) return toolError(`No widget '${cleanText(args.widget_id)}' there.`);
        return save(run, host, board, board.widgets.filter((entry) => entry !== widget), `Removed ${cleanText(widget.title) || widget.id} from "${board.title}".`, { removed: widget.id });
      }
    },
    read({
      name: "dashboard_show_widget",
      description: "Show one widget of any kind right in this conversation, drawn as on a dashboard with live data: the same object dashboard_add_widget takes. scope gives what a dashboard would (period as a preset or {from, through}, branch, project, crm_view…); the widget's own fields win. A stats chart kind is drawn as render_widget draws it and its numbers come back to you; so do the figures of a kind that has a published read. Say those figures, never your own count; for any other kind read its data with the matching read tools if you need to talk about it.",
      parameters: { type: "object", properties: { widget: { type: "string", description: "The widget as a JSON string." }, scope: { type: "string", description: "Optional JSON object of scope values." } }, required: ["widget"], additionalProperties: false },
      async execute(run, args) {
        const widget = widgetFrom(parseJsonArg(args.widget, "widget"));
        if (typeof widget === "string") return toolError(widget);
        const scope = cleanText(args.scope) ? parseJsonArg(args.scope, "scope") : {};
        if (familyOf(widget.kind) === "stats") {
          const allowed = await statsHost(options.statsGate).allowed(run, false);
          if (allowed !== true) return toolError(allowed);
          const period = scope.period;
          const own = typeof period === "string" && !cleanText(widget.time_preset) ? { time_preset: cleanText(period) } : {};
          const { kind, ...rest } = widget;
          return presentStatsWidget(run, { ...rest, ...own, type: kind });
        }
        return showPoolWidget(run, widget, scope);
      }
    })
  ];
}

/** The figures a widget draws, from the published read its kind names, as this person: null when it names none or they may not. */
async function figuresOf(run: AgentRun, widget: Widget, scope: Record<string, unknown>) {
  const [provider, exported] = (poolKind(widget.kind)?.read || "").split(".");
  if (!provider || !exported || !run.ctx) return null;
  const [{ readPublishedData }, { userPublicationContext }, { initializePublication }] = await Promise.all([import("../publication/providers.js"), import("../publication/context.js"), import("../publication/bootstrap.js")]);
  initializePublication();
  const group = cleanText(asObject(widget.options).group);
  const result = await readPublishedData(userPublicationContext(run.ctx, { executionKind: "agent", mode: "evaluate" }), { provider, export: exported, target: { scope: "organization", organizationId: run.orgId },
    args: { ...(scope.crm_view ? { view_id: scope.crm_view } : {}), ...(scope.period && poolKind(widget.kind)?.takes.includes("period") ? { period: scope.period } : {}), ...(group ? { group } : {}), limit: 10 } });
  return result.status === "ready" ? result.value : null;
}

export const dashboardInstructions = `## Dashboards
Every dashboard (a CRM view's overview, a Stats dashboard, and others) draws widgets from one pool of kinds: dashboard_kinds lists them with their scope. A dashboard provides scope (its organization, a CRM view, a period…); a kind takes some of it, and a widget can carry its own instead (a pipeline's options.view_id, a chart's time_preset), which wins. Any kind may go on any dashboard: when the dashboard does not provide what a kind needs, give the widget its own. dashboard_list, dashboard_read, dashboard_add_widget, dashboard_update_widget and dashboard_remove_widget change any dashboard the person may edit; change one only when they asked or said yes. dashboard_show_widget shows any kind once in this conversation. For stats charts, render_widget, add_widget_to_view and update_widget still work and take the same widget.`;
