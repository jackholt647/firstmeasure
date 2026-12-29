// Customer feedback in the shared FirstMate assistant (GP-517; docs/architecture/guided-experiences.md, "Feedback
// setup"). There is no feedback agent: these tools are the assistant's everywhere, and the agentic feedback setup
// (flow_template/feedback_setup) is the assistant in a conversation that walks through them, with its widgets beside it
// (libraries/flows/agentic-feedback-widgets.js). Everything Feedback settings can do is a tool here: when requests go
// out (one of the timings, or a schedule in the person's own words), the channels, every message, the survey, who is
// offered a public review and where, finding the company's review pages, asking a project's customer now, and reading
// the results. Every write goes through the same writers as Settings › Feedback.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { invokeAction } from "../platform/publication/actions.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { agenticSubflow, agenticSubflowNotice, parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticSubflow, replyOptions, type AgenticSubflow } from "../flows/agentic.js";
import { feedbackMessagePreview, feedbackRequestSummary } from "./service.js";
import { readDocument } from "../platform/storage.js";
import { eventAssignees } from "../scheduling/event-model.js";
import { asArray, readFeedbackSettings, writeFeedbackSettings } from "./storage.js";
import { FEEDBACK_TIMING_RULES, feedbackScheduleSchema, markFeedbackSetupDone, readFeedbackOverview, saveFeedbackRuleLimit, saveFeedbackSchedule, saveFeedbackTiming, saveReviewDestination } from "./setup.js";
import { companyIdentity, findReviewProfiles, rememberReviewSearch } from "./review-search.js";

export const FEEDBACK_SETUP_FLOW_ID = "feedback_setup";
const MANAGE = "manage_company_settings";
const PRESETS = [...Object.keys(FEEDBACK_TIMING_RULES), "manual", "workflow"];

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("feedback_user", "A signed-in user is required to work with Feedback.");
  return run.ctx;
}
const branchOf = (run: AgentRun) => cleanText(run.branchId) || "default";
const inSetup = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === FEEDBACK_SETUP_FLOW_ID;
/** In the feedback setup, a change shows its summary beside the conversation, drawn again with what changed. */
function changed(run: AgentRun, line: string) {
  run.changeLog.push(line);
  if (inSetup(run)) pushWidgetRender(run, { widget: "feedback_summary", open: true, set: { changed: true } });
}

function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"], permission = MANAGE): AgentTool {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) {
      try {
        if (!(await can(auth(run), "apps.feedback").catch(() => false))) return toolError("The Feedback app is not on for this company. It can be added from More apps.");
        return await execute(run, args, key);
      } catch (error) { return toolError(errorMessage(error)); }
    }
  };
}

const str = { type: "string" };
const scheduleArg = {
  type: "object", additionalProperties: false,
  description: "When requests go out on a schedule (timing \"schedule\"): any timing the presets do not fit. every: day, week or month; day_of_month (1-28) or weekday (0 Sunday - 6); hour in the company's own time (0-23, default 10); after: what finished (work_finished, final_payment, crew_closeout); min_days and max_days: how long ago it finished (\"3 days after the job\" is every day with min_days 3; \"on the 2nd of every month\" is every month, day_of_month 2, which asks everyone whose job finished since the last run); description: the timing in the person's own words.",
  properties: {
    every: { type: "string", enum: ["day", "week", "month"] }, day_of_month: { type: "integer", minimum: 1, maximum: 28 }, weekday: { type: "integer", minimum: 0, maximum: 6 },
    hour: { type: "integer", minimum: 0, maximum: 23 }, after: { type: "string", enum: ["work_finished", "final_payment", "crew_closeout"] },
    min_days: { type: "integer", minimum: 0, maximum: 90 }, max_days: { type: "integer", minimum: 1, maximum: 120 }, description: str
  },
  required: ["every", "description"]
};

/** The overview as the agent reads it: plain values, the messages and prompts as they are. */
async function overview(run: AgentRun) {
  const ctx = auth(run);
  const value = await readFeedbackOverview(ctx.orgId, branchOf(run));
  const review = asObject(value.review);
  return {
    enabled: value.enabled, set_up: value.set_up,
    when: { timing: value.timing, in_words: value.timing_label, ...(value.schedule ? { schedule: value.schedule } : {}),
      ...(value.timing_rule ? { automation_rule: value.timing_rule } : {}) },
    kinds_of_work: value.kinds_of_work,
    channels: value.channels,
    messages: value.messages,
    survey: value.survey,
    public_reviews: {
      who: cleanText(review.mode) === "always" ? "everyone" : cleanText(review.mode) === "never" ? "nobody (all feedback stays private)" : `customers who rate ${Number(review.threshold) || 4} or more out of ${Number(asObject(value.survey).scale) || 5}`,
      mode: cleanText(review.mode), threshold: Number(review.threshold) || 4, prompt: cleanText(review.prompt), low_rating_note: cleanText(review.low_note),
      pages: asArray(review.destinations).map(asObject).map((entry) => ({ label: cleanText(entry.label), url: cleanText(entry.url), on: entry.enabled !== false }))
    }
  };
}

const MESSAGE_KEYS = ["sms_text", "email_subject", "email_body", "portal_title", "portal_body", "portal_cta"] as const;
const SURVEY_KEYS = ["question", "comment_prompt", "low_comment_prompt", "thank_you"] as const;
const REVIEW_TEXT_KEYS = ["prompt", "low_note"] as const;

/** Who did each project's work: the names of the assignees on its scheduled events (not equipment, not sales appointments). */
async function projectAssignees(orgId: string, projectIds: string[]) {
  const out = new Map<string, string[]>();
  for (const projectId of projectIds) {
    const project = await readDocument(orgId, "projects", projectId).then((document) => asObject(document?.data)).catch(() => ({} as JsonObject));
    const names = asArray(project.events).flatMap((event) => eventAssignees(event).filter((ref) => ref.role === "crew").map((ref) => cleanText(ref.name)).filter(Boolean));
    out.set(projectId, [...new Set(names)]);
  }
  return out;
}

export const feedbackTools: AgentTool[] = [
  tool("feedback_read", "Everything in Feedback settings: whether it is on, when requests go out (in words, and a schedule when there is one), the channels, every message, the survey and who is offered a public review and where. Read it before changing anything you have not read in this conversation.", {}, [], "read", async (run) => ({ ok: true, ...(await overview(run)) })),

  tool("feedback_timing_set", `When customers are asked for feedback. timing: project_completed (when the project's work is finished), final_payment (when the final payment comes in), crew_completed (when the crew completes its closeout checklist), manual (only when someone asks from a project), workflow (only when a project's scope asks), or schedule (anything else, from the person's words: give schedule). Every project is asked once whatever the timing. Each timing is an organization rule; this switches the chosen one on and the others off.`, {
    timing: { type: "string", enum: [...PRESETS, "schedule"] },
    schedule: scheduleArg
  }, ["timing"], "write", async (run, args) => {
    const ctx = auth(run), timing = cleanText(args.timing);
    if (timing === "schedule") {
      const parsed = feedbackScheduleSchema.safeParse(asObject(args.schedule));
      if (!parsed.success) return toolError(`The schedule is not complete: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}.`);
      const saved = await saveFeedbackSchedule(ctx.orgId, branchOf(run), parsed.data, { authorUserId: ctx.userId });
      await markFeedbackSetupDone(ctx);
      changed(run, `Feedback requests now go out ${parsed.data.description.charAt(0).toLowerCase()}${parsed.data.description.slice(1)}.`);
      return { ok: true, schedule: saved };
    }
    if (!PRESETS.includes(timing)) return toolError(`Choose one of ${PRESETS.join(", ")} or schedule.`);
    const now = await saveFeedbackTiming(ctx.orgId, branchOf(run), timing, { authorUserId: ctx.userId });
    // Keep the stored choice too (it tells "manual" from "workflow" when no rule is on).
    const { settings } = await readFeedbackSettings(ctx.orgId, branchOf(run));
    if (timing === "manual" || timing === "workflow") await writeFeedbackSettings(ctx.orgId, branchOf(run), { ...settings, delivery: { ...asObject(settings.delivery), trigger: timing } });
    await markFeedbackSetupDone(ctx);
    changed(run, "Changed when feedback requests go out.");
    return { ok: true, timing: now };
  }),

  tool("feedback_rule_limit_set", "Limit which projects the automatic feedback request runs for, by kind of work: the scope templates (template_ids) and/or scope categories (category_ids) from feedback_read's kinds_of_work; a project matching any of them is asked. Both empty (or all true) goes back to every project. timing: the automatic timing whose rule to change (project_completed or final_payment; default the one that is on). The limit is a condition on that organization rule and goes with it when the timing changes; on/off and when it runs do not change here (feedback_timing_set changes when).", {
    timing: { type: "string", enum: ["project_completed", "final_payment"] },
    template_ids: { type: "array", items: str },
    category_ids: { type: "array", items: str },
    all: { type: "boolean", description: "Every project again." }
  }, [], "write", async (run, args) => {
    const ctx = auth(run);
    const current = (await readFeedbackOverview(ctx.orgId, branchOf(run))).timing;
    const timing = cleanText(args.timing) || current;
    if (!(timing in FEEDBACK_TIMING_RULES)) return toolError("Requests do not go out by themselves yet: choose when with feedback_timing_set first, then limit it.");
    const list = (value: unknown) => Array.isArray(value) ? value.map(cleanText).filter(Boolean) : [];
    const limit = args.all === true ? { template_ids: [], category_ids: [] } : { template_ids: list(args.template_ids), category_ids: list(args.category_ids) };
    const rule = await saveFeedbackRuleLimit(ctx.orgId, branchOf(run), timing, limit, { authorUserId: ctx.userId });
    await markFeedbackSetupDone(ctx);
    changed(run, rule.applies_to === "all" ? "Feedback requests go out for every project again." : "Limited which projects are asked for feedback.");
    return { ok: true, timing, automation_rule: rule };
  }),

  tool("feedback_settings_save", "Change Feedback settings; only what is given changes. enabled: feedback requests on or off. channels: the ways a request goes (sms, email, portal; at least one). messages: the wording of each (sms_text, email_subject, email_body, portal_title, portal_body, portal_cta; merge fields {{customer_first_name}}, {{customer_name}}, {{company_name}}, {{project_title}}, {{link}}; the text and email must keep {{link}}). survey: question, scale (3-10 stars), comment_prompt, low_comment_prompt (asked instead when the rating is low), thank_you. reviews: who is offered a public review (mode threshold: rating at least threshold; always: everyone; never: all feedback stays private), prompt (the ask) and low_note (what a low rater is told). remove_review_pages: review page URLs to take off. Add a review page with feedback_review_page_add.", {
    enabled: { type: "boolean" },
    channels: { type: "array", items: { type: "string", enum: ["sms", "email", "portal"] } },
    messages: { type: "object", additionalProperties: false, properties: Object.fromEntries(MESSAGE_KEYS.map((key) => [key, str])) },
    survey: { type: "object", additionalProperties: false, properties: { ...Object.fromEntries(SURVEY_KEYS.map((key) => [key, str])), scale: { type: "integer", minimum: 3, maximum: 10 } } },
    reviews: { type: "object", additionalProperties: false, properties: { mode: { type: "string", enum: ["threshold", "always", "never"] }, threshold: { type: "integer", minimum: 1, maximum: 10 }, ...Object.fromEntries(REVIEW_TEXT_KEYS.map((key) => [key, str])) } },
    remove_review_pages: { type: "array", items: str }
  }, [], "write", async (run, args) => {
    const ctx = auth(run), branch = branchOf(run);
    const { settings, revision } = await readFeedbackSettings(ctx.orgId, branch);
    const next: JsonObject = { ...settings };
    const changes: string[] = [];
    if (typeof args.enabled === "boolean") { next.enabled = args.enabled; changes.push(args.enabled ? "turned feedback requests on" : "turned feedback requests off"); }
    if (Array.isArray(args.channels)) {
      const channels = asArray(args.channels).map(cleanText).filter((key) => ["sms", "email", "portal"].includes(key));
      if (!channels.length) return toolError("Keep at least one way to send the request (text, email or portal), or turn feedback requests off.");
      next.channels = { sms: channels.includes("sms"), email: channels.includes("email"), portal: channels.includes("portal") };
      changes.push("changed how requests are sent");
    }
    const messages = asObject(args.messages);
    if (Object.keys(messages).length) {
      for (const key of ["sms_text", "email_body"] as const) if (cleanText(messages[key]) && !/\{\{\s*link\s*\}\}/.test(cleanText(messages[key]))) return toolError(`The ${key === "sms_text" ? "text message" : "email"} must keep {{link}}, where the customer's feedback link goes.`);
      next.messages = { ...asObject(settings.messages), ...Object.fromEntries(MESSAGE_KEYS.filter((key) => cleanText(messages[key])).map((key) => [key, cleanText(messages[key])])) };
      changes.push("changed the messages");
    }
    const survey = asObject(args.survey);
    if (Object.keys(survey).length) {
      next.survey = { ...asObject(settings.survey), ...Object.fromEntries(SURVEY_KEYS.filter((key) => cleanText(survey[key])).map((key) => [key, cleanText(survey[key])])), ...(survey.scale !== undefined ? { scale: Number(survey.scale) } : {}) };
      changes.push("changed the survey");
    }
    const reviews = asObject(args.reviews);
    let review = { ...asObject(settings.review) };
    if (Object.keys(reviews).length) {
      review = { ...review, ...(cleanText(reviews.mode) ? { mode: cleanText(reviews.mode) } : {}), ...(reviews.threshold !== undefined ? { threshold: Number(reviews.threshold) } : {}),
        ...Object.fromEntries(REVIEW_TEXT_KEYS.filter((key) => cleanText(reviews[key])).map((key) => [key, cleanText(reviews[key])])) };
      changes.push("changed who is offered a public review");
    }
    const remove = new Set(asArray(args.remove_review_pages).map(cleanText).filter(Boolean));
    if (remove.size) { review.destinations = asArray(review.destinations).map(asObject).filter((entry) => !remove.has(cleanText(entry.url))); changes.push("took off review pages"); }
    next.review = review;
    const scale = Number(asObject(next.survey).scale) || 5;
    if (Number(review.threshold) > scale) return toolError(`The minimum rating (${review.threshold}) is above the scale (${scale} stars).`);
    if (!changes.length) return toolError("Nothing to change was given.");
    await writeFeedbackSettings(ctx.orgId, branch, { ...next, ...(revision ? { expected_revision: revision } : {}), source: "assistant" });
    await markFeedbackSetupDone(ctx);
    changed(run, `Feedback: ${changes.join(", ")}.`);
    return { ok: true, changed: changes, ...(await overview(run)) };
  }),

  tool("feedback_review_pages_find", "Search for the company's public review pages: its Google Business profile (from Google, by its name and address) and its pages on Yelp, Facebook, BBB, Angi, Houzz, Nextdoor and Trustpilot. Uses the company's name and address from its settings; pass company_name or address when the person just told you them. Needs both (an address or at least a city): without them it says what it needs, so ask for it. In the feedback setup it shows what it found beside the conversation for the person to pick.", {
    company_name: str, address: str, fresh: { type: "boolean", description: "Search again even when it searched a few minutes ago." }
  }, [], "read", async (run, args) => {
    const ctx = auth(run);
    const result = await findReviewProfiles(ctx.orgId, { name: cleanText(args.company_name), address: cleanText(args.address), branchId: branchOf(run), fresh: args.fresh === true });
    if (result.status !== "needs_details") await rememberReviewSearch(ctx.orgId, result, branchOf(run));
    if (inSetup(run) && result.status !== "needs_details") pushWidgetRender(run, { widget: "review_pages", open: true, set: { searched: true } });
    return { ok: true, status: result.status, company: result.company, ...(result.message ? { message: result.message } : {}),
      pages: result.profiles.map((profile) => ({ site: profile.label, name: profile.name, address: profile.address, rating: profile.rating, reviews: profile.reviews, review_link: profile.review_url })) };
  }),

  tool("feedback_review_page_add", "Add a public review page customers who rate high are sent to: a Google review link (one from feedback_review_pages_find, or the person's own), a Yelp, Facebook or BBB page, or any page. The same site again replaces its link. primary false puts it after the others. Turns public reviews on when they were off.", {
    url: str, label: { type: "string", description: "Optional: what the button says (\"Google\", \"Yelp\"); default: the site's name." }, primary: { type: "boolean" }
  }, ["url"], "write", async (run, args) => {
    const ctx = auth(run);
    let url = cleanText(args.url);
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    try { new URL(url); } catch { return toolError("That is not a link. Ask for the page's address (it starts with https://)."); }
    await saveReviewDestination(ctx.orgId, branchOf(run), { url, ...(cleanText(args.label) ? { label: cleanText(args.label) } : {}), ...(typeof args.primary === "boolean" ? { primary: args.primary } : {}) }, ctx);
    changed(run, "Added a review page.");
    return { ok: true, ...(await overview(run)).public_reviews };
  }),

  tool("feedback_request_send", "Ask one project's customer for feedback now (a review request), by the channels in Feedback settings (or the ones given). Call it as soon as the person asks to ask a customer for a review or for feedback. While the company's feedback is not set up it sends nothing and hands you the quick feedback setup (`needs`) to run in the conversation first; then call it again with setup_done true (also when the person says to skip it and send it as it is). A project that was asked already is not asked again unless resend is true.", {
    project_id: str, channels: { type: "array", items: { type: "string", enum: ["sms", "email"] } }, resend: { type: "boolean" },
    setup_done: { type: "boolean", description: "The quick feedback setup was just gone through in this conversation, or the person said to skip it and send it as it is: send now, keeping Feedback as it stands." }
  }, ["project_id"], "write", async (run, args) => {
    const ctx = auth(run), projectId = cleanText(args.project_id);
    if (!projectId) return toolError("Say which project.");
    const before = await readFeedbackOverview(ctx.orgId, branchOf(run));
    // Not set up yet (Jack, 2026-12-07): the person sets up how it looks and who is offered a public review first, in
    // this conversation, and the request goes out after; when requests go out by themselves is offered once it is sent.
    if (!before.set_up && args.setup_done !== true) {
      const flow = await agenticSubflow(run, FEEDBACK_SEND_SUBFLOW, { project_id: projectId });
      if (flow) return { ok: true, sent: false, not_sent_yet: "Feedback is not set up yet, so nothing was sent. Run the quick setup below with the person, one question at a time over the next messages. Do not call feedback_request_send again until it is done (or they say to send it as it is); then call it with setup_done true.", needs: [agenticSubflowNotice(flow)] };
    }
    if (!before.set_up && args.setup_done === true && hasPermission(ctx, MANAGE)) {
      // They went through it and kept the defaults (or skipped it): Feedback is set up as it stands, so the next request just goes.
      const { settings, revision } = await readFeedbackSettings(ctx.orgId, branchOf(run));
      if (!revision) { await writeFeedbackSettings(ctx.orgId, branchOf(run), { ...settings, source: "assistant" }); await markFeedbackSetupDone(ctx); }
    }
    if (!before.enabled) return toolError("Feedback requests are turned off for this company (the Feedback app's settings). Ask whether to turn them on (feedback_settings_save enabled) before sending.");
    const result = await invokeAction(userPublicationContext(ctx, { mode: "command", executionKind: "agent", projectId }), { action: "feedback.project.request", target: { scope: "project", organizationId: ctx.orgId, projectId } },
      { ...(Array.isArray(args.channels) ? { channels: args.channels } : {}), resend: args.resend === true }, { idempotencyKey: `assistant:feedback:${projectId}:${Date.now()}` }) as { value?: unknown };
    const value = asObject(result?.value);
    const sent = asArray(value.sends).map((send) => cleanText(asObject(send).channel)).filter(Boolean);
    if (value.skipped || !sent.length) {
      const reason = cleanText(value.reason);
      const why: Record<string, string> = {
        already_sent: "This customer was already asked for feedback on this project. Ask whether to send it again (resend true).",
        no_reachable_channel: "The project's customer has no phone number or email for the ways requests are sent. Ask for one (or another way to send it).",
        no_message: "The company has not written its feedback text yet, so no text was sent. Ask what it should say (draft one only if they ask), save it with feedback_settings_save, then send again.",
        sms_opted_out: "This customer opted out of texts, and there is no other way set to reach them.",
        feedback_disabled: "Feedback requests are turned off for this company."
      };
      return { ok: true, sent: [], skipped: reason || true, ...(why[reason] ? { why: why[reason] } : {}) };
    }
    run.changeLog.push("Asked a customer for feedback.");
    // Asked by hand (no automation yet): offer to ask every finished project by itself from now on.
    const automatic = !["manual", "workflow"].includes(cleanText(before.timing));
    const offer = !automatic && hasPermission(ctx, MANAGE)
      ? { automation_offer: "Requests only go out when someone asks. After saying it was sent, offer in one line to set up an automation that asks every customer by itself from now on (\"Let me know if you want to build an automation to send these for every finished project.\"), (its replies, Set that up and Not now, are already under your reply). If they want it: ask when (when the job is done, after the final payment, when the crew closes out, or their own words) and save it with feedback_timing_set." }
      : {};
    if (offer.automation_offer) replyOptions(run, ["Set that up", "Not now"], "Or tell me when to ask them...");
    return { ok: true, sent, ...(value.sms_skipped ? { text_not_sent: value.sms_skipped === "no_message" ? "No text went out: the company has not written its feedback text yet. Offer to add it." : "No text went out: this customer opted out of texts." } : {}), ...offer };
  }, "manage_projects"),

  tool("feedback_results", "The feedback requests sent and what came back, newest first: per request the project, the customer, status, rating, comment, when they rated and who did the work (the project's scheduled assignees); in all how many were sent, opened and rated, the average rating, and each assignee's rated jobs and average. Narrow it with project_id, since and until (dates, YYYY-MM-DD: when they rated, or when it was sent while unrated), max_rating (low ratings to follow up on) or min_rating. Answer from it: who needs a follow-up call (low ratings, with what they said), what customers complained about, which assignee gets the best ratings.", {
    project_id: str, since: str, until: str,
    max_rating: { type: "integer", minimum: 1, maximum: 10 }, min_rating: { type: "integer", minimum: 1, maximum: 10 }
  }, [], "read", async (run, args) => {
    const ctx = auth(run);
    const summary = asObject(await feedbackRequestSummary(ctx.orgId, { project_id: cleanText(args.project_id) }));
    const day = (value: unknown) => /^\d{4}-\d{2}-\d{2}/.test(cleanText(value)) ? cleanText(value).slice(0, 10) : "";
    const since = day(args.since), until = day(args.until);
    const maxRating = Number(args.max_rating) || 0, minRating = Number(args.min_rating) || 0;
    const when = (entry: JsonObject) => cleanText(entry.rated_at) || cleanText(entry.last_sent_at) || cleanText(entry.created_at);
    const requests = asArray(summary.requests).map(asObject).filter((entry) => {
      const date = when(entry).slice(0, 10), rating = Number(entry.rating) || 0;
      if (since && (!date || date < since)) return false;
      if (until && (!date || date > until)) return false;
      if ((maxRating || minRating) && !rating) return false;
      return !(maxRating && rating > maxRating) && !(minRating && rating < minRating);
    }).sort((a, b) => when(b).localeCompare(when(a)));
    const rated = requests.filter((entry) => Number(entry.rating) > 0);
    const shown = requests.slice(0, 60);
    const assignees = await projectAssignees(ctx.orgId, [...new Set([...rated, ...shown].map((entry) => cleanText(entry.project_id)).filter(Boolean))].slice(0, 200));
    const byAssignee = new Map<string, { name: string; ratings: number[] }>();
    for (const entry of rated) for (const name of assignees.get(cleanText(entry.project_id)) || []) {
      const row = byAssignee.get(name) || { name, ratings: [] };
      row.ratings.push(Number(entry.rating));
      byAssignee.set(name, row);
    }
    const average = (values: number[]) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : null;
    return { ok: true, sent: requests.length, opened: requests.filter((entry) => cleanText(entry.opened_at)).length, rated: rated.length,
      average_rating: average(rated.map((entry) => Number(entry.rating))),
      ...(requests.length > shown.length ? { showing: shown.length } : {}),
      by_assignee: [...byAssignee.values()].map((row) => ({ assignee: row.name, rated_jobs: row.ratings.length, average_rating: average(row.ratings) })).sort((a, b) => (b.average_rating || 0) - (a.average_rating || 0) || b.rated_jobs - a.rated_jobs),
      requests: shown.map((entry) => ({ project: cleanText(entry.project_title) || cleanText(entry.project_id), project_id: cleanText(entry.project_id), customer: cleanText(asObject(entry.contact).name), status: cleanText(entry.status), rating: Number(entry.rating) || null, out_of: Number(entry.rating_scale) || null, comment: cleanText(entry.comment).slice(0, 400), rated_at: cleanText(entry.rated_at), sent_at: cleanText(entry.last_sent_at), assignees: assignees.get(cleanText(entry.project_id)) || [] })) };
  }, "view_projects")
];

export const feedbackInstructions = `## Customer feedback
Feedback asks each customer once how the job went (a text, an email or a card in their portal); they rate it privately, and customers who rate high can be sent on to the company's public review pages. feedback_read shows every setting; feedback_timing_set chooses when requests go out (a timing, or a schedule in the person's own words when none fits); feedback_rule_limit_set limits the automatic request to some kinds of work (scope templates or categories); feedback_settings_save changes channels, messages, the survey and who is offered a public review; feedback_review_pages_find searches for the company's Google profile and other review pages, and feedback_review_page_add adds one; feedback_request_send asks one project's customer now; feedback_results reads what came back. Talk about it in plain words, never rule ids or JSON.
In the Feedback app (ui_context app portal.feedback) its sub-tab says what the person is looking at: Delivery (when requests go out, the channels and the message wording) and Workflow (the survey, who is offered a public review and where) are the settings, so read feedback_read and change them with the tools above; Responses is what came back, so answer from feedback_results (narrow by date or rating; it says who did each job). A change to a message keeps {{link}}; say what you changed in one line.
Each automatic timing is an organization automation rule (when work is completed: a project's scope finishing; after the final payment). When the person says they want to change "this automation" (ui_context names the rule), read feedback_read, then make the change they ask for: which projects it runs for (feedback_rule_limit_set, naming kinds of work from kinds_of_work by their names), or when it runs (feedback_timing_set: another timing, or a schedule such as three days after the work is done). Ask what they want changed when they have not said.
Asking a customer for a review (the project Overview's Ask for a review, or the person's words): call feedback_request_send for the project at once. When feedback is not set up it sends nothing and hands you the quick feedback setup in \`needs\`: run it in this conversation, one short question at a time (how the request looks, then who is sent on to a public review and where), saving each answer as you go; do not ask when requests go out, because this is one request, not an automation. Then call feedback_request_send again with setup_done true and say it is sent ("All right, I sent that."); when its answer carries automation_offer, offer the automation as it says.`;

/**
 * The quick feedback setup (Jack, 2026-12-07): asking one customer for a review while feedback is not set up. It is the
 * feedback setup flow's own questions (flow_template/feedback_setup, read from the library so both stay one setup) without
 * its automation step: how the request looks and who is sent on to a public review, then the request goes out, and the
 * automation is offered after. A person who may not change company settings is not asked: the request goes with the
 * defaults.
 */
export const FEEDBACK_SEND_SUBFLOW = "feedback";
/** The setup flow's step that sets up when requests go out by themselves: the full setup asks it last; sending one never does. */
export const FEEDBACK_AUTOMATION_STEP = "when";
/** The setup flow's step that asks the channels: the quick setup's opening already says them with the message. */
const FEEDBACK_CHANNELS_STEP = "how";
const QUICK_SETUP_STEPS = [
  "How it looks: ask whether the message reads right (Looks good / Make it shorter / More casual); save wording they change with feedback_settings_save (keep {{link}}).",
  "Public reviews: ask whether customers who rate them highly should be sent on to leave a public review (Google, Yelp...). Everyone rates privately first. If not: reviews mode never.",
  "Where: find their review pages with feedback_review_pages_find (ask for the company name and address or city when it needs them), say what it found and let them pick or paste a link (feedback_review_page_add), or skip it for now.",
  "How many stars: who is invited to post publicly (4 and 5 stars / Only 5 stars / Everyone): feedback_settings_save reviews mode threshold with threshold, or always."
];
async function quickSetupSteps(run: AgentRun) {
  try {
    const { readFlow } = await import("../flows/service.js");
    const flow = await readFlow(run.orgId, FEEDBACK_SETUP_FLOW_ID);
    const steps = flow.definition.steps.filter((step) => step.id !== FEEDBACK_AUTOMATION_STEP && step.id !== FEEDBACK_CHANNELS_STEP && step.next !== null && cleanText(step.agent?.instructions))
      // The full setup's "Then go on to ..." is its own order; here the order is the steps' and the request goes out after.
      .map((step) => `${step.title}: ${cleanText(step.agent?.instructions).replace(/\s*Then go on to [^.]*\.?/g, "").replace(/\s*When they say it looks good, finish\.?/g, "")}`);
    if (steps.length) return steps;
  } catch { /* the flow is not in the library here: the same questions as written */ }
  return QUICK_SETUP_STEPS;
}
registerAgenticSubflow(FEEDBACK_SEND_SUBFLOW, async (run, input): Promise<AgenticSubflow | null> => {
  if (!run.ctx || !hasPermission(run.ctx, MANAGE)) return null;
  if ((await readFeedbackOverview(run.orgId, branchOf(run))).set_up) return null;
  const steps = await quickSetupSteps(run);
  const projectId = cleanText(input.project_id);
  const preview = projectId ? await feedbackMessagePreview(run.orgId, projectId, branchOf(run)).catch(() => null) : null;
  const by = preview ? preview.channels.filter((key) => key !== "portal").map((key) => key === "sms" ? "a text" : "an email").join(" and ") : "";
  const look = preview?.sms ? ` It goes by ${by || "text and email"}, and the text ${preview.customer.name ? `${preview.customer.name} gets` : "they get"} reads:

> ${preview.sms}

Does that read right?` : preview?.channels.includes("sms") ? ` ${preview.customer.name || "They"} would get ${by}. What should the text say? I can draft one if you'd like.` : "";
  // The text is the business's to write; a draft only when they ask for one.
  const unwritten = Boolean(preview?.channels.includes("sms") && !preview.sms);
  return {
    id: FEEDBACK_SEND_SUBFLOW, state: "not_set_up", input,
    why: "Customer feedback is not set up yet, so there is no text written and no review page.",
    opening: `Sure. Feedback isn't set up yet, so let's go over a couple of things first, then I'll send it.${look}`,
    steps: [
      "Say in one line that feedback is not set up yet and you will go over a couple of things, then send it. Ask one question at a time, each with suggested replies, and acknowledge each answer in a few words before the next.",
      "This is the project's conversation, not the setup workspace: there is no summary or review pages widget beside it, so say what you would show in the message itself (and list review pages found as a short list).",
      "The opening already says how it goes (the channels) and shows the text: do not ask the channels again; change them (feedback_settings_save channels) only if they ask.",
      ...(preview ? [`The request as the customer would get it now (the link is added when it is sent): to ${preview.customer.name || "the customer"} by ${preview.channels.join(", ") || "no channel"}; text: ${preview.sms ? `"${preview.sms}"` : "not written yet, so none is sent"}; email subject: "${preview.email_subject}".`] : []),
      ...(unwritten ? ["The company writes its own text. Save what they say with feedback_settings_save messages sms_text, adding {{link}} at the end when they left it out. Write a draft only when they ask for one, and save it only after they agree to it."] : []),
      ...steps,
      "Do not ask when requests should go out: this is one request now, not an automation.",
      `Then send it: feedback_request_send again${projectId ? ` with project_id ${projectId}` : ""} and setup_done true, and say "All right, I sent that." Then offer the automation as its answer says.`,
      "If they want to skip all this and just send it: feedback_request_send with setup_done true right away (what is written goes; a text with no words is not sent)."
    ],
    placeholder: "Or tell me how you'd like it to read...",
    replies: unwritten ? [{ label: "Draft one for me" }, { label: "Just send the email" }] : look ? [{ label: "Looks good" }, { label: "Make it shorter" }, { label: "Just send it as is" }] : [{ label: "Sounds good" }, { label: "Just send it as is" }]
  };
});

/** What the feedback setup's conversation knows each turn: the settings as they stand and what a search needs. */
registerAgenticContext(FEEDBACK_SETUP_FLOW_ID, async (ctx) => {
  if (!hasPermission(ctx, MANAGE)) return "";
  const value = await readFeedbackOverview(ctx.orgId, ctx.branchId || "default").catch(() => null);
  const company = await companyIdentity(ctx.orgId, ctx.branchId || "default").catch(() => ({ name: "", address: "", city: "", website: "" }));
  if (!value) return "";
  const review = asObject(value.review);
  const pages = asArray(review.destinations).map(asObject).filter((entry) => cleanText(entry.url));
  return [
    "## Feedback as it stands now",
    `- Set up before: ${value.set_up ? "yes (these are their current settings; change only what they ask)" : "no (these are the defaults)"}`,
    `- Requests: ${value.enabled ? "on" : "off"}. When: ${value.timing_label}.`,
    `- Channels: ${value.channels.join(", ") || "none"}.`,
    `- Public reviews: ${cleanText(review.mode) === "never" ? "never (all feedback private)" : cleanText(review.mode) === "always" ? "offered to everyone" : `offered to customers who rate ${Number(review.threshold) || 4}+ of ${Number(asObject(value.survey).scale) || 5}`}. Review pages: ${pages.length ? pages.map((entry) => `${cleanText(entry.label)} (${cleanText(entry.url)})`).join("; ") : "none yet"}.`,
    `- The company: ${company.name || "name unknown"}; address: ${company.address || "unknown"}. ${company.name && company.address ? "You can search for its review pages now." : "To search for its review pages you need its name and address (or city): ask for what is missing."}`
  ].join("\n");
});
