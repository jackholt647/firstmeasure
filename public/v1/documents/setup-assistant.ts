// The agentic documents setup (GP-317): `flow_template/documents_setup`, an agentic flow a new organization's first New
// document can launch instead of the guided documents setup (launch point `documents.setup`). The agent makes sure the
// company's type and work are known (setup steps as widgets, `agent.ensure`), asks how they write proposals, sets up
// their proposal template with this tool (the same `applyDocumentSetup` the guided setup's finish runs), then chains
// into Generate Proposal (`agent.next`) for the first proposal. The opening's answers are canned (GP-315).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { closeWidgetRender, pushNextRender, pushWidgetRender, registerAgenticFollowUps, registerAgenticPresets, replyOptions } from "../flows/agentic.js";
import { readCompanyProfile } from "../company-profile/profile.js";
import { applyDocumentSetup, readDocumentSetup } from "./setup.js";

export const DOCUMENTS_SETUP_FLOW_ID = "documents_setup";
const PERMISSION = "manage_company_settings";

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("documents_setup_user", "A signed-in user is required to set up documents.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("documents_setup_permission", "Setting up documents needs permission to manage company settings.");
  return run.ctx;
}

type ProposalAnswers = { presentation: "options" | "single"; customer_changes: "mix" | "pick" | "ask"; detail: "itemized" | "rough"; scope_write_up: boolean };
/** Makes or republishes the organization's own proposal template (tpl_setup_proposal) and its workflow, in its style. */
export async function setUpProposals(run: AgentRun, answers: ProposalAnswers, themeId = "") {
  const ctx = auth(run);
  const status = await readDocumentSetup(ctx.orgId);
  const theme = cleanText(themeId) && status.themes.some((entry) => entry.id === cleanText(themeId)) ? cleanText(themeId) : cleanText(status.default_theme_id) || cleanText(status.themes[0]?.id);
  const result = await applyDocumentSetup(userPublicationContext(ctx, { executionKind: "agent", mode: "command" }), ctx, { document_kind: "proposal", theme_id: theme, ...answers });
  run.changeLog.push("Set up your proposal template.");
  // The guided documents setup is done too: the first New document stops asking which setup to run (GP-324).
  try { await (await import("../guided-experiences/service.js")).markGuidedCompleted(ctx, "documents.setup", { document_kind: "proposal", via: "agentic" }); }
  catch (error) { console.warn("[documents-setup] the guided setup could not be marked done", error); }
  return { result, theme, themes: status.themes };
}

export const documentsSetupTools: AgentTool[] = [{
  name: "documents_setup_proposals",
  description: "Set up the organization's proposals (the agentic documents setup): makes their own proposal template, the default for New › Proposal, from how they write proposals. Ask first; call once you know. Then go on to their first proposal (agentic_flow_next).",
  parameters: { type: "object", properties: {
    presentation: { type: "string", enum: ["options", "single"], description: "options: good / better / best to choose from; single: one recommended estimate." },
    customer_changes: { type: "string", enum: ["mix", "pick", "ask"], description: "mix: the customer mixes and matches lines; pick: they pick one of the options; ask: they ask you for a new estimate." },
    detail: { type: "string", enum: ["itemized", "rough"], description: "itemized: every line priced; rough: a broad estimate from the main materials and measurements." },
    scope_write_up: { type: "boolean", description: "A written scope of work with photos before the price." },
    theme_id: { type: "string", description: "Optional: the style (from the document setup's themes). Default: the company's." }
  }, required: ["presentation", "detail"], additionalProperties: false },
  permission: PERMISSION,
  async execute(run, args) {
    try {
      const presentation = args.presentation === "options" ? "options" : "single";
      const changes = ["mix", "pick", "ask"].includes(cleanText(args.customer_changes)) ? cleanText(args.customer_changes) as ProposalAnswers["customer_changes"] : presentation === "options" ? "pick" : "ask";
      const { theme } = await setUpProposals(run, { presentation, customer_changes: changes, detail: args.detail === "rough" ? "rough" : "itemized", scope_write_up: args.scope_write_up === true }, cleanText(args.theme_id));
      return { ok: true, style: theme, next: "Go on to their first proposal with agentic_flow_next." };
    } catch (error) { return toolError(errorMessage(error)); }
  }
}];

export const documentsSetupInstructions = `## Documents setup
documents_setup_proposals sets up an organization's proposals (their own proposal template) from how they write them: whether they show options or one estimate, and line by line or broad. The agentic documents setup uses it before the first proposal.`;

/*
 * Canned answers: the opening asks how they present a proposal; a tap sets the proposals up at once (one estimate or
 * options, line by line) and moves on to the first proposal through the flow's `next`.
 */
const OPENING: Record<string, ProposalAnswers> = {
  "one estimate, line by line": { presentation: "single", customer_changes: "ask", detail: "itemized", scope_write_up: false },
  "good, better, best options": { presentation: "options", customer_changes: "pick", detail: "itemized", scope_write_up: false },
  "a broad estimate": { presentation: "single", customer_changes: "ask", detail: "rough", scope_write_up: false }
};
registerAgenticPresets(DOCUMENTS_SETUP_FLOW_ID, async (run, said) => {
  const answers = OPENING[said.toLowerCase()];
  if (!answers) return null;
  // The company's type comes first (the flow ensures it): until it is known, the model asks it with its widget.
  if (!cleanText((await readDocumentSetup(auth(run).orgId)).company_type)) return null;
  try { await setUpProposals(run, answers); }
  catch (error) {
    run.renders = []; run.changeLog = [];
    replyOptions(run, [], "Tell me how you write proposals...");
    return { content: `I couldn't set that up yet: ${errorMessage(error).replace(/\.$/, "")}.` };
  }
  await pushNextRender(run);
  return { content: "Done: your proposals are set up that way, and every new proposal starts from them. Now let's make your first one." };
});

/*
 * One question at a time (Jack, GP-317): the company's type, then its work, each asked with its widget; when the person
 * has finished one (its widget says the answer as their message), the agent says it got it and asks the next. A typed
 * answer instead goes to the model, which saves it with platform_invoke (company-profile.save) and goes on.
 */
const PROPOSAL_QUESTION = { replies: ["One estimate, line by line", "Good, better, best options", "A broad estimate"], placeholder: "Or tell me how you write proposals..." };
function widgetAsked(previous: JsonObject) {
  const renders = Array.isArray((previous.data as JsonObject | undefined)?.renders) ? (previous.data as JsonObject).renders as JsonObject[] : [];
  return cleanText(renders.filter((render) => render?.type === "agentic_widget").at(-1)?.widget);
}
registerAgenticFollowUps(DOCUMENTS_SETUP_FLOW_ID, async (run, _said, { previous }) => {
  const asked = widgetAsked(previous);
  if (asked !== "company_type" && asked !== "company_services") return null;
  const profile = await readCompanyProfile(auth(run).orgId);
  const answered = profile.answered as { type?: boolean; services?: boolean };
  if (asked === "company_type" && !answered.type) return null;
  if (asked === "company_services" && !answered.services) return null;
  const got = asked === "company_type"
    ? `Got it: you're ${/^[aeiou]/i.test(cleanText(profile.company_type_label)) ? "an" : "a"} ${cleanText(profile.company_type_label).toLowerCase() || "contractor"}.`
    : `Got it: ${(profile.services as { label: string }[]).map((entry) => entry.label.toLowerCase()).slice(0, 4).join(", ") || "noted"}.`;
  // The answered forms close as the next question comes (Jack: every earlier form, not only the last).
  closeWidgetRender(run, "company_type");
  if (asked === "company_type" && !answered.services) {
    pushWidgetRender(run, { widget: "company_services", open: true, inline: true });
    replyOptions(run, [], "Or type the work you do...");
    return { content: `${got}\n\nNext, what kinds of work do you do?` };
  }
  closeWidgetRender(run, "company_services");
  replyOptions(run, PROPOSAL_QUESTION.replies, PROPOSAL_QUESTION.placeholder, { onRight: true, title: "Proposals", prompt: "How do you present a proposal to a customer?" });
  return { content: `${got}\n\nNow, how do you present a proposal to a customer?` };
});
