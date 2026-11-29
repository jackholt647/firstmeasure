// platform_navigate: the assistant drives the person's screen (docs/architecture/agent-navigation.md).
//
// The tool checks the target against what the page said it has (ui_context.navigation, untrusted UI metadata) and
// what the server knows (the project exists, the slot is declared), then adds a `platform_navigate` render. The page
// plays it with window.PlatformNavigator when the reply arrives, a highlight before every click, and sends the
// outcome back with the next turn as ui_context.navigation.last. Navigating grants nothing: every app, project and
// tab opened is still checked by its own route, and the page only goes to apps this person has (App experience).

import { hasPermission } from "../platform/auth.js";
import { readDocument } from "../platform/storage.js";
import { SLOT_DECLARATIONS } from "../platform/slots/registry.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { sanitizeTutorialContext } from "./tutorial.js";

const MAX_NAVIGATIONS_PER_TURN = 3;
const text = (value: unknown, max = 160) => cleanText(value).slice(0, max);
const list = (value: unknown, max: number) => (Array.isArray(value) ? value : []).slice(0, max);

type AppEntry = { id: string; app_id?: string; title: string };
export type NavigationSnapshot = {
  where: { app: string | null; project: { id: string; tab: string | null; tray: string | null; minimized: boolean } | null; minimized_projects: string[]; modals: string[] };
  apps: AppEntry[];
  project_tabs: { id: string; title: string }[];
  trays: string[];
  /** Labelled controls on screen the assistant may point at (GP-326): a selector that finds each, its name and icon. */
  points: { selector: string; label: string; icon?: string }[];
  last?: { target: JsonObject; arrived: boolean; reason?: string; at?: string };
};

/** Bounds the page's navigation snapshot. Never throws: a malformed snapshot becomes an empty one. */
export function sanitizeNavigationContext(value: unknown): NavigationSnapshot | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = asObject(value);
  const where = asObject(raw.where);
  const project = where.project && typeof where.project === "object" ? asObject(where.project) : null;
  const last = raw.last && typeof raw.last === "object" ? asObject(raw.last) : null;
  const target = (input: unknown) => {
    const source = asObject(input);
    const out: JsonObject = {};
    for (const key of ["app", "project_id", "tab", "tray"]) if (text(source[key])) out[key] = text(source[key]);
    const focus = asObject(source.focus);
    if (text(focus.slot) || text(focus.selector)) out.focus = { ...(text(focus.slot) ? { slot: text(focus.slot) } : {}), ...(text(focus.item_id) ? { item_id: text(focus.item_id) } : {}), ...(text(focus.selector) ? { selector: text(focus.selector, 200) } : {}) };
    return out;
  };
  return {
    where: {
      app: text(where.app, 80) || null,
      project: project ? { id: text(project.id), tab: text(project.tab, 80) || null, tray: text(project.tray, 80) || null, minimized: project.minimized === true } : null,
      minimized_projects: list(where.minimized_projects, 12).map((id) => text(id)).filter(Boolean),
      modals: list(where.modals, 6).map((label) => text(label, 80)).filter(Boolean)
    },
    apps: list(raw.apps, 48).map((app) => asObject(app)).map((app) => ({ id: text(app.id, 80), ...(text(app.app_id, 80) ? { app_id: text(app.app_id, 80) } : {}), title: text(app.title, 60) })).filter((app) => app.id),
    project_tabs: list(raw.project_tabs, 24).map((tab) => asObject(tab)).map((tab) => ({ id: text(tab.id, 80), title: text(tab.title, 60) })).filter((tab) => tab.id),
    trays: list(raw.trays, 16).map((tray) => text(tray, 80)).filter(Boolean),
    points: list(raw.points, 40).map((point) => asObject(point)).map((point) => ({ selector: text(point.selector, 200), label: text(point.label, 60), ...(text(point.icon, 40) ? { icon: text(point.icon, 40) } : {}) })).filter((point) => point.selector && point.label),
    ...(last ? { last: { target: target(last.target), arrived: last.arrived === true, ...(text(last.reason, 60) ? { reason: text(last.reason, 60) } : {}), ...(text(last.at, 40) ? { at: text(last.at, 40) } : {}) } } : {})
  };
}

type NavigationContext = NavigationSnapshot | undefined;

function navigationContext(run: AgentRun): NavigationContext {
  return sanitizeNavigationContext(asObject(run.input?.ui_context).navigation);
}

const lower = (value: unknown) => cleanText(value).toLowerCase();

/** The page's tab for an app id ("portal.scheduling"), tab id ("scheduling") or the name the person sees. */
export function matchApp(apps: AppEntry[], wanted: string): AppEntry | null {
  const value = lower(wanted), bare = value.replace(/^portal\./, "");
  if (!value) return null;
  return apps.find((app) => lower(app.id) === value || lower(app.app_id) === value || lower(app.id) === bare)
    || apps.find((app) => lower(app.title) === value)
    || null;
}

const REASON_TEXT: Record<string, string> = {
  no_target: "Give at least one of app, project_id, tab, tray or focus.",
  app_unavailable: "This person does not have that app here. Do not open it another way; tell them, and name the apps they do have if it helps.",
  project_not_found: "That project was not found. Look it up with search_platform first.",
  no_project_open: "A tab or tray needs a project: pass project_id, or the person must have one open.",
  tab_unavailable: "That tab is not in this project window for this person.",
  tray_unavailable: "That tray is not in this project window for this person.",
  unknown_slot: "That slot is not declared. Slot ids are listed in docs/architecture/slots.md.",
  not_a_point: "That is not one of the things on screen. Point only at a selector from ui_context.navigation.points (or a step of ui_context.tutorial).",
  too_many: "At most three navigations per reply."
};
const cannot = (reason: string, extra: JsonObject = {}) => ({ arrived: false, reason, message: REASON_TEXT[reason] || reason, ...extra });

export const navigationTools: AgentTool[] = [{
  name: "platform_navigate",
  description: "Drive the person's screen to a place, visibly: open an app from the left column, open a project, switch its tab or tray, and point at a button (focus). Each click is highlighted before it happens; a project window in the way is minimized, never closed. Use when they ask to go somewhere, to do something 'in the tab', or to be shown where something is. target: app (an id or the name they see, from ui_context.navigation.apps), project_id, tab (a project window tab id: map, photos, materials, money, schedule, documents...), tray (notes, activity, todo, agent...), focus ({slot, item_id} for a button in a slot, which also takes them to the slot's app; or {selector} for anything on screen now, from ui_context.navigation.points or a step of ui_context.tutorial). It plays when your reply arrives; ui_context.navigation.last on the next turn says whether it arrived.",
  parameters: {
    type: "object",
    properties: {
      target: {
        type: "object",
        properties: {
          app: { type: "string" }, project_id: { type: "string" }, tab: { type: "string" }, tray: { type: "string" },
          focus: { type: "object", properties: { slot: { type: "string" }, item_id: { type: "string" }, selector: { type: "string" } }, additionalProperties: false }
        },
        additionalProperties: false
      },
      label: { type: "string", description: "Short words shown beside a focused button (\"Your new Reorder button\"). Optional." },
      focus: { type: "object", description: "Same as target.focus; accepted here too.", properties: { slot: { type: "string" }, item_id: { type: "string" }, selector: { type: "string" } }, additionalProperties: false }
    },
    required: ["target"],
    additionalProperties: false
  },
  gate: (run) => run.ctx ? true : "Navigation needs a person looking at the screen.",
  async execute(run, args) {
    if (run.renders.filter((render) => render.type === "platform_navigate").length >= MAX_NAVIGATIONS_PER_TURN) return cannot("too_many");
    const raw = asObject(args.target);
    const target: JsonObject = {};
    for (const key of ["app", "project_id", "tab", "tray"]) if (text(raw[key])) target[key] = text(raw[key]);
    const focusIn = asObject(raw.focus && typeof raw.focus === "object" ? raw.focus : args.focus);
    const ui = navigationContext(run);
    const where = asObject(ui?.where);
    const project = where.project ? asObject(where.project) : null;
    const plan: string[] = [];

    // A project view named as an app ("project.materials") is a tab.
    if (cleanText(target.app).startsWith("project.")) { target.tab ||= cleanText(target.app).slice(8); delete target.app; }
    if (cleanText(target.tab).startsWith("project.")) target.tab = cleanText(target.tab).slice(8);

    if (text(focusIn.slot)) {
      const declaration = SLOT_DECLARATIONS.find((slot) => slot.id === text(focusIn.slot));
      if (!declaration) return cannot("unknown_slot");
      target.focus = { slot: declaration.id, ...(text(focusIn.item_id) ? { item_id: text(focusIn.item_id) } : {}) };
      const app = cleanText((declaration as { app?: string }).app);
      if (!target.app && !target.tab) {
        if (app.startsWith("project.")) target.tab = app.slice(8);
        else if (app) target.app = app;
      }
    }
    else if (text(focusIn.selector)) {
      // Something on screen now (GP-326): only what the page listed, so a reply never points at an arbitrary selector.
      const selector = text(focusIn.selector, 200);
      const tutorial = sanitizeTutorialContext(asObject(run.input?.ui_context).tutorial);
      const listed = (ui?.points || []).some((point) => point.selector === selector) || !!tutorial?.steps.some((step) => step.target === selector);
      if (!listed) return cannot("not_a_point", { points: (ui?.points || []).slice(0, 40) });
      target.focus = { selector };
    }
    if (!Object.keys(target).length) return cannot("no_target");

    const apps = (ui?.apps || []) as AppEntry[];
    if (target.app) {
      if (apps.length) {
        const app = matchApp(apps, cleanText(target.app));
        if (!app) return cannot("app_unavailable", { apps: apps.map((entry) => entry.title).slice(0, 30) });
        target.app = app.id;
        if (cleanText(where.app) !== app.id) plan.push(`open ${app.title} from the left column`);
      } else plan.push(`open ${cleanText(target.app)}`);
    }
    if (target.project_id) {
      if (!run.ctx || !hasPermission(run.ctx, "view_projects")) return cannot("project_not_found");
      try { await readDocument(run.orgId, "projects", cleanText(target.project_id)); }
      catch { return cannot("project_not_found"); }
    }
    const projectId = cleanText(target.project_id) || cleanText(project?.id);
    if ((target.tab || target.tray) && !projectId) return cannot("no_project_open");
    // Tabs and trays of the open project are known; another project's are checked by the page.
    const sameProject = !!projectId && projectId === cleanText(project?.id);
    if (sameProject && target.tab && ui?.project_tabs?.length && !ui.project_tabs.some((tab) => tab.id === target.tab)) return cannot("tab_unavailable", { tabs: ui.project_tabs.map((tab) => tab.id) });
    if (sameProject && target.tray && ui?.trays?.length && !ui.trays.includes(cleanText(target.tray))) return cannot("tray_unavailable", { trays: ui.trays });

    if (target.app && project && !project.minimized && !target.project_id) plan.unshift("minimize the open project window (kept, restorable)");
    if (target.project_id && !sameProject) plan.push("open the project");
    else if (target.project_id && project?.minimized) plan.push("restore the minimized project");
    if (target.tab && (!sameProject || cleanText(project?.tab) !== target.tab)) plan.push(`switch to the ${target.tab} tab`);
    if (target.tray && (!sameProject || cleanText(project?.tray) !== target.tray)) plan.push(`open the ${target.tray} tray`);
    if (target.focus) plan.push("point at the button");

    const label = text(args.label, 80);
    run.renders.push({ type: "platform_navigate", id: `navigate_${run.renders.length + 1}`, target, ...(label ? { label } : {}) });
    return {
      ok: true,
      status: "will_play",
      target,
      plan: plan.length ? plan : ["already there"],
      message: "The page plays this as your reply arrives, highlighting each click. Say where you are taking them in present tense (\"Opening Scheduling…\"), not that they have arrived. If it cannot arrive, the page says why, and the next turn's ui_context.navigation.last has the outcome."
    };
  }
}];

export const navigationInstructions = `## Three ways to do a task
Pick from what the person asked, not from what is possible:
- **Answer directly** when they want information or a result: "give me a materials list" gets the list in your reply.
- **Show a widget** (platform_show_widget) when the answer is better seen or picked from: a chart, a table, a picker.
- **Drive the UI** (platform_navigate) when they want to be somewhere or see something in place: "go to…", "open…", "take me to…", "in the tab", "show me where…". Do the work there too when asked ("go to the materials builder and build me a list in the tab": navigate to the project's materials tab, then make the list with the materials tools so it appears there).
Never navigate unasked, and never navigate to answer a question you can answer in words. ui_context.navigation says where the person is now (where), the apps they have (apps), the open project's tabs and trays, and how the last navigation ended (last). Only those apps exist for this person: never open one that is not listed. To point at a button without opening anything else, use focus {slot, item_id}; a button you just made in a slot is shown this way.

## Pointing at things on screen
ui_context.navigation.points lists the labelled controls on the person's screen now (selector, label, icon). Whenever you talk about one of them ("the gear", "where do I pick the period?", "you can click here", "I can do it for you, or press this"), point at it: platform_navigate with target.focus {selector} copied exactly from points, and a short label. Pointing is not navigating: it opens nothing, so do it whenever it helps the person find what you mention. Match what they say to a point by its label or icon (a gear icon is "the gear"). Never invent a selector.`;

/** For tests: the renders a turn produced. */
export function navigationRenders(run: Pick<AgentRun, "renders">) {
  return asArray(run.renders).map(asObject).filter((render) => render.type === "platform_navigate");
}
