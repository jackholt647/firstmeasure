import { z } from "zod";
import { validateConditions } from "../work/conditions.js";

/**
 * Guided experiences (docs/architecture/guided-experiences.md): in-app setups, tutorials and assistant help, each
 * defined as data and played by one runtime. A definition says what kind of experience it is, whose progress it
 * keeps, when it may start, which variants exist and how to choose between them, its steps, and what finishing it
 * does. Nothing here names an organization's configuration; who sees an experience is its eligibility and chooser.
 */

const id = z.string().trim().regex(/^[a-z][a-z0-9_.:-]{0,119}$/);
/** Copy is a PlatformLanguage key in the `guided-experiences` namespace plus its English text. A reworded text needs a new key. */
export const copySchema = z.object({ key: z.string().regex(/^gx_[a-z0-9_]{2,90}$/), text: z.string().min(1).max(2000) }).strict();
export type Copy = z.infer<typeof copySchema>;
const selector = z.string().trim().min(1).max(400);
const conditions = z.unknown().superRefine((value, context) => {
  for (const issue of validateConditions(value)) context.addIssue({ code: z.ZodIssueCode.custom, message: issue });
});
/** Where a `next` or a branch goes to finish the setup there, with no step after (GP-275); never a step's id. */
export const FINISH_STEP = "$finish";
const target = z.union([id, z.literal(FINISH_STEP)]);
/** A step's next step: one id, or the first branch whose conditions match the selections so far, then `otherwise`. */
const next = z.union([target, z.object({ branches: z.array(z.object({ when: conditions, to: target }).strict()).min(1).max(12), otherwise: target.optional() }).strict()]);

/**
 * `announcement`: one step, a billboard the person closes or acts on. Played once; never a per-app modal of its own.
 * `agentic_tutorial` (GP-326): a tour told in the conversation already open beside what it explains: each step is a
 * scripted assistant message that highlights its target without dimming the page, and the person may ask questions
 * between steps. Its steps are a tour's; where no conversation is there it plays as the overlay.
 */
export const KINDS = ["overlay", "modal", "agentic", "announcement", "agentic_tutorial"] as const;
export type ExperienceKind = (typeof KINDS)[number];
/** The kinds whose steps are a tour's (targets, placement, advance): the overlay and the agentic tutorial. */
export const TOUR_KINDS: readonly ExperienceKind[] = ["overlay", "agentic_tutorial"];
export const isTourKind = (kind: string) => (TOUR_KINDS as readonly string[]).includes(kind);

/**
 * Who gets a step, like an experience's eligibility, checked on the server when the experience is resolved: a person
 * without these capabilities or permissions is never sent the step, so a setup plays without it (the labor step needs
 * groups of users or outside companies) and a tour never points at a feature the organization has off. Never a
 * configuration check.
 */
const stepEligibility = z.object({
  capabilities: z.array(z.string().max(120)).max(12).default([]),
  /** Each entry is required; an entry may be a|b; a capability entry may be a|b too. */
  permissions: z.array(z.string().max(200)).max(8).default([])
}).strict().optional();

const overlayStep = z.object({
  id,
  title: copySchema,
  body: copySchema,
  /** Elements left undimmed. The first one found is highlighted and the popover sits beside it; none means a centred card. */
  targets: z.array(selector).max(6).default([]),
  /**
   * For an element that can be in more than one state (a widget that offers different buttons): the first case with a
   * target on the page decides where the step points and what it says (its title and body, else the step's). It is still
   * one step, so the tour shows one dot for it; a step with cases names its targets only in them.
   */
  cases: z.array(z.object({ targets: z.array(selector).min(1).max(6), title: copySchema.optional(), body: copySchema.optional() }).strict()).min(1).max(6).optional(),
  placement: z.enum(["auto", "top", "bottom", "left", "right", "center"]).default("auto"),
  /** `click`: the step advances when the person presses the highlighted element. */
  advance: z.enum(["next", "click"]).default("next"),
  /** How long to wait for a target to appear before the step is skipped. */
  wait_ms: z.number().int().min(0).max(10000).default(1500),
  /**
   * A button in place of Next that starts an app's setup (`Portal.appSetup`, by the app's capability key, in the portal
   * that holds the page): pressing it finishes the tour and opens the setup; "Skip step" goes on without it (the Finance
   * tour's payment setup, GP-40). Where that setup is not on the page, the step shows Next as usual.
   */
  action: z.union([
    z.object({ setup: id, label: copySchema }).strict(),
    /**
     * A button that tells the page something (`fm:guide-action` with `event`) and completes the tour: the script
     * editor's tutorial offers "Skip the script for now" this way. Shown only while `needs` (a selector) is on the
     * page, so it never offers what the page cannot do.
     */
    z.object({ event: id, label: copySchema, needs: z.string().max(300).optional() }).strict()
  ]).optional(),
  /** A step about a feature that can be switched off names its capability here (Reports' Support view). */
  eligibility: stepEligibility,
  next: next.optional()
}).strict();

/**
 * Where a step's code comes from: a widget registered in guided-setup.js, or `module` (widget `module`), a browser ES
 * module under /libraries/ that the player loads when the step shows and mounts in the standard step frame
 * (docs/architecture/setup-steps.md, the module contract). A module brings its own behaviour: it reads what it needs
 * through the publication layer and hands its answer back to the player.
 */
/** Served from this site's /libraries/ only, with an optional cache key (`?v=`) to bump when the module changes. */
const modulePath = z.string().regex(/^\/libraries\/[a-z0-9][a-z0-9/_.-]{1,160}\.js(\?v=[a-z0-9-]{1,40})?$/).refine((value) => !value.includes(".."), "A module path stays under /libraries/.");
export const setupStepModuleSchema = z.object({
  widget: z.string().regex(/^[a-z][a-z0-9_.-]{1,60}$/).default("module"),
  module: modulePath.optional()
}).strict().superRefine((value, context) => {
  if (value.widget === "module" && !value.module) context.addIssue({ code: z.ZodIssueCode.custom, message: "A module step names its module." });
});

const setupStep = z.object({
  id,
  /** The browser renderer for the widget side of this step (guided-setup.js `registerWidget`), or `module`. */
  widget: z.string().regex(/^[a-z][a-z0-9_.-]{1,60}$/),
  /** For widget `module`: the browser module with this step's own code. */
  module: modulePath.optional(),
  /** Setup steps (setup-steps.ts) this step needs answered first: each unanswered one is asked just before it. */
  requires: z.array(id).max(8).default([]),
  title: copySchema,
  subtitle: copySchema.optional(),
  /** What the agent says when the step opens. Programmatic, never a model call. */
  say: z.array(copySchema).max(6).default([]),
  /** Data for the widget: fixed here, or filled by a registered server source (`registerGuidedSource`). */
  options: z.record(z.unknown()).default({}),
  source: id.optional(),
  /** The selection keys this step's widget writes; branches and the completion action read them. */
  selects: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,59}$/)).max(12).default([]),
  required: z.boolean().default(true),
  /** An optional step's skip button, when "Skip step" is not what it means (the price step: "Skip for now", FM-610). */
  skip_label: copySchema.optional(),
  /** The primary's label on this step when Continue is not what it does: a module page lifted into the sheet's footer that saves (Save salespeople; flows phase 2). */
  next_label: copySchema.optional(),
  /** What the real assistant is told about this step when the person types or uploads during it. */
  agent_note: copySchema.optional(),
  /** An upload offered inside one of the step's agent lines (`line` names its copy key); the file goes to the real assistant. */
  upload: z.object({ line: z.string().regex(/^gx_[a-z0-9_]{2,90}$/), button: copySchema, message: copySchema, accept: z.string().max(200).default("") }).strict().optional(),
  eligibility: stepEligibility,
  /**
   * Flows phase 2. `when`: the step plays only while its conditions hold over `{ selections }` (the one condition
   * contract, decided on the server with branches, `nextStep`). `each`: the step plays once per row of a published read
   * as the person (`provider.export`, `path` into its value, `row_key` naming each row; the flow block envelope's `each`).
   */
  when: conditions.optional(),
  each: z.object({ read: z.string().trim().regex(/^[a-z0-9-]+\.[a-z0-9_-]+$/i, "Name a published read as provider.export."), args: z.record(z.unknown()).default({}),
    path: z.string().trim().max(200).optional(), row_key: z.string().trim().min(1).max(80).default("id") }).strict().optional(),
  next: next.optional()
}).strict();

/**
 * A setup's welcome (GP-54): the first page when a tab starts it, before any question. `title` and `body` say what the
 * tab is for, `points` what it does, `note` what setting it up asks; `start` and `back` name its two buttons.
 */
const welcomeSchema = z.object({
  title: copySchema,
  body: copySchema,
  points: z.array(copySchema).max(4).default([]),
  note: copySchema.optional(),
  start: copySchema.optional(),
  back: copySchema.optional()
}).strict();

const trigger = z.discriminatedUnion("kind", [
  /** Runs before a button's own action: the click is held, the experience plays, then the click is let through. */
  z.object({ kind: z.literal("before_action"), action: id, selector, once: z.boolean().default(true), when: conditions.optional() }).strict(),
  /**
   * The person opens a project tab (an app id such as project.materials) or a portal tab (portal.scheduling). With
   * `skip: "later"`, a skip of what this trigger started only puts it off (a `defer` event, FM-553): this trigger does
   * not play it again, and its other triggers wait while the person is still in the session they skipped it in.
   * `skip_note` is what the skip question says then (when it will be asked again), over the experience's own.
   * `welcome` is a page a setup this trigger starts shows first (GP-54): what the tab is for, with Set up now and Back
   * (Back puts the setup off as a skip does and returns to the tab the person was on).
   */
  z.object({ kind: z.literal("tab_opened"), tab: id, once: z.boolean().default(true), delay_ms: z.number().int().min(0).max(10000).default(700), skip: z.literal("later").optional(), skip_note: copySchema.optional(), welcome: welcomeSchema.optional(), when: conditions.optional() }).strict(),
  /** Another experience finished (its `then` names this one) or code asked for it by name. */
  z.object({ kind: z.literal("after_experience"), experience: id, once: z.boolean().default(true), when: conditions.optional() }).strict(),
  /** The app loads: once per page load in the top window, whatever page it opens on. */
  z.object({ kind: z.literal("app_loaded"), once: z.boolean().default(true), delay_ms: z.number().int().min(0).max(10000).default(800), when: conditions.optional() }).strict(),
  /** A document workflow opens for a kind of document (document_type, such as proposal), wherever it is built; plays once it is on screen. */
  z.object({ kind: z.literal("workflow_opened"), document_type: id, once: z.boolean().default(true), delay_ms: z.number().int().min(0).max(10000).default(400), when: conditions.optional() }).strict(),
  /**
   * A project window panel that is not a tab opens (the details tray, `project.details`). With `covering`, only when it
   * does (true: it covers the page, the tray on a phone) or does not cover it (false).
   */
  z.object({ kind: z.literal("panel_opened"), panel: id, covering: z.boolean().optional(), once: z.boolean().default(true), when: conditions.optional() }).strict(),
  /** The person closes that panel; with `covering`, only a panel that did (or did not) cover the page while open. */
  z.object({ kind: z.literal("panel_closed"), panel: id, covering: z.boolean().optional(), once: z.boolean().default(true), when: conditions.optional() }).strict(),
  /**
   * The page shows a surface inside a tab or window that is not the tab itself (GP-204): the project's report order,
   * `project.report_order`, announced by its host. A tour with this trigger explains that surface: it plays in place of
   * the tour it interrupts, and pauses at its step when the surface goes.
   */
  z.object({ kind: z.literal("surface_opened"), surface: id, once: z.boolean().default(true), delay_ms: z.number().int().min(0).max(10000).default(400), when: conditions.optional() }).strict(),
  z.object({ kind: z.literal("manual") }).strict()
]);

const variant = z.object({
  id,
  /** Relative weight among the variants whose `when` matches. 0 keeps a variant defined but never chosen. */
  weight: z.number().int().min(0).max(10000).default(1),
  /** Conditions over the chooser context (work/conditions.ts): organization, person, surface. */
  when: conditions.optional(),
  /** A variant may play as another kind, e.g. a modal where the assistant is off. */
  kind: z.enum(KINDS).optional(),
  /** Step ids in the order this variant plays them; defaults to every step. */
  steps: z.array(id).max(40).optional(),
  /** Merged over each step's options (by step id) so content can differ without new steps. */
  content: z.record(z.record(z.unknown())).default({})
}).strict();

export const experienceSchema = z.object({
  id,
  version: z.number().int().positive(),
  kind: z.enum(KINDS),
  /** Whose progress it is: a setup is done once for the organization; a tutorial once per person. */
  scope: z.enum(["organization", "person"]),
  /** What the A/B bucket is keyed on. Defaults to the scope. */
  unit: z.enum(["organization", "person"]).optional(),
  /** The bucketing salt. Change it to reshuffle buckets for a new experiment. */
  salt: z.string().max(60).default("v1"),
  title: copySchema,
  description: copySchema.optional(),
  /** A setup's line above its first page, whichever step that is (a setup step it requires may come first): why it asks. */
  intro: copySchema.optional(),
  /** What a setup's "Skip setup for now?" question says happens after a skip, where the general text does not fit. */
  skip_note: copySchema.optional(),
  /** The project tab this belongs to, for "show me again" and FAQs. */
  tab: id.optional(),
  /** The flag this announces: it plays only where that flag is on and was asked to be introduced (flag-introductions.ts), once to each person. */
  introduces: z.string().max(120).optional(),
  eligibility: z.object({
    capabilities: z.array(z.string().max(120)).max(12).default([]),
    /** Each entry is required; an entry may be a|b. */
    permissions: z.array(z.string().max(200)).max(8).default([]),
    when: conditions.optional()
  }).strict().default({}),
  triggers: z.array(trigger).max(8).default([]),
  variants: z.array(variant).min(1).max(12),
  /** Setup steps (setup-steps.ts) the whole experience needs: each unanswered one is asked before its first step. */
  requires: z.array(id).max(8).default([]),
  /**
   * While any required step is unanswered, the answered ones come too (with their answers): the setup starts at the
   * first unanswered one and Back reaches the ones before it (the leads setup: back from the script to the questions).
   */
  review_answered: z.boolean().optional(),
  steps: z.array(z.union([overlayStep, setupStep])).max(40),
  completion: z.object({
    /** A published action (platform/publication/actions.ts) run as the person with the selections as input. */
    action: z.object({ id: z.string().max(160), target: z.enum(["organization", "project"]), input: z.record(z.unknown()).default({}) }).strict().optional(),
    /**
     * What the setup shows when it finishes: `pricebook`, the price book screen and its two buttons; `none`, it
     * closes at once (a setup that only asks setup steps, or one whose own widget finishes it).
     */
    screen: z.enum(["pricebook", "none"]).default("pricebook"),
    /** What the agent says once it is done. */
    say: z.array(copySchema).max(4).default([]),
    /**
     * What happens next, in order: hand the conversation to the project's agent tray, let a held click through, play
     * another experience. A `play` with `held: false` follows only when no click was held (the experience started on
     * its own, such as on a tab), `held: true` only after one.
     */
    then: z.array(z.union([
      z.object({ handoff: z.literal("assistant_tray") }).strict(),
      z.object({ resume: z.literal(true) }).strict(),
      z.object({ play: id, held: z.boolean().optional() }).strict()
    ])).max(6).default([])
  }).strict().default({}),
  /**
   * The flow launch point it is a candidate at (docs/architecture/flows.md, "Launch points"; GP-324): before it plays,
   * the runtime asks the point, offering itself (`guided`) beside the flows tagged for it (`documents.setup`: the
   * guided setup, or a flow that sets documents up). Picked, or the only candidate, it plays as always; another pick
   * opens instead and the held click is dropped. A setup only, not a tour or an announcement.
   */
  launch_point: z.string().trim().max(120).regex(/^[a-z0-9_.:-]+$/i).optional(),
  /** Whether "show me again" may play it after it was completed. */
  replayable: z.boolean().default(false),
  /**
   * Onboarding sequencing, never access: until this person has finished the experience (`until`), the named project
   * tab shows only on projects matching `when`. Conditions are map-form equality over project facts
   * (`{ "project.has_report": true }`), the part of the condition contract the browser evaluates.
   */
  reveal: z.array(z.object({
    tab: id,
    until: z.enum(["finished", "completed"]).default("finished"),
    when: z.record(z.union([z.boolean(), z.string(), z.number()])).superRefine((value, context) => {
      for (const key of Object.keys(value)) if (!/^project\.[a-z][a-z0-9_]{0,59}$/.test(key)) context.addIssue({ code: z.ZodIssueCode.custom, message: `${key} is not a project fact.` });
      if (!Object.keys(value).length) context.addIssue({ code: z.ZodIssueCode.custom, message: "A reveal needs a condition." });
    })
  }).strict()).max(4).default([])
}).strict().superRefine((value, context) => {
  const ids = new Set<string>();
  if (!value.steps.length && !value.requires.length) context.addIssue({ code: z.ZodIssueCode.custom, message: "An experience needs a step, or a setup step it requires." });
  const tour = isTourKind(value.kind);
  if (value.requires.length && tour) context.addIssue({ code: z.ZodIssueCode.custom, message: "A tour cannot require setup steps." });
  if (value.launch_point && (tour || value.kind === "announcement")) context.addIssue({ code: z.ZodIssueCode.custom, message: "Only a setup names a launch point, not a tour or an announcement." });
  if (value.kind === "announcement" && (value.steps.length !== 1 || value.requires.length || value.completion.action)) context.addIssue({ code: z.ZodIssueCode.custom, message: "An announcement is one step that requires and runs nothing." });
  // Introducing a flag tells each person in the organization once (feature-flags.md, "Introducing a flag"), not whoever loads the app first.
  if (value.introduces && value.scope !== "person") context.addIssue({ code: z.ZodIssueCode.custom, message: "An experience that introduces a flag is shown once to each person: its scope must be person." });
  for (const step of value.steps) {
    if ("widget" in step && step.widget === "module" && !step.module) context.addIssue({ code: z.ZodIssueCode.custom, message: `Step ${step.id} is a module step without a module.` });
    if (ids.has(step.id)) context.addIssue({ code: z.ZodIssueCode.custom, message: `Two steps are called ${step.id}.` });
    ids.add(step.id);
    const overlay = "targets" in step;
    if (overlay && step.cases && step.targets.length) context.addIssue({ code: z.ZodIssueCode.custom, message: `Step ${step.id} has targets and cases: name its targets in its cases.` });
    if (tour !== overlay) context.addIssue({ code: z.ZodIssueCode.custom, message: `Step ${step.id} does not suit a ${value.kind} experience.` });
    // A message in the conversation offers Next and End, not an app's setup or a page event.
    if (overlay && value.kind === "agentic_tutorial" && step.action) context.addIssue({ code: z.ZodIssueCode.custom, message: `Step ${step.id}: an agentic tutorial's steps have no action.` });
  }
  const refs = (step: { next?: unknown }) => {
    const n = step.next as string | { branches: { to: string }[]; otherwise?: string } | undefined;
    if (!n) return [];
    return typeof n === "string" ? [n] : [...n.branches.map((entry) => entry.to), ...(n.otherwise ? [n.otherwise] : [])];
  };
  for (const step of value.steps) for (const to of refs(step)) if (to !== FINISH_STEP && !ids.has(to)) context.addIssue({ code: z.ZodIssueCode.custom, message: `Step ${step.id} goes to ${to}, which is not a step.` });
  const variants = new Set<string>();
  for (const entry of value.variants) {
    if (variants.has(entry.id)) context.addIssue({ code: z.ZodIssueCode.custom, message: `Two variants are called ${entry.id}.` });
    variants.add(entry.id);
    for (const stepId of entry.steps || []) if (!ids.has(stepId)) context.addIssue({ code: z.ZodIssueCode.custom, message: `Variant ${entry.id} names step ${stepId}, which is not a step.` });
    for (const stepId of Object.keys(entry.content)) if (!ids.has(stepId)) context.addIssue({ code: z.ZodIssueCode.custom, message: `Variant ${entry.id} has content for ${stepId}, which is not a step.` });
    const kind = entry.kind || value.kind;
    if (isTourKind(kind) !== tour) context.addIssue({ code: z.ZodIssueCode.custom, message: `Variant ${entry.id} cannot turn a ${value.kind} into a ${kind}.` });
  }
  if (!value.variants.some((entry) => entry.weight > 0)) context.addIssue({ code: z.ZodIssueCode.custom, message: "At least one variant needs a weight above 0." });
});
export type ExperienceDefinition = z.infer<typeof experienceSchema>;
export type ExperienceInput = z.input<typeof experienceSchema>;
export type ExperienceStep = ExperienceDefinition["steps"][number];

/** How many questions can be up at once, and how many one entry can choose from (GP-748). */
export const FAQS_SHOWN = 8, FAQS_TOTAL = 40;
/**
 * Suggested questions for the assistant on a tab. `ask` sends the question; `play` replays an experience. Which of them
 * show can depend on two things (GP-748), each the one condition contract:
 * - `eligibility`: what the organization has and the person may do, decided on the server like a step's; its `when`
 *   reads the chooser's facts and any registered guided facts (`comms.texts` is `ready`). A question that fails is
 *   never sent to the page.
 * - `when`: what is on the screen now, decided in the page and looked at again whenever that changes. Its fields are
 *   what the open app tells the assistant (Portal.assistantContext), flat: `{ "conversation_channel": "sms" }`, or
 *   `{ "conversation_id": "" }` for nothing open.
 */
export const faqSchema = z.object({
  tab: id,
  questions: z.array(z.object({
    id,
    text: copySchema,
    action: z.enum(["ask", "play"]).default("ask"),
    /** For `play`: the experience to replay. Shown only where it exists and the person may see it. */
    experience: id.optional(),
    /** For `ask`: what is sent, when it differs from what is shown. */
    prompt: copySchema.optional(),
    eligibility: z.object({
      capabilities: z.array(z.string().max(120)).max(12).default([]),
      /** Each entry is required; an entry may be a|b. */
      permissions: z.array(z.string().max(200)).max(8).default([]),
      when: conditions.optional()
    }).strict().optional(),
    when: conditions.optional()
  }).strict().superRefine((value, context) => {
    if (value.action === "play" && !value.experience) context.addIssue({ code: z.ZodIssueCode.custom, message: `${value.id} plays nothing.` });
  })).min(1).max(FAQS_TOTAL).superRefine((value, context) => {
    if (value.filter((question) => question.when === undefined).length > FAQS_SHOWN) context.addIssue({ code: z.ZodIssueCode.custom, message: `At most ${FAQS_SHOWN} questions can show whatever is open; give the others a \`when\`.` });
  })
}).strict();
export type TabFaqs = z.infer<typeof faqSchema>;

export const EVENT_TYPES = ["exposure", "start", "step_view", "step_done", "step_skip", "back", "dismiss", "complete", "replay", "question", "faq", "defer", "place", "pause"] as const;
export type GuidedEventType = (typeof EVENT_TYPES)[number];
export const STATUSES = ["started", "completed", "dismissed"] as const;
export type GuidedStatus = (typeof STATUSES)[number];

/** Bounded, plain selections: what a person picked in a setup. Never markup, files or credentials. */
export const selectionsSchema = z.record(z.unknown()).superRefine((value, context) => {
  const text = JSON.stringify(value);
  if (text.length > 16384) context.addIssue({ code: z.ZodIssueCode.custom, message: "Selections are limited to 16 KB." });
  if (/[<>]|data:/i.test(text)) context.addIssue({ code: z.ZodIssueCode.custom, message: "Selections are plain values." });
});
/**
 * Where a setup is inside a step (GP-203): the step module's `ctx.place.keep` snapshot, plain and small. A page name and
 * what is needed to draw it again; never markup, files or credentials. Saved with progress, handed back after a reload.
 */
export const placeSchema = z.record(z.unknown()).superRefine((value, context) => {
  const text = JSON.stringify(value);
  if (text.length > 4096) context.addIssue({ code: z.ZodIssueCode.custom, message: "A setup's place is limited to 4 KB." });
  if (/[<>]|data:/i.test(text)) context.addIssue({ code: z.ZodIssueCode.custom, message: "A setup's place is plain values." });
});
