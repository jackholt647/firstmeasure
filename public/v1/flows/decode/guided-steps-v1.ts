/**
 * Decoder `guided_steps@1` (docs/architecture/flows.md, "The old-definition decoder" and "Setups are flows"): a modal or
 * agentic guided experience, as the guided runtime resolved it for one person (its variant's steps in order, their
 * options filled, the unanswered setup steps it requires injected before the steps that need them), read as a schema-2
 * flow played in the `setup_sheet` or `setup_agentic` style.
 *
 * - A step's `widget`/`module` is one `module` block (`src` for a step's own module, `legacy_widget` for a FLOW_MODULES
 *   id); its `options` are the block's, its `selects` the selections it fills.
 * - An injected setup step's block collects its answer under the setup step's id, and a second block, `action via:
 *   action` with `input_from` that answer, is its own save (`writes.action`), run as the person when it is left.
 * - `each` (a step played once per row of a published read) → the module block's `each`; `when` → the step's `when`.
 * - `say` → the step's `agent.say`; `next`, `branches` and `$finish` are unchanged, with "the next step in order"
 *   written out (a target the variant left out goes on in order, as `nextStep` does on the server).
 * - The completion (its action, screen and lines) stays the experience's: guided experiences finish it
 *   (`/complete`), never the run; it is recorded in `metadata.completion`.
 *
 * Pure and deterministic: the same resolved experience gives the same flow (and `flowHash`), and nothing is written
 * back. The browser plays the same decoding (`FirstMateGuidedSetup.decode`, guided-setup.js); tests compare the two. A
 * change that would decode an experience differently is GUIDED_STEPS_V1_DECODER + 1.
 */
import { createHash } from "node:crypto";

export const GUIDED_STEPS_V1_DECODER = 1;
type Json = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** Copy (`{ key, text }`) or a plain string, as text. */
const words = (value: unknown) => typeof value === "string" ? value.trim() : text(object(value).text);
const copyOf = (value: unknown) => { const entry = object(value); return entry.key || entry.text !== undefined ? { ...(entry.key ? { key: text(entry.key) } : {}), text: String(entry.text ?? "") } : { text: words(value) }; };

function decodeNext(next: unknown, following: string | null, ids: Set<string>): unknown {
  const known = (to: unknown) => to === "$finish" || ids.has(text(to));
  if (next === undefined || next === null || next === "") return following;
  if (typeof next === "string") return next === "$finish" ? { branches: [], otherwise: "$finish" } : known(next) ? next : following;
  const value = object(next);
  const branches = array(value.branches).map(object).filter((branch) => known(branch.to)).map((branch) => ({ when: branch.when, to: text(branch.to) }));
  const otherwise = known(value.otherwise) ? text(value.otherwise) : following;
  return { branches, otherwise };
}

/** A resolved modal or agentic experience as a schema-2 flow. */
export function decodeGuidedSteps(resolved: unknown): Json {
  const experience = object(resolved);
  const steps = array(experience.steps).map(object);
  const ids = new Set(steps.map((step) => text(step.id)));
  const completion = object(experience.completion);
  return {
    schema_version: 2,
    name: words(experience.title).slice(0, 120) || text(experience.id),
    description: words(experience.description).slice(0, 1000),
    icon: "fa-wand-magic-sparkles",
    kind: "workflow",
    audience: "staff",
    style: { id: experience.kind === "agentic" ? "setup_agentic" : "setup_sheet", params: {} },
    start: text(steps[0]?.id),
    steps: steps.map((step, index) => {
      const setup = object(step.setup_step), widget = text(step.widget), stepId = text(step.id);
      const writes = object(setup.writes);
      const module: Json = {
        id: "module", kind: "module",
        ...(widget === "module" ? { src: text(step.module) } : { legacy_widget: widget }),
        ...(setup.id ? { key: text(setup.id) } : {}),
        selects: array(step.selects).map(text).filter(Boolean),
        options: object(step.options),
        required: step.required !== false,
        ...(step.skip_label ? { skip_label: copyOf(step.skip_label) } : {}),
        ...(step.each && typeof step.each === "object" ? { each: object(step.each) } : {}),
        ...(setup.id ? { setup_step: { id: text(setup.id), ...(Number.isInteger(setup.version) ? { version: setup.version } : {}), injected_for: text(setup.injected_for),
          ...(setup.skip_answer && typeof setup.skip_answer === "object" ? { skip_answer: object(setup.skip_answer) } : {}), ...(setup.answered ? { answered: true } : {}) } } : {})
      };
      const blocks: Json[] = [module];
      if (setup.id && text(writes.action)) blocks.push({ id: "save", kind: "action", via: "action", action: text(writes.action), target: "organization", input: {}, input_from: text(setup.id) });
      const say = array(step.say).map(words).filter(Boolean).slice(0, 6).map((line) => line.slice(0, 1000));
      return {
        id: stepId, title: words(step.title).slice(0, 200) || stepId,
        ...(words(step.subtitle) ? { subtitle: words(step.subtitle).slice(0, 400) } : {}),
        audience: ["staff"],
        ...(step.when !== undefined && step.when !== null ? { when: step.when } : {}),
        blocks,
        ...(say.length ? { agent: { say } } : {}),
        next: decodeNext(step.next, text(steps[index + 1]?.id) || null, ids)
      };
    }),
    outcomes: [],
    entry: {},
    metadata: {
      decoded_from: { key: "guided_steps", version: 1, decoder: GUIDED_STEPS_V1_DECODER },
      experience: text(experience.id),
      completion: { ...(object(completion.action).id ? { action: text(object(completion.action).id) } : {}), screen: text(completion.screen) || "pricebook" }
    }
  };
}

/** Canonical JSON (keys sorted), as flows/effects.ts `stableJson`, so both sides hash the same flow the same way. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter((key) => (value as Json)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stable((value as Json)[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}
/** The hash a run pins: sha256 of the decoded flow's canonical JSON. */
export function flowHash(flow: unknown) { return createHash("sha256").update(stable(flow)).digest("hex"); }
