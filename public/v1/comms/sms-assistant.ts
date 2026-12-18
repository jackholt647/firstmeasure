// Business texting in the shared FirstMate assistant (GP-676; docs/architecture/guided-experiences.md, "Texting setup").
// There is no texting agent: these tools are the assistant's everywhere, and the agentic SMS setup
// (flow_template/sms_setup) is the assistant in a conversation that walks through carrier registration (10DLC), the
// number and the plan one small piece at a time, with its widgets beside it (libraries/flows/agentic-sms-widgets.js).
// Every write goes through the same saver as the widgets (comms/sms-setup.ts). What charges the company or speaks for it
// to the carriers (the tax ID, agreeing, submitting, reserving a number, buying a plan, the identity code) is the
// person's own tap in a widget: there is no tool for it, so no wording can make the agent do it.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { invokeAction } from "../platform/publication/actions.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticDone, registerAgenticFollowUps, registerAgenticOpening, registerAgenticPresets, registerAgenticReopen, replyOptions } from "../flows/agentic.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { SMS_WIDGET, smsQuestion, smsTap } from "./sms-questions.js";
import { smsSetupFields, smsSetupStatus, type SmsPiece, type SmsSetupStatus } from "./sms-setup.js";

export const SMS_SETUP_FLOW_ID = "sms_setup";
const MANAGE = "manage_company_settings";

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("sms_user", "A signed-in user is required to set up texting.");
  return run.ctx;
}
const inSetup = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === SMS_SETUP_FLOW_ID;

const PIECE_OF: Record<string, SmsPiece> = {
  business_type: "business", legal_name: "business", stock_symbol: "business", stock_exchange: "business", investor_email: "business",
  brand_name: "brand", industry: "brand", website: "brand", policy_pages: "brand", privacy_url: "brand", terms_url: "brand",
  first_name: "contact", last_name: "contact", email: "contact", phone: "contact", mobile_phone: "contact",
  street: "address", address2: "address", city: "address", state: "address", postal_code: "address",
  purposes: "program", opt_in_methods: "consent", opt_in_url: "consent", keyword_url: "consent"
};
const WORDING = ["description", "message_flow", "disclosure", "samples", "standard_wording"];

function tool(name: string, description: string, parameters: JsonObject, effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name, description, parameters, permission: MANAGE,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) {
      try {
        if (!(await can(auth(run), "apps.comms").catch(() => false))) return toolError("Communications is not on for this company, so texting can’t be set up.");
        return await execute(run, args, key);
      } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}

/** Saves answers as the person, through the same action as the widgets. */
async function saved(run: AgentRun, answers: JsonObject, key = "") {
  const ctx = auth(run);
  const result = await invokeAction(userPublicationContext(ctx, { mode: "command", executionKind: "agent" }), { action: "comms.sms_setup.save", target: { scope: "organization", organizationId: ctx.orgId } }, answers,
    { idempotencyKey: `assistant:comms.sms_setup.save:${key}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}` }) as { value?: unknown };
  return asObject(result?.value ?? result) as unknown as SmsSetupStatus;
}
const PIECE_WORDS = (status: SmsSetupStatus) => status.pieces.map((piece) => ({ piece: piece.id, label: piece.label, state: piece.state, ...(piece.missing.length ? { still_needs: piece.missing } : {}) }));
/** The setup as the agent reads it: plain answers and what is left. */
function told(status: SmsSetupStatus) {
  return {
    texting_on: status.on, registration: status.state, simulated: status.simulated, next_piece: status.next || "none", pieces: PIECE_WORDS(status),
    answers: Object.fromEntries(Object.entries(status.values).filter(([, value]) => Array.isArray(value) ? value.length : value !== "")), filled_from_company_settings: status.from_company,
    number: status.number, plan: status.plan ? { current: status.plan.current?.name || null, for_sale: status.plan.plans.map((plan) => ({ name: plan.name, per_month: plan.price, what: plan.description })), person_can_buy: status.plan.can_manage } : null,
    review: status.review
  };
}

const empty = { type: "object", properties: {}, additionalProperties: false };
export const smsSetupTools: AgentTool[] = [
  tool("sms_setup_read", "The company's business texting setup as it stands (carrier registration, also called 10DLC or A2P): each piece with what it still needs, the answers so far (those filled in from company settings are named and not confirmed yet), the texting number, the plan and where the carriers' review stands. Read it before changing anything you have not read in this conversation, and again when they ask whether they are approved.", empty, "read",
    async (run) => ({ ok: true, ...told(await smsSetupStatus(auth(run))) })),

  tool("sms_setup_save", "Save answers for the business texting setup, as soon as the person gives or confirms them. Only what is given changes; FirstMate writes the program's wording (description, consent wording, example texts) again for the new answers, except lines the business wrote itself. When they confirm something filled in from company settings, save those same values. It cannot take the tax ID (EIN): that is typed only in the business widget. It cannot agree, submit, reserve a number or buy a plan: the person taps those.", zodToJsonSchema(z.object(smsSetupFields).strict(), { $refStrategy: "none" }) as JsonObject, "write",
    async (run, args, key) => {
      const ctx = auth(run);
      if (/\b\d{2}-?\d{7}\b/.test([args.legal_name, args.description, args.message_flow].map(cleanText).join(" "))) return toolError("That looks like a tax ID. Never save one here: ask them to type it in the business widget.");
      const status = await saved(run, args, key);
      const next = SMS_WIDGET[status.next as SmsPiece] || "";
      let shown = "";
      if (inSetup(run)) {
        // The next piece opens by itself, and only that one: a phone draws each in the conversation. Wording they changed
        // stays in view (they are reading it), and so does the last piece when nothing is left.
        const named = Object.keys(args).map((name) => WORDING.includes(name) ? "sms_wording" : SMS_WIDGET[PIECE_OF[name] as SmsPiece]).filter(Boolean).at(-1) || "";
        shown = named === "sms_wording" ? named : next || named;
        // Saved twice in one turn: the piece opened by the first save gives way to the one after it.
        run.renders = run.renders.filter((render) => !(render.type === "agentic_widget" && asObject(render.set).saved));
        if (shown) pushWidgetRender(run, { widget: shown, open: true, set: { saved: true } });
      } else run.changeLog.push("Saved your texting registration.");
      return { ok: true, pieces: PIECE_WORDS(status), next_piece: status.next || "none", ...(shown ? { now_on_screen: shown } : next ? { show_next: next } : {}) };
    }),

  tool("sms_numbers_find", "Look for texting numbers in an area code (3 digits) the company could pick, and show them beside the conversation. Looking is free and reserves nothing: the person picks one and taps Reserve. Know the area code for a city they name (Austin is 512).", {
    type: "object", properties: { area_code: { type: "string", description: "3 digits, e.g. 512." } }, required: ["area_code"], additionalProperties: false
  }, "read", async (run, args) => {
    const ctx = auth(run), { searchSmsNumbers } = await import("../messaging/api.js");
    const found = await searchSmsNumbers(ctx.orgId, args.area_code);
    if (inSetup(run)) pushWidgetRender(run, { widget: "sms_number", open: true, set: { area_code: found.area_code } });
    return { ok: true, area_code: found.area_code, simulated: found.mock, found: found.numbers.length, numbers: found.numbers.slice(0, 8).map((entry) => { const number = asObject(entry); return { number: cleanText(number.display_number || number.phone_number), place: [cleanText(number.locality), cleanText(number.region)].filter(Boolean).join(", "), ...(cleanText(number.monthly_cost) ? { monthly_cost: cleanText(number.monthly_cost) } : {}) }; }),
      ...(found.numbers.length ? {} : { tell_them: "No numbers there right now. Offer a nearby area code." }) };
  })
];

export const smsSetupInstructions = `## Business texting (carrier registration)
Before a company can text its customers, US phone carriers must approve it: this is carrier registration, also called 10DLC or A2P. sms_setup_read says where it stands (nothing started, a draft, with the carriers, approved or turned down), what each piece still needs, the number and the plan; sms_setup_save saves their answers; sms_numbers_find looks for numbers in an area code. To set it up, open the flow sms_setup with agentic_flow_start: its widgets take what only the person can give (the tax ID, agreeing, submitting, reserving a number, paying). Never ask for a tax ID or Social Security number in the conversation, and never say texts will be approved: the carriers decide, usually within a few days.`;

/** What the setup's conversation knows each turn: the registration as it stands. */
registerAgenticContext(SMS_SETUP_FLOW_ID, async (ctx) => {
  if (!hasPermission(ctx, MANAGE)) return "## Texting\n- This person may not change company settings, so they cannot register the business. Say so in one sentence and that someone who manages company settings can; ask nothing else.";
  const status = await smsSetupStatus(ctx).catch(() => null);
  if (!status) return "";
  const state = { none: "nothing is saved yet", draft: "a draft, not submitted", attention: "the carriers turned it down or it needs a fix", submitted: "with the carriers, waiting for approval", approved: "approved" }[status.state];
  const answers = Object.entries(status.values).filter(([, value]) => Array.isArray(value) ? value.length : value !== "" && value !== false).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(" | ") : value}`);
  return [
    "## The texting setup as it stands now",
    `- Registration: ${state}.${status.simulated ? " This company's registration is simulated (a test company): nothing reaches a real carrier. Mention it only if they ask." : ""}`,
    ...status.pieces.map((piece) => `- ${piece.label} (${SMS_WIDGET[piece.id]}): ${piece.state === "done" ? "done" : piece.state === "confirm" ? "filled in, NOT confirmed by them yet" : `needs ${piece.missing.join("; ")}`}`),
    `- Next piece: ${status.next ? SMS_WIDGET[status.next as SmsPiece] : "none, it is with the carriers"}.`,
    `- Plan: ${!status.plan ? "nothing to buy for this company, never mention one" : status.plan.current ? `on ${status.plan.current.name}` : `none yet; for sale: ${status.plan.plans.map((plan) => `${plan.name} ${plan.price} a month`).join(", ")}${status.plan.can_manage ? "" : " (this person may not buy it: someone who manages billing can)"}`}.`,
    ...(status.review.trouble ? [`- What went wrong: ${{ suspended: "the carriers suspended it; it can only be checked again", business: "the business check failed, most often because the legal name and tax ID do not match the IRS record: go over the business piece, then submit again", appeal: "the carriers turned the texting program down; they can ask for another review, free, saying what was corrected (sms_status)", replace: "the carriers turned the texting program down for good; a corrected one can be sent, which the carriers charge for (sms_status)", retry: "sending it did not finish: check the details and submit again" }[status.review.trouble.kind]}.`] : []),
    ...(status.review.code.needed ? [`- The carriers texted a code to prove who they are: show sms_code${status.review.code.requested ? "" : " (not sent yet: they tap Send code)"}.`] : []),
    answers.length ? `- Answers so far (tax ID: ${status.values.tax_id_last4 ? "given" : "not given"}):\n${answers.filter((line) => !line.startsWith("tax_id")).map((line) => `  ${line}`).join("\n")}` : "",
    status.from_company.length ? `- From company settings, not said by them: ${status.from_company.join(", ")}.` : ""
  ].filter(Boolean).join("\n");
});

/** Opened on a registration already begun, it starts from where that is, never from the first question again. */
registerAgenticOpening(SMS_SETUP_FLOW_ID, async (ctx, _subject, lines): Promise<Opening[]> => {
  if (!hasPermission(ctx, MANAGE)) return [{ content: "Setting up texting registers your business with the phone carriers, so it needs someone who manages company settings. Ask them to open this." }];
  const status = await smsSetupStatus(ctx);
  const first = openingFor(status);
  return first ? [first] : lines;
});
registerAgenticReopen(SMS_SETUP_FLOW_ID, async (ctx) => openingFor(await smsSetupStatus(ctx)));
registerAgenticDone(SMS_SETUP_FLOW_ID, async (ctx) => ["submitted", "approved"].includes((await smsSetupStatus(ctx)).state));

/** What to say first for a registration as it stands; null for one not begun (the flow's own opening). */
type Opening = { content: string; widgets?: string[]; suggested_replies?: string[]; composer_placeholder?: string };
export function openingFor(status: SmsSetupStatus): Opening | null {
  if (status.state === "approved") return { content: "Your business is approved to text. What would you like to look at?", widgets: ["sms_status"], suggested_replies: [...(status.number.can_add ? ["Add another number"] : []), ...(status.plan && !status.plan.current ? ["Choose a plan"] : [])], composer_placeholder: "Ask anything about texting..." };
  if (status.review.code.needed) return { content: "One more thing from you: the carriers want to check it’s really you. I’ll text a code to your mobile, and you type it here.", widgets: ["sms_code"], composer_placeholder: "Or ask me something..." };
  if (status.state === "submitted") return { content: "Your registration is with the carriers. They usually take a few days, and there’s nothing else you need to do.", widgets: ["sms_status"], suggested_replies: ["What happens next?", ...(status.number.can_add ? ["Add another number"] : [])], composer_placeholder: "Ask anything about texting..." };
  if (status.state === "attention") return { content: "The carriers didn’t approve your registration yet. Let’s fix it together.", widgets: ["sms_status"], suggested_replies: ["What went wrong?", "Help me fix it"], composer_placeholder: "Or tell me what changed..." };
  const done = status.pieces.filter((entry) => entry.state === "done"), question = smsQuestion(status);
  if (status.state !== "draft" || !question || !done.length) return null;
  return { content: `Welcome back. ${done.length} of ${status.pieces.length} parts are done.\n\n${question.content}`, widgets: [question.widget], ...(question.replies ? { suggested_replies: question.replies } : {}), composer_placeholder: question.placeholder };
}

/*
 * The next question with no model call (sms-questions.ts): after a form or a tap in a widget, which says so in its
 * message's ui_context (`sms_said`, exactly the message, and `sms_piece`), and after a tap on a reply that is an answer.
 */
function askNext(run: AgentRun, status: SmsSetupStatus, after: string, asked: string, got = "Got it.") {
  const question = smsQuestion(status, { after, asked });
  if (question) {
    pushWidgetRender(run, { widget: question.widget, open: true });
    replyOptions(run, question.replies || [], question.placeholder);
    return { content: `${got} ${question.content}` };
  }
  const said = openingFor(status);
  if (!said) return null;
  if (said.widgets?.length) pushWidgetRender(run, { widget: said.widgets.at(-1)!, open: true });
  replyOptions(run, said.suggested_replies || [], said.composer_placeholder || "");
  return { content: said.content };
}
const askedWith = (previous: JsonObject) => {
  const renders = asObject(previous.data).renders;
  return cleanText((Array.isArray(renders) ? renders : []).map(asObject).filter((render) => render.type === "agentic_widget").at(-1)?.widget);
};
const plain = (value: unknown) => cleanText(value).replace(/\s+/g, " ").slice(0, 200).trim();
registerAgenticFollowUps(SMS_SETUP_FLOW_ID, async (run, said, { previous }) => {
  const ui = asObject(run.input?.ui_context), piece = cleanText(ui.sms_piece);
  if (!piece || cleanText(ui.flow_id) !== SMS_SETUP_FLOW_ID || !plain(ui.sms_said) || plain(ui.sms_said) !== plain(said) || !hasPermission(auth(run), MANAGE)) return null;
  return askNext(run, await smsSetupStatus(auth(run)), piece, askedWith(previous));
});
registerAgenticPresets(SMS_SETUP_FLOW_ID, async (run, said, { previous }) => {
  const ctx = auth(run);
  if (!hasPermission(ctx, MANAGE)) return null;
  const asked = askedWith(previous), status = await smsSetupStatus(ctx), tap = smsTap(said, asked, status);
  if (!tap) return null;
  if (tap.later) return askNext(run, status, "plan", asked, "No problem, you can pick one any time in Billing.");
  return askNext(run, await saved(run, tap.answers!, "tap"), "", asked);
});
