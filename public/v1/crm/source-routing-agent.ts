// The assistant's one tool for a source's routing popover (crm/source-routing.ts, docs/architecture/crm-overview.md
// "Routing by source"): it checks a draft of "what happens to a new lead from this source" and hands it to the
// popover as a render. It saves nothing: the person presses Save, which goes through the intake routing writer.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";

/** The render the popover applies: `{ type, source_id, draft, note? }`. */
export const SOURCE_ROUTING_DRAFT_RENDER = "source_routing_draft";

/** The popover open on the page says so in ui_context: `source_routing: { sr_source_id, sr_revision }`. */
const openSource = (run: AgentRun) => cleanText(asObject(asObject(run.input?.ui_context).source_routing).sr_source_id);

const thenSchema = { type: "object", properties: {
  entry: { type: "string", enum: ["scope", "unscoped"], description: "scope: start a pipeline; unscoped: arrive as a new lead with no pipeline." },
  template_id: { type: "string", description: "The pipeline (scope template id) to start." },
  stage_id: { type: "string", description: "Optional: the stage it enters at; the stages before it are skipped." }
}, required: ["entry"], additionalProperties: false };

export const sourceRoutingTools: AgentTool[] = [{
  name: "source_routing_fill",
  description: "Only while a lead source's routing popover is open (ui_context source_routing): fill it with what should happen to a new lead from that source, replacing what it shows. Send every branch in order (read the current ones from ui_context sr_branches, or the source's routing), each `when` in the one condition contract (all of its rules; use the fields ui_context sr_fields lists) and `then` a pipeline and optional entry stage; `default` is the source's own fallback, or null to use the organization's. Saves nothing: the person presses Save.",
  parameters: { type: "object", properties: {
    branches: { type: "array", maxItems: 20, items: { type: "object", properties: {
      rule_id: { type: "string", description: "Keep an existing rule's id when changing it." },
      title: { type: "string" }, description: { type: "string", description: "Plain English: what it does and why." },
      enabled: { type: "boolean" },
      when: { type: ["object", "null"], description: "{\"match\":\"all\",\"rules\":[{\"field\":\"form_submission.answers.roof_age\",\"operator\":\"greater_than\",\"value\":15}]}, or null for every lead from the source." },
      then: thenSchema
    }, required: ["then"], additionalProperties: false } },
    default: { type: ["object", "null"], properties: { then: thenSchema }, additionalProperties: false },
    split: { type: "boolean", description: "Needed to change a rule other sources also use: this source gets its own copy." },
    note: { type: "string", description: "Optional: one short line shown with the draft, e.g. what you assumed." }
  }, required: ["branches"], additionalProperties: false },
  permission: "manage_company_settings",
  publication: { effect: "read" },
  gate: (run) => openSource(run) ? true : "This is only for a lead source's routing popover.",
  async execute(run, args) {
    if (!run.ctx) return toolError("This needs a signed-in person.");
    const sourceId = openSource(run);
    if (!sourceId) return toolError("This is only for a lead source's routing popover.");
    const { sourceRoutingInputSchema, checkSourceRouting, readSourceRouting } = await import("./source-routing.js");
    const current = await readSourceRouting(run.ctx.orgId, sourceId);
    const parsed = sourceRoutingInputSchema.safeParse({ branches: args.branches, default: args.default ?? null, ...(args.split === true ? { split: true } : {}), expected_revision: current.revision });
    if (!parsed.success) return toolError(...parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
    const errors = await checkSourceRouting(run.ctx.orgId, parsed.data, sourceId);
    if (errors.length) return toolError(...errors);
    const shared = current.branches.filter((branch) => branch.shared === true).map((branch) => cleanText(branch.rule_id));
    const { expected_revision: _revision, ...draft } = parsed.data;
    run.renders.push({ type: SOURCE_ROUTING_DRAFT_RENDER, source_id: sourceId, draft: draft as unknown as JsonObject, ...(cleanText(args.note) ? { note: cleanText(args.note).slice(0, 200) } : {}) });
    return { ok: true, filled: true, branches: parsed.data.branches.length, shared_rules: shared,
      next: "Say in one or two short lines what you filled in, and that they press Save. If a shared rule changed, say Save gives this source its own copy." };
  }
}];
