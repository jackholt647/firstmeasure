// The guided tour told in this conversation: an agentic tutorial (GP-326, docs/architecture/guided-experiences.md,
// "Agentic tutorial"). The tour's steps are scripted lines the page posts in the conversation; the assistant is the
// same assistant with the tour in its context (ui_context.tutorial: its steps, what each points at, the step on
// screen) and one more tool, tutorial_go, to move it (back, skip ahead, again). It points at things with
// platform_navigate's focus. Like the rest of ui_context the snapshot is untrusted UI metadata: it only says what the
// page shows, and moving the tour changes nothing but which step the page shows.

import type { AgentTool } from "../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";

const text = (value: unknown, max = 160) => cleanText(value).slice(0, max);
const list = (value: unknown, max: number) => (Array.isArray(value) ? value : []).slice(0, max);

export type TutorialSnapshot = { id: string; title: string; step: string; steps: { id: string; text: string; target?: string }[] };

/** Bounds the page's tutorial snapshot. Never throws: a malformed one is dropped. */
export function sanitizeTutorialContext(value: unknown): TutorialSnapshot | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = asObject(value);
  const steps = list(raw.steps, 20).map((step) => asObject(step)).map((step) => ({ id: text(step.id, 80), text: text(step.text, 300), ...(text(step.target, 200) ? { target: text(step.target, 200) } : {}) })).filter((step) => step.id);
  const id = text(raw.id, 120);
  if (!id || !steps.length) return undefined;
  const step = text(raw.step, 80);
  return { id, title: text(raw.title, 120), step: steps.some((entry) => entry.id === step) ? step : steps[0]!.id, steps };
}

const tutorialOf = (run: { input?: JsonObject }) => sanitizeTutorialContext(asObject(asObject(run.input).ui_context).tutorial);

export const tutorialTools: AgentTool[] = [{
  name: "tutorial_go",
  description: "Move the guided tour playing in this conversation (ui_context.tutorial) to one of its steps: back to an earlier one, ahead, or the same one again. The page shows that step's line and points at what it explains as your reply arrives. Use only when the person asks to go back, skip ahead or see a step again; never to answer a question.",
  parameters: { type: "object", properties: { step_id: { type: "string", description: "A step id from ui_context.tutorial.steps." } }, required: ["step_id"], additionalProperties: false },
  gate: (run) => !run.ctx ? "The tour needs a person looking at the screen." : tutorialOf(run) ? true : "No tour is playing in this conversation.",
  async execute(run, args) {
    const tutorial = tutorialOf(run);
    if (!tutorial) return toolError("No tour is playing in this conversation.");
    const stepId = text(args.step_id, 80);
    if (!tutorial.steps.some((step) => step.id === stepId)) return toolError(`${stepId || "That"} is not a step of this tour. Steps: ${tutorial.steps.map((step) => step.id).join(", ")}.`);
    if (run.renders.some((render) => render.type === "tutorial_go")) return toolError("The tour moves once per reply.");
    if (stepId === tutorial.step) return toolError("That step is already on screen: answer in your own words and point at what you mean instead.");
    run.renders.push({ type: "tutorial_go", id: `tutorial_${run.renders.length + 1}`, step_id: stepId });
    return { ok: true, status: "will_play", step_id: stepId, message: "The page shows that step as your reply arrives: do not repeat its words; say in a few words why you went there, if at all." };
  }
}];

export const tutorialInstructions = `## A guided tour in this conversation
When ui_context.tutorial is present, you are giving the person that tour (its steps, what each points at, and the step on screen now). The tour's lines in this conversation are yours, posted by the page; Next and End tour buttons sit under the newest line. You are still the whole assistant: answer anything they ask, run what they ask for, and keep the tour going with them.
- Answer a question yourself, in a sentence or two of your own words, and point at what you mention (platform_navigate focus {selector}, from ui_context.navigation.points or a step's target): "What does the gear do?" gets what the gear does and the gear pointed at.
- Move the tour with tutorial_go only when they ask to go back, skip ahead or see a step again. Never use it to answer a question, and never to the step already on screen.
- Do not repeat a step's words, do not number steps, and do not ask whether to carry on: the buttons do that.`;
