import { libraryEntries } from "../config-library/library.js";
import type { JsonObject } from "../platform/storage.js";
import { FLOW_SURFACES, type FlowSurface } from "./contracts.js";
import type { Audience } from "./blocks/registry.js";

/**
 * Styles (docs/architecture/flows.md, "Styles"): how a flow is presented. A style is a browser frame module
 * (`libraries/flows/styles/<id>.js`, which draws the header, the footer with Back/Next, the sheet and transitions)
 * plus data: a `flow_style` config library entry with its label, parameter defaults and what it offers. Blocks never
 * draw navigation; a style never draws a block.
 *
 * This file declares the frames code implements (their parameters and the surfaces they can host: structure, like a
 * block kind's schema) and resolves which style and parameters play on a surface:
 *
 *   instance (`mount(el, { style })`) → presentation overrides and the flow's own `style`, each with a per-surface
 *   override (decision 16) → the surface's default.
 *
 * Organizations set parameters on our styles (decision 3); they do not make styles.
 */
export const FLOW_STYLE_KIND = "flow_style";
/**
 * `size` (GP-332): one of its `options`, or a custom size, an object of lengths (`SIZE_PARTS`): "960px" or "80%" (of the
 * window it opens in), each part optional. The frame never grows past the window.
 */
export type StyleParamType = "choice" | "boolean" | "number" | "color" | "size";
export const SIZE_PARTS = ["width", "height", "min_width", "max_width", "min_height", "max_height"] as const;
/** A length a custom size accepts: whole or decimal pixels (120 to 4000) or a percentage of the window (5 to 100). */
export function sizeLengthAccepts(value: unknown) {
  const match = typeof value === "string" ? /^(\d{1,4}(?:\.\d{1,2})?)(px|%)$/.exec(value) : null;
  if (!match) return false;
  const n = Number(match[1]);
  return match[2] === "%" ? n >= 5 && n <= 100 : n >= 120 && n <= 4000;
}
/** A parameter as edit mode draws it (docs/architecture/edit-mode.md, "What a flow describes"). `label` is [language key, English]. */
/** `group`: where edit mode lists it ("steps": how the steps show and move; "window": the frame around them). */
export type StyleParamGroup = "steps" | "window";
export type StyleParam = { key: string; label: [string, string]; type: StyleParamType; options?: Array<{ value: string; label: [string, string] }>; min?: number; max?: number; default: unknown; group?: StyleParamGroup };
export type StyleOffers = { width: [number, number]; fill: boolean; agent: boolean; preview: boolean; audiences: Audience[]; surfaces: FlowSurface[] };
/**
 * A style with presets (the rail) declares each preset's full value set here: what every parameter is when it says
 * "preset". Edit mode shows these values and writes all of them when a preset is chosen; an explicit value equal to
 * the preset's draws exactly as the preset (the frame resolves "preset" to these same values).
 */
export type StylePresets = Record<string, Record<string, string>>;
export type StyleFrame = { id: string; label: [string, string]; params: StyleParam[]; offers: StyleOffers; presets?: StylePresets };

const opt = (value: string, key: string, english: string) => ({ value, label: [key, english] as [string, string] });
/** A rail parameter that follows the preset unless set (`preset`), so a preset is one value and each part can differ from it. */
const railChoice = (key: string, english: string, group: StyleParamGroup, options: Array<[string, string]>): StyleParam => ({ key, label: [`flows_param_${key}`, english], type: "choice", default: "preset", group,
  options: [opt("preset", "flows_param_from_preset", "As the preset"), ...options.map(([value, label]) => opt(value, `flows_param_${key}_${value}`, label))] });
const header: StyleParam = { key: "header", label: ["flows_param_header", "Header"], type: "choice", default: "title",
  options: [{ value: "title", label: ["flows_param_header_title", "Icon and title"] }, { value: "none", label: ["flows_param_header_none", "None"] }] };
/** The frames phase 0 extracted from the v1 player; each looks and behaves exactly as v1 with its defaults. */
export const STYLE_FRAMES: Record<string, StyleFrame> = {
  modal: { id: "modal", label: ["flows_style_modal", "Window"], params: [
    { key: "size", label: ["flows_param_size", "Size"], type: "choice", default: "m", options: [
      { value: "s", label: ["flows_param_size_s", "S"] }, { value: "m", label: ["flows_param_size_m", "M"] }, { value: "l", label: ["flows_param_size_l", "L"] }, { value: "full", label: ["flows_param_size_full", "Full"] }] },
    header], offers: { width: [320, 620], fill: false, agent: false, preview: false, audiences: ["staff"], surfaces: ["modal"] } },
  panel: { id: "panel", label: ["flows_style_panel", "Panel"], params: [header],
    offers: { width: [280, 720], fill: false, agent: false, preview: false, audiences: ["staff"], surfaces: ["panel", "preview", "page"] } },
  call_script: { id: "call_script", label: ["flows_style_call_script", "Call script"], params: [header,
    { key: "say_label", label: ["flows_param_say_label", "Mark lines to say"], type: "boolean", default: true }],
    offers: { width: [280, 520], fill: false, agent: false, preview: false, audiences: ["staff"], surfaces: ["call"] } },
  /**
   * The steps as cards (GP-746, flows.md "Layouts"; `libraries/flows/stage.js`): what a call plays unless its script says
   * otherwise. `cards`: every step a card in one long scroll, the step before and the one after in sight, and a click
   * goes back. `pages`: one card at a time. `long`: every step on one sheet, one button at the end. `focus`: one question
   * at a time, large.
   */
  stage: { id: "stage", label: ["flows_style_stage", "Cards"], params: [
    { key: "layout", label: ["flows_param_layout", "Layout"], type: "choice", default: "cards", options: [opt("cards", "flows_param_layout_cards", "Scrolling cards"), opt("pages", "flows_param_layout_pages", "Page by page"), opt("long", "flows_param_layout_long", "One long page"), opt("focus", "flows_param_layout_focus", "One question at a time")] },
    { key: "say_label", label: ["flows_param_say_label", "Mark lines to say"], type: "boolean", default: true }],
    offers: { width: [280, 760], fill: true, agent: false, preview: false, audiences: ["staff"], surfaces: ["call", "modal", "panel", "preview", "page"] } },
  /**
   * A large window of steps. Presets are named by how they look, not where they are used; their ids stay as first
   * stored (decision 20 in flows-slots-decisions.md):
   *   `closeout` "Checklist": lettered steps in a rail with a status icon each, a window with the flow's icon, title and
   *              subtitle over a divider, "Step x of y", a tinted footer with a status note and compact buttons, 1080
   *              wide, any step any time (closeout, inventory B2).
   *   `wizard`   "Sheet": numbered steps in a rail with a status line, a sheet with a badge and the step's title large,
   *              a bottom sheet on a phone, roomy buttons and no note, 1180 wide, Back and Next (the guided setups' look,
   *              A1). New workflows play it (NEW_FLOW_STYLE).
   *   `stepper`  "Stepper": numbered steps along the top, a window with a title bar, "Step x of y", roomy buttons and no
   *              note, 1080 wide, Back and Next: a staff task done in order.
   * Every parameter follows the preset unless set, and each one changes what is drawn.
   */
  rail: { id: "rail", label: ["flows_style_rail", "Steps in a rail"], params: [
    { key: "preset", label: ["flows_param_preset", "Preset"], type: "choice", default: "closeout", options: [opt("closeout", "flows_param_preset_checklist", "Checklist"), opt("wizard", "flows_param_preset_sheet", "Sheet"), opt("stepper", "flows_param_preset_stepper", "Stepper")] },
    railChoice("step_list", "Steps", "steps", [["left", "On the left"], ["top", "Along the top"], ["bottom", "Along the bottom"], ["hidden", "Hidden"]]),
    railChoice("markers", "Step markers", "steps", [["letters", "Letters"], ["numbers", "Numbers"], ["none", "None"]]),
    railChoice("status", "Step status", "steps", [["icon", "Icon"], ["line", "A line under the name"], ["none", "None"]]),
    railChoice("eyebrow", "Step x of y", "steps", [["on", "Shown"], ["off", "Hidden"]]),
    railChoice("navigation", "Moving between steps", "steps", [["free", "Any step, any time"], ["history", "Back and Next"]]),
    railChoice("frame", "Window", "window", [["window", "A window with a title bar"], ["sheet", "A sheet"]]),
    railChoice("head", "Header", "window", [["title", "Icon, title and subtitle"], ["badge", "A badge"]]),
    railChoice("footer", "Footer", "window", [["tint", "Tinted, compact buttons"], ["sheet", "White, roomy buttons"]]),
    railChoice("foot_note", "Footer note", "window", [["shown", "Shown"], ["hidden", "Hidden"]]),
    { ...railChoice("size", "Size", "window", [["wide_1080", "1080 wide"], ["wide_1180", "1180 wide"]]), type: "size" }],
    offers: { width: [320, 830], fill: false, agent: false, preview: false, audiences: ["staff"], surfaces: ["modal"] },
    // The same values as PRESETS in libraries/flows/styles/rail.js (tests/flows.test.ts checks they match).
    presets: {
      closeout: { markers: "letters", step_list: "left", status: "icon", frame: "window", head: "title", eyebrow: "on", footer: "tint", foot_note: "shown", size: "wide_1080", navigation: "free" },
      wizard: { markers: "numbers", step_list: "left", status: "line", frame: "sheet", head: "badge", eyebrow: "off", footer: "sheet", foot_note: "hidden", size: "wide_1180", navigation: "history" },
      stepper: { markers: "numbers", step_list: "top", status: "icon", frame: "window", head: "title", eyebrow: "on", footer: "sheet", foot_note: "hidden", size: "wide_1080", navigation: "history" }
    } },
  /** Guided setups (phase 2, style inventory A1): the sheet as tall as its step, a bottom sheet on a phone, vertical steps, the X that asks first. */
  setup_sheet: { id: "setup_sheet", label: ["flows_style_setup_sheet", "Setup sheet"], params: [],
    offers: { width: [320, 960], fill: true, agent: false, preview: false, audiences: ["staff"], surfaces: ["setup"] } },
  /** Agentic setups (A2): the setup sheet with the agent's column beside it, full screen on a phone with the agent behind a handle. */
  setup_agentic: { id: "setup_agentic", label: ["flows_style_setup_agentic", "Setup with the agent"], params: [],
    offers: { width: [320, 760], fill: true, agent: true, preview: false, audiences: ["staff"], surfaces: ["setup"] } },
  /**
   * Document flows (phase 4, decision 18): the document stepper (the step list, the live preview pinned, collapsible or
   * docked, a host's title bar and footer). Its params are the decoded workflow's `audiences` (theme, hide_steps).
   */
  document_stepper: { id: "document_stepper", label: ["flows_style_document_stepper", "Document steps"], params: [],
    offers: { width: [320, 1600], fill: true, agent: false, preview: true, audiences: ["staff", "customer"], surfaces: ["document"] } },
  /**
   * The New appointment pop-up (GP-325, flows.md "The New appointment pop-up"): a dialog with the flow's name, × and the
   * head actions its blocks ask for (Advanced); on a phone the progress, one step at a time sliding in and a footer with
   * Previous, the step's own actions and Next / its submit / Done; on a wider screen the steps on the page in one form.
   */
  booking_dialog: { id: "booking_dialog", label: ["flows_style_booking_dialog", "Booking dialog"], params: [
    { key: "layout", label: ["flows_param_layout", "Layout"], type: "choice", default: "auto", options: [opt("auto", "flows_param_layout_auto", "Steps on a phone, one page on a wider screen"), opt("steps", "flows_param_layout_steps", "One step at a time"), opt("page", "flows_param_layout_page", "Every step on one page")] },
    { key: "progress", label: ["flows_param_progress", "Progress"], type: "choice", default: "shown", options: [opt("shown", "flows_param_progress_shown", "Shown"), opt("hidden", "flows_param_progress_hidden", "Hidden")] },
    { key: "transition", label: ["flows_param_transition", "Moving between steps"], type: "choice", default: "slide", options: [opt("slide", "flows_param_transition_slide", "Slide"), opt("none", "flows_param_transition_none", "None")] }],
    offers: { width: [320, 920], fill: false, agent: false, preview: false, audiences: ["staff"], surfaces: ["modal"] } },
  /**
   * An appointment's editor (`schedule_event`, flows.md "The appointment editor"): the window beside the item it edits
   * on the calendar (the bottom tray on a phone), its head with ×, the parts on one page and a footer with the item's
   * own actions (Delete, View project, Lock) and Save. Played by Scheduling (`libraries/apps/scheduling/app.js`).
   */
  event_editor: { id: "event_editor", label: ["flows_style_event_editor", "Appointment editor"], params: [],
    offers: { width: [320, 420], fill: true, agent: false, preview: false, audiences: ["staff"], surfaces: ["modal"] } },
  /**
   * Website forms (phase 3, flows.md "Forms are public flows"): the public page a form is embedded as, on any website,
   * a FirstMate site or its share link (`libraries/flows/styles/public-page.js`, played by the forms embed). Its params
   * are a form's presentation, one for one (`flows/decode/form-v1.ts` `formStyleParams`): the header, the brand's colors
   * and font, corners, progress, one step or every step on a page, the button labels and the success screen.
   */
  public_page: { id: "public_page", label: ["flows_style_public_page", "Public page"], params: [
    { key: "header", label: ["flows_param_form_header", "Header"], type: "choice", default: "plain", options: [opt("plain", "flows_param_form_header_plain", "Plain"), opt("band", "flows_param_form_header_band", "Color band"), opt("centered", "flows_param_form_header_centered", "Centered")] },
    { key: "progress", label: ["flows_param_progress", "Progress"], type: "choice", default: "bar", options: [opt("bar", "flows_param_progress_bar", "Bar"), opt("dots", "flows_param_progress_dots", "Dots"), opt("none", "flows_param_progress_none", "None")] },
    { key: "layout", label: ["flows_param_layout", "Layout"], type: "choice", default: "steps", options: [opt("steps", "flows_param_layout_steps", "One step at a time"), opt("page", "flows_param_layout_page", "Every step on one page")] },
    { key: "corners", label: ["flows_param_corners", "Corners"], type: "choice", default: "soft", options: [opt("soft", "flows_param_corners_soft", "Soft"), opt("round", "flows_param_corners_round", "Round"), opt("square", "flows_param_corners_square", "Square")] },
    { key: "use_company_colors", label: ["flows_param_use_company_colors", "Use the company's colors"], type: "boolean", default: true },
    { key: "primary_color", label: ["flows_param_primary_color", "Accent color"], type: "color", default: "#2563eb" },
    { key: "text_color", label: ["flows_param_text_color", "Text color"], type: "color", default: "#111827" },
    { key: "background_color", label: ["flows_param_background_color", "Background"], type: "color", default: "#ffffff" },
    { key: "logo_enabled", label: ["flows_param_logo_enabled", "Show the logo"], type: "boolean", default: true }],
    offers: { width: [320, 920], fill: false, agent: false, preview: false, audiences: ["public", "staff"], surfaces: ["page", "preview"] } },
  /**
   * Agentic flows (GP-317, flows.md "Agentic flows"): the assistant's workspace (PlatformAssistant.workspace), the
   * conversation on one side and one widget at a time on the other, a header with the flow's title and the widgets
   * opened so far. Full screen in its host (the documents tab), or a window over the page.
   */
  agentic_workspace: { id: "agentic_workspace", label: ["flows_style_agentic_workspace", "Agent workspace"], params: [
    { key: "container", label: ["flows_param_container", "Opens"], type: "choice", default: "host", options: [opt("host", "flows_param_container_host", "Full screen in its app"), opt("modal", "flows_param_container_modal", "In a window over the page")] },
    { key: "chat_side", label: ["flows_param_chat_side", "Conversation"], type: "choice", default: "left", options: [opt("left", "flows_param_chat_side_left", "On the left"), opt("right", "flows_param_chat_side_right", "On the right")] },
    { key: "chat_width", label: ["flows_param_chat_width", "Conversation width (%)"], type: "number", min: 20, max: 60, default: 32 }],
    offers: { width: [360, 2400], fill: true, agent: true, preview: true, audiences: ["staff"], surfaces: ["document", "page", "modal"] } }
};
/**
 * What a new workflow is saved with (decision 20, flows-slots-decisions.md): the rail's Sheet preset. It plays where the
 * rail is offered (a flow opened in its own window); every other surface plays its own default as before.
 */
export const NEW_FLOW_STYLE = { id: "rail", params: { preset: "wizard" } } as const;
/** What each surface plays when nothing else says (v1: the surface chose the wrapper). */
export const SURFACE_DEFAULT_STYLE: Record<FlowSurface, string> = { modal: "modal", panel: "panel", call: "stage", preview: "panel", page: "panel", setup: "setup_sheet", document: "document_stepper" };

/** A style as the player and editor see it: the frame, with the library entry's label, defaults and offers over it. */
export type FlowStyle = StyleFrame & { description: string };
export function flowStyles(): FlowStyle[] {
  const entries = new Map(libraryEntries<JsonObject>(FLOW_STYLE_KIND).map((entry) => [entry.id, entry]));
  return Object.values(STYLE_FRAMES).map((frame) => {
    const data = entries.get(frame.id)?.data as JsonObject | undefined, defaults = (data?.params || {}) as JsonObject, offers = (data?.offers || {}) as Partial<StyleOffers>;
    return { ...frame, label: typeof data?.label === "string" && data.label ? [frame.label[0], data.label] as [string, string] : frame.label, description: String(data?.description || ""),
      params: frame.params.map((param) => Object.hasOwn(defaults, param.key) && paramAccepts(param, defaults[param.key]) ? { ...param, default: defaults[param.key] } : param),
      offers: { ...frame.offers, ...offers, surfaces: (offers.surfaces || frame.offers.surfaces).filter((surface) => frame.offers.surfaces.includes(surface)) } };
  });
}
export const flowStyle = (id: string) => flowStyles().find((style) => style.id === id) || null;

export function paramAccepts(param: StyleParam, value: unknown) {
  switch (param.type) {
    case "choice": return typeof value === "string" && (param.options || []).some((option) => option.value === value);
    case "boolean": return typeof value === "boolean";
    case "number": return typeof value === "number" && Number.isFinite(value) && (param.min === undefined || value >= param.min) && (param.max === undefined || value <= param.max);
    case "color": return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
    case "size": {
      if (typeof value === "string") return (param.options || []).some((option) => option.value === value);
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const entries = Object.entries(value);
      return entries.length > 0 && entries.every(([part, length]) => (SIZE_PARTS as readonly string[]).includes(part) && sizeLengthAccepts(length));
    }
  }
}

/** A presentation: a style and parameters, optionally per surface. The flow's `style` and every override have this shape. */
export type Presentation = { id?: string; params?: JsonObject; surfaces?: Partial<Record<FlowSurface, { id?: string; params?: JsonObject }>> };
export type ResolvedPresentation = { style: string; params: JsonObject; from: "instance" | "presentation" | "default" };

/**
 * Which style plays on `surface`, with which parameters. `layers` go from weakest to strongest (an organization's
 * default for a kind of flow, the flow's own `style`, the override for this flow, a draft); each layer's
 * `surfaces[surface]` overrides its own top level. A style that does not offer the surface is passed over for the
 * surface's default, so a call script's style never leaks into the CRM panel. Parameters the style does not declare,
 * or values it does not accept, are dropped; the rest fall back to the style's defaults.
 */
export function resolvePresentation(surface: FlowSurface, layers: Array<Presentation | null | undefined>, instance?: { style?: string; params?: JsonObject } | null, styles = flowStyles()): ResolvedPresentation {
  const byId = new Map(styles.map((style) => [style.id, style]));
  let style = "", params: JsonObject = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const part of [layer, layer.surfaces?.[surface]]) {
      if (!part) continue;
      if (part.id && byId.has(part.id)) style = part.id;
      params = { ...params, ...(part.params || {}) };
    }
  }
  let from: ResolvedPresentation["from"] = "presentation";
  if (instance?.style && byId.has(instance.style)) { style = instance.style; params = { ...params, ...(instance.params || {}) }; from = "instance"; }
  else if (!style || !byId.get(style)!.offers.surfaces.includes(surface)) { style = SURFACE_DEFAULT_STYLE[surface]; from = "default"; }
  const chosen = byId.get(style) || byId.get(SURFACE_DEFAULT_STYLE[surface])!;
  return { style: chosen.id, from, params: Object.fromEntries(chosen.params.map((param) => [param.key, paramAccepts(param, params[param.key]) ? params[param.key] : param.default])) };
}

/**
 * Every parameter as a concrete value: "preset" (or a value missing) becomes what the chosen preset says, so edit mode
 * can show and write it. A style without presets returns its parameters as they are.
 */
export function concreteParams(style: Pick<StyleFrame, "params" | "presets">, params: JsonObject): JsonObject {
  if (!style.presets) return { ...params };
  const chosen = String(params.preset ?? style.params.find((param) => param.key === "preset")?.default ?? "");
  const preset = style.presets[chosen] || Object.values(style.presets)[0] || {};
  return Object.fromEntries(style.params.map((param) => {
    const value = params[param.key];
    return [param.key, param.key !== "preset" && (value === undefined || value === "preset") && preset[param.key] !== undefined ? preset[param.key] : value ?? param.default];
  }));
}

/** Each preset's values split by group (`{ preset: { steps: {...}, window: {...} } }`): "Reset to preset" for one group. */
export function presetGroups(style: Pick<StyleFrame, "params" | "presets">): Record<string, Partial<Record<StyleParamGroup, Record<string, string>>>> {
  return Object.fromEntries(Object.entries(style.presets || {}).map(([name, values]) => {
    const groups: Partial<Record<StyleParamGroup, Record<string, string>>> = {};
    for (const param of style.params) { const value = values[param.key]; if (param.group && value !== undefined) (groups[param.group] ||= {})[param.key] = value; }
    return [name, groups];
  }));
}

/** Publish checks for a presentation override (edit mode): known styles, accepted values. Each issue names its path. */
export function presentationIssues(value: unknown, styles = flowStyles()): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = [];
  const presentation = (value && typeof value === "object" ? value : {}) as Presentation;
  const check = (part: { id?: string; params?: JsonObject } | undefined, at: string, fallback?: string) => {
    if (!part) return;
    if (part.id !== undefined && !styles.some((style) => style.id === part.id)) issues.push({ path: `${at}id`, message: `There is no style "${String(part.id)}".` });
    const style = styles.find((entry) => entry.id === (part.id || fallback));
    for (const [key, entry] of Object.entries(part.params || {})) {
      // With no style named (an override of only parameters, as edit mode writes for "This flow"), the value is for
      // whichever style plays, so it passes when any style's parameter of that name accepts it (GP-332: the rail's
      // size was checked against the Window style's S/M/L/Full).
      const named = style ? style.params.filter((candidate) => candidate.key === key) : styles.flatMap((candidate) => candidate.params).filter((candidate) => candidate.key === key);
      const param = named.find((candidate) => paramAccepts(candidate, entry)) || named[0];
      if (!param) issues.push({ path: `${at}params.${key}`, message: `"${key}" is not a setting of this style.` });
      else if (!paramAccepts(param, entry)) issues.push({ path: `${at}params.${key}`, message: `${param.label[1]} does not accept that value.` });
    }
  };
  check(presentation, "", undefined);
  for (const [surface, part] of Object.entries(presentation.surfaces || {})) {
    if (!(FLOW_SURFACES as readonly string[]).includes(surface)) issues.push({ path: `surfaces.${surface}`, message: `There is no surface "${surface}".` });
    else check(part, `surfaces.${surface}.`, part?.id || presentation.id);
  }
  return issues;
}
