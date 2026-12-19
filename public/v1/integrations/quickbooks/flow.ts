import type { AgentRun, AgentTool } from "../../agents/types.js";
import { cleanText, toolError } from "../../agents/util.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { isCapabilityEnabled } from "../../platform/capabilities.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../../flows/agentic.js";
import { CAPABILITY } from "./connection.js";
import { customerArgs, recordArgs } from "./publication.js";
import { quickbooksSummary } from "./records.js";

// Settings › Connections › QuickBooks Online as an agentic workspace (docs/architecture/quickbooks.md, "The page"): the
// flow `quickbooks_connection` (config library `flow_template/quickbooks_connection`), the person's own conversation
// about the connection (subject `connection`, key `quickbooks`). Beside it are the same three widgets any conversation
// can show: `records`, `customers` and `settings`. This file says how the connection stands on every turn, opens the
// conversation from it, and lets the agent point a widget at exactly what it is talking about.

export const QUICKBOOKS_FLOW_ID = "quickbooks_connection";
const inFlow = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === QUICKBOOKS_FLOW_ID;

async function summary(ctx: PlatformAuthContext): Promise<any> {
  return (await isCapabilityEnabled(ctx.orgId, CAPABILITY)) ? quickbooksSummary(ctx) : { connected: false };
}

registerAgenticContext(QUICKBOOKS_FLOW_ID, async (ctx) => {
  const s = await summary(ctx);
  if (!s.connected) return "QuickBooks is not connected yet. The settings widget has the Connect button; the person signs in to Intuit themselves.";
  return `The QuickBooks connection now: ${JSON.stringify(s)}
Read with platform_read: provider quickbooks, export records or customers, target organization, and the filters as args. Point the widget beside the conversation at the same thing with quickbooks_show, so the person sees the records you mean.`;
});

const failedOf = (s: any) => Object.values(s.counts || {}).reduce((sum: number, c: any) => sum + Number(c?.failed || 0), 0);
async function greeting(ctx: PlatformAuthContext) {
  const s = await summary(ctx);
  if (!s.connected) return { content: "Connect your QuickBooks company beside me and I'll help you set up what goes to it. What would you like to know first?", suggested_replies: ["What gets sent?", "Will it duplicate my customers?"], composer_placeholder: "Ask about QuickBooks" };
  const failed = failedOf(s);
  if (!s.sending) return { content: `${s.company || "QuickBooks"} is connected, but nothing is being sent yet. ${s.missing_choices?.[0] || "Check the settings beside me, then start sending."}`, suggested_replies: ["Help me finish setup", "Match my customers first", "What gets sent?"], composer_placeholder: "Ask about QuickBooks" };
  if (failed) return { content: `${failed} ${failed === 1 ? "record didn't" : "records didn't"} go to QuickBooks. Want me to look at why?`, suggested_replies: ["Yes, what's wrong?", "Show everything that's synced", "Match my customers"], composer_placeholder: "Ask about an invoice, a customer or a payment" };
  return { content: `QuickBooks is up to date with ${s.company || "your company"}. Ask me about any invoice, payment or customer.`, suggested_replies: ["Which invoices are in QuickBooks?", "What hasn't been sent, and why?", "Match my customers"], composer_placeholder: "Ask about an invoice, a customer or a payment" };
}
registerAgenticOpening(QUICKBOOKS_FLOW_ID, async (ctx) => [await greeting(ctx)]);
// Opened again, it greets with how things stand now rather than repeating its last question.
registerAgenticDone(QUICKBOOKS_FLOW_ID, () => true);
registerAgenticReopen(QUICKBOOKS_FLOW_ID, (ctx) => greeting(ctx));

const WIDGETS = { records: recordArgs.properties, customers: customerArgs.properties, settings: {} } as const;
export const quickbooksTools: AgentTool[] = [{
  name: "quickbooks_show",
  description: "In the QuickBooks workspace only: show one of its widgets beside the conversation, filtered to exactly what you are talking about. view records (kind, state, text, project_id, contact_id, record_id, from, to), customers (state, text, contact_id) or settings. The filters are those of the published data quickbooks.records and quickbooks.customers; leaving one out clears it. In any other conversation use platform_show_widget with quickbooks.records, quickbooks.customers or quickbooks.settings and the same filters as its config.",
  parameters: { type: "object", additionalProperties: false, required: ["view"], properties: {
    view: { type: "string", enum: ["records", "customers", "settings"] },
    kind: recordArgs.properties.kind, state: { type: "string", enum: [...new Set([...recordArgs.properties.state.enum, ...customerArgs.properties.state.enum])] },
    text: { type: "string", maxLength: 80 }, project_id: { type: "string" }, contact_id: { type: "string" }, record_id: { type: "string" }, from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" },
  } },
  permission: "manage_company_settings",
  publication: { effect: "read" },
  gate: (run) => inFlow(run) ? true : "Use platform_show_widget with quickbooks.records, quickbooks.customers or quickbooks.settings here.",
  async execute(run, args) {
    const view = cleanText(args.view) as keyof typeof WIDGETS, allowed = WIDGETS[view] as Record<string, { enum?: string[] }> | undefined;
    if (!allowed) return toolError("Choose records, customers or settings.");
    const set: Record<string, string> = {};
    for (const [key, value] of Object.entries(args)) {
      if (key === "view" || !cleanText(value)) continue;
      if (!Object.hasOwn(allowed, key)) return toolError(`${view} cannot be filtered by ${key}.`);
      if (allowed[key]!.enum && !allowed[key]!.enum!.includes(cleanText(value))) return toolError(`${key} must be one of: ${allowed[key]!.enum!.join(", ")}.`);
      set[key] = cleanText(value);
    }
    pushWidgetRender(run, { widget: view, open: true, set: { filtered: "yes", ...set } });
    return { ok: true, shown: view, filters: set };
  },
}];
