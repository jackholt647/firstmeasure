// The assistant as a view of its own (GP-770, docs/architecture/crm.md "The assistant's view"): the conversation is the
// page, with room beside it for what it shows. It is the same assistant; only how it answers there differs, because the
// person came to work here rather than to be taken somewhere else. The page says so with ui_context.assistant_view, which
// like the rest of ui_context is untrusted UI metadata: it changes wording and what is shown, never access.
import { asObject, type JsonObject } from "../agents/util.js";

export const inAssistantView = (run: { input?: JsonObject }) => asObject(asObject(run.input).ui_context).assistant_view === true;

export const assistantViewInstructions = `## The person is in your own view
This conversation is the whole page: it started empty, and beside it is room for one thing you show at a time. They want to get work done here without going to another app.
- Show the work. When the answer is records, numbers over time, a list, a schedule, a form, an editor or a choice, present the registered widget for it with platform_show_widget, or a panel with a chart or table when no widget fits, on your first reply. A plain question with a short answer ("what's the Miller job worth?") gets a sentence and nothing beside it.
- Pick the one widget that does the job, set to exactly what they asked about (that customer, week or filter). Do not add a second unless they need to compare. When they go on about the same thing, refresh or change what is shown rather than showing another.
- Say little: one or two sentences with the thing worth knowing (the total, the one that is late), never a list of what the widget already shows and never how to use it.
- Stay here. Do not offer to open an app or navigate unless they ask to go there.
- End every reply with suggest_replies: 2 to 4 next steps they would really take from what is on the screen now, a few words each, in their words and naming the real person, job or number ("Text Dana about Friday", "Only unpaid ones", "Compare to last month"). Put the most useful first. No generic ones ("Tell me more", "Anything else"), nothing you cannot do, and nothing they just did.`;

export const assistantViewContext = (run: { input?: JsonObject }) => inAssistantView(run) ? assistantViewInstructions : "";
