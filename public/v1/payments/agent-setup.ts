// The `payments` sub-workflow (GP-393, flows/agentic.ts "Sub-workflows"): when a flow is about to ask a customer to pay
// (a proposal sent with its link) and the company cannot take payments online yet, the agent offers to set them up,
// in words that fit where payment setup stands (paymentsSetupState): not started, or started and not finished. Setting up
// turns online processing on as the person (payments.setup.start, startPaymentsSetup) and shows the payments form, the
// partner's hosted application embedded full width (the `payments_setup` widget, when the flow has it; Settings,
// Payments otherwise). The person can skip it, or be reminded tomorrow (a one-time personal agent, with its own
// notification check). Waiting for approval, declined or unavailable is nothing to set up: the caller says so in a line.

import type { AgentRun } from "../agents/types.js";
import { cleanText, type JsonObject } from "../agents/util.js";
import { hasPermission } from "../platform/auth.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { parseAgenticSubject, registerAgenticSubflow, replyOptions, startAgenticSubflow, agenticSubflow, pushWidgetRender, type AgenticSubflow } from "../flows/agentic.js";
import { paymentsSetupState, startPaymentsSetup, type PaymentsSetupState } from "./setup.js";

export const PAYMENTS_WIDGET = "payments_setup";
/** What the payments form says into the conversation when the application is submitted (the widget's own message). */
export const PAYMENTS_SUBMITTED = "I submitted the payments application";
const SET_UP = "Set up payments", FINISH = "Finish setting up payments", SKIP = "Skip for now", REMIND = "Remind me tomorrow", DONE = "I'm done";

/** The line a flow says when payments are not something to set up now (waiting, declined); "" when there is nothing to say. */
export function paymentsNote(state: PaymentsSetupState, about = "it") {
  if (state === "waiting") return `It looks like your payments account hasn't been fully approved yet, so I'll send ${about} without the payment link for now.`;
  if (state === "declined") return `Your payments application wasn't approved, so ${about} goes without a payment link.`;
  return "";
}

/** Whether the conversation's flow has the payments form as a widget (its config names it). */
async function flowHasWidget(run: AgentRun, widget: string) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed || !run.ctx) return false;
  const { readFlow } = await import("../flows/service.js");
  const flow = await readFlow(run.ctx.orgId, parsed.flowId).catch(() => null);
  return !!flow?.definition.agent?.widgets.some((entry) => entry.id === widget);
}

/** Tomorrow at 9 in the morning, in the company's time zone, as create_agent's `at`. */
async function tomorrowMorning(run: AgentRun) {
  const { resolveOrganizationTimezone } = await import("../platform/timezone.js");
  const zone = await resolveOrganizationTimezone(run.orgId, run.branchId || "default").catch(() => "UTC");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return `${next.toISOString().slice(0, 10)}T09:00`;
}

/** A one-time reminder tomorrow morning (a personal agent, assistant/agent/agents.ts) and whether it reaches them. */
export async function remindTomorrow(run: AgentRun, what: string, instructions: string) {
  const { assistantAgentTools } = await import("../assistant/agent/agents.js");
  const create = assistantAgentTools.find((entry) => entry.name === "create_agent");
  if (!create) throw new Error("Reminders are not available here.");
  const made = await create.execute(run, { title: `${what} Reminder`.slice(0, 40), summary: `Reminds you tomorrow morning to ${what.toLowerCase()}.`, instructions, at: await tomorrowMorning(run) }, `reminder:${what}`) as JsonObject;
  if (made.ok !== true) throw new Error(cleanText(made.error) || "The reminder could not be made.");
  return made;
}

async function submittedOutcome(run: AgentRun) {
  const { state } = await paymentsSetupState(run.orgId);
  if (state === "ready") return { content: "You're all set up: customers can pay right from the link.", done: "ready" };
  if (state === "waiting") return { content: "Thanks, it's submitted. Our partner reviews it, usually within a day or two, so I'll send this one without the payment link for now.", done: "submitted" };
  return null;
}

registerAgenticSubflow("payments", async (run, input): Promise<AgenticSubflow | null> => {
  if (!run.ctx || !hasPermission(run.ctx, "manage_company_settings")) return null;
  const { state } = await paymentsSetupState(run.orgId);
  const about = cleanText(input.about) || "it", form = cleanText(input.stage) === "form";
  const skip = { label: SKIP, answer: async () => ({ content: "Great.", done: "skipped" }) };
  // The form is open: they say when they are done, or skip it. In any state (GP-396): once it is submitted, the state is
  // waiting (or ready), and "I'm done" is exactly when it must still answer. Not submitted yet: say so, and offer both again.
  if (form) {
    const flow: AgenticSubflow = { id: "payments", state, input, why: "The payments form is open.", opening: "Fill out the form, submit it, and tell me when you're done.", steps: [], placeholder: "Or ask me anything about it...",
      replies: [{ label: DONE, answer: async (turn) => {
        const outcome = await submittedOutcome(turn);
        if (outcome) return outcome;
        startAgenticSubflow(turn, flow);
        return { content: "It doesn't look submitted yet. Finish the form and submit it, or skip it for now." };
      } }, skip] };
    return flow;
  }
  if (state !== "not_started" && state !== "started") return null;
  const start = (turn: AgentRun) => startPaymentsForm(turn, input);
  const remind = { label: REMIND, answer: async (turn: AgentRun) => {
    const made = await remindTomorrow(turn, "Set Up Payments", "Remind the person, in one or two friendly sentences, to finish setting up payments so customers can pay proposals and invoices online, and say they can do it in Settings, Payments or by asking you.");
    const reaches = (made.notifications as JsonObject | undefined)?.on !== false;
    return { content: `Okay, I'll remind you tomorrow morning to set up payments.${reaches ? "" : " Your notifications are off, though, so you'll only see it here: turn them on in Settings, Notifications to get it on your phone."} For now I'll send ${about} without the payment link.`, done: "reminded" };
  } };
  return state === "started"
    ? { id: "payments", state, input, why: "Payment setup was started and not finished, so customers cannot pay online yet.",
      opening: `I see you already started setting up payments, but it's not finished. If you want them to be able to pay ${about}, let's finish that real quick.`,
      steps: ["Say setup was started and not finished, and that finishing it lets the customer pay from the link.", `Finish it: the payments form (${PAYMENTS_WIDGET}) where they complete the partner's application.`, "Or skip for now (it goes without a payment link), or remind them tomorrow."],
      placeholder: "Or tell me what you'd like to do...", replies: [{ label: FINISH, answer: start }, skip, remind] }
    : { id: "payments", state, input, why: "Payments are not set up, so customers cannot pay online.",
      opening: `Now, we can make it so the customer can pay ${about} directly when I send it to them, but we'll need to set up payments.`,
      steps: ["Offer to set up payments so the customer can pay from the link.", `Set them up: the payments form (${PAYMENTS_WIDGET}), the partner's application, full width: fill it out, submit it, add a bank account.`, "Or skip for now (it goes without a payment link), or remind them tomorrow (a reminder for tomorrow morning)."],
      placeholder: "Or tell me what you'd like to do...", replies: [{ label: SET_UP, answer: start }, skip, remind] };
});

/** Set up (or finish): online processing on as the person, then the payments form with its replies, else Settings, Payments. */
async function startPaymentsForm(turn: AgentRun, input: JsonObject) {
  await startPaymentsSetup(userPublicationContext(turn.ctx!, { executionKind: "agent", mode: "command" }));
  turn.changeLog.push("Started your payment setup.");
  if (!(await flowHasWidget(turn, PAYMENTS_WIDGET))) return { content: "Great. Open Settings, Payments, and fill out the application there; tell me when you're done.", done: "settings" };
  const next = await agenticSubflow(turn, "payments", { ...input, stage: "form" });
  if (next) startAgenticSubflow(turn, next); else replyOptions(turn, [DONE, SKIP], "Or ask me anything about it...");
  pushWidgetRender(turn, { widget: PAYMENTS_WIDGET, open: true });
  return { content: "Great, let me load up the payments form. This is the setup for payments through our partner: fill out the form, submit it, add your bank account, and we'll go from there." };
}
/**
 * Payment setup asked for in words in a flow that has the payments form (GP-396: "let's finish setting up payments"):
 * the form opens with its replies, as the tapped reply does. Null when this flow has no form or they may not set it up.
 */
export async function openPaymentsForm(run: AgentRun, about = "this proposal") {
  if (!run.ctx || !hasPermission(run.ctx, "manage_company_settings") || !(await flowHasWidget(run, PAYMENTS_WIDGET))) return null;
  const { state } = await paymentsSetupState(run.orgId);
  if (state === "ready") return { content: "Payments are already set up: customers can pay right from the link." };
  if (state !== "not_started" && state !== "started") return { content: paymentsNote(state, about) || "Payments can't be set up here right now." };
  return startPaymentsForm(run, { about });
}

/** After the form says it was submitted (its own message): where it stands now, said as the sub-workflow's end. */
export async function paymentsSubmitted(run: AgentRun) {
  return (await submittedOutcome(run)) || { content: "Thanks. It doesn't look submitted yet on our side; once it is, our partner reviews it. I'll send this one without the payment link for now.", done: "pending" };
}
