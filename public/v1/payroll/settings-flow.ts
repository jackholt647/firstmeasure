import { agenticFlow, registerAgenticReopen } from "../flows/agentic.js";

// Payroll settings with the assistant beside them (docs/architecture/payroll-app.md, "Settings"): the flow
// `payroll_settings` (config library `flow_template/payroll_settings`), each person's own conversation. Opened again after
// its last request was finished, it offers its own opening line and suggestions once more, not "How can I help ...".
export const PAYROLL_SETTINGS_FLOW_ID = "payroll_settings";

registerAgenticReopen(PAYROLL_SETTINGS_FLOW_ID, async (ctx) => (await agenticFlow(ctx.orgId, PAYROLL_SETTINGS_FLOW_ID)).definition.agent?.opening?.at(-1) ?? null);
