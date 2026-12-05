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

// A route is a list of places played in order (GP-558). There is no limit on tab or app changes; the bound only stops a
// runaway reply. A step's own wait is capped so a route cannot hold the screen for minutes.
const MAX_ROUTE_STEPS = 40;
const MAX_STEP_WAIT_MS = 60_000;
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
  /** How the last route ended; `route` is the step it ended on when it had several (GP-558). */
  last?: { target: JsonObject; arrived: boolean; reason?: string; route?: { step: number; of: number }; at?: string };
};

const routeAt = (value: unknown) => {
  const route = asObject(value), step = Math.floor(Number(route.step)), of = Math.floor(Number(route.of));
  return step > 0 && of >= step && of <= MAX_ROUTE_STEPS ? { step, of } : null;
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
    ...(last ? { last: { target: target(last.target), arrived: last.arrived === true, ...(text(last.reason, 60) ? { reason: text(last.reason, 60) } : {}), ...(routeAt(last.route) ? { route: routeAt(last.route)! } : {}), ...(text(last.at, 40) ? { at: text(last.at, 40) } : {}) } } : {})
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
  no_project_open: "A tab or tray needs a project: pass project_id, or the person must have one open (going to another app minimizes it).",
  tab_unavailable: "That tab is not in this project window for this person.",
  tray_unavailable: "That tray is not in this project window for this person.",
  unknown_slot: "That slot is not declared. Slot ids are listed in docs/architecture/slots.md.",
  not_a_point: "That is not one of the things on screen. Point only at a selector from ui_context.navigation.points (or a step of ui_context.tutorial).",
  too_many_steps: `A route holds at most ${MAX_ROUTE_STEPS} steps per reply.`
};
const cannot = (reason: string, extra: JsonObject = {}) => ({ arrived: false, reason, message: REASON_TEXT[reason] || reason, ...extra });

/** Where the person will be as a route plays: the snapshot, moved step by step (the page's own rules, below). */
type RouteState = { app: string | null; project: { id: string; tab: string | null; tray: string | null; minimized: boolean } | null; snapshotProjectId: string };

/**
 * Checks one place of a route from `state` (where the earlier steps left the person) and moves `state` there.
 * Resolves { target, plan } or a refusal from cannot().
 */
async function checkStep(run: AgentRun, ui: NavigationContext, state: RouteState, rawTarget: unknown, rawFocus: unknown): Promise<{ target: JsonObject; plan: string[] } | ReturnType<typeof cannot>> {
  const raw = asObject(rawTarget);
  const target: JsonObject = {};
  for (const key of ["app", "project_id", "tab", "tray"]) if (text(raw[key])) target[key] = text(raw[key]);
  const focusIn = asObject(raw.focus && typeof raw.focus === "object" ? raw.focus : rawFocus);
  const project = state.project && !state.project.minimized ? state.project : null;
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
  let appTitle = "";
  if (target.app) {
    if (apps.length) {
      const app = matchApp(apps, cleanText(target.app));
      if (!app) return cannot("app_unavailable", { apps: apps.map((entry) => entry.title).slice(0, 30) });
      target.app = app.id;
      appTitle = app.title;
      if (state.app !== app.id) plan.push(`open ${app.title} from the left column`);
    } else { appTitle = cleanText(target.app); plan.push(`open ${appTitle}`); }
  }
  if (target.project_id) {
    if (!run.ctx || !hasPermission(run.ctx, "view_projects")) return cannot("project_not_found");
    try { await readDocument(run.orgId, "projects", cleanText(target.project_id)); }
    catch { return cannot("project_not_found"); }
  }
  const projectId = cleanText(target.project_id) || cleanText(project?.id);
  if ((target.tab || target.tray) && !projectId) return cannot("no_project_open");
  // Tabs and trays of the project open when the person asked are known; another project's are checked by the page.
  const sameProject = !!projectId && projectId === cleanText(project?.id);
  const listed = projectId === state.snapshotProjectId;
  if (listed && target.tab && ui?.project_tabs?.length && !ui.project_tabs.some((tab) => tab.id === target.tab)) return cannot("tab_unavailable", { tabs: ui.project_tabs.map((tab) => tab.id) });
  if (listed && target.tray && ui?.trays?.length && !ui.trays.includes(cleanText(target.tray))) return cannot("tray_unavailable", { trays: ui.trays });

  if (target.app && project && !target.project_id) plan.unshift("minimize the open project window (kept, restorable)");
  const restoring = !!target.project_id && state.project?.id === projectId && state.project.minimized;
  if (target.project_id && restoring) plan.push("restore the minimized project");
  else if (target.project_id && !sameProject) plan.push("open the project");
  if (target.tab && (!sameProject || cleanText(project?.tab) !== target.tab)) plan.push(`switch to the ${target.tab} tab`);
  if (target.tray && (!sameProject || cleanText(project?.tray) !== target.tray)) plan.push(`open the ${target.tray} tray`);
  if (target.focus) plan.push("point at the button");

  // Where this step leaves the person, for the next one.
  if (target.app) state.app = cleanText(target.app);
  if (target.project_id || target.tab || target.tray) {
    if (!state.project || state.project.id !== projectId) state.project = { id: projectId, tab: null, tray: null, minimized: false };
    state.project.minimized = false;
    if (target.tab) state.project.tab = cleanText(target.tab);
    if (target.tray) state.project.tray = cleanText(target.tray);
  } else if (target.app && state.project) state.project.minimized = true;
  return { target, plan };
}

const wait = (value: unknown) => {
  const ms = Math.round(Number(value));
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_STEP_WAIT_MS) : 0;
};

const FOCUS_SCHEMA = { type: "object", properties: { slot: { type: "string" }, item_id: { type: "string" }, selector: { type: "string" } }, additionalProperties: false };
const TARGET_SCHEMA = {
  type: "object",
  properties: { app: { type: "string" }, project_id: { type: "string" }, tab: { type: "string" }, tray: { type: "string" }, focus: FOCUS_SCHEMA },
  additionalProperties: false
};

export const navigationTools: AgentTool[] = [{
  name: "platform_navigate",
  description: "Drive the person's screen to a place, visibly: open an app from the left column, open a project, switch its tab or tray, and point at a button (focus). Each click is highlighted before it happens; a project window in the way is minimized, never closed. Use when they ask to go somewhere, to do something 'in the tab', or to be shown where something is. A place (target, or each step's target): app (an id or the name they see, from ui_context.navigation.apps), project_id, tab (a project window tab id: map, photos, materials, money, schedule, documents...), tray (notes, activity, todo, agent...), focus ({slot, item_id} for a button in a slot, which also takes them to the slot's app; or {selector} for anything on screen now, from ui_context.navigation.points or a step of ui_context.tutorial). For several places in a row, write the whole route as steps (in order, each with an optional wait_ms to stay there before the next) in ONE call: the reply gets one 'Go there' that replays it. pace: 'walk' (at least 1 s between clicks, so they can watch; the default for a route) or 'jump' (straight there, no pauses but your own waits; the default for one place). No limit on how many tabs or apps a route visits. It plays when your reply arrives; ui_context.navigation.last on the next turn says how it ended.",
  parameters: {
    type: "object",
    properties: {
      target: { ...TARGET_SCHEMA, description: "One place. Use steps instead for a route through several." },
      label: { type: "string", description: "Short words shown beside a focused button (\"Your new Reorder button\"). Optional." },
      focus: { ...FOCUS_SCHEMA, description: "Same as target.focus; accepted here too." },
      steps: {
        type: "array",
        description: "A route: the places to go, in order. Each step is a place, an optional label for its focus, and an optional wait_ms to stay there before the next step (\"wait 3 seconds\" is 3000).",
        items: {
          type: "object",
          properties: { target: TARGET_SCHEMA, label: { type: "string" }, wait_ms: { type: "integer", minimum: 0, maximum: 60000 } },
          required: ["target"],
          additionalProperties: false
        }
      },
      pace: { type: "string", enum: ["walk", "jump"], description: "walk: at least 1 s between clicks, for 'click through', 'show me the way', 'walk me through'. jump: straight there, for 'open…'. Default: walk for a route of several steps, jump for one place." }
    },
    additionalProperties: false
  },
  gate: (run) => run.ctx ? true : "Navigation needs a person looking at the screen.",
  async execute(run, args) {
    const ui = navigationContext(run);
    const where = asObject(ui?.where);
    const project = where.project ? asObject(where.project) : null;
    // One reply is one route: a second call adds its steps to the route the first one started (one 'Go there').
    const existing = run.renders.find((render) => render.type === "platform_navigate") as JsonObject | undefined;
    const earlier = asArray(existing?.steps).map(asObject);
    const state: RouteState = {
      app: text(where.app, 80) || null,
      project: project ? { id: cleanText(project.id), tab: cleanText(project.tab) || null, tray: cleanText(project.tray) || null, minimized: project.minimized === true } : null,
      snapshotProjectId: cleanText(project?.id)
    };
    // Replay the route so far, so this call's steps start where it ends.
    for (const step of earlier) { const moved = await checkStep(run, ui, state, step.target, undefined); if ("reason" in moved) break; }

    const asked = Array.isArray(args.steps) && args.steps.length
      ? asArray(args.steps).map(asObject).map((step) => ({ target: step.target, focus: undefined as unknown, label: step.label, wait_ms: step.wait_ms }))
      : [{ target: args.target, focus: args.focus, label: args.label, wait_ms: undefined as unknown }];
    if (earlier.length + asked.length > MAX_ROUTE_STEPS) return cannot("too_many_steps");
    const steps: JsonObject[] = [];
    const plans: { step: number; target: JsonObject; plan: string[] }[] = [];
    for (const [index, step] of asked.entries()) {
      const checked = await checkStep(run, ui, state, step.target, step.focus);
      if ("reason" in checked) return asked.length > 1 ? { ...checked, step: index + 1, message: `Step ${index + 1}: ${checked.message} Nothing was added; fix that step and call again with the whole route.` } : checked;
      const label = text(step.label, 80), ms = wait(step.wait_ms);
      steps.push({ target: checked.target, ...(label ? { label } : {}), ...(ms ? { wait_ms: ms } : {}) });
      plans.push({ step: earlier.length + index + 1, target: checked.target, plan: checked.plan.length ? checked.plan : ["already there"] });
    }

    const route = [...earlier, ...steps];
    // Several places, or a second call in the same reply, walk; one place asked once goes straight there unless told.
    const pace = existing || route.length > 1 ? (args.pace === "jump" && !existing ? "jump" : "walk") : (args.pace === "walk" ? "walk" : "jump");
    const last = route[route.length - 1]!;
    const render: JsonObject = { type: "platform_navigate", id: cleanText(existing?.id) || `navigate_${run.renders.length + 1}`, target: asObject(last.target), steps: route, pace, ...(text(last.label, 80) ? { label: text(last.label, 80) } : {}) };
    if (existing) run.renders.splice(run.renders.indexOf(existing), 1, render);
    else run.renders.push(render);
    return {
      ok: true,
      status: "will_play",
      target: asObject(steps[steps.length - 1]!.target),
      plan: plans.length === 1 ? plans[0]!.plan : plans.flatMap((entry) => entry.plan.map((words) => `step ${entry.step}: ${words}`)),
      route: { steps: route.length, pace },
      message: existing
        ? "Added to this reply's route (it plays as one, with one 'Go there'). Next time, put every step in one call."
        : "The page plays this as your reply arrives, highlighting each click. Say where you are taking them in present tense (\"Opening Scheduling…\"), not that they have arrived. If it cannot arrive, the page says why, and the next turn's ui_context.navigation.last has the outcome."
    };
  }
}];

export const navigationInstructions = `## Three ways to do a task
Pick from what the person asked, not from what is possible:
- **Answer directly** when they want information or a result: "give me a materials list" gets the list in your reply.
- **Show a widget** (platform_show_widget) when the answer is better seen or picked from: a chart, a table, a picker.
- **Drive the UI** (platform_navigate) when they want to be somewhere or see something in place: "go to…", "open…", "take me to…", "in the tab", "show me where…". Do the work there too when asked ("go to the materials builder and build me a list in the tab": navigate to the project's materials tab, then make the list with the materials tools so it appears there).
Never navigate unasked, and never navigate to answer a question you can answer in words.

### Routes and pacing
One platform_navigate call is one route, and the reply gets one "Go there" that replays all of it. Going through several places ("go to Financials, then Stats, then back here") is ONE call with steps in order; there is no limit on how many tabs or apps a route visits. Pick the pace from how they asked:
- **jump** ("open Scheduling", "take me to Kevin's project"): straight there, no pauses.
- **walk** ("click through", "walk me through", "show me how to get there", several places in a row): at least 1 s between clicks so they can watch. A route of several steps walks unless you say jump.
Add your own waits with a step's wait_ms (how long to stay there before the next step): "wait 3 seconds on Contacts" is wait_ms 3000 on that step. You may also go somewhere, do work there with your tools, and navigate again in a later call of the same reply; it is added to the same route. ui_context.navigation says where the person is now (where), the apps they have (apps), the open project's tabs and trays, and how the last navigation ended (last). Only those apps exist for this person: never open one that is not listed. To point at a button without opening anything else, use focus {slot, item_id}; a button you just made in a slot is shown this way.

## Pointing at things on screen
ui_context.navigation.points lists the labelled controls on the person's screen now (selector, label, icon). Whenever you talk about one of them ("the gear", "where do I pick the period?", "you can click here", "I can do it for you, or press this"), point at it: platform_navigate with target.focus {selector} copied exactly from points, and a short label. Pointing is not navigating: it opens nothing, so do it whenever it helps the person find what you mention. Match what they say to a point by its label or icon (a gear icon is "the gear"). Never invent a selector.`;

/** For tests: the renders a turn produced. */
export function navigationRenders(run: Pick<AgentRun, "renders">) {
  return asArray(run.renders).map(asObject).filter((render) => render.type === "platform_navigate");
}
