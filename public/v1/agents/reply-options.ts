/**
 * Suggested replies (GP-553): the one `reply_options` render (GP-310) every agent offers taps with. A conversation with a
 * person gets SUGGEST_REPLIES_TOOL and its rule from the runtime (runtime.ts), whatever else the agent has, so a question
 * with a few answers always comes with them to tap. Agentic flows (agentic_flow_reply_options) and canned answers
 * (documents, invoices, calculations) push the same render with replyOptions.
 */
import type { AgentRun, AgentTool } from "./types.js";
import { cleanText } from "./util.js";

/** Each reply once, whatever its case or spacing (GP-590: a model offering "Sales team" twice). */
export function distinctReplies(replies: string[]) {
  const seen = new Set<string>();
  return replies.filter((entry) => {
    const key = cleanText(entry).toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The reply's suggested replies and the composer's placeholder (the `reply_options` render, GP-310). */
export function replyOptions(run: AgentRun, replies: string[], placeholder: string, options: { onRight?: boolean; title?: string; prompt?: string } = {}) {
  const earlier = run.renders.findIndex((render) => render.type === "reply_options");
  if (earlier >= 0) run.renders.splice(earlier, 1);
  // Replies a tool keeps under this reply (a changed document's Undo, documents/agent-turn.ts) stay last, within the four.
  const extra = (Array.isArray(run.scratch.extraReplies) ? run.scratch.extraReplies : []).map((entry) => cleanText(entry)).filter(Boolean);
  const suggested = distinctReplies([...distinctReplies(replies.map((entry) => entry.slice(0, 60))).filter((entry) => !extra.includes(entry)).slice(0, options.onRight ? 4 : 4 - extra.length), ...(options.onRight ? [] : extra)]).slice(0, 4);
  // `onRight`: the workspace shows them as options on the widget side instead of chips (GP-317); a tap still says them.
  run.renders.push({ type: "reply_options", ...(placeholder ? { composer_placeholder: placeholder.slice(0, 80) } : {}), ...(suggested.length ? { suggested_replies: suggested } : {}),
    ...(options.onRight && suggested.length ? { display: "widget", ...(options.title ? { title: options.title.slice(0, 40) } : {}), ...(options.prompt ? { prompt: options.prompt.slice(0, 200) } : {}) } : {}) });
}

export const SUGGEST_REPLIES_TOOL: AgentTool = {
  name: "suggest_replies",
  description: "Offer the person short answers to tap under your reply (just above the message box), for the question your reply asks. One tap sends it as their message. Call it whenever you ask them to choose between a few answers.",
  parameters: { type: "object", properties: {
    suggested_replies: { type: "array", items: { type: "string" }, description: "2 to 4 answers, a few words each, written as the person would say them (e.g. \"Contract value sold\", \"Cash collected\")." },
    placeholder: { type: "string", description: "Optional, at most 60 characters: the message box's placeholder saying what else they can type, e.g. \"Or tell me another way to count it...\"." }
  }, required: ["suggested_replies"], additionalProperties: false },
  execute(run, args) {
    const replies = (Array.isArray(args.suggested_replies) ? args.suggested_replies : []).map(cleanText).filter(Boolean);
    if (!replies.length) return { ok: false, errors: ["Give at least one reply."] };
    replyOptions(run, replies, cleanText(args.placeholder));
    return { ok: true, shown_with_your_reply: true };
  }
};

export const suggestRepliesInstructions = `## Suggested replies
Whenever your reply asks the person to choose between a few answers (which of two meanings, yes or no, which person, period or option, whether to save or add something), call suggest_replies before you finish, with those answers: 2 to 4, a few words each, as they would say them. Do it every time; they tap one instead of typing. Still write the question in your reply. Ask one such question at a time, the one that matters most first, so the replies answer it. Offer only people, roles, teams and records you looked up, never one you guessed. Skip it for open questions with no short answers (a name, an amount, a description); for photos, a date or time, a color or a project a picker widget is better.`;
