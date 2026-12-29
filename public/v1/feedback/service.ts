// Feedback system service: composes and sends review invitations, resolves
// company branding for the public rating page, records ratings back onto the
// project (custom_fields.feedback_rating → stats attr, automations, and
// commission logic all read it), and emits feedback.* work events so scope
// sets can chain further automations off every step.

import { sendOrganizationTransactionalEmail } from "../email/organization_outbound.js";
import { messageEmail, messageValues } from "../email/message-html.js";
import { normalizeAddress, sendCommunication } from "../messaging/communications_service.js";
import { sendCommunicationSchema } from "../messaging/schemas.js";
import { badRequest, notFound } from "../platform/errors.js";
import {
  readBranchModule,
  readDocument,
  readGlobal,
  readOrganization,
  upsertDocument,
  type JsonObject
} from "../platform/storage.js";
import { createPublicLink, publicLinkUrl } from "../public-links/service.js";
import { env } from "../src/config/env.js";
import { emitWorkEvent } from "../work/engine.js";
import {
  asArray,
  asObject,
  cleanText,
  ensureFeedbackRequestRecord,
  findFeedbackRequestByToken,
  listFeedbackRequestRecords,
  patchFeedbackRequestRecord,
  readFeedbackRequestRecord,
  readFeedbackSettings,
  writeFeedbackSettings,
  type EnsureFeedbackRequestInput
} from "./storage.js";
import { optedOutNumbers, SMS_OPTED_OUT } from "../messaging/opt_out.js";

export { readFeedbackSettings, writeFeedbackSettings, listFeedbackRequestRecords };

// ── Project helpers ─────────────────────────────────────────────────────────

function projectPrimaryContact(project: JsonObject) {
  const contacts = asArray(project.contacts).map(asObject);
  const primary = contacts.find((entry) => entry.primary === true || cleanText(entry.role).toLowerCase() === "primary") || contacts[0] || {};
  const customer = asObject(project.customer);
  return {
    id: cleanText(primary.id || primary.contact_id || customer.id || customer.contact_id || project.contact_id),
    name: cleanText(primary.name || customer.name || project.customer_name || project.customerName || project.primary_contact_name),
    phone: cleanText(primary.phone || asArray(primary.phones)[0] || customer.phone || project.customer_phone || project.primary_contact_phone),
    email: cleanText(primary.email || customer.email || project.customer_email || project.primary_contact_email).toLowerCase()
  };
}

function projectTitle(project: JsonObject) {
  return cleanText(project.title || project.project_title || project.name || project.address || "your project") || "your project";
}

// ── Branding ────────────────────────────────────────────────────────────────

function brandColor(fallback: string, ...values: unknown[]) {
  for (const value of values) {
    let text = cleanText(value);
    if (!text) continue;
    if (!text.startsWith("#")) text = `#${text}`;
    if (/^#[0-9A-Fa-f]{6}$/.test(text)) return text.toUpperCase();
  }
  return fallback;
}

function brandingLogoUrl(branding: JsonObject, orgId: string) {
  for (const value of [branding.logo, branding.logo_node_url, branding.logo_url, branding.logoUrl]) {
    const logo = cleanText(value);
    if (!logo) continue;
    if (/^https?:\/\//i.test(logo) || logo.startsWith("/")) return logo;
    if (logo.startsWith("organizations/")) return `/v1/platform/${logo}`;
  }
  const mediaId = cleanText(branding.logo_media_id || branding.logoMediaId);
  if (mediaId) return `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(mediaId)}/logo`;
  return "";
}

export async function feedbackBranding(orgId: string, branchId: string) {
  const [organization, global] = await Promise.all([
    readOrganization(orgId).catch(() => ({} as JsonObject)),
    readGlobal(orgId).catch(() => null)
  ]);
  const globalData = asObject(global?.data);
  let branding = { ...asObject(organization.branding), ...asObject(globalData.branding) };
  const normalizedBranch = cleanText(branchId) || "default";
  try {
    const branch = await readDocument(orgId, "branch", normalizedBranch);
    const branchBranding = asObject(asObject(branch.data).branding);
    branding = { ...branding, ...branchBranding, colors: { ...asObject(branding.colors), ...asObject(branchBranding.colors) } };
  } catch { /* branch branding is optional */ }
  try {
    const style = await readBranchModule(orgId, normalizedBranch, "presentation_style");
    const styleBranding = asObject(asObject(style.data).branding);
    branding = { ...branding, ...styleBranding, colors: { ...asObject(branding.colors), ...asObject(styleBranding.colors) } };
  } catch { /* presentation style is optional */ }
  const colors = asObject(branding.colors);
  return {
    company_name: cleanText(organization.name || globalData.name) || "Our team",
    logo: brandingLogoUrl(branding, orgId),
    colors: {
      primary: brandColor("#2563EB", colors.primary, branding.primary, colors.accent, branding.accent),
      secondary: brandColor("#111111", colors.secondary, branding.secondary)
    }
  };
}

// ── Link + merge fields ─────────────────────────────────────────────────────

export function feedbackPublicUrl(token: string, baseUrl = "") {
  return publicLinkUrl(token, baseUrl);
}

/** The rating page itself, for a page that shows it in a frame (the customer portal): `/l/` answers with a redirect
 * that only the public link host serves, and the rating page checks the same token. */
export function feedbackAppUrl(token: string) {
  const base = cleanText(env.publicBaseUrl).replace(/\/+$/, "");
  return `${base}/v1/feedback/public/${encodeURIComponent(cleanText(token))}/app`;
}

function firstName(value: string) {
  return cleanText(value).split(/\s+/)[0] || "";
}

function mergeFields(template: string, vars: Record<string, string>) {
  return String(template ?? "").replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] ?? "" : match
  )).trim();
}

// ── Requests: ensure + send ─────────────────────────────────────────────────

export async function ensureFeedbackRequest(orgId: string, input: EnsureFeedbackRequestInput) {
  const projectDocument = await readDocument(orgId, "projects", cleanText(input.project_id));
  const project = { id: projectDocument.id, ...asObject(projectDocument.data) };
  const contact = projectPrimaryContact(project);
  let ensured = await ensureFeedbackRequestRecord(orgId, {
    ...input,
    branch_id: cleanText(input.branch_id || (project as JsonObject).branch_id as string) || "default",
    contact
  });
  const requestData = asObject(ensured.document.data);
  if (!cleanText(requestData.public_link_id)) {
    const link = await createPublicLink(orgId, {
      kind: "feedback",
      resource_type: "feedback_request",
      resource_id: ensured.document.id,
      destination_path: "/v1/feedback/public/{token}/app",
      allowed_actions: ["view", "rate", "review_click"],
      metadata: { source: "feedback_system", project_id: project.id }
    });
    const linkedDocument = await patchFeedbackRequestRecord(orgId, ensured.document.id, {
      // Kept on the private request record so invitations can be resent. The
      // public_links record itself stores only a SHA-256 hash of this credential.
      public_token: link.token,
      public_link_id: link.document.id
    });
    ensured = { ...ensured, document: linkedDocument };
  }
  if (ensured.created) {
    await emitWorkEvent({
      organization_id: orgId,
      branch_id: cleanText(asObject(ensured.document.data).branch_id),
      project_id: project.id,
      type: "feedback.request.created",
      payload: { request_id: ensured.document.id },
      idempotency_key: `feedback.request.created:${ensured.document.id}`
    });
  }
  return ensured;
}

export type SendFeedbackRequestOptions = {
  channels?: string[];
  message_overrides?: JsonObject;
  base_url?: string;
  source?: JsonObject;
  resend?: boolean;
};

/**
 * The feedback request a customer portal shows for a project: the newest one that was delivered to the portal
 * (`sends` has a `portal` entry), so the portal asks only when the organization's timing rule, an automation or a
 * person actually sent the request. Opening the portal never creates or sends one. Null when nothing was sent there.
 */
export async function portalFeedbackRequest(orgId: string, projectId: string) {
  const id = cleanText(projectId);
  if (!id) return null;
  const records = await listFeedbackRequestRecords(orgId, { project_id: id });
  const sentToPortal = records
    .map((document) => asObject(document.data))
    .filter((data) => asArray(data.sends).map(asObject).some((send) => cleanText(send.channel) === "portal") && cleanText(data.public_token))
    .sort((a, b) => cleanText(b.last_sent_at).localeCompare(cleanText(a.last_sent_at)));
  return sentToPortal[0] || null;
}

export async function sendFeedbackRequest(orgId: string, requestId: string, options: SendFeedbackRequestOptions = {}) {
  const document = await readFeedbackRequestRecord(orgId, requestId);
  const data = asObject(document.data);
  const branchId = cleanText(data.branch_id) || "default";
  const { settings } = await readFeedbackSettings(orgId, branchId);
  if (settings.enabled === false) return { skipped: true, reason: "feedback_disabled" };
  const previousSends = asArray(data.sends).map(asObject);
  if (previousSends.length && options.resend !== true) {
    return { skipped: true, reason: "already_sent", request_id: requestId };
  }

  const projectDocument = await readDocument(orgId, "projects", cleanText(data.project_id));
  const project = { id: projectDocument.id, ...asObject(projectDocument.data) };
  const contact = projectPrimaryContact(project);
  const branding = await feedbackBranding(orgId, branchId);
  const link = feedbackPublicUrl(cleanText(data.public_token), options.base_url);
  const vars = {
    customer_name: contact.name || "there",
    customer_first_name: firstName(contact.name) || "there",
    company_name: branding.company_name,
    project_title: projectTitle(project),
    link
  };

  const configuredChannels = asObject(settings.channels);
  const requested = asArray(options.channels).map((entry) => cleanText(entry).toLowerCase()).filter(Boolean);
  // Only by a channel the organization has switched on (Text Messages, Email, Customer Portal; feedback/setup.ts).
  const available = await (await import("./setup.js")).availableFeedbackChannels(orgId);
  const wantsSms = available.sms && (requested.length ? requested.includes("sms") : configuredChannels.sms !== false) && !!contact.phone;
  const useEmail = available.email && (requested.length ? requested.includes("email") : configuredChannels.email !== false) && !!contact.email;
  const usePortal = available.portal && (requested.length ? requested.includes("portal") : configuredChannels.portal === true);
  // Per-run overrides let a scope-set automation own its copy without changing
  // the branch defaults used by every other feedback request.
  const messages = { ...asObject(settings.messages), ...asObject(options.message_overrides) };
  // No text until the business has written one, and none to someone who opted out: the other channels still go.
  const smsSkipped = !wantsSms ? "" : !cleanText(messages.sms_text) ? "no_message" : (await optedOutNumbers(orgId, [normalizeAddress("sms", contact.phone)])).length ? SMS_OPTED_OUT : "";
  const useSms = wantsSms && !smsSkipped;
  if (smsSkipped && !useEmail && !usePortal) return { skipped: true, reason: smsSkipped, request_id: requestId };
  if (!useSms && !useEmail && !usePortal) {
    return { skipped: true, reason: "no_reachable_channel", request_id: requestId };
  }

  const now = new Date().toISOString();
  const sends: JsonObject[] = [];

  if (useSms) {
    const parsed = sendCommunicationSchema.parse({
      channel: "sms",
      purpose: "customer_care",
      branch_id: branchId,
      recipients: [{ address: contact.phone, name: contact.name, contact_id: contact.id, project_id: project.id }],
      content: { text: mergeFields(cleanText(messages.sms_text), vars) },
      context: { project_id: project.id },
      source: { type: "automation", automation_id: "feedback.requestReview.v1", ...asObject(options.source) },
      tags: ["feedback_request"],
      idempotency_key: `feedback_sms:${requestId}:${previousSends.length}`
    });
    const result = await sendCommunication(orgId, parsed, { branchId });
    sends.push({ channel: "sms", at: now, message_id: cleanText(asObject(asObject(result).message).id), to: contact.phone });
  }

  if (useEmail) {
    const message = messageEmail(mergeFields(cleanText(messages.email_body), messageValues(vars)), { name: branding.company_name, logo: branding.logo, primary: branding.colors.primary });
    const emailResult = await sendOrganizationTransactionalEmail({
      organizationId: orgId,
      branchId,
      to: contact.email,
      subject: mergeFields(cleanText(messages.email_subject), vars),
      textBody: message.text,
      htmlBody: message.html,
      purpose: "customer_care",
      projectId: cleanText(project.id),
      tags: ["feedback_request"],
      source: { type: "automation", automation_id: "feedback.requestReview.v1", ...asObject(options.source) },
      metadata: { feedback_request_id: requestId },
      idempotencyKey: `feedback_email:${requestId}:${previousSends.length}`
    });
    sends.push({ channel: "email", at: now, to: contact.email, delivered: emailResult.success !== false });
  }

  if (usePortal) {
    // The portal reads the project request directly; recording availability as
    // a send keeps response reporting and resend/idempotency behavior aligned.
    sends.push({ channel: "portal", at: now, delivered: true });
  }

  await patchFeedbackRequestRecord(orgId, requestId, {
    status: "sent",
    sends: [...previousSends, ...sends],
    delivery_channels: [useSms ? "sms" : "", useEmail ? "email" : "", usePortal ? "portal" : ""].filter(Boolean),
    message_overrides: asObject(options.message_overrides),
    contact,
    last_sent_at: now
  });

  await emitWorkEvent({
    organization_id: orgId,
    branch_id: branchId,
    project_id: project.id,
    type: "feedback.request.sent",
    payload: {
      request_id: requestId,
      channels: sends.map((send) => cleanText(send.channel)),
      link
    },
    context: asObject(options.source),
    idempotency_key: `feedback.request.sent:${requestId}:${previousSends.length}`
  });

  return { ok: true, request_id: requestId, sends, link, ...(smsSkipped ? { sms_skipped: smsSkipped } : {}) };
}

/**
 * The request one project's customer would get now, as they would read it (the link shown as a placeholder): who it goes
 * to, by which channels, the text and the email. The quick feedback setup shows it before asking whether it reads right.
 */
export async function feedbackMessagePreview(orgId: string, projectId: string, branchId = "") {
  const projectDocument = await readDocument(orgId, "projects", cleanText(projectId));
  const project = { id: projectDocument.id, ...asObject(projectDocument.data) };
  const branch = cleanText(branchId || (project as JsonObject).branch_id as string) || "default";
  const { settings } = await readFeedbackSettings(orgId, branch);
  const contact = projectPrimaryContact(project);
  const branding = await feedbackBranding(orgId, branch);
  const vars = { customer_name: contact.name || "there", customer_first_name: firstName(contact.name) || "there", company_name: branding.company_name, project_title: projectTitle(project), link: "[feedback link]" };
  const channels = asObject(settings.channels), messages = asObject(settings.messages);
  const available = await (await import("./setup.js")).availableFeedbackChannels(orgId);
  return {
    customer: { name: contact.name, phone: contact.phone, email: contact.email },
    channels: ["sms", "email", "portal"].filter((key) => available[key as "sms"] && (key === "portal" ? channels.portal === true : channels[key] !== false)),
    sms: mergeFields(cleanText(messages.sms_text), vars),
    email_subject: mergeFields(cleanText(messages.email_subject), vars),
    email_body: messageEmail(mergeFields(cleanText(messages.email_body), messageValues(vars))).text
  };
}

export async function requestProjectFeedback(orgId: string, input: EnsureFeedbackRequestInput & SendFeedbackRequestOptions) {
  const ensured = await ensureFeedbackRequest(orgId, input);
  const sent = await sendFeedbackRequest(orgId, ensured.document.id, input);
  return { request_id: ensured.document.id, created: ensured.created, ...sent };
}

/**
 * A feedback schedule's run (feedback.requestFinished.v1, GP-517, feedback/setup.ts): asks every customer whose work
 * finished (or final payment came in, or crew closed out) between `max_days` and `min_days` ago and who has no request
 * yet. Each project gets the one request any timing gives it (`project:<id>`), so a project is never asked twice.
 */
export async function requestFeedbackForFinishedWork(orgId: string, input: JsonObject, source: JsonObject = {}) {
  const after = cleanText(input.after) || "work_finished";
  const type = after === "final_payment" ? "payment.received" : after === "crew_closeout" ? "crew.checklist.completed" : "work.plan.completed";
  const minDays = Math.max(0, Number(input.min_days) || 0);
  const maxDays = Math.max(minDays + 1, Number(input.max_days) || minDays + 31);
  const now = Date.now();
  const from = new Date(now - maxDays * 86_400_000).toISOString(), to = new Date(now - minDays * 86_400_000).toISOString();
  const { listEventRecords } = await import("../work/storage.js");
  // Newest first; the window's events are the ones whose created_at is between from and to.
  const events = (await listEventRecords(orgId, { type, before: to, limit: 500 }))
    .filter((event) => cleanText(event.created_at) >= from && cleanText(event.project_id))
    .filter((event) => type !== "payment.received" || cleanText(asObject(event.payload).payment_kind).toLowerCase() === "final");
  const projects = [...new Map(events.map((event) => [cleanText(event.project_id), cleanText(event.branch_id) || "default"])).entries()];
  const asked: string[] = [], skipped: string[] = [];
  for (const [projectId, branchId] of projects) {
    try {
      const result = await requestProjectFeedback(orgId, { project_id: projectId, branch_id: branchId, source_key: `project:${projectId}`, source: { type: "automation", automation_id: "feedback.requestFinished.v1", ...source } });
      (result.created ? asked : skipped).push(projectId);
    } catch (error) {
      console.warn("[feedback] a scheduled request failed", projectId, error instanceof Error ? error.message : error);
      skipped.push(projectId);
    }
  }
  return { ok: true, after, window: { from, to }, asked: asked.length, already_asked_or_skipped: skipped.length, project_ids: asked.slice(0, 50) };
}

// ── Public rating page flows ────────────────────────────────────────────────

function reviewOutcome(settings: JsonObject, rating: number) {
  const review = asObject(settings.review);
  const mode = cleanText(review.mode) || "threshold";
  const threshold = Number(review.threshold) || 4;
  const qualifies = mode === "always" || (mode === "threshold" && rating >= threshold);
  const destinations = asArray(review.destinations).map(asObject)
    .filter((destination) => destination.enabled !== false && cleanText(destination.url));
  const showReview = qualifies && destinations.length > 0;
  // Exactly one closing message ever reaches the customer: the review
  // invitation (when destinations are shown), the private low-rating note, or
  // the default thank-you.
  const message = showReview
    ? cleanText(review.prompt)
    : rating < threshold
      ? cleanText(review.low_note)
      : cleanText(asObject(settings.survey).thank_you);
  return {
    show_review: showReview,
    met_threshold: mode !== "never" && rating >= threshold,
    destinations: showReview ? destinations : [],
    message
  };
}

export async function publicFeedbackView(publicToken: string) {
  const found = await findFeedbackRequestByToken(publicToken);
  const data = asObject(found.document.data);
  const branchId = cleanText(data.branch_id) || "default";
  const [{ settings }, branding] = await Promise.all([
    readFeedbackSettings(found.orgId, branchId),
    feedbackBranding(found.orgId, branchId)
  ]);
  const rating = Number(data.rating) || 0;
  const rated = rating > 0;
  const outcome = rated ? reviewOutcome(settings, rating) : null;
  return {
    branding,
    // low_comment_below lets the page swap in the low-rating comment prompt
    // the moment a below-threshold star is tapped.
    survey: { ...asObject(settings.survey), low_comment_below: Number(asObject(settings.review).threshold) || 4 },
    state: {
      rated,
      rating,
      comment: cleanText(data.comment),
      contact_first_name: firstName(cleanText(asObject(data.contact).name))
    },
    ...(outcome ? { review: outcome, message: outcome.message } : {})
  };
}

export async function recordFeedbackOpen(publicToken: string, audit: JsonObject = {}) {
  const found = await findFeedbackRequestByToken(publicToken);
  const data = asObject(found.document.data);
  if (cleanText(data.opened_at)) return { ok: true, already_opened: true };
  const now = new Date().toISOString();
  await patchFeedbackRequestRecord(found.orgId, found.document.id, {
    opened_at: now,
    status: cleanText(data.status) === "rated" ? "rated" : "opened",
    audit: { ...asObject(data.audit), opened: audit }
  });
  await emitWorkEvent({
    organization_id: found.orgId,
    branch_id: cleanText(data.branch_id),
    project_id: cleanText(data.project_id),
    type: "feedback.request.opened",
    payload: { request_id: found.document.id },
    idempotency_key: `feedback.request.opened:${found.document.id}`
  });
  return { ok: true, already_opened: false };
}

export async function submitFeedbackRating(publicToken: string, input: JsonObject, audit: JsonObject = {}) {
  const found = await findFeedbackRequestByToken(publicToken, "rate");
  const data = asObject(found.document.data);
  const branchId = cleanText(data.branch_id) || "default";
  const { settings } = await readFeedbackSettings(found.orgId, branchId);
  const scale = Number(asObject(settings.survey).scale) || 5;
  const rating = Math.round(Number(input.rating));
  if (!Number.isFinite(rating) || rating < 1 || rating > scale) {
    throw badRequest("invalid_rating", `Rating must be between 1 and ${scale}.`);
  }
  const comment = cleanText(input.comment).slice(0, 4000);
  const now = new Date().toISOString();
  const alreadyRated = Number(data.rating) > 0;

  await patchFeedbackRequestRecord(found.orgId, found.document.id, {
    status: "rated",
    rating,
    rating_scale: scale,
    comment,
    rated_at: cleanText(data.rated_at) || now,
    audit: { ...asObject(data.audit), rated: audit }
  });

  const outcome = reviewOutcome(settings, rating);
  const projectId = cleanText(data.project_id);

  // The rating is a first-class project variable: numeric custom fields flow
  // into the stats warehouse as attr:feedback_rating automatically, and
  // project.feedback.* is addressable from automation conditions, {{template}}
  // interpolation, and commission code sandboxes.
  if (projectId) {
    try {
      const projectDocument = await readDocument(found.orgId, "projects", projectId);
      const projectData = asObject(projectDocument.data);
      await upsertDocument(found.orgId, "projects", {
        id: projectId,
        data: {
          ...projectData,
          custom_fields: {
            ...asObject(projectData.custom_fields),
            feedback_rating: rating,
            feedback_rating_scale: scale
          },
          feedback: {
            ...asObject(projectData.feedback),
            rating,
            scale,
            comment,
            rated_at: cleanText(data.rated_at) || now,
            met_review_threshold: outcome.met_threshold,
            request_id: found.document.id
          },
          updated_at: now
        },
        metadata: projectDocument.metadata
      }, { replace: true, mustExist: true });
    } catch { /* the rating record itself is the source of truth; project write is best-effort */ }
  }

  await emitWorkEvent({
    organization_id: found.orgId,
    branch_id: branchId,
    project_id: projectId,
    type: "feedback.rating.recorded",
    payload: {
      request_id: found.document.id,
      rating,
      scale,
      comment,
      met_review_threshold: outcome.met_threshold,
      updated: alreadyRated
    },
    idempotency_key: `feedback.rating.recorded:${found.document.id}:${rating}:${comment.length}`
  });

  return {
    ok: true,
    rating,
    message: outcome.message,
    review: outcome
  };
}

export async function recordFeedbackDestinationClick(publicToken: string, destinationId: string) {
  const found = await findFeedbackRequestByToken(publicToken, "review_click");
  const data = asObject(found.document.data);
  const branchId = cleanText(data.branch_id) || "default";
  const { settings } = await readFeedbackSettings(found.orgId, branchId);
  const destinations = asArray(asObject(settings.review).destinations).map(asObject);
  const destination = destinations.find((entry) => cleanText(entry.id) === cleanText(destinationId));
  if (!destination) throw notFound("feedback_destination_not_found", "Review destination was not found.");
  const now = new Date().toISOString();
  const clicks = asArray(data.destination_clicks).map(asObject);
  await patchFeedbackRequestRecord(found.orgId, found.document.id, {
    destination_clicks: [...clicks, { id: cleanText(destination.id), label: cleanText(destination.label), at: now }]
  });
  await emitWorkEvent({
    organization_id: found.orgId,
    branch_id: branchId,
    project_id: cleanText(data.project_id),
    type: "feedback.review.link_clicked",
    payload: {
      request_id: found.document.id,
      destination_id: cleanText(destination.id),
      destination_label: cleanText(destination.label),
      rating: Number(data.rating) || 0
    },
    idempotency_key: `feedback.review.link_clicked:${found.document.id}:${cleanText(destination.id)}:${clicks.length}`
  });
  return { ok: true, url: cleanText(destination.url) };
}

// ── Summary for the settings page ───────────────────────────────────────────

export async function feedbackRequestSummary(orgId: string, filters: { project_id?: string } = {}) {
  const documents = await listFeedbackRequestRecords(orgId, filters);
  const projectTitles = new Map<string, string>();
  for (const document of documents) {
    const projectId = cleanText(asObject(document.data).project_id);
    if (!projectId || projectTitles.has(projectId)) continue;
    const projectDocument = await readDocument(orgId, "projects", projectId).catch(() => null);
    projectTitles.set(projectId, projectDocument ? projectTitle(asObject(projectDocument.data)) : "");
  }
  const requests = documents.map((document) => {
    const data = asObject(document.data);
    const projectId = cleanText(data.project_id);
    return {
      id: document.id,
      project_id: projectId,
      project_title: projectTitles.get(projectId) || "",
      status: cleanText(data.status),
      contact: asObject(data.contact),
      rating: Number(data.rating) || 0,
      rating_scale: Number(data.rating_scale) || 0,
      comment: cleanText(data.comment),
      sends: asArray(data.sends),
      destination_clicks: asArray(data.destination_clicks),
      last_sent_at: cleanText(data.last_sent_at),
      opened_at: cleanText(data.opened_at),
      rated_at: cleanText(data.rated_at),
      created_at: cleanText(data.created_at)
    };
  });
  const rated = requests.filter((request) => request.rating > 0);
  return {
    requests,
    totals: {
      sent: requests.filter((request) => request.sends.length > 0).length,
      rated: rated.length,
      average_rating: rated.length ? Math.round((rated.reduce((total, request) => total + request.rating, 0) / rated.length) * 100) / 100 : 0,
      review_clicks: requests.reduce((total, request) => total + request.destination_clicks.length, 0)
    }
  };
}
