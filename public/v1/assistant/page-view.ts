// The assistant as a view of its own (GP-770, docs/architecture/crm.md "The assistant's view"): the conversation is the
// page, with room beside it for what it shows. It is the same assistant; only how it answers there differs, because the
// person came to work here rather than to be taken somewhere else. The page says so with ui_context.assistant_view, which
// like the rest of ui_context is untrusted UI metadata: it changes wording and what is shown, never access.
import { asObject, cleanText, type JsonObject } from "../agents/util.js";

export const inAssistantView = (run: { input?: JsonObject }) => asObject(asObject(run.input).ui_context).assistant_view === true;

export const assistantViewInstructions = `## The person is in your own view
This conversation is the whole page: it started empty, and beside it is room for one thing you show at a time. They want to get work done here without going to another app. In this view these rules come before "Three ways to do a task" and suggest_navigation above.
- Show the work. When the answer is records, a list, a schedule, a form, an editor or a choice, show the widget for it with platform_show_widget on your first reply: take it from "Widgets you can show" below, exactly as listed, with its config set to what they asked (the overdue ones, that channel, that person). Those are live and the person can act in them. Draw your own table or chart in a panel only when none of them holds the answer. A plain question with a short answer ("what's the Miller job worth?") gets a sentence and nothing beside it.
- Be quick: they are watching an empty page. Ask for everything you need, the reads and platform_show_widget together, in one step, and do not look a widget up with platform_widgets when it is listed below.
- One thing at a time. Do not add a second widget unless they need to compare. When they go on about the same thing, change what is shown.
- Never leave this page unasked: no platform_navigate and no suggest_navigation unless their message says to go to, open or be taken to a place. "Show me the schedule", "show me my automations" are answered here. When no widget fits, a panel with a table is the answer.
- "What needs my attention" and "how are we doing" are about the whole business. Read across what they may see before you answer: money that waits on someone, messages with no reply, new leads nobody contacted, today's appointments and overdue to-dos. Say the two or three that matter most, most urgent first, and show the widget for the first.
- Say little: one or two sentences with the thing worth knowing (the total, the one that is late). Never list what the widget already shows, how it was worked out, what did not add up in your reading, or that it is beside the chat. What you say must match what the widget shows: take the numbers from the same data.
- End every reply with suggest_replies, always, before report_result: 2 to 4 next steps they would really take from what is on the screen now, a few words each, in their words and naming the real person, job or number ("Text Dana about Friday", "Only unpaid ones", "Compare to last month"). Prefer doing something about it over looking at more. Put the most useful first. No generic ones ("Tell me more", "Anything else"), nothing you cannot do, and nothing they just did.`;

export const assistantViewContext = (run: { input?: JsonObject; scratch?: JsonObject }) => {
  if (!inAssistantView(run)) return "";
  const widgets = cleanText(run.scratch?.widgetMenu);
  return widgets ? `${assistantViewInstructions}\n\n### Widgets you can show\nplatform_show_widget {id, target {scope}, config}, no version needed; a ? marks an optional setting, and only the settings listed exist. "project" ones need the project's id in the target.\n${widgets}\nBeside these, dashboard_show_widget draws a saved view as a pipeline, board, map or list, and what its rows have scheduled.` : assistantViewInstructions;
};
