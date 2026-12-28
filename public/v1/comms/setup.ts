import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../platform/publication/actions.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { forbidden } from "../platform/errors.js";
import { hasPermission } from "../platform/auth.js";
import { isCapabilityEnabled, saveCapabilityValues } from "../platform/capabilities.js";
import { domainIdentitySends, ensureOrgEmailInbox, FIRSTMATE_MAIL_IDENTITY_ID } from "../email/engine.js";
import { listRegistrations } from "../domains/storage.js";
import { listSenderIdentities } from "../messaging/communications_storage.js";
import { findSmsComplianceProfiles, type SmsComplianceProfile } from "../messaging/storage.js";
import { voiceSettings } from "./calls/settings.js";
import { completeDevelopmentOnboarding, developmentCallStatus } from "./calls/development.js";
import * as voice from "./calls/storage.js";

/**
 * The Communications setup (guided experience `comms.setup`, docs/architecture/guided-experiences.md, FM-491): the
 * first visit to Communications introduces texts, calls and email, then turns on the one the person picks. Texts and
 * calls turn on the organization's Texts and SMS settings; the setup then runs carrier registration (10DLC), the same
 * workflow as Phone Settings (settings/sms-registration.js, FM-510), and the status says where it stands. Email turns on
 * the Email inbox and creates the company's FirstMate Mail address. Billing is the platform billing SMS plan, bought in
 * the browser through the existing quote and checkout. The person chooses how email starts (FM-513): FirstMate Mail, or
 * their own domain (connected or bought in the Domains workflow, settings/domains.js); the status says where that
 * domain stands. Mail is sent from FirstMate Mail until the domain's email records check out (FM-516,
 * domains/email-records.ts), which sets email_configuration_status active and makes the domain's address the sender.
 */
const channel = z.enum(["phone", "email"]);
const startInput = z.object({ channel }).strict();
const completeInput = z.object({ comms_setup: z.array(channel).max(2).optional() }).passthrough();

const PHONE_SWITCHES = { "comms.sms": true, "apps.messaging": true, "platform.sms_settings": true } as const;
const EMAIL_SWITCHES = { "comms.email": true } as const;

type RegistrationState = "none" | "draft" | "attention" | "submitted" | "approved";
const text = (value: unknown) => String(value ?? "").trim().toLowerCase();
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * Where one registration stands, as Phone Settings reads it: approved (an active campaign, or a simulated one on
 * development), submitted (carriers are reviewing it), attention (rejected, failed or suspended), else a draft.
 */
export function smsRegistrationState(profile: SmsComplianceProfile | null | undefined): RegistrationState {
  if (!profile) return "none";
  const refs = record(profile.provider_refs), brand = record(profile.brand), campaign = record(profile.campaign);
  const statuses = [profile.status, profile.brand_status, profile.campaign_status, profile.phone_number_status].map(text);
  if (statuses.some((value) => /fail|reject|unverified|suspend|expire|cancel/.test(value))) return "attention";
  const hasCampaign = !!(refs.telnyx_campaign_id || refs.tcr_campaign_id);
  const mock = brand.mock === true || campaign.mock === true || (Array.isArray(profile.events) && profile.events.some((event) => record(event).mock === true));
  if (hasCampaign && (mock || (statuses[0] === "active" && statuses[2] === "mno_provisioned"))) return "approved";
  if (refs.telnyx_brand_id || refs.tcr_brand_id || campaign.brandId || hasCampaign || ["brand_pending", "brand_submitted", "campaign_submitted", "active"].includes(statuses[0] || "")) return "submitted";
  return "draft";
}
const STATE_ORDER: RegistrationState[] = ["none", "draft", "attention", "submitted", "approved"];
async function registrationState(orgId: string): Promise<RegistrationState> {
  const profiles = await findSmsComplianceProfiles(orgId).catch(() => []);
  return profiles.map(smsRegistrationState).reduce((best, state) => STATE_ORDER.indexOf(state) > STATE_ORDER.indexOf(best) ? state : best, "none" as RegistrationState);
}

/** Carrier registration as the company sees it: on development, "fully onboarded" is a simulated approval. */
export async function phoneRegistration(orgId: string, development?: { onboarded?: boolean } | null): Promise<RegistrationState> {
  return development?.onboarded ? "approved" : registrationState(orgId);
}

/**
 * FM-588: whether texts and calls work yet, for anything that offers New text or New call (the project Comms tab).
 * Texts work once carrier registration is approved; calls once browser calling is on with an active line. Until then
 * a channel is pending while the carriers review the registration, needs attention when they turned it down, and is
 * otherwise still to be set up (the Communications setup continues it).
 */
export type PhoneChannelState = "ready" | "setup" | "pending" | "attention";
export function phoneChannels(registration: RegistrationState, callsOn: boolean, voiceFeature = true): { texts: PhoneChannelState; calls: PhoneChannelState } {
  const waiting: PhoneChannelState = registration === "submitted" ? "pending" : registration === "attention" ? "attention" : "setup";
  // GP-659: with FirstMate calling switched off there is nothing to set up for calls: each person calls from their own
  // phone (tel:) and logs the call, so New call is always offered.
  return { texts: registration === "approved" ? "ready" : waiting, calls: callsOn || !voiceFeature ? "ready" : waiting };
}

/**
 * Each channel in one word for a suggested question's condition (guided facts `comms`, GP-748): `off`, or `ready`, or
 * what is left to do (`setup`, `pending`, `attention`). With FirstMate calling off, calls are made on the person's own
 * phone and logged, so `calls` is ready; `calling` says whether calls run through FirstMate.
 */
export async function commsChannelFacts(orgId: string) {
  const [sms, email, chat, voiceFeature, settings, numbers, registration] = await Promise.all([
    isCapabilityEnabled(orgId, "comms.sms"), isCapabilityEnabled(orgId, "comms.email"), isCapabilityEnabled(orgId, "apps.live_chat"), isCapabilityEnabled(orgId, "comms.voice"),
    voiceSettings(orgId), voice.resources(orgId, "number"), developmentCallStatus(orgId).then((development) => phoneRegistration(orgId, development))
  ]);
  const channels = phoneChannels(registration, settings.enabled === true && numbers.some((number) => number.status === "active"), voiceFeature);
  return { texts: sms ? channels.texts : "off", calls: channels.calls, email: email ? "ready" : "off", chat: chat ? "ready" : "off", calling: voiceFeature ? channels.calls : "off" };
}

function requireManager(ctx: PublicationContext) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !hasPermission(ctx.auth, "manage_company_settings")) {
    throw forbidden("comms_setup_denied", "Company settings access is required to set up communications.");
  }
  return ctx.auth;
}

/**
 * The domain the company's email is moving to, if any (FM-513): the newest one with its address chosen, else the newest
 * one still being verified. `state` is verify (ownership not proved yet), address (no address chosen), records (the
 * address is set; its email records are not) or ready.
 */
export async function emailDomainStatus(orgId: string) {
  const at = (value: unknown) => Date.parse(String(value ?? "")) || 0;
  const registrations = (await listRegistrations(orgId).catch(() => [])).filter((entry) => !["failed", "cancelled", "transferred_out"].includes(text(entry.status)));
  const connected = (entry: Record<string, unknown>) => !!entry.default_email && at(entry.resources_connected_at) >= at(entry.resources_disconnected_at);
  const newest = (list: Array<Record<string, unknown>>) => list.sort((a, b) => at(b.resources_connected_at || b.submitted_at) - at(a.resources_connected_at || a.submitted_at))[0];
  const domain = newest(registrations.filter(connected)) || newest(registrations.filter((entry) => !entry.resources_disconnected_at));
  if (!domain) return null;
  const verified = !!domain.verified_at || ["ready_to_connect", "active"].includes(text(domain.status));
  const state = !verified ? "verify" : !connected(domain) ? "address" : text(domain.email_configuration_status) === "active" ? "ready" : "records";
  return { name: String(domain.domain || ""), address: connected(domain) ? String(domain.default_email) : "", state };
}

/** What is on: read only. Nothing is created (the inbox address is shown once email is on and has one). */
export async function commsSetupStatus(ctx: PublicationContext) {
  const orgId = ctx.organizationId;
  const [texts, email, voiceFeature, settings, numbers, smsNumbers, development, registration] = await Promise.all([
    isCapabilityEnabled(orgId, "comms.sms"),
    isCapabilityEnabled(orgId, "comms.email"),
    isCapabilityEnabled(orgId, "comms.voice"),
    voiceSettings(orgId),
    voice.resources(orgId, "number"),
    listSenderIdentities(orgId, ctx.auth?.branchId || "default", "sms"),
    developmentCallStatus(orgId),
    registrationState(orgId)
  ]);
  const registered = development?.onboarded ? "approved" : registration;
  // The address mail is sent from: the company's domain once its email records check out (FM-516), else FirstMate Mail.
  const identities = email ? (await listSenderIdentities(orgId, ctx.auth?.branchId || "default", "email")).filter((identity) => identity.status !== "disabled" && identity.address) : [];
  const inbox = identities.find(domainIdentitySends) || identities.find((identity) => identity.id === FIRSTMATE_MAIL_IDENTITY_ID) || identities[0];
  const domain = await emailDomainStatus(orgId);
  const activeNumbers = numbers.filter((number) => number.status === "active");
  const calls = settings.enabled === true && activeNumbers.length > 0;
  return {
    phone: {
      texts,
      calls,
      numbers: activeNumbers.map((number) => String(number.phone_number || number.id || "")),
      texting_numbers: smsNumbers.filter((identity) => identity.status === "active").map((identity) => identity.address),
      // On development, "fully onboarded" is a simulated approval (Phone Settings shows its registration as done).
      registration: registered,
      // GP-659: FirstMate calling (browser calls on company numbers) is its own switch; off, calls use the person's phone.
      voice: voiceFeature,
      channels: phoneChannels(registered, calls, voiceFeature),
      ...(development ? { development: { onboarded: development.onboarded } } : {})
    },
    email: { on: email, address: inbox?.address || "", domain },
    done: { phone: texts, email }
  };
}

export async function startCommsSetup(ctx: PublicationContext, value: unknown) {
  const auth = requireManager(ctx);
  const input = startInput.parse(value);
  if (input.channel === "email") {
    await saveCapabilityValues(ctx.organizationId, EMAIL_SWITCHES);
    // The company inbox is the FirstMate Mail identity; creating it here is the same call the inbox read makes.
    await ensureOrgEmailInbox(ctx.organizationId, auth.branchId || "default");
  } else {
    await saveCapabilityValues(ctx.organizationId, PHONE_SWITCHES);
    // FM-584: the company inbox is live as soon as any channel is: the hosted SMS policy pages give it as the contact
    // address, and mail to it lands in Communications (with a notification) even before email is set up.
    await ensureOrgEmailInbox(ctx.organizationId, auth.branchId || "default");
    // On development there is no carrier: registration is simulated, and once it is submitted the shared test line
    // stands in for the number (as Phone Settings' "Skip to fully onboarded"). Before that, the setup runs the workflow.
    const development = await developmentCallStatus(ctx.organizationId);
    const registered = ["submitted", "approved"].includes(await registrationState(ctx.organizationId));
    if (development && !development.onboarded && registered) await completeDevelopmentOnboarding(auth).catch(() => null);
    // GP-676: registered with the agent (or in Settings), the Call center's own setup has nothing left to ask.
    if (registered) {
      try { await (await import("../guided-experiences/service.js")).markGuidedCompleted(auth, "comms.call_center_setup", { via: "registration" }); } catch { /* the setup offers itself again */ }
    }
  }
  return commsSetupStatus(ctx);
}

export function registerCommsSetupPublication() {
  const base = { version: "1", domain: "comms", implementation: backendImplementationDigest(), outputSchema: { type: "object" }, executionKinds: ["api", "agent", "module"] as const };
  const policy = { scopes: ["organization" as const], permissions: ["manage_company_settings"], capabilities: ["apps.comms"] };
  registerAction({ ...base, id: "comms.setup.status", description: "Read which communication channels (texts and calls, email) the organization has set up, and where carrier registration (10DLC) stands.",
    inputSchema: { type: "object" }, policy, effect: "read", idempotency: "none",
    execute: (ctx) => commsSetupStatus(ctx) });
  registerAction({ ...base, id: "comms.setup.start", description: "Turn on texts and calls (phone) or the email inbox (email) for the organization, as the Communications setup does. Carrier registration (10DLC) is the Phone Settings workflow; on development, starting phone again after it is submitted connects the shared test line.",
    inputSchema: zodToJsonSchema(startInput, { $refStrategy: "none" }) as Record<string, unknown>,
    policy, effect: "write", idempotency: "required",
    validateInput: (input) => { startInput.parse(input); },
    execute: (ctx, _target, input) => startCommsSetup(ctx, input) });
  registerAction({ ...base, id: "comms.setup.complete", description: "Finish the Communications setup: report what is set up. Turning channels on is comms.setup.start.",
    inputSchema: zodToJsonSchema(completeInput, { $refStrategy: "none" }) as Record<string, unknown>,
    policy, effect: "write", idempotency: "required",
    execute: (ctx) => { requireManager(ctx); return commsSetupStatus(ctx); } });
}
