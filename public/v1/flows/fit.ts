import { blockKind } from "./blocks/registry.js";
import { stepBlocks, type FlowDefinition } from "./contracts.js";
import type { FlowStyle } from "./styles.js";

/**
 * Style fit (docs/architecture/flows.md, "What a style offers and a block needs"): where a flow's blocks need more than a
 * style offers. These are warnings, never refusals: a run still plays in a style that warns and each block gets the
 * space there is. Used by the editor (beside the field each names) and the `flows_*` assistant tools.
 */
export type FitIssue = { path: string; style: string; message: string };

export function styleFitIssues(flow: FlowDefinition, style: FlowStyle): FitIssue[] {
  const issues: FitIssue[] = [];
  const name = style.label[1];
  const audiences = new Set(flow.steps.flatMap((step) => step.audience || [flow.audience]));
  for (const audience of audiences) if (!style.offers.audiences.includes(audience))
    issues.push({ path: "style", style: style.id, message: `${name} is not shown to ${audience === "public" ? "the public" : audience === "customer" ? "customers" : "staff"}.` });
  flow.steps.forEach((step, s) => {
    for (const { block, path } of stepBlocks(step)) {
      const kind = blockKind(block.kind);
      if (!kind) continue;
      const at = ["steps", s, ...path, "kind"].join("."), needs = kind.needs, what = `"${kind.title}"`;
      if (needs.width && needs.width > style.offers.width[1]) issues.push({ path: at, style: style.id, message: `${what} needs ${needs.width}px; ${name} is ${style.offers.width[1]}px wide.` });
      if (needs.fill && !style.offers.fill) issues.push({ path: at, style: style.id, message: `${what} fills the sheet; ${name} fits its content.` });
      if (needs.agent && !style.offers.agent) issues.push({ path: at, style: style.id, message: `${what} needs room for the assistant; ${name} has none.` });
      if (needs.deliverable && !style.offers.preview) issues.push({ path: at, style: style.id, message: `${what} needs the document's preview; ${name} has none.` });
    }
  });
  return issues;
}
