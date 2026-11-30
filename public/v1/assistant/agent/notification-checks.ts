// The notification check every tool makes when it promises to tell the person something or builds something that
// notifies them (GP-393): its answer says whether that reaches them (platform/notifications/reach.ts) and, when it does
// not, hands the agent the `notifications` sub-workflow (flows/agentic.ts, "Sub-workflows"): the default way we ask them
// to turn notifications on, which the agent runs as written, changes, or handles itself with notifications_turn_on.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../../agents/util.js";
import { agenticSubflow, agenticSubflowNotice, registerAgenticSubflow, startAgenticSubflow } from "../../flows/agentic.js";
import { notificationReach, turnOnNotification, type NotificationTarget } from "../../platform/notifications/reach.js";

/** The notification an assistant agent (a reminder) sends when it runs (agents.ts). */
export const ASSISTANT_AGENT_NOTE = { kind: "assistant", source: "assistant_agent", channel: "passive", push: true };
/** What a sub-workflow input names: a work event, or `assistant_agent` for a reminder. */
const targetOf = (input: JsonObject): NotificationTarget => cleanText(input.event) ? { event: cleanText(input.event) } : { note: ASSISTANT_AGENT_NOTE };

/**
 * A tool's notification check: whether it reaches the person and, when it does not, the sub-workflow to fold in. `about`
 * finishes "so I can let you know when ..." (e.g. "the signature comes through").
 */
export async function notificationCheck(run: AgentRun, target: { event?: string; reminder?: boolean }, about = "") {
  if (!run.ctx) return null;
  const input: JsonObject = { ...(target.event ? { event: target.event } : {}), ...(about ? { about } : {}) };
  const reach = await notificationReach(run.orgId, run.userId, run.branchId || "default", targetOf(input), run.ctx).catch(() => null);
  if (!reach) return null;
  const flow = reach.on ? null : await agenticSubflow(run, "notifications", input);
  return { notifications: { on: reach.on, in_app: reach.in_app, push: reach.push, phones: reach.push_devices, ...(reach.app ? {} : { app_off: true }) }, ...(flow ? { needs: [agenticSubflowNotice(flow)] } : {}) };
}

registerAgenticSubflow("notifications", async (run, input) => {
  if (!run.ctx) return null;
  const target = targetOf(input), reach = await notificationReach(run.orgId, run.userId, run.branchId || "default", target, run.ctx);
  if (reach.on || reach.not_allowed) return null;
  const about = cleanText(input.about) || (target.event ? `${reach.label.toLowerCase()} happens` : "it's time");
  if (!reach.app) return { id: "notifications", state: "app_off", why: "The Notifications app is off for the whole company, so nobody is told anything.",
    opening: `Notifications are turned off for your company, so I can't let you know when ${about}. Someone who manages your company settings can turn them on in Settings.`,
    steps: ["Say notifications are off for the whole company and who can turn them on (company settings).", "Go on with what you were doing; do not promise to let them know."],
    placeholder: "Or tell me what to do...", replies: [{ label: "Okay", answer: async () => ({ content: "Okay.", done: "app_off" }) }] };
  return { id: "notifications", state: "off", why: `The person's notifications for this are off, so they would not be told when ${about}.`,
    opening: `You'll just need to turn on your notifications so I can let you know when ${about}.`,
    steps: ["Say in one line that their notifications for this are off.", "Offer to turn them on (Turn them on / Not now).", "Turn them on with notifications_turn_on: in the app and by push on their phone.", "If they say not now, say they can turn them on any time in Settings, Notifications, and go on."],
    placeholder: "Or tell me what to do...",
    replies: [
      { label: "Turn them on", answer: async (turn) => {
        const after = await turnOnNotification(turn.orgId, turn.userId, turn.branchId || "default", target, turn.ctx).catch(() => null);
        if (!after?.on) return { content: "I couldn't turn them on from here: you can turn them on in Settings, Notifications.", done: "failed" };
        turn.changeLog.push(`Turned on your notifications for ${after.label.toLowerCase()}.`);
        return { content: `Done: your notifications are on, so I'll let you know.${after.push_devices ? "" : " You'll see it here in FirstMate; install the FirstMate app on your phone to get it there too."}`, done: "on" };
      } },
      { label: "Not now", answer: async () => ({ content: "Okay. You can turn them on any time in Settings, Notifications.", done: "skipped" }) }
    ] };
});

export const notificationCheckInstructions = `## Checks in tool answers (sub-workflows)
A tool's answer may carry \`needs\`: something its work needs that is not set up (their notifications, payments), each with why, a default opening line, suggested replies, placeholder and steps: the way we usually handle it. Fold it into the conversation in your next reply, in the order given: run it as written (agentic_subflow_start, with your own opening line when the default does not follow from what was just said), change it (your own suggested replies), or handle it yourself with your other tools (notifications_turn_on). Never drop one silently, and never promise to let them know about something while their notifications for it are off. A \`notifications\` field says whether they will be told: on means you can say "I'll let you know".`;

const ask = { effect: "read" as const };
export const notificationCheckTools: AgentTool[] = [
  {
    name: "agentic_subflow_start",
    description: "Run a sub-workflow a tool's answer handed you in `needs` (e.g. notifications, payments): its replies and placeholder go under your reply, and a tap on one is answered by the sub-workflow itself. Say its opening (default_opening, or your own line) in your reply. Pass input as the notice gave it.",
    parameters: { type: "object", properties: {
      subflow: { type: "string", description: "The notice's subflow, e.g. notifications or payments." },
      input: { type: "object", description: "The notice's input, as given (omit when it has none).", additionalProperties: true },
      opening: { type: "string", description: "Optional: your own opening line instead of the default, so it follows the conversation." },
      suggested_replies: { type: "array", items: { type: "string" }, description: "Optional: your own replies instead of the default ones (a tap on yours comes to you, not the sub-workflow)." }
    }, required: ["subflow"], additionalProperties: false },
    publication: ask,
    async execute(run, args) {
      const flow = await agenticSubflow(run, cleanText(args.subflow), asObject(args.input));
      if (!flow) return { ok: true, not_needed: true, note: "Nothing to set up: it is already done (or not available). Go on." };
      const say = startAgenticSubflow(run, flow, { opening: cleanText(args.opening), replies: (Array.isArray(args.suggested_replies) ? args.suggested_replies : []).map(cleanText).filter(Boolean) });
      return { ok: true, say, state: flow.state };
    }
  },
  {
    name: "notifications_check",
    description: "Whether the person would be told about something: a work event (e.g. document.signed: a document they sent is signed) or, with reminder, a reminder or agent you made for them. Answers on/off (in the app, by push, phones) and, when off, the notifications sub-workflow.",
    parameters: { type: "object", properties: { event: { type: "string", description: "A work event, e.g. document.signed." }, reminder: { type: "boolean" } }, additionalProperties: false },
    publication: ask,
    async execute(run, args) {
      const checked = await notificationCheck(run, { event: cleanText(args.event), reminder: args.reminder === true });
      return checked ? { ok: true, ...checked } : toolError("Notifications cannot be checked here.");
    }
  },
  {
    name: "notifications_turn_on",
    description: "Turn on the person's own notifications for a work event (e.g. document.signed), in the app and by push, after they say yes. It cannot turn on the Notifications app for the company.",
    parameters: { type: "object", properties: { event: { type: "string", description: "The work event, e.g. document.signed." } }, required: ["event"], additionalProperties: false },
    async execute(run, args) {
      if (!run.ctx) return toolError("A signed-in person is required.");
      const event = cleanText(args.event);
      if (!event) return toolError("Say which event.");
      const after = await turnOnNotification(run.orgId, run.userId, run.branchId || "default", { event }, run.ctx);
      if (!after.app) return toolError("Notifications are off for the whole company: someone who manages company settings turns them on.");
      if (after.not_allowed) return toolError("They may not see these, so they cannot be notified about them.");
      if (after.changed) run.changeLog.push(`Turned on your notifications for ${after.label.toLowerCase()}.`);
      return { ok: true, on: after.on, in_app: after.in_app, push: after.push, phones: after.push_devices };
    }
  }
];
