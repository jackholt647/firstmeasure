// Which slides somebody is shown (docs/architecture/presentation-visuals.md, "Slides kept back"). A slide is hidden for
// everybody (`page.hidden`), for one customer (the presentation's `hidden_slides`), or by its own rule (`page.when`, the
// one condition contract over the estimate and the project). Worked out from the layout each time it is read, so a choice
// can bring a slide or take one away. What a customer is sent leaves those slides out altogether, notes included; what we
// see says which they are and why.

import { stableStringify } from "../versions/patch.js";
import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { evaluateConditions, validateConditions, type ConditionContext } from "../../work/conditions.js";

export type KeptBackSlide = { id: string; why: "hidden" | "customer" | "rule" };
const pagesOf = (layout: unknown) => asArray(asObject(layout).pages).map(asObject);
/** A pop-up is a page too; it goes with the slides that open it (libraries/doc-present/firstmate-present-actions.js). */
export const isPopupPage = (page: JsonObject) => !!page.popup && typeof page.popup === "object";
const hasRule = (page: JsonObject) => Object.keys(asObject(page.when)).length > 0;

/**
 * What a slide's rule can ask about. `estimate.text` is every line's name, description and choice in one text, which is
 * what "only when the estimate has gutters" looks in; the rest is what the slides themselves show.
 */
export function slideConditionContext(input: { inputs: JsonObject; outputs: JsonObject; items?: unknown[] }): ConditionContext {
  const pricing = asObject(input.outputs.pricing), offered = asObject(input.outputs.offered), rows = asArray(pricing.rows).map(asObject);
  const chosen = [...asArray(offered.groups).map(asObject).flatMap((group) => asArray(group.options).map(asObject).filter((option) => option.selected === true)), ...asArray(offered.optional).map(asObject).filter((option) => option.selected === true)];
  // Lines nobody picked are in the rows too, marked; a rule is about what the customer is getting.
  const counted = rows.filter((row) => row.selected !== false && row.included !== false && row.condition_met !== false);
  const words = (row: JsonObject) => [row.name, row.display_name, row.title, row.label, row.description, row.variant_summary].map(cleanText).filter(Boolean);
  const names = [...new Set([...counted, ...chosen].flatMap((row) => [row.display_name, row.name, row.title, row.label].map(cleanText).filter(Boolean)))];
  return {
    estimate: {
      text: [...counted, ...chosen].flatMap(words).join(" \n ").toLowerCase(), items: names, count: counted.length,
      total_cents: Number(asObject(pricing.totals).total_cents ?? 0), payments: asArray(pricing.schedule).length, choices: asArray(offered.groups).length + asArray(offered.optional).length
    },
    customer: asObject(input.inputs.customer), project: asObject(input.inputs.project), measurements: asObject(input.inputs.measurements), inputs: input.inputs
  };
}

/** The slides that are not shown, and why. With none left, only the ones hidden on purpose stay away. */
export function keptBackSlides(layout: unknown, hiddenHere: unknown, context: ConditionContext): KeptBackSlide[] {
  const here = new Set(asArray(hiddenHere).map(cleanText)), slides = pagesOf(layout).filter((page) => !isPopupPage(page));
  const kept = slides.flatMap((page): KeptBackSlide[] => {
    const id = cleanText(page.id);
    if (page.hidden === true) return [{ id, why: "hidden" }];
    if (here.has(id)) return [{ id, why: "customer" }];
    return hasRule(page) && !evaluateConditions(page.when, context, { caseInsensitive: true, payloadFallback: false }) ? [{ id, why: "rule" }] : [];
  });
  return kept.length < slides.length ? kept : kept.filter((slide) => slide.why === "hidden").length < slides.length ? kept.filter((slide) => slide.why === "hidden") : [];
}

/**
 * The layout without them, as somebody outside gets it: no notes, no rules, no pop-up that only a left-out slide opens.
 * `metadata.slides_instead` says where a button that led to a left-out slide goes now: the next one that is there.
 */
export function layoutWithoutSlides(layout: JsonObject | null, kept: readonly KeptBackSlide[]): JsonObject | null {
  if (!layout || !asArray(layout.pages).length) return layout;
  const away = new Set(kept.map((slide) => slide.id)), pages = pagesOf(layout), slides = pages.filter((page) => !isPopupPage(page)), shown = slides.filter((page) => !away.has(cleanText(page.id)));
  const popups = pages.filter(isPopupPage), reached = new Set<string>();
  const reach = (page: JsonObject) => { const text = JSON.stringify(page.children ?? []); for (const popup of popups) { const id = cleanText(popup.id); if (!reached.has(id) && text.includes(JSON.stringify(id))) { reached.add(id); reach(popup); } } };
  shown.forEach(reach);
  const instead: JsonObject = {};
  slides.forEach((page, index) => { if (away.has(cleanText(page.id))) { const next = slides.slice(index + 1).find((entry) => !away.has(cleanText(entry.id))) || shown.at(-1); if (next) instead[cleanText(page.id)] = cleanText(next.id); } });
  const clean = ({ notes: _notes, when: _when, locked: _locked, hidden: _hidden, ...page }: JsonObject) => page;
  // A section that began on a left-out slide begins on the next one.
  let section: unknown;
  const named = new Map<string, unknown>();
  for (const page of slides) { if (page.section !== undefined) section = page.section; if (away.has(cleanText(page.id))) continue; if (section !== undefined) { named.set(cleanText(page.id), section); section = undefined; } }
  return {
    ...layout,
    pages: pages.filter((page) => isPopupPage(page) ? reached.has(cleanText(page.id)) : !away.has(cleanText(page.id))).map((page) => { const next = clean(page), name = named.get(cleanText(page.id)); if (name !== undefined) next.section = name; return next; }),
    ...(Object.keys(instead).length ? { metadata: { ...asObject(layout.metadata), slides_instead: instead } } : {})
  };
}

/** What is wrong with the slides' own fields, in words; empty when nothing is. Checked when a draft is saved. */
export function slideFieldProblems(layout: unknown): string[] {
  return pagesOf(layout).flatMap((page, index) => {
    const name = cleanText(page.name) || `Slide ${index + 1}`;
    return [
      ...(page.when === undefined || page.when === null ? [] : validateConditions(page.when, "the rule").map((problem) => `${name}: ${problem}`)),
      ...(page.section !== undefined && (typeof page.section !== "string" || page.section.length > 80) ? [`${name}: a section's name is a short text.`] : []),
      ...(["hidden", "locked"] as const).filter((field) => page[field] !== undefined && typeof page[field] !== "boolean").map((field) => `${name}: ${field} is true or false.`)
    ];
  });
}

// The store keeps fields in an order of its own, so the order says nothing.
const comparable = (page: JsonObject) => { const { section: _section, ...rest } = page; return stableStringify(rest); };
/** Locked slides somebody without the right to unlock would change, by name. Moving one, or naming its section, is not a change. */
export function lockedSlidesChanged(before: unknown, after: unknown): string[] {
  const now = new Map(pagesOf(after).map((page) => [cleanText(page.id), page]));
  return pagesOf(before).filter((page) => page.locked === true).filter((page) => { const next = now.get(cleanText(page.id)); return !next || (next.locked === true && comparable(next) !== comparable(page)); }).map((page) => cleanText(page.name) || cleanText(page.id));
}
