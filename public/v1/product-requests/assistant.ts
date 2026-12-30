import { randomUUID } from "node:crypto";
import { MAX_PANELS_PER_TURN, panelEnvelope, panelsFrom } from "../agents/panels.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { DRAFT_ID, MAX_ATTACHMENTS, MAX_BODY, ownAttachments, requestTypes } from "./service.js";

/**
 * The assistant's one hand in requests to FirstMate (docs/architecture/product-requests.md, "The assistant"): it shows
 * the form filled in and the person sends it, or, when they clearly said to send it as it is, it runs the published
 * action itself. A draft id ties the two together: whichever way a draft is sent it is one request, and its form shows
 * as sent wherever it is drawn again.
 */
export const REQUEST_WIDGET = "product-requests.form";

/** The forms on the screen for one draft: more than one when its words were changed. */
function shownForms(run: AgentRun, draftId: string) {
  return asArray(asObject(run.input?.ui_context).displayed_widgets).map(asObject)
    .filter((entry) => asObject(entry.widget).id === REQUEST_WIDGET && asObject(asObject(entry.widget).config).draft_id === draftId);
}

/**
 * Whether the person said to send it, read on the server from their own message, never the model's word for it. A form
 * already on the screen needs only that; a request they have not seen needs them to say they do not want to see it.
 * Anything unclear shows the form: that costs them one press, sending what they did not check cannot be taken back.
 */
const plain = (value: string) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[‘’]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
const UNSEEN = /\b(just send|send (it|that|this) (as|now|right|straight|for)|as is|right away|straight away|without (me|show|check|look|ask)|no need|(don't|dont|do not|needn't) (need|have|want|show|ask)|and send it|solo (envia|manda)|(envia|manda)lo|tal cual|sin (mostrar|revisar|ver))/;
const HOLD = /\b(don't|dont|do not|not|never|before you|no lo) (yet )?(send|submit|envi|mand)/;
export function saidToSend(message: string, quote: string, shown: boolean) {
  const said = plain(message), words = plain(quote);
  return !!words && said.includes(words) && !HOLD.test(said) && (shown || UNSEEN.test(said));
}

/** "I have an idea for FirstMate" is not a request yet: without these words nothing is left of it. */
const FILLER = new Set("a about an and any ask can contact could do feedback firstmate for from have help how i i'd i'm idea ideas in is issue it like me my need of or please problem problems question questions report request requests send share some something submit suggest suggestion suggestions support team tell that the their them there this to us want we with would you your".split(" "));
const saysNothing = (text: string) => /[a-z]/.test(plain(text)) && plain(text).split(" ").every((word) => FILLER.has(word));

export const productRequestTools: AgentTool[] = [{
  name: "firstmate_request",
  description: "Write a request to FirstMate, the company that makes this software: an idea (something it should do), a problem (something in it is broken) or a question for its support team. Shows the person the form filled in, for them to check and send. Not for the company's own customers, homeowner feedback, to-dos, notes or rework on a report.",
  parameters: { type: "object", properties: {
    type: { type: "string", description: "idea, problem or question (product-requests.types lists them if this one is refused)." },
    text: { type: "string", description: "The request as the person would write it, in the first person and their language, in plain words, and only what they said or what happened here: never add a reason, a detail, a benefit or an expectation they did not give. One short sentence is enough when that is all they said. No ids, codes or error dumps. A customer's name, address and phone number stay out even when they said them: write \"a proposal\", \"a customer\"." },
    title: { type: "string", description: "Always in English, in sentence case: text \"las fotos salen borrosas\" has the title \"Blurry photos\". Two companies asking for the same thing should get the same title, so use FirstMate's word for the place (invoices, not bills; contacts, not customer list; calendar, not appointments or schedule) and stop at the thing itself, without why, how or for whom: \"QR code on invoices\", \"Contacts export to Excel\", \"Calendar shows the wrong day\" (also for appointments a day off), \"Photos page does not load\". No company, person or customer." },
    media_ids: { type: "array", items: { type: "string" }, maxItems: MAX_ATTACHMENTS, description: "Files the person attached in this conversation that show it." },
    draft_id: { type: "string", description: "Only for a form already shown: its config.draft_id in ui_context.displayed_widgets. To change it, give what changes, the new text in full. To send it as shown, give only draft_id and approval: it goes in the words they saw." },
    approval: { type: "string", description: "Sends it. Only when their latest message says they do not need to see it first (\"just send it\", \"send it as is\") or to send a form already shown: those words of theirs, quoted exactly. \"Send FirstMate this\" and \"tell FirstMate\" are not that: leave this out and the form is shown." }
  }, required: [], additionalProperties: false },
  gate: (run) => run.ctx && run.userId ? true : "A request is sent by a signed-in person.",
  async execute(run, args) {
    const given = cleanText(args.draft_id);
    if (given && !DRAFT_ID.test(given)) return toolError("draft_id is the config.draft_id of a form on the screen. Leave it out for a new request.");
    const draftId = given || randomUUID(), shown = given ? shownForms(run, given) : [], says = (key: string) => shown.some((entry) => asObject(entry.selection)[key] === true);
    if (says("sent")) return { ok: true, status: "already_sent", message: "That form was already sent. Something new to say is a new request, without draft_id." };
    if (says("edited")) return toolError("They changed the words in the form themselves, and you cannot see the change. Ask them to finish it there and press Send in it.");
    // Words changed in this very reply are not on their screen yet: what is there is the older form, not this one.
    const changed = given ? panelsFrom(run.renders).flatMap((panel) => asArray(panel.widgets)).some((entry) => asObject(asObject(asObject(entry).widget).config).draft_id === given) : false;
    if (changed) return { ok: true, status: "not_sent", message: "Not sent: they have not seen the new words. The form with them is under your reply and goes when they press Send in it: say so." };
    // What is given replaces what is shown, and the rest stays; without new words it is the form as they saw it.
    const seen = asObject(asObject(shown.at(-1)?.widget).config), from: JsonObject = { ...seen, ...args, text: cleanText(args.text) || seen.text };
    const type = cleanText(from.type).toLowerCase(), text = cleanText(from.text), title = cleanText(from.title).slice(0, 160);
    const types = requestTypes();
    if (!types.some((entry) => entry.id === type)) return toolError(`type is one of: ${types.map((entry) => `${entry.id} (${entry.description})`).join(" ")}`);
    if (!text) return toolError("Write the request in text.");
    if (saysNothing(text)) return toolError("It does not say what it is about yet. Ask them what it is, in one short sentence, and show no form.");
    if (text.length > MAX_BODY) return toolError(`Keep text under ${MAX_BODY} characters.`);
    const files = (value: unknown) => asArray(value).map(cleanText).filter(Boolean).slice(0, MAX_ATTACHMENTS), mediaIds = files(from.media_ids);
    const unseen = shown.length > 0 && (plain(text) !== plain(cleanText(seen.text)) || type !== seen.type || mediaIds.join() !== files(seen.media_ids).join());
    const ui = asObject(run.input?.ui_context);
    const context = { draft_id: draftId, ...Object.fromEntries(Object.entries(shown.length ? { app: seen.app, tab: seen.tab, screen: seen.screen, project_id: seen.project_id } : { app: ui.app, tab: ui.tab, screen: ui.app_label, project_id: ui.projectId }).map(([key, value]) => [key, cleanText(value).slice(0, 200)]).filter(([, value]) => value)) };
    const request = { type, text, ...(title ? { title } : {}), ...(mediaIds.length ? { media_ids: mediaIds } : {}) };
    const { authorizePanelWidget, invokePublishedAction } = await import("../agents/platform_tools.js");
    try {
      if (run.ctx) await ownAttachments(run.ctx, mediaIds);
      if (saidToSend(cleanText(run.scratch.userMessage), cleanText(args.approval), shown.length > 0 && !unseen)) {
        await invokePublishedAction(run, "product-requests.submit", { ...request, context: { place: "assistant", ...context } }, `request:${draftId}`);
        for (const form of shown) run.renders.push({ type: "widget_refresh", instance_id: cleanText(form.instance_id), widget: form.widget });
        run.changeLog.push("Sent a request to FirstMate.");
        return { ok: true, status: "sent", message: "FirstMate has it. Say it was sent, and nothing about what FirstMate will do or when." };
      }
      if (panelsFrom(run.renders).length >= MAX_PANELS_PER_TURN) return toolError("Display at most four panels per response.");
      const widget = await authorizePanelWidget(run, { id: REQUEST_WIDGET, version: "1", target: { scope: "organization", organizationId: run.orgId }, config: { ...request, ...context, drafted_at: new Date().toISOString() } });
      const panel = panelEnvelope({ title: widget.title }, [widget]);
      run.renders.push(panel);
      return { ok: true, status: "not_sent", panel_id: panel.id, message: "Not sent. The form is under your reply, filled in, and goes when they press Send in it: say so in one short sentence, without repeating the text." };
    } catch (error) { return toolError(errorMessage(error)); }
  }
}];

export const productRequestInstructions = `## Requests to FirstMate
FirstMate is the company that makes this software. firstmate_request writes it an idea, a problem or a question for the person and is how they reach its support team, billing questions included: never just tell them to contact support. Use it when they ask to tell FirstMate something, request a feature, report a bug or reach support. If they have not said what it is about ("how do I contact support", "I have feedback", "Send FirstMate an idea or a problem"), say they can send it from here and ask what it is, without a form.
- What FirstMate already does is not an idea. Before showing one, and when they only wish aloud, look for it (platform_search, platform_how_to_search; a problem or a question needs no search). If FirstMate does it, say where it is and show no form, even when they asked to tell FirstMate. If it only does something close and they asked to tell FirstMate, show the form in that same reply, without asking which they meant, and name the close thing in one sentence.
- Whenever you tell them something they asked for cannot be done in FirstMate, end that same reply with an offer to send it to FirstMate as an idea, also when another product does it. When something in FirstMate looks broken (a tool failed twice, or they say a screen is wrong and you cannot explain it), offer to report it. Wait for their yes. After a no, do not offer again in this conversation unless the subject is a different one. Something switched off for the company or not allowed for this person can be done: say who can turn it on, and make no offer.
- The form exists only after firstmate_request answered: call it before you say it is ready, and when it refuses, do what the refusal says or tell them it was not sent.
- What homeowners say about the company's work is Customer feedback, a message to a customer goes through Communications, and rework on a report is Request Support on that report.
- A form's selection on screen says sent once it was sent: then it is done, and is not sent again. product-requests.sent lists what was sent before. Never say what FirstMate will do, when, or where a request stands: you cannot see that.`;
