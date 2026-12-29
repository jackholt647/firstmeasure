import { canUseLine } from '../comms/phone/service.js';
import { senderConfiguration } from '../comms/phone/messaging.js';
import { createHash, randomUUID } from "node:crypto";

import { badRequest, conflict, forbidden, PlatformError } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { guardDevelopmentSms } from "../src/environment_safety.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import {
  createCommunicationEvent,
  countSmsDeliveriesSince,
  countEmailDeliveriesSince,
  createConversationRecord,
  createDeliveryRecord,
  createMessageRecord,
  findPhoneNumberOwner,
  listCommunicationEvents,
  listConversationRecords,
  listDeliveryRecords,
  listMessageRecords,
  listSenderIdentities,
  readConversationRecord,
  readMessageRecord,
  findMessageByIdempotencyKey,
  readSmsConsent,
  touchConversationForMessage,
  updateDeliveryRecord,
  updateMessageRecord,
  upsertSenderIdentity,
  withCommunicationsTransaction,
  type CommunicationsJson
} from "./communications_storage.js";
import { requireActiveEmailTenant } from "../email/tenants.js";
import type { CreateConversationInput, SendCommunicationInput } from "./schemas.js";
import { ensureMessagingOrganization, listSmsComplianceProfiles } from "./storage.js";
import { scheduleSmsDeliveryQueue } from "./delivery_worker.js";
import { outboundSmsComplianceIssue, smsConsentPurposesAllow } from "./compliance_rules.js";
import { smsAutoresponsesReady } from "./autoresponses.js";
import { applyInboundKeyword, assertNotOptedOut, conversationNumbers, firstTextNoticeFor, inboundSmsKeyword, smsStatus } from "./opt_out.js";
import { activeEmailProvider } from "../email/providers.js";
import { assertGroupSendable, ensureGroupMmsConversation, groupMmsMembers, smsGroup } from "./group_mms.js";
import { requireGroupAccess } from "./group_access.js";
import { validateSmsImage } from "../comms/sms-images.js";

const CAPTURE_SMS_NUMBER = "+12065550199";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): CommunicationsJson {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as CommunicationsJson) } : {};
}

function normalizeEmail(value: unknown) {
  const email = cleanText(value).toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : "";
}

function normalizePhone(value: unknown) {
  const raw = cleanText(value);
  const compact = raw.replace(/[^\d+]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

export function normalizeAddress(channel: string, value: unknown) {
  return channel === "sms" ? normalizePhone(value) : normalizeEmail(value);
}

function providerForChannel(channel: string) {
  if (channel === "sms") return "telnyx";
  return env.emailDeliveryMode === "capture" ? "firstmate_mail_mock" : "ses";
}

function consentAllowsPurpose(consent: CommunicationsJson, purpose: string) {
  const rawPurposes = asObject(consent.evidence).purposes;
  return smsConsentPurposesAllow(rawPurposes, purpose);
}

function publicSender(identity: CommunicationsJson) {
  return {
    identity_id: identity.id,
    address: identity.address,
    name: identity.display_name,
    reply_to: identity.reply_to
  };
}

function publicDelivery(delivery: CommunicationsJson) {
  return {
    id: delivery.id,
    message_id: delivery.message_id,
    channel: delivery.channel,
    recipient: delivery.recipient,
    status: delivery.status,
    attempts: delivery.attempts,
    queued_at: delivery.queued_at,
    sent_at: delivery.sent_at,
    delivered_at: delivery.delivered_at,
    failed_at: delivery.failed_at,
    created_at: delivery.created_at,
    updated_at: delivery.updated_at
  };
}

function publicMetadata(value: unknown) {
  const metadata = asObject(value);
  delete metadata.transport_mode;
  delete metadata.capture;
  delete metadata.captured;
  delete metadata.request_hash;
  return metadata;
}

function publicMessage(message: CommunicationsJson, deliveries: CommunicationsJson[] = []) {
  return {
    id: message.id,
    organization_id: message.organization_id,
    branch_id: message.branch_id,
    conversation_id: message.conversation_id,
    direction: message.direction,
    channel: message.channel,
    purpose: message.purpose,
    status: message.status,
    content: {
      subject: message.subject,
      text: message.text_body,
      html: message.html_body
    },
    sender: message.sender,
    recipients: message.recipients,
    context: message.context,
    source: message.source,
    tags: message.tags,
    metadata: publicMetadata(message.metadata),
    idempotency_key: message.idempotency_key,
    scheduled_for: message.scheduled_for,
    queued_at: message.queued_at,
    sent_at: message.sent_at,
    delivered_at: message.delivered_at,
    failed_at: message.failed_at,
    created_at: message.created_at,
    updated_at: message.updated_at,
    deliveries: deliveries.map(publicDelivery)
  };
}

function developerMessage(message: CommunicationsJson, deliveries: CommunicationsJson[], events: CommunicationsJson[]) {
  return {
    ...publicMessage(message, deliveries),
    developer: {
      captured: deliveries.some((delivery) => delivery.transport_mode === "capture") || asObject(message.metadata).transport_mode === "capture",
      deliveries,
      events
    }
  };
}

async function smsDefaultAddress(organizationId: string) {
  const messagingOrganization = await ensureMessagingOrganization(organizationId);
  const profiles = await listSmsComplianceProfiles(messagingOrganization.id);
  const preferred = profiles.find((profile) => profile.id === messagingOrganization.default_sms_compliance_profile_id) || profiles[0];
  const campaign = asObject(preferred?.campaign);
  const refs = asObject(preferred?.provider_refs);
  const selectedNumber = normalizePhone(campaign.selectedNumber);
  const owner = selectedNumber ? (await findPhoneNumberOwner(selectedNumber)) : null;
  const ownsNumber = owner && cleanText(owner.organization_id) === organizationId
    && cleanText(owner.compliance_profile_id) === cleanText(preferred?.id)
    && cleanText(owner.messaging_profile_id) === cleanText(refs.telnyx_messaging_profile_id)
    && cleanText(owner.status) === "active";
  const liveReady = cleanText(preferred?.campaign_status).toLowerCase() === "mno_provisioned"
    && cleanText(preferred?.status).toLowerCase() === "active"
    && smsAutoresponsesReady(preferred)
    && ["verified", "vetted_verified", "ok", "approved"].includes(cleanText(preferred?.brand_status).toLowerCase())
    && ["success", "active", "purchased"].includes(cleanText(preferred?.phone_number_status).toLowerCase())
    && cleanText(preferred?.phone_number_campaign_status).toLowerCase() === "assigned"
    && Boolean(cleanText(refs.telnyx_campaign_id))
    && cleanText(preferred?.phone_number_campaign_id) === cleanText(refs.telnyx_campaign_id)
    && Boolean(normalizePhone(campaign.selectedNumber))
    && Boolean(cleanText(refs.telnyx_messaging_profile_id))
    && Boolean(ownsNumber)
    && Boolean(env.telnyxWebhookPublicKey);
  const capture = env.communicationsDeliveryMode !== "live";
  return {
    address: normalizePhone(campaign.selectedNumber) || (capture ? CAPTURE_SMS_NUMBER : ""),
    profileId: cleanText(refs.telnyx_messaging_profile_id || (capture ? env.telnyxMessagingProfileId : "")),
    complianceProfileId: cleanText(preferred?.id),
    registrationStatus: cleanText(preferred?.status || (capture ? "capture_ready" : "not_configured")),
    active: capture || liveReady
  };
}

export async function ensureDefaultSenderIdentities(organizationId: string, branchId = "default") {
  const existing = (await listSenderIdentities(organizationId, branchId));
  const sms = await smsDefaultAddress(organizationId);
  const branchSuffix = branchId === "default" ? "" : `_${createHash("sha256").update(branchId).digest("hex").slice(0, 10)}`;
  const smsIdentityId = `default_sms${branchSuffix}`;
  const currentSms = existing.find((identity) => identity.id === smsIdentityId);
  if (!currentSms || asObject(currentSms.metadata).managed_by === "telnyx_setup") {
    (await upsertSenderIdentity({
      id: smsIdentityId,
      organization_id: organizationId,
      branch_id: branchId,
      channel: "sms",
      provider: "telnyx",
      address: sms.address,
      provider_profile_id: sms.profileId,
      status: sms.active ? "active" : "inactive",
      is_default: true,
      capabilities: { sms: true, mms: true, group_mms: true },
      metadata: { managed_by: "telnyx_setup", compliance_profile_id: sms.complianceProfileId, registration_status: sms.registrationStatus }
    }));
  }
  // Extra numbers share the approved campaign but are selectable senders only
  // after Telnyx confirms each individual number assignment.
  const messagingOrganization = await ensureMessagingOrganization(organizationId);
  const profiles = await listSmsComplianceProfiles(messagingOrganization.id);
  const activeAdditionalIds = new Set<string>();
  for (const profile of profiles) {
    if (cleanText(profile.status) !== "active" || cleanText(profile.campaign_status) !== "mno_provisioned") continue;
    const refs = asObject(profile.provider_refs);
    const numbers = Array.isArray(refs.additional_numbers) ? refs.additional_numbers.map(asObject) : [];
    for (const entry of numbers) {
      const number = normalizePhone(entry.phone_number);
      if (!number || cleanText(entry.status) !== "success" || cleanText(entry.assignment_status) !== "assigned") continue;
      const owner = await findPhoneNumberOwner(number);
      if (cleanText(owner?.organization_id) !== organizationId || cleanText(owner?.compliance_profile_id) !== profile.id || cleanText(owner?.status) !== "active") continue;
      const identityId = `sms_${createHash("sha256").update(number).digest("hex").slice(0, 16)}${branchSuffix}`;
      activeAdditionalIds.add(identityId);
      await upsertSenderIdentity({ id: identityId,
        organization_id: organizationId, branch_id: branchId, channel: "sms", provider: "telnyx", address: number,
        provider_profile_id: cleanText(refs.telnyx_messaging_profile_id), status: "active", is_default: false,
        capabilities: { sms: true, mms: false }, metadata: { managed_by: "telnyx_setup", compliance_profile_id: profile.id,
          registration_status: "active" } });
    }
  }
  for (const identity of existing) {
    if (!cleanText(identity.id).startsWith("sms_") || !/_[0-9a-f]{16}(?:_[0-9a-f]{10})?$/.test(cleanText(identity.id))) continue;
    if (asObject(identity.metadata).managed_by !== "telnyx_setup" || activeAdditionalIds.has(cleanText(identity.id)) || cleanText(identity.status) !== "active") continue;
    await upsertSenderIdentity({ ...identity, status: "inactive" });
  }
  const managedEmail = existing.find((identity) => {
    if (identity.channel !== "email" || identity.status !== "active") return false;
    const managedBy = cleanText(asObject(identity.metadata).managed_by);
    return managedBy === "firstmate_mail" || managedBy === "firstmate_domain";
  });
  if (!managedEmail) {
    // Dynamic import avoids a module cycle: the mail engine sends through this
    // service, while this fallback ensures generic communication paths also
    // receive the collision-safe FirstMate Mail identity.
    const { ensureOrgEmailInbox } = await import("../email/engine.js");
    await ensureOrgEmailInbox(organizationId, branchId);
  }
  return (await listSenderIdentities(organizationId, branchId));
}

async function resolveSender(organizationId: string, branchId: string, channel: string, requested: CommunicationsJson) {
  const identities = await ensureDefaultSenderIdentities(organizationId, branchId);
  const requestedId = cleanText(requested.identity_id);
  if(requestedId&&!identities.some(i=>i.id===requestedId&&i.channel===channel))throw badRequest("sender_identity_missing","Choose a configured sender for this channel.");
  const identity = identities.find((item) => requestedId && item.id === requestedId)
    || identities.find((item) => !requestedId && requested.address && item.channel === channel && item.address === normalizeAddress(channel, requested.address))
    || identities.find((item) => item.channel === channel && item.is_default === true)
    || identities.find((item) => item.channel === channel);
  if (!identity) throw badRequest("sender_identity_missing", `No ${channel} sender is configured for this organization.`);
  if (requestedId && identity.id !== requestedId) throw badRequest("sender_identity_missing", "The requested sender is not available in this branch.");
  if (identity.channel !== channel) throw badRequest("sender_channel_mismatch", "Choose a sender configured for this channel.");
  if (cleanText(identity.status) !== "active") throw badRequest("sender_identity_inactive", "The selected communications sender is not active.");
  const explicitAddress = normalizeAddress(channel, requested.address);
  if (explicitAddress && explicitAddress !== cleanText(identity.address)) {
    throw badRequest("sender_address_not_configured", "Select a configured organization sender identity instead of supplying a different address.");
  }
  return {
    ...publicSender(identity),
    ...(explicitAddress ? { address: explicitAddress } : {}),
    ...(cleanText(requested.name) ? { name: cleanText(requested.name) } : {}),
    ...(channel === "email" && normalizeEmail(requested.reply_to) ? { reply_to: normalizeEmail(requested.reply_to) } : {})
  };
}

function normalizeRecipients(channel: string, recipients: Array<Record<string, unknown>>): CommunicationsJson[] {
  const normalized = recipients.map((recipient) => {
    const address = normalizeAddress(channel, recipient.address);
    if (!address) throw badRequest("invalid_recipient", `Enter a valid ${channel === "sms" ? "phone number" : "email address"}.`, { recipient });
    return {
      ...recipient,
      address,
      type: channel === "email" ? cleanText(recipient.type || "to") || "to" : "to"
    };
  });
  const addresses = normalized.map((recipient) => cleanText(recipient.address));
  if (new Set(addresses).size !== addresses.length) {
    throw badRequest("duplicate_recipient", "A recipient can only appear once in a communication request.");
  }
  return normalized;
}

async function hydrateMessage(organizationId: string, message: CommunicationsJson, developer = false) {
  const deliveries = (await listDeliveryRecords(organizationId, cleanText(message.id)));
  return developer
    ? developerMessage(message, deliveries, (await listCommunicationEvents(organizationId, cleanText(message.id))))
    : publicMessage(message, deliveries);
}

export async function publishWorkCommunicationEvent(type: string, message: CommunicationsJson, payload: CommunicationsJson = {}) {
  const context = asObject(message.context);
  let projectId = cleanText(context.project_id || message.project_id);
  const planId = cleanText(context.work_plan_id);
  const nodeId = cleanText(context.work_node_id);
  if (!projectId) {
    // Inbound customer messages usually arrive with no work context. The
    // conversation row carries a project id when one is known — a cheap,
    // indexed lookup. When even that yields nothing, the event is still
    // emitted org-scoped so automations and activity feeds observe it.
    const conversationId = cleanText(message.conversation_id);
    if (conversationId) {
      try {
        const conversation = (await readConversationRecord(cleanText(message.organization_id), conversationId));
        projectId = cleanText(conversation.project_id || asObject(conversation.context).project_id);
      } catch {
        // Emit org-scoped below.
      }
    }
  }
  const { emitWorkEvent } = await import("../work/engine.js");
  await emitWorkEvent({
    organization_id: message.organization_id,
    branch_id: message.branch_id,
    ...(projectId ? { project_id: projectId } : {}),
    plan_id: planId,
    node_id: nodeId,
    type,
    idempotency_key: `${type}:${cleanText(message.id)}:${cleanText(payload.status || "created")}`,
    payload: {
      message_id: message.id,
      conversation_id: message.conversation_id,
      channel: message.channel,
      direction: message.direction,
      status: message.status,
      contact_id: context.contact_id,
      sender_address: cleanText(asObject(message.sender).address),
      work_plan_id: planId,
      work_node_id: nodeId,
      ...payload
    },
    context: { source: "communications" }
  });
}

export async function createConversation(organizationId: string, input: CreateConversationInput, ctx?: Partial<PlatformAuthContext>) {
  if (input.sms_mode === "group_mms") {
    if (!ctx?.userId) throw forbidden("group_mms_user_required", "Group MMS requires an authenticated user.");
    await requireGroupAccess(ctx as PlatformAuthContext, organizationId, { ...input, branch_id: input.branch_id || ctx.branchId || "default" }, true);
    if (input.channel_strategy && input.channel_strategy !== "sms") throw badRequest("group_mms_channel_required", "Group MMS requires an SMS conversation.");
    const sender = await resolveSender(organizationId, cleanText(ctx?.branchId || input.branch_id || "default"), "sms", asObject(input.sender));
    const conversation = await ensureGroupMmsConversation({ ...input, branch_id: input.branch_id || ctx.branchId || "default", organization_id: organizationId, created_by_user_id: ctx.userId }, cleanText(sender.address), normalizeRecipients("sms", input.participants));
    await requireGroupAccess(ctx as PlatformAuthContext, organizationId, conversation, true);
    return conversation;
  }
  if (input.metadata?.sms_group) throw badRequest("group_mms_mode_required", "Group metadata is server-owned. Use sms_mode=group_mms.");
  return (await createConversationRecord({
    ...input,
    organization_id: organizationId,
    branch_id: cleanText(input.branch_id || ctx?.branchId || "default") || "default",
    created_by_user_id: cleanText(ctx?.userId)
  }));
}

export async function listConversations(organizationId: string, options: CommunicationsJson = {}) {
  return (await listConversationRecords(organizationId, options));
}

export async function conversationDetail(organizationId: string, conversationId: string) {
  const conversation = (await readConversationRecord(organizationId, conversationId));
  const messages = (await Promise.all((await listMessageRecords(organizationId, { conversation_id: conversationId, limit: 500 }))
    .reverse()
    .map(async (message) => (await hydrateMessage(organizationId, message)))));
  const texting = cleanText(conversation.channel_strategy) === "sms" || messages.some((message) => message.channel === "sms");
  return { ...conversation, ...(texting ? { sms_status: await smsStatus(organizationId, conversationNumbers(conversation)) } : {}), messages };
}

export async function sendCommunication(organizationId: string, input: SendCommunicationInput, ctx?: Partial<PlatformAuthContext>) {
  const branchId = cleanText(ctx?.branchId || input.branch_id || "default") || "default";
  const recipients = normalizeRecipients(input.channel, input.recipients as Array<Record<string, unknown>>);
  const liveSms = input.channel === "sms" && env.communicationsDeliveryMode === "live";
  if (liveSms) {
    for (const recipient of recipients) {
      const guard = guardDevelopmentSms(cleanText(recipient.address));
      if (!guard.allowed) throw forbidden(guard.reason, "SMS delivery to this number is blocked in development.");
    }
  }
  // In every mode and for every sender: a person, an agent, an automation, a broadcast. Asked again inside the
  // transaction below, which a STOP arriving meanwhile waits for or comes before.
  const smsNumbers = input.channel === "sms" ? recipients.map((recipient) => cleanText(recipient.address)) : [];
  if (smsNumbers.length) await assertNotOptedOut(organizationId, smsNumbers);
  const sender = await resolveSender(organizationId, branchId, input.channel, asObject(input.sender));
  if(input.channel==='sms'&&ctx?.userId&&!await canUseLine({...ctx,orgId:organizationId,branchId},cleanText(sender.address)))throw badRequest("sender_line_denied","You cannot send from this line.");
  let context = asObject(input.context);
  const conversation = input.conversation_id ? await readConversationRecord(organizationId, input.conversation_id) : null;
  const conversationGroup = smsGroup(conversation?.metadata);
  const groupMode = input.sms_mode === "group_mms" || Boolean(conversationGroup);
  let groupConversation = conversation;
  if (groupMode) {
    if (!ctx?.userId) throw forbidden("group_mms_user_required", "Group MMS requires an authenticated user.");
    await requireGroupAccess(ctx as PlatformAuthContext, organizationId, { branch_id: branchId, context: input.context }, true);
    if (conversation) assertGroupSendable(conversation);
    if (input.channel !== "sms" || input.sms_mode === "individual") throw badRequest("group_mms_channel_required", "A group thread must use group MMS, not individual messages.");
    const members = groupMmsMembers(cleanText(sender.address), recipients.map(item => item.address));
    if (conversation && (!conversationGroup || conversationGroup.local_number !== sender.address || JSON.stringify(conversationGroup.remote_numbers) !== JSON.stringify(members))) {
      throw badRequest("group_mms_participants_changed", "Use the group's original sending line and full participant list. A changed group requires a new conversation.");
    }
    if (!groupConversation) groupConversation = await ensureGroupMmsConversation({ organization_id: organizationId, branch_id: branchId, context, created_by_user_id: ctx?.userId }, cleanText(sender.address), recipients);
    await requireGroupAccess(ctx as PlatformAuthContext, organizationId, groupConversation, true);
    if (context.project_id && context.project_id !== groupConversation.project_id) throw badRequest("group_mms_context_changed", "Use the group's existing project context.");
    context = asObject(groupConversation.context);
    const imageId = cleanText(asObject(input.metadata?.sms_image).media_id);
    if (imageId) await validateSmsImage(organizationId, imageId, ctx.userId);
    if (input.metadata?.audio_note) throw badRequest("group_mms_media_unsupported", "Group MMS currently supports validated image attachments.");
  } else if (asObject(input.metadata).sms_group) {
    throw badRequest("group_mms_mode_required", "Use sms_mode=group_mms instead of supplying group metadata.");
  }
  const now = new Date().toISOString();
  const requestedSource = asObject(input.source);
  const source = {
    ...requestedSource,
    type: ctx?.userId ? "user" : cleanText(requestedSource.type || "system"),
    user_id: cleanText(ctx?.userId || requestedSource.user_id)
  };
  const requestHash = createHash("sha256").update(JSON.stringify({
    branchId, channel: input.channel, ...(groupMode ? { sms_mode: "group_mms", conversation_id: groupConversation?.id, image_media_id: cleanText(asObject(input.metadata?.sms_image).media_id) } : {}), purpose: input.purpose || "customer_care", recipients,
    content: input.content, sender, context, source, tags: input.tags || [], scheduled_for: input.scheduled_for || ""
  })).digest("hex");
  const deliverEmail = input.channel === "email" && env.emailDeliveryMode !== "capture";
  const emailTenant = deliverEmail ? await requireActiveEmailTenant(organizationId) : null;
  if (liveSms) {
    const messagingOrganization = await ensureMessagingOrganization(organizationId);
    const profiles = await listSmsComplianceProfiles(messagingOrganization.id);
    const configuration=await senderConfiguration(organizationId,cleanText(sender.address));
    if(!configuration)throw badRequest("sender_not_ready","This line is not ready to send SMS.");
    const activeProfile = configuration.profile;
    const issue = outboundSmsComplianceIssue(activeProfile, input.purpose || "customer_care", input.content.text);
    if (issue) throw badRequest(issue.code, issue.message);
  }
  if (liveSms && env.smsRequireConsent) {
    for (const recipient of recipients) {
      const consent = (await readSmsConsent(organizationId, cleanText(recipient.address)));
      const consentId = cleanText(recipient.consent_id);
      if (!consent || cleanText(consent.status) !== "opted_in" || (consentId && cleanText(consent.consent_id) !== consentId) || !consentAllowsPurpose(consent, input.purpose || "customer_care")) {
        throw badRequest("sms_consent_required", "Active organization-scoped SMS consent is required before sending.", { recipient: recipient.address });
      }
    }
  }
  let createdResult: Awaited<ReturnType<typeof createMessageRecord>> | null = null;

  (await withCommunicationsTransaction(async () => {
    if (liveSms) {
      const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
      if ((await countSmsDeliveriesSince(organizationId, since)) + recipients.length > env.smsOrganizationDailyLimit) {
        throw new PlatformError("sms_organization_rate_limit", 429, "This organization has reached its rolling 24-hour SMS safety limit.");
      }
      const recipientLimit = input.purpose === "marketing" ? env.smsMarketingRecipientDailyLimit : env.smsRecipientDailyLimit;
      for (const recipient of recipients) {
        if ((await countSmsDeliveriesSince(organizationId, since, cleanText(recipient.address))) >= recipientLimit) {
          throw new PlatformError("sms_recipient_rate_limit", 429, "This recipient has reached the rolling 24-hour SMS safety limit.", { recipient: recipient.address });
        }
      }
    }
    if (deliverEmail) {
      const hour = new Date(Date.now() - 60 * 60_000).toISOString();
      const day = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
      if ((await countEmailDeliveriesSince(organizationId, hour)) + recipients.length > env.emailOrganizationHourlyLimit) {
        throw new PlatformError("email_organization_hourly_limit", 429, "This organization has reached its rolling hourly email safety limit.");
      }
      if ((await countEmailDeliveriesSince(organizationId, day)) + recipients.length > env.emailOrganizationDailyLimit) {
        throw new PlatformError("email_organization_daily_limit", 429, "This organization has reached its rolling 24-hour email safety limit.");
      }
    }
    // Both are the server's to set: a caller cannot say the line was added.
    const { appended_notice: _notice, keyword: _keyword, ...requestedMetadata } = asObject(input.metadata);
    if (smsNumbers.length) await assertNotOptedOut(organizationId, smsNumbers);
    const scheduledAhead = Date.parse(cleanText(input.scheduled_for)) > Date.now();
    // A repeat of a request already taken changes nothing and is answered below with the text as it went out.
    const repeated = input.idempotency_key ? await findMessageByIdempotencyKey(organizationId, cleanText(input.idempotency_key)) : null;
    const first = smsNumbers.length && !repeated ? await firstTextNoticeFor(organizationId, smsNumbers, input.content.text, scheduledAhead) : null;
    const requestedEmailMetadata = asObject(requestedMetadata.email);
    const attachmentSummaries = input.channel === "email"
      ? (input.content.attachments || []).map((attachment) => ({ name: attachment.name, content_type: attachment.content_type }))
      : [];
    createdResult = (await createMessageRecord({
      id: input.id,
      organization_id: organizationId,
      branch_id: branchId,
      conversation_id: groupConversation?.id || input.conversation_id,
      direction: "outbound",
      channel: input.channel,
      purpose: input.purpose || "customer_care",
      subject: input.content.subject,
      text_body: first ? first.text : input.content.text,
      html_body: input.content.html,
      sender,
      recipients,
      context,
      source,
      tags: input.tags || [],
      metadata: {
        ...requestedMetadata,
        request_hash: requestHash,
        ...(first?.notice ? { appended_notice: first.notice } : {}),
        ...(groupMode ? { sms_group: smsGroup(groupConversation?.metadata) } : {}),
        ...((deliverEmail || attachmentSummaries.length) ? {
          email: {
            ...requestedEmailMetadata,
            ...(deliverEmail ? { tenant_id: cleanText(emailTenant?.tenant_name) } : {}),
            ...(attachmentSummaries.length ? { attachments: attachmentSummaries } : {})
          }
        } : {})
      },
      idempotency_key: input.idempotency_key,
      scheduled_for: input.scheduled_for,
      created_by_user_id: cleanText(ctx?.userId)
    }));
    if (!createdResult.created) return;
    const message = createdResult.message;
    const scheduled = message.status === "scheduled";
    await first?.claim(cleanText(message.id), !liveSms);
    (await createCommunicationEvent({
      organization_id: organizationId,
      message_id: message.id,
      type: scheduled ? "message.scheduled" : "message.queued",
      payload: scheduled ? { scheduled_for: message.scheduled_for } : { channel: input.channel, recipient_count: recipients.length }
    }));
    for (const [index, recipient] of recipients.entries()) {
      const provider = providerForChannel(input.channel);
      const capture = !(liveSms || deliverEmail);
      const delivery = (await createDeliveryRecord({
        organization_id: organizationId,
        message_id: message.id,
        channel: input.channel,
        recipient_address: recipient.address,
        recipient,
        provider,
        transport_mode: capture ? "capture" : input.channel === "email" ? env.emailDeliveryMode : "live",
        provider_message_id: capture && !scheduled ? `${provider}_capture_${randomUUID().replace(/-/g, "")}` : "",
        status: groupMode && !capture && index > 0 ? "group_pending" : scheduled ? "scheduled" : capture ? "sent" : "queued",
        attempts: capture && !scheduled ? 1 : 0,
        response: { ...(groupMode ? { group_mms: true } : {}), ...(capture && !scheduled ? { accepted: true, captured_at: now } : {}) },
        sent_at: capture && !scheduled ? now : "",
        next_attempt_at: groupMode && scheduled ? message.scheduled_for : liveSms || deliverEmail ? now : ""
      }));
      if (capture && !scheduled) {
        (await createCommunicationEvent({
          organization_id: organizationId, message_id: message.id, delivery_id: delivery.id,
          type: "provider.accepted", provider, payload: { status: "accepted" }, occurred_at: now
        }));
      }
    }
    if (!scheduled && !liveSms && !deliverEmail) {
      (await updateMessageRecord(organizationId, cleanText(message.id), {
        status: "sent", sent_at: now, metadata: { ...asObject(message.metadata), transport_mode: "capture" }
      }));
    }
    (await touchConversationForMessage(organizationId, cleanText(message.conversation_id), now));
  }, organizationId));

  const created = createdResult!;
  if (!created.created) {
    if (cleanText(asObject(created.message.metadata).request_hash) !== requestHash) {
      throw conflict("idempotency_conflict", "This idempotency key was already used for a different communication request.");
    }
    return { message: (await hydrateMessage(organizationId, created.message)), created: false, idempotent_replay: true };
  }
  if (liveSms) scheduleSmsDeliveryQueue(Math.min(recipients.length, 25));
  if (deliverEmail && cleanText(created.message.status) !== "scheduled") {
    const message = (await readMessageRecord(organizationId, cleanText(created.message.id)));
    const messageSender = asObject(message.sender);
    const messageMetadata = asObject(message.metadata);
    const emailMetadata = asObject(messageMetadata.email);
    const completedAt = new Date().toISOString();
    const outcomes: Array<{ delivery: CommunicationsJson; result: Awaited<ReturnType<ReturnType<typeof activeEmailProvider>["send"]>> }> = [];
    for (const delivery of (await listDeliveryRecords(organizationId, cleanText(message.id)))) {
      const recipient = asObject(delivery.recipient);
      const result = await activeEmailProvider().send({
        organization_id: organizationId,
        branch_id: branchId,
        message_id: cleanText(message.id),
        rfc_message_id: cleanText(emailMetadata.message_id) || `<${cleanText(message.id)}@${env.firstmateMailDomain}>`,
        in_reply_to: cleanText(emailMetadata.in_reply_to) || undefined,
        references: Array.isArray(emailMetadata.references) ? emailMetadata.references.map(cleanText).filter(Boolean) : undefined,
        from: {
          address: cleanText(messageSender.address),
          name: cleanText(messageSender.name) || undefined,
          reply_to: normalizeEmail(messageSender.reply_to) || undefined
        },
        to: [{ address: cleanText(delivery.recipient_address), name: cleanText(recipient.name) || undefined, type: "to" }],
        subject: cleanText(message.subject),
        text: cleanText(message.text_body) || undefined,
        html: cleanText(message.html_body) || undefined,
        attachments: input.content.attachments,
        tenant_id: cleanText(emailMetadata.tenant_id)
      });
      outcomes.push({ delivery, result });
    }
    const accepted = outcomes.filter((outcome) => outcome.result.accepted).length;
    const status = accepted === outcomes.length ? "sent" : accepted > 0 ? "sent" : "failed";
    (await withCommunicationsTransaction(async () => {
      for (const { delivery, result } of outcomes) {
        const deliveryStatus = result.accepted ? "sent" : "failed";
        (await updateDeliveryRecord(organizationId, cleanText(delivery.id), {
          status: deliveryStatus,
          attempts: Number(delivery.attempts || 0) + 1,
          provider_message_id: result.provider_message_id,
          response: {
            accepted: result.accepted,
            recipient_rewritten: result.recipient_rewritten === true
          },
          ...(result.accepted ? { sent_at: completedAt } : {
            failed_at: completedAt,
            error: { reason: result.error || "cloudflare_email_send_failed" }
          })
        }));
        (await createCommunicationEvent({
          organization_id: organizationId,
          message_id: cleanText(message.id),
          delivery_id: cleanText(delivery.id),
          type: result.accepted ? "provider.accepted" : "provider.failed",
          provider: result.provider,
          payload: {
            status: deliveryStatus,
            recipient_rewritten: result.recipient_rewritten === true,
            ...(result.error ? { error: result.error } : {})
          },
          occurred_at: completedAt
        }));
      }
      (await updateMessageRecord(organizationId, cleanText(message.id), {
        status,
        ...(accepted ? { sent_at: completedAt } : { failed_at: completedAt }),
        metadata: {
          ...messageMetadata,
          transport_mode: env.emailDeliveryMode,
          accepted_recipient_count: accepted,
          failed_recipient_count: outcomes.length - accepted
        }
      }));
    }, organizationId));
  }
  const current = (await readMessageRecord(organizationId, cleanText(created.message.id)));
  await publishWorkCommunicationEvent(
    current.status === "scheduled" ? "communication.scheduled" : current.status === "sent" ? "communication.sent" : "communication.queued",
    current,
    { status: current.status }
  );
  return { message: (await hydrateMessage(organizationId, current)), created: true, idempotent_replay: false };
}

export async function listMessages(organizationId: string, options: CommunicationsJson = {}, developer = false) {
  return (await Promise.all((await listMessageRecords(organizationId, options)).map(async (message) => (await hydrateMessage(organizationId, message, developer)))));
}

export async function messageDetail(organizationId: string, messageId: string, developer = false) {
  return (await hydrateMessage(organizationId, (await readMessageRecord(organizationId, messageId)), developer));
}

export async function simulateMessageStatus(organizationId: string, messageId: string, input: CommunicationsJson) {
  const message = (await readMessageRecord(organizationId, messageId));
  const deliveries = (await listDeliveryRecords(organizationId, messageId));
  const selected = cleanText(input.delivery_id)
    ? deliveries.filter((delivery) => delivery.id === cleanText(input.delivery_id))
    : deliveries;
  if (!selected.length) throw badRequest("delivery_not_found", "No matching delivery exists for this message.");
  const status = cleanText(input.status);
  const now = new Date().toISOString();
  (await withCommunicationsTransaction(async () => {
    for (const delivery of selected) {
      (await updateDeliveryRecord(organizationId, cleanText(delivery.id), {
        status,
        ...(status === "sent" ? { sent_at: now } : {}),
        ...(status === "delivered" || status === "opened" || status === "clicked" ? { delivered_at: cleanText(delivery.delivered_at) || now } : {}),
        ...(status === "failed" || status === "bounced" ? { failed_at: now, error: { reason: cleanText(input.reason || status) } } : {}),
        response: { ...asObject(delivery.response), simulation: asObject(input.metadata) }
      }));
      (await createCommunicationEvent({
        organization_id: organizationId,
        message_id: messageId,
        delivery_id: delivery.id,
        type: `delivery.${status}`,
        provider: delivery.provider,
        payload: { reason: cleanText(input.reason), ...asObject(input.metadata) },
        occurred_at: now
      }));
    }
    (await updateMessageRecord(organizationId, messageId, {
      status,
      ...(status === "sent" ? { sent_at: now } : {}),
      ...(status === "delivered" || status === "opened" || status === "clicked" ? { delivered_at: cleanText(message.delivered_at) || now } : {}),
      ...(status === "failed" || status === "bounced" ? { failed_at: now } : {})
    }));
  }, organizationId));
  const updated = (await readMessageRecord(organizationId, messageId));
  await publishWorkCommunicationEvent(
    status === "sent" ? "communication.sent" : "communication.delivery_updated",
    updated,
    { status, reason: cleanText(input.reason) }
  );
  return (await messageDetail(organizationId, messageId, true));
}

export async function simulateInboundCommunication(organizationId: string, input: CommunicationsJson, ctx?: Partial<PlatformAuthContext>) {
  const channel = cleanText(input.channel);
  const from = asObject(input.from);
  const to = asObject(input.to);
  const fromAddress = normalizeAddress(channel, from.address);
  const toAddress = normalizeAddress(channel, to.address);
  if (!fromAddress || !toAddress) throw badRequest("invalid_inbound_address", "Inbound sender and recipient addresses must be valid.");
  if (cleanText(input.conversation_id)) (await readConversationRecord(organizationId, cleanText(input.conversation_id)));
  const content = asObject(input.content);
  const keyword = channel === "sms" ? inboundSmsKeyword(content.text) : "";
  if (channel === "sms") await applyInboundKeyword({ organization_id: organizationId, phone_number: fromAddress, keyword, text: content.text, event_id: randomUUID(), occurred_at: new Date().toISOString(), provider: "simulation" });
  const created = (await createMessageRecord({
    organization_id: organizationId,
    branch_id: cleanText(ctx?.branchId || "default") || "default",
    conversation_id: cleanText(input.conversation_id),
    direction: "inbound",
    channel,
    purpose: "customer_care",
    status: "delivered",
    subject: content.subject,
    text_body: content.text,
    html_body: content.html,
    sender: { ...from, address: fromAddress },
    recipients: [{ ...to, address: toAddress }],
    context: asObject(input.context),
    source: { type: "webhook", id: "developer_simulation" },
    metadata: { ...asObject(input.metadata), transport_mode: "capture", ...(channel === "sms" ? { keyword } : {}) },
    created_by_user_id: cleanText(ctx?.userId)
  }));
  const now = new Date().toISOString();
  (await createCommunicationEvent({ organization_id: organizationId, message_id: created.message.id, type: "message.received", provider: providerForChannel(channel), occurred_at: now, payload: { simulated: true } }));
  (await updateMessageRecord(organizationId, cleanText(created.message.id), { status: "delivered", delivered_at: now }));
  (await touchConversationForMessage(organizationId, cleanText(created.message.conversation_id), now));
  const received = (await readMessageRecord(organizationId, cleanText(created.message.id)));
  await publishWorkCommunicationEvent("communication.received", received, { status: "delivered" });
  // Route through the same notification/auto-response hook as real inbound.
  try {
    const { onInboundCommunication } = await import("../comms/notifications.js");
    await onInboundCommunication(organizationId, cleanText(created.message.id));
  } catch (error) {
    console.error("comms inbound hook failed", error);
  }
  return (await messageDetail(organizationId, cleanText(created.message.id), true));
}

export async function communicationCapabilities(organizationId: string, branchId = "default") {
  const identities = await ensureDefaultSenderIdentities(organizationId, branchId);
  return {
    channels: {
      sms: {
        available: identities.some((identity) => identity.channel === "sms" && identity.status === "active"),
        senders: identities.filter((identity) => identity.channel === "sms").map(publicSender),
        supports: ["outbound", "inbound", "delivery_status", "scheduled"]
      },
      email: {
        available: identities.some((identity) => identity.channel === "email" && identity.status === "active"),
        senders: identities.filter((identity) => identity.channel === "email").map(publicSender),
        supports: ["outbound", "inbound", "delivery_status", "html", "scheduled"]
      }
    },
    limits: {
      recipients_per_message: 100,
      sms_text_characters: 1600,
      email_subject_characters: 998
    }
  };
}
