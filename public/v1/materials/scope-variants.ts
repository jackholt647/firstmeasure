import { z } from "zod";

/**
 * Scope-of-work variants (GP-298): an organization's measurement defaults (materials/measurement-defaults.ts) can vary
 * by a few answers about the job, "What kind of roof is this? Shingles / metal / shake / tile".
 *
 * - The default formula stays the one formula: with no workflow, or with every answer at its default, a job gets what
 *   it got before. Nothing here is set up by default.
 * - **Groups** are the categories the rules already name in `group` (Shingles, Dry-in, ...), tagged in plain English
 *   (`applies_when`: "Shake roofs, not shingle roofs") for people and the assistant, and with `when`, the answers the
 *   group needs, which the calculation evaluates. A category with no group entry, or one with no `when`, is on every
 *   job. Nothing names a roof type in code: questions, answers and groups are the organization's data.
 * - The **workflow** is the short form of questions asked before a job's lists are made, each with its options and a
 *   default. Off (`enabled: false`) it asks nothing and every job uses the defaults.
 * - A job's **answers** are kept on its work order (operations/measurement-operations.ts) and passed to the calculation,
 *   which applies only the groups they select.
 *
 * Which product hosts the form is not decided (the flow library, docs/architecture/flows.md, or the document setup
 * workflows). This file is the whole interface either needs: the form as plain data (`scopeForm`), the same questions
 * as a flow-library definition (`scopeFlowDefinition`), the answers made complete (`resolveScopeAnswers`) and which
 * groups they select (`scopeGroupApplies`, `describeScope`). A host asks the questions and passes the answers to
 * `operations.measurements.ensure { answers }`.
 */

const slug = z.string().trim().regex(/^[a-z][a-z0-9_]{0,59}$/, "Use lowercase letters, digits and _.");
/** One answer condition: the question's answer is one of `in`, and none of `not_in`. */
const answerConditionSchema = z.object({
  question: slug,
  in: z.array(slug).min(1).max(20).optional(),
  not_in: z.array(slug).min(1).max(20).optional()
}).strict().refine((condition) => !!condition.in || !!condition.not_in, { message: "Say which answers the group needs (in) or excludes (not_in)." });
export const scopeGroupSchema = z.object({
  /** The category, as the rules name it in `group` (and labor items in theirs): "Shake dry-in". */
  name: z.string().trim().min(1).max(80),
  /** In plain English, for people and the assistant: "Shake roofs only, instead of Dry-in." */
  applies_when: z.string().trim().max(300).default(""),
  /** Every condition must hold; none means every job. */
  when: z.array(answerConditionSchema).max(4).default([])
}).strict();
const optionSchema = z.object({ value: slug, label: z.string().trim().min(1).max(80) }).strict();
export const scopeQuestionSchema = z.object({
  key: slug,
  label: z.string().trim().min(1).max(200),
  help: z.string().trim().max(300).optional(),
  options: z.array(optionSchema).min(2).max(12),
  /** What a job that was never asked (or not yet) is taken to have answered. */
  default: slug
}).strict();
export const scopeWorkflowSchema = z.object({
  /** Off: nothing is asked and every job takes each question's default. */
  enabled: z.boolean().default(true),
  title: z.string().trim().min(1).max(120).default("Scope of work"),
  questions: z.array(scopeQuestionSchema).min(1).max(8)
}).strict();
export type ScopeGroup = z.infer<typeof scopeGroupSchema>;
export type ScopeQuestion = z.infer<typeof scopeQuestionSchema>;
export type ScopeWorkflow = z.infer<typeof scopeWorkflowSchema>;
export type ScopeAnswerCondition = z.infer<typeof answerConditionSchema>;
export type ScopeAnswers = Record<string, string>;
/** The part of the measurement defaults this reads. */
export type ScopeSettings = { groups?: ScopeGroup[]; workflow?: ScopeWorkflow };

const groupKey = (name: string) => name.trim().toLowerCase();
/** The group entry for a category, by name (case and spaces at the ends ignored). */
export function scopeGroup(settings: ScopeSettings, category: string | undefined) {
  const wanted = groupKey(category || "");
  return (settings.groups || []).find((group) => groupKey(group.name) === wanted);
}

/** Checks the questions and groups against each other. Returns the first problem as { message, path }, or null. */
export function checkScope(settings: ScopeSettings): { message: string; path: string } | null {
  const questions = new Map<string, ScopeQuestion>();
  for (const [index, question] of (settings.workflow?.questions || []).entries()) {
    const at = `workflow.questions.${index}`;
    if (questions.has(question.key)) return { message: `Two questions use the key ${question.key}.`, path: `${at}.key` };
    questions.set(question.key, question);
    const values = new Set<string>();
    for (const [optionIndex, option] of question.options.entries()) {
      if (values.has(option.value)) return { message: `${question.label}: the answer ${option.value} is offered twice.`, path: `${at}.options.${optionIndex}.value` };
      values.add(option.value);
    }
    if (!values.has(question.default)) return { message: `${question.label}: the default (${question.default}) is not one of its answers.`, path: `${at}.default` };
  }
  const names = new Set<string>();
  for (const [index, group] of (settings.groups || []).entries()) {
    const at = `groups.${index}`;
    if (names.has(groupKey(group.name))) return { message: `Two groups are called ${group.name}.`, path: `${at}.name` };
    names.add(groupKey(group.name));
    for (const [conditionIndex, condition] of group.when.entries()) {
      const question = questions.get(condition.question);
      if (!question) return { message: `${group.name} depends on the question ${condition.question}, which the workflow does not ask.`, path: `${at}.when.${conditionIndex}.question` };
      const offered = new Set(question.options.map((option) => option.value));
      const unknown = [...(condition.in || []), ...(condition.not_in || [])].find((value) => !offered.has(value));
      if (unknown) return { message: `${group.name}: ${unknown} is not an answer to "${question.label}".`, path: `${at}.when.${conditionIndex}` };
    }
  }
  return null;
}

/**
 * Every question's answer: what was given when it is one of the question's answers, else its default. Answers to
 * questions the workflow does not ask are dropped. With no workflow there is nothing to answer.
 */
export function resolveScopeAnswers(settings: ScopeSettings, given: unknown = {}): ScopeAnswers {
  const raw = given && typeof given === "object" && !Array.isArray(given) ? given as Record<string, unknown> : {};
  const answers: ScopeAnswers = {};
  for (const question of settings.workflow?.questions || []) {
    const value = typeof raw[question.key] === "string" ? String(raw[question.key]).trim() : "";
    answers[question.key] = question.options.some((option) => option.value === value) ? value : question.default;
  }
  return answers;
}
/** The answers a job given these, and only these, would differ by: none when every answer is its default. */
export function scopeAnswersChanged(settings: ScopeSettings, answers: ScopeAnswers) {
  return (settings.workflow?.questions || []).some((question) => (answers[question.key] ?? question.default) !== question.default);
}

/** Whether one condition holds for these (complete) answers. The calculation SOURCE holds the same test. */
const conditionHolds = (condition: ScopeAnswerCondition, answers: ScopeAnswers) => {
  const answer = answers[condition.question];
  return (!condition.in || condition.in.includes(answer!)) && (!condition.not_in || !condition.not_in.includes(answer!));
};
/** Whether a category is on for a job with these answers: no group entry, or every condition of its entry holds. */
export function scopeGroupApplies(settings: ScopeSettings, category: string | undefined, answers: ScopeAnswers) {
  const group = scopeGroup(settings, category);
  return !group || group.when.every((condition) => conditionHolds(condition, answers));
}
/** What a category's rules carry into the calculation: its conditions, or nothing when it is on for every job. */
export function scopeConditionsFor(settings: ScopeSettings, category: string | undefined): ScopeAnswerCondition[] {
  return scopeGroup(settings, category)?.when || [];
}

/** A condition in words: "Roof type is Shake", "Roof type is not Shake or Tile". */
export function scopeConditionText(settings: ScopeSettings, condition: ScopeAnswerCondition) {
  const question = settings.workflow?.questions.find((entry) => entry.key === condition.question);
  const name = question?.label.replace(/\?$/, "") || condition.question;
  const words = (values: string[]) => values.map((value) => question?.options.find((option) => option.value === value)?.label || value).join(" or ");
  return [condition.in ? `${name}: ${words(condition.in)}` : "", condition.not_in ? `${name}: not ${words(condition.not_in)}` : ""].filter(Boolean).join(", ");
}

/**
 * The form a host shows, as plain data: its title, whether it is asked at all, and each question with its answers and
 * default. Null when the organization has no workflow.
 */
export function scopeForm(settings: ScopeSettings) {
  const workflow = settings.workflow;
  if (!workflow) return null;
  return {
    title: workflow.title, ask: workflow.enabled,
    questions: workflow.questions.map((question) => ({ key: question.key, label: question.label, ...(question.help ? { help: question.help } : {}), options: question.options.map((option) => ({ ...option })), default: question.default }))
  };
}

/**
 * The same questions as a flow-library definition (flows/contracts.ts `flowDefinitionSchema`): one step of `select`
 * questions whose answer keys are the question keys, so a run's `answers` are this workflow's answers as they stand.
 * It is what the flow library would store if it hosts the form; nothing saves it yet.
 */
export function scopeFlowDefinition(settings: ScopeSettings) {
  const workflow = settings.workflow;
  if (!workflow) return null;
  return {
    name: workflow.title, description: "Asked before a job's materials, labor and equipment are made from its measurements.",
    icon: "fa-clipboard-question", color: "#2563eb", kind: "workflow" as const, audience: "staff" as const, start: "scope",
    steps: [{
      id: "scope", title: workflow.title, next: null,
      blocks: workflow.questions.map((question) => ({
        id: `q_${question.key}`, label: question.help || "", kind: "ask" as const, key: question.key, input: "select" as const, required: true, placeholder: "",
        options: question.options.map((option) => ({ id: option.value, label: option.label }))
      }))
    }],
    outcomes: [], entry: {},
    metadata: { created_from: "measurement_defaults.workflow", answers_to: "operations.measurements.ensure", defaults: resolveScopeAnswers(settings) }
  };
}

/** The questions, the answers and which groups they turn on, for the editor, the assistant and the work order. */
export function describeScope(settings: ScopeSettings, given: unknown = {}) {
  const answers = resolveScopeAnswers(settings, given);
  return {
    workflow: scopeForm(settings),
    answers: (settings.workflow?.questions || []).map((question) => ({ question: question.key, label: question.label, value: answers[question.key]!, answer: question.options.find((option) => option.value === answers[question.key])?.label || answers[question.key]!, is_default: answers[question.key] === question.default })),
    groups: (settings.groups || []).map((group) => ({ name: group.name, applies_when: group.applies_when, when: group.when.map((condition) => scopeConditionText(settings, condition)).join("; "), applies: scopeGroupApplies(settings, group.name, answers) }))
  };
}
