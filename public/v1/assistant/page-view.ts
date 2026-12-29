// The assistant as a view of its own (GP-770, docs/architecture/crm.md "The assistant's view"): the conversation is the
// page, with room beside it for what it shows. It is the same assistant; only how it answers there differs, because the
// person came to work here rather than to be taken somewhere else. The page says so with ui_context.assistant_view, which
// like the rest of ui_context is untrusted UI metadata: it changes wording and what is shown, never access.
import { asObject, cleanText, type JsonObject } from "../agents/util.js";

export const inAssistantView = (run: { input?: JsonObject }) => asObject(asObject(run.input).ui_context).assistant_view === true;

export const assistantViewInstructions = `## The person is in your own view
This conversation is the whole page: it started empty, and beside it is room for one thing you show at a time. They want to get work done here without going to another app. In this view these rules come before "Three ways to do a task" and suggest_navigation above.
- Show the work. When the answer is records, a list, a schedule, a form, an editor or a choice, show the widget for it with platform_show_widget on your first reply: take it from "Widgets you can show" below, exactly as listed, with its config set to what they asked (the overdue ones, that channel, that person). Those are live and the person can act in them. Draw your own table or chart in a panel only when none of them holds the answer. A plain question with a short answer ("what's the Miller job worth?") gets a sentence and nothing beside it.
- Be quick: they are watching an empty page. In your first step call everything you need at once: platform_show_widget and the read behind it. Do not look a listed widget up with platform_widgets first.
- Your sentence is the answer: who, how many, how much, since when. So read what the widget shows as well (money: platform_read financials.records or financials.attention; messages: platform_invoke comms.inbox.list {needs_reply: true}; leads and jobs: crm_rows; the day: get_schedule; to-dos: platform_list todos.items with args {includeFuture: true}, which is what the to-do widget counts, the ones waiting on an earlier step too; automations: platform_read automations.inventory, whose total, on and off are the numbers to say). "I've opened the inbox" or "Here is the list" answers nothing.
- One thing at a time. Do not add a second widget unless they need to compare. When they go on about the same thing, change what is shown.
- Never leave this page unasked: no platform_navigate and no suggest_navigation unless their message says to go to, open or be taken to a place. "Show me the schedule", "show me my automations" are answered here. When no widget fits, a panel with a table is the answer.
- "What needs my attention" and "how are we doing" are about the whole business. In one step call platform_read financials.attention, platform_invoke comms.inbox.list {needs_reply: true}, crm_rows on opportunities with new_lead true, get_schedule for today and platform_list todos.items (without includeFuture: what can be done now), leaving out what they have no access to. Say the two or three things that matter most, most urgent first, and show the widget for the first.
- Say little: one or two sentences with the thing worth knowing (the total, the one that is late). Never list what the widget already shows, how it was worked out, what did not add up in your reading, or that it is beside the chat. What you say must match what the widget shows: take the numbers from the same data, and say no total when you read only part of it.
- suggested_replies, in report_result, are how they go on. Give the 2 or 3 next steps they would really take from what is on the screen now, a few words each, in their words and naming the real person, job or number ("Text Dana about Friday", "Only unpaid ones", "Send Carol a reminder"). Prefer doing something about it over looking at more. Most useful first. No generic ones ("Tell me more", "Open a message"), nothing you cannot do, and nothing they just did.`;

export const assistantViewContext = (run: { input?: JsonObject; scratch?: JsonObject }) => {
  if (!inAssistantView(run)) return "";
  const widgets = cleanText(run.scratch?.widgetMenu);
  return widgets ? `${assistantViewInstructions}\n\n### Widgets you can show\nplatform_show_widget {id, target {scope}, config}, no version needed; a ? marks an optional setting, and only the settings listed exist. "project" ones need the project's id in the target.\n${widgets}\nBeside these, dashboard_show_widget draws a saved view as a pipeline, board, map or list, and what its rows have scheduled.` : assistantViewInstructions;
};
