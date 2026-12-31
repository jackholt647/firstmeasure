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
import { findPeople } from "../agents/people.js";

// A route is a list of places played in order (GP-558). There is no limit on tab or app changes; the bound only stops a
// runaway reply. A step's own wait is capped so a route cannot hold the screen for minutes.
const MAX_ROUTE_STEPS = 40;
const MAX_STEP_WAIT_MS = 60_000;
const text = (value: unknown, max = 160) => cleanText(value).slice(0, max);
const list = (value: unknown, max: number) => (Array.isArray(value) ? value : []).slice(0, max);

/** A place inside an app: a route key it declares in the manifest, what it opens and, for a fixed list, its values; `who` when it is a person. */
type AppPlace = { key: string; about: string; values?: string[]; who?: "payee" | "user" };
type AppEntry = { id: string; app_id?: string; title: string; places?: AppPlace[] };
const ROUTE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** Route values by key: short plain text. */
function placeValues(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(asObject(value)).slice(0, 12).map(([key, item]) => [key, text(item, 200)]).filter(([key, item]) => ROUTE_KEY.test(key!) && item));
}
const appPlaces = (value: unknown): AppPlace[] => list(value, 12).map(asObject).map((place) => ({ key: text(place.key, 40), about: text(place.about, 200), ...(Array.isArray(place.values) ? { values: list(place.values, 24).map((item) => text(item, 60)).filter(Boolean) } : {}), ...(place.who === "payee" || place.who === "user" ? { who: place.who } : {}) } as AppPlace)).filter((place) => ROUTE_KEY.test(place.key) && place.about);
/** A Settings category (GP-627): its current name, what it is for, the category it is drawn in, and its sub-tabs. */
export type SettingsEntry = { id: string; title: string; about?: string; parent?: string; views?: { id: string; title: string }[] };
/** The app every Settings category lives in. */
export const SETTINGS_APP = "company_settings";
export type NavigationSnapshot = {
  where: { app: string | null; settings?: { section: string; view?: string }; project: { id: string; tab: string | null; tray: string | null; minimized: boolean } | null; minimized_projects: string[]; modals: string[] };
  apps: AppEntry[];
  project_tabs: { id: string; title: string }[];
  trays: string[];
  /** Settings' categories and sub-tabs this person has, from the page's settings index (GP-627). */
  settings?: SettingsEntry[];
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
    if (Object.keys(placeValues(source.place)).length) out.place = placeValues(source.place);
    const settings = asObject(source.settings);
    if (text(settings.section, 80)) out.settings = { section: text(settings.section, 80), ...(text(settings.view, 80) ? { view: text(settings.view, 80) } : {}) };
    const focus = asObject(source.focus);
    if (text(focus.slot) || text(focus.selector)) out.focus = { ...(text(focus.slot) ? { slot: text(focus.slot) } : {}), ...(text(focus.item_id) ? { item_id: text(focus.item_id) } : {}), ...(text(focus.selector) ? { selector: text(focus.selector, 200) } : {}) };
    return out;
  };
  const whereSettings = asObject(where.settings);
  const settings = list(raw.settings, 48).map((entry) => asObject(entry)).map((entry): SettingsEntry => {
    const views = list(entry.views, 16).map((view) => asObject(view)).map((view) => ({ id: text(view.id, 80), title: text(view.title, 60) })).filter((view) => view.id && view.title);
    return { id: text(entry.id, 80), title: text(entry.title, 60), ...(text(entry.about, 140) ? { about: text(entry.about, 140) } : {}), ...(text(entry.parent, 80) ? { parent: text(entry.parent, 80) } : {}), ...(views.length ? { views } : {}) };
  }).filter((entry) => entry.id && entry.title);
  return {
    where: {
      app: text(where.app, 80) || null,
      ...(text(whereSettings.section, 80) ? { settings: { section: text(whereSettings.section, 80), ...(text(whereSettings.view, 80) ? { view: text(whereSettings.view, 80) } : {}) } } : {}),
      project: project ? { id: text(project.id), tab: text(project.tab, 80) || null, tray: text(project.tray, 80) || null, minimized: project.minimized === true } : null,
      minimized_projects: list(where.minimized_projects, 12).map((id) => text(id)).filter(Boolean),
      modals: list(where.modals, 6).map((label) => text(label, 80)).filter(Boolean)
    },
    apps: list(raw.apps, 48).map((app) => asObject(app)).map((app) => ({ id: text(app.id, 80), ...(text(app.app_id, 80) ? { app_id: text(app.app_id, 80) } : {}), title: text(app.title, 60), ...(appPlaces(app.places).length ? { places: appPlaces(app.places) } : {}) })).filter((app) => app.id),
    project_tabs: list(raw.project_tabs, 24).map((tab) => asObject(tab)).map((tab) => ({ id: text(tab.id, 80), title: text(tab.title, 60) })).filter((tab) => tab.id),
    trays: list(raw.trays, 16).map((tray) => text(tray, 80)).filter(Boolean),
    ...(settings.length ? { settings } : {}),
    points: list(raw.points, 40).map((point) => asObject(point)).map((point) => ({ selector: text(point.selector, 200), label: text(point.label, 60), ...(text(point.icon, 40) ? { icon: text(point.icon, 40) } : {}) })).filter((point) => point.selector && point.label),
    ...(last ? { last: { target: target(last.target), arrived: last.arrived === true, ...(text(last.reason, 60) ? { reason: text(last.reason, 60) } : {}), ...(routeAt(last.route) ? { route: routeAt(last.route)! } : {}), ...(text(last.at, 40) ? { at: text(last.at, 40) } : {}) } } : {})
  };
}

type NavigationContext = NavigationSnapshot | undefined;

function navigationContext(run: AgentRun): NavigationContext {
  return sanitizeNavigationContext(asObject(run.input?.ui_context).navigation);
}

const lower = (value: unknown) => cleanText(value).toLowerCase();

/** A Settings category by id or by the name the person sees; a view of it by id or name. */
export function matchSettings(entries: SettingsEntry[], section: string, view = ""): { section: SettingsEntry; view?: { id: string; title: string } } | { missing: "section" | "view" } {
  const wanted = lower(section);
  const found = entries.find((entry) => lower(entry.id) === wanted) || entries.find((entry) => lower(entry.title) === wanted);
  if (!found) return { missing: "section" };
  if (!cleanText(view)) return { section: found };
  const name = lower(view);
  const match = (found.views || []).find((entry) => lower(entry.id) === name) || (found.views || []).find((entry) => lower(entry.title) === name);
  return match ? { section: found, view: match } : { missing: "view" };
}

/** The page's tab for an app id ("portal.scheduling"), tab id ("scheduling") or the name the person sees. */
export function matchApp(apps: AppEntry[], wanted: string): AppEntry | null {
  const value = lower(wanted), bare = value.replace(/^portal\./, "");
  if (!value) return null;
  return apps.find((app) => lower(app.id) === value || lower(app.app_id) === value || lower(app.id) === bare)
    || apps.find((app) => lower(app.title) === value)
    || null;
}

const REASON_TEXT: Record<string, string> = {
  no_target: "Give at least one of app (with a place in it), settings, project_id, tab, tray or focus.",
  app_unavailable: "This person does not have that app here. Do not open it another way; tell them, and name the apps they do have if it helps.",
  project_not_found: "That project was not found. Look it up with search_platform first.",
  no_project_open: "A tab or tray needs a project: pass project_id, or the person must have one open (going to another app minimizes it).",
  tab_unavailable: "That tab is not in this project window for this person.",
  tray_unavailable: "That tray is not in this project window for this person.",
  place_unavailable: "That app has no such place. Use the keys and values listed under the app's places in ui_context.navigation.apps, exactly as listed.",
  person_not_found: "Nobody by that name is in this company, or this person may not see them. Say so.",
  person_unclear: "More than one person has that name: ask which of `people` they mean, by name.",
  settings_unavailable: "That is not a Settings category this person has. Use an id or title from ui_context.navigation.settings, exactly as listed; never guess a name.",
  settings_view_unavailable: "That category has no such sub-tab. Use a view id or title listed under it in ui_context.navigation.settings, or go to the category alone.",
  unknown_slot: "That slot is not declared. Slot ids are listed in docs/architecture/slots.md.",
  not_a_point: "That is not one of the things on screen. Point only at a selector from ui_context.navigation.points (or a step of ui_context.tutorial).",
  too_many_steps: `A route holds at most ${MAX_ROUTE_STEPS} steps per reply.`
};
const cannot = (reason: string, extra: JsonObject = {}) => ({ arrived: false, reason, message: REASON_TEXT[reason] || reason, ...extra });

/** Where the person will be as a route plays: the snapshot, moved step by step (the page's own rules, below). */
type RouteState = { app: string | null; settings?: { section: string; view?: string } | null; project: { id: string; tab: string | null; tray: string | null; minimized: boolean } | null; snapshotProjectId: string };

/** One place told in two steps ("People", then "Sam"): a part of an app, then something in it. Played apart, the second would leave the part again. */
function partThenPlace(ui: ReturnType<typeof navigationContext>, before: JsonObject, target: JsonObject): boolean {
  const part = asObject(before.target), first = Object.keys(asObject(part.place)), next = Object.keys(asObject(target.place));
  if (before.wait_ms || before.label || part.focus || !first.length || !next.length || cleanText(part.app) !== cleanText(target.app)) return false;
  const places = ui?.apps.find((app) => app.id === cleanText(target.app))?.places || [];
  const isPart = (key: string) => !!places.find((entry) => entry.key === key)?.values;
  return first.every(isPart) && !next.some(isPart);
}

/**
 * Checks one place of a route from `state` (where the earlier steps left the person) and moves `state` there.
 * Resolves { target, plan } or a refusal from cannot().
 */
async function checkStep(run: AgentRun, ui: NavigationContext, state: RouteState, rawTarget: unknown, rawFocus: unknown): Promise<{ target: JsonObject; plan: string[] } | ReturnType<typeof cannot>> {
  const raw = asObject(rawTarget);
  const target: JsonObject = {};
  for (const key of ["app", "project_id", "tab", "tray"]) if (text(raw[key])) target[key] = text(raw[key]);
  let settingsIn = typeof raw.settings === "string" ? { section: raw.settings } : asObject(raw.settings);
  // A Settings category named as an app ("Forms and Workflows") is that category, not a missing app.
  if (!text(settingsIn.section) && text(raw.app) && ui?.settings?.length && !matchApp(ui.apps || [], text(raw.app)) && !("missing" in matchSettings(ui.settings, text(raw.app)))) settingsIn = { section: text(raw.app) };
  const focusIn = asObject(raw.focus && typeof raw.focus === "object" ? raw.focus : rawFocus);
  const project = state.project && !state.project.minimized ? state.project : null;
  const plan: string[] = [];

  // A project view named as an app ("project.materials") is a tab.
  if (cleanText(target.app).startsWith("project.")) { target.tab ||= cleanText(target.app).slice(8); delete target.app; }
  if (cleanText(target.tab).startsWith("project.")) target.tab = cleanText(target.tab).slice(8);
  // A place inside an app: the app is the one that declares the keys when it is not named, the open one first.
  const place = placeValues(raw.place), placeKeys = Object.keys(place);
  if (placeKeys.length && !target.app) {
    const having = (ui?.apps || []).filter((app) => placeKeys.every((key) => app.places?.some((entry) => entry.key === key)));
    const app = having.find((entry) => entry.id === state.app) || having[0];
    if (!app) return cannot("place_unavailable");
    target.app = app.id;
  }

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
  // A place in Settings (GP-627): its category and sub-tab, checked against the page's own map. It is Settings, not
  // another app or a project.
  let settingsWords = "";
  if (text(settingsIn.section, 80)) {
    const entries = ui?.settings || [];
    const section = text(settingsIn.section, 80), view = text(settingsIn.view, 80);
    if (entries.length) {
      const found = matchSettings(entries, section, view);
      if ("missing" in found) {
        const listed = entries.map((entry) => ({ id: entry.id, title: entry.title, ...(entry.views?.length ? { views: entry.views.map((item) => item.title) } : {}) }));
        return found.missing === "section" ? cannot("settings_unavailable", { settings: listed }) : cannot("settings_view_unavailable", { views: (matchSettings(entries, section) as { section: SettingsEntry }).section.views || [] });
      }
      target.settings = { section: found.section.id, ...(found.view ? { view: found.view.id } : {}) };
      const parent = found.section.parent ? entries.find((entry) => entry.id === found.section.parent) : null;
      settingsWords = [parent?.title, found.section.title, found.view?.title].filter(Boolean).join(" › ");
    } else {
      target.settings = { section, ...(view ? { view } : {}) };
      settingsWords = [section, view].filter(Boolean).join(" › ");
    }
    // Settings is the place: not another app, a project or a button on the screen the person is leaving.
    delete target.app; delete target.project_id; delete target.tab; delete target.tray; delete target.focus;
  }
  if (!Object.keys(target).length) return cannot("no_target");

  const apps = (ui?.apps || []) as AppEntry[];
  let appTitle = "";
  if (target.settings) {
    const app = apps.length ? matchApp(apps, SETTINGS_APP) : null;
    if (apps.length && !app) return cannot("app_unavailable", { apps: apps.map((entry) => entry.title).slice(0, 30) });
    if (project) plan.push("minimize the open project window (kept, restorable)");
    if (state.app !== SETTINGS_APP) plan.push("open Settings");
    const at = state.settings;
    const settingsTarget = asObject(target.settings);
    if (!at || at.section !== settingsTarget.section) plan.push(`click ${settingsWords.split(" › ").slice(0, settingsTarget.view ? -1 : undefined).join(", then ")}`);
    if (settingsTarget.view && (at?.section !== settingsTarget.section || at?.view !== settingsTarget.view)) plan.push(`click the ${settingsWords.split(" › ").at(-1)} sub-tab`);
    state.app = SETTINGS_APP;
    state.settings = { section: cleanText(settingsTarget.section), ...(cleanText(settingsTarget.view) ? { view: cleanText(settingsTarget.view) } : {}) };
    if (state.project) state.project.minimized = true;
    return { target, plan };
  }
  if (target.app) {
    if (apps.length) {
      const app = matchApp(apps, cleanText(target.app));
      if (!app) return cannot("app_unavailable", { apps: apps.map((entry) => entry.title).slice(0, 30) });
      target.app = app.id;
      appTitle = app.title;
      if (state.app !== app.id) plan.push(`open ${app.title} from the left column`);
      if (placeKeys.length) {
        const wrong = placeKeys.find((key) => { const known = app.places?.find((entry) => entry.key === key); return !known || (known.values && !known.values.includes(place[key]!)); });
        if (wrong) return cannot("place_unavailable", { key: wrong, places: app.places || [] });
        // A person may be named: "Sam Rivera" becomes the id the route takes, so showing someone needs no lookup first.
        for (const key of placeKeys) {
          const who = app.places?.find((entry) => entry.key === key)?.who;
          const [name = "", ...rest] = place[key]!.split("~");
          if (!who || !/^[^:_]+$/.test(name)) continue;
          const people = (await findPeople(run, name)).filter((person) => who === "payee" || person.kind === "organization_user");
          if (!people.length && /\d/.test(name)) continue; // an id with no name behind it is the page's to check
          if (people.length !== 1) return cannot(people.length ? "person_unclear" : "person_not_found", { key, people: people.slice(0, 8).map((person) => ({ name: person.name, value: who === "user" ? person.assignee_id : person.id })) });
          place[key] = [who === "user" ? people[0]!.assignee_id : people[0]!.id, ...rest].join("~");
        }
      }
    } else { appTitle = cleanText(target.app); plan.push(`open ${appTitle}`); }
    // The keys and values are checked again by the page against the app's own route.
    if (placeKeys.length) { target.place = place; plan.push(`go to ${placeKeys.map((key) => `${key} ${place[key]}`).join(", ")} in it`); }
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
  if (target.app) { state.app = cleanText(target.app); if (state.app !== SETTINGS_APP) state.settings = null; }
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
  properties: {
    app: { type: "string" },
    settings: {
      type: "object",
      description: "A place in Settings: section is a category id from ui_context.navigation.settings (\"lead_import\" is Lead Import), view one of its sub-tab ids. Opens Settings and clicks the category, then the sub-tab.",
      properties: { section: { type: "string" }, view: { type: "string" } },
      required: ["section"],
      additionalProperties: false
    },
    place: { type: "object", description: "A place inside the app: the route keys listed under it in ui_context.navigation.apps (places: key, what it opens, its values), for example a pay run, a person or a week in Payroll.", additionalProperties: { type: "string" } },
    project_id: { type: "string" }, tab: { type: "string" }, tray: { type: "string" }, focus: FOCUS_SCHEMA
  },
  additionalProperties: false
};

export const navigationTools: AgentTool[] = [{
  name: "platform_navigate",
  description: "Drive the person's screen to a place, visibly: open an app from the left column, open a Settings category and sub-tab, open a project, switch its tab or tray, and point at a button (focus). Each click is highlighted before it happens, at least 1 s after the one before, so they can watch and learn the way; a project window in the way is minimized, never closed. Use when they ask to go somewhere, to do something 'in the tab', or to be shown where something is. A place (target, or each step's target): app (an id or the name they see, from ui_context.navigation.apps), place ({key: value}, a place inside that app: only the keys listed under it there as places, all the ones that say where to be), settings ({section, view?}: a category of Settings and optionally one of its sub-tabs, ids from ui_context.navigation.settings, where each category's title, purpose and sub-tabs are listed; use it for anything in Settings, never app), project_id, tab (a project window tab id: map, photos, materials, money, schedule, documents...), tray (notes, activity, todo, agent...), focus ({slot, item_id} for a button in a slot, which also takes them to the slot's app; or {selector} for anything on screen now, from ui_context.navigation.points or a step of ui_context.tutorial). For several places in a row, write the whole route as steps (in order, each with an optional wait_ms to stay there before the next) in ONE call: the reply gets one 'Go there' that replays it. No limit on how many tabs or apps a route visits. It plays once the person has had time to read your reply; ui_context.navigation.last on the next turn says how it ended.",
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
      }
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
      settings: where.settings ? { section: cleanText(asObject(where.settings).section), ...(cleanText(asObject(where.settings).view) ? { view: cleanText(asObject(where.settings).view) } : {}) } : null,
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
      const label = text(step.label, 80), ms = wait(step.wait_ms), before = steps[steps.length - 1];
      if (before && partThenPlace(ui, before, checked.target)) {
        checked.target.place = { ...asObject(asObject(before.target).place), ...asObject(checked.target.place) };
        steps.pop();
      }
      steps.push({ target: checked.target, ...(label ? { label } : {}), ...(ms ? { wait_ms: ms } : {}) });
      plans.push({ step: earlier.length + index + 1, target: checked.target, plan: checked.plan.length ? checked.plan : ["already there"] });
    }

    const route = [...earlier, ...steps];
    // Every route walks (GP-627): at least 1 s from one click to the next, so the person sees the way and learns it.
    const pace = "walk";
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
        : "The page plays this once the person has had a moment to read your reply, highlighting each click, one a second. Say where you are taking them in present tense, using the names on screen (\"Opening Settings › Lead Import…\"), not that they have arrived. If it cannot arrive, the page says why, and the next turn's ui_context.navigation.last has the outcome."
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
One platform_navigate call is one route, and the reply gets one "Go there" that replays all of it. Going through several places ("go to Financials, then Stats, then back here") is ONE call with steps in order; there is no limit on how many tabs or apps a route visits. The page waits until the person has had time to read your reply, then plays the route with every click highlighted and at least 1 s after the one before, so they see where each click goes and learn the way. Say in your reply where you are taking them, with the names they will see.
Add your own waits with a step's wait_ms (how long to stay there before the next step): "wait 3 seconds on Contacts" is wait_ms 3000 on that step. You may also go somewhere, do work there with your tools, and navigate again in a later call of the same reply; it is added to the same route. ui_context.navigation says where the person is now (where), the apps they have (apps), the open project's tabs and trays, Settings' categories with what each is for and their sub-tabs (settings), and how the last navigation ended (last). Only those apps exist for this person: never open one that is not listed. To point at a button without opening anything else, use focus {slot, item_id}; a button you just made in a slot is shown this way.

### Places inside an app
Some apps list places in ui_context.navigation.apps: route keys with what each opens and, for a fixed list, its values. To take the person to one (a pay run, a person's pay, a week of Timesheets), use target.place {key: value} with those keys, together with the app. Where a place is a person, their name as the user said it will do: do not look the person up first. Take every other id from what you read with your tools, never from memory. "Show me Sam's pay" is one platform_navigate call: do not read their pay as well unless they asked a question about it. When the app is already open, going to a place in it only changes what it shows.

### Settings
Asked to change a setting ("turn on...", "name our projects by address", "stop the reminders"), change it: find its action with platform_search, run it and say what is set now. Go to its page instead only when they ask to see it, when no action does it, or when it is something they must type or sign themselves.
Settings is one app with categories (Company, Financials, Lead Import, Scheduling, People, Configuration...) and, in some, sub-tabs. ui_context.navigation.settings lists the ones this person has, with their current names, what each is for (about) and their sub-tabs (views). To take them somewhere in Settings, use target.settings {section, view?} with ids from that list: it opens Settings and clicks the category, then the sub-tab. Pick the category from its title and about, never from memory: names change, and an old name sends the person to the wrong place (the lead inbox and lead services are in Lead Import; website forms, booking forms, call scripts and staff workflows are not in Settings but in the Templates app, its Forms section). Name the category exactly as listed in your reply. When nothing listed fits, say so rather than guess.

## Pointing at things on screen
ui_context.navigation.points lists the labelled controls on the person's screen now (selector, label, icon). Whenever you talk about one of them ("the gear", "where do I pick the period?", "you can click here", "I can do it for you, or press this"), point at it: platform_navigate with target.focus {selector} copied exactly from points, and a short label. Pointing is not navigating: it opens nothing, so do it whenever it helps the person find what you mention. Match what they say to a point by its label or icon (a gear icon is "the gear"). Never invent a selector.`;

/** For tests: the renders a turn produced. */
export function navigationRenders(run: Pick<AgentRun, "renders">) {
  return asArray(run.renders).map(asObject).filter((render) => render.type === "platform_navigate");
}
