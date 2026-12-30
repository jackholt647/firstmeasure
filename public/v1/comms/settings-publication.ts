// Communications' settings for the assistant (docs/architecture/communications-app.md, "Settings"): what the settings
// window saves, as actions. My phone, numbers, teams and texts are the phone-settings.* actions
// (comms/phone/publication.ts), retries and call results are work.configuration.save, templates are the assistant's
// message tools, and turning a channel on is comms.setup.start. Each action is the page's own writer run as the person,
// so what a page may not do is refused here too. A change names only what changes; the rest stays as it is.

import { z } from "zod";

import { badRequest } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { appGroupSchema } from "../platform/app-groups.js";
import { chatSettingsSchema } from "../chat/schemas.js";
import { publishCommsAction as publish } from "./agent-publication.js";
import { voiceSettingsSchema } from "./calls/settings.js";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const text = (value: unknown) => String(value ?? "").trim();
const branch = (ctx: PlatformAuthContext) => ctx.branchId || "default";
/** What is given on top of what is there; a list is replaced whole. */
function onTop(now: unknown, change: Json): Json {
  const out = { ...object(now) };
  for (const [key, value] of Object.entries(change)) if (value !== undefined) out[key] = value && typeof value === "object" && !Array.isArray(value) ? onTop(out[key], value as Json) : value;
  return out;
}
const some = (value: Json) => Object.values(value).some((one) => one !== undefined);
const anything = z.record(z.string(), z.unknown());
const SETTINGS = "manage_company_settings", PHONES = "manage_communications|manage_company_settings";

const inbox = z.object({
  tell: z.enum(["everyone", "chosen", "no_one"]).optional().describe("Who is told when a customer writes. chosen uses user_ids and role_ids."),
  user_ids: z.array(z.string().trim().min(1).max(180)).max(50).optional(),
  role_ids: z.array(z.string().trim().min(1).max(180)).max(50).optional(),
  forward_new_email_to: z.union([z.string().trim().email().max(320), z.literal("")]).optional().describe("Email from someone who is on no project is also sent here; empty turns that off.")
}).strict();
/** The calling settings a person sees on Settings › Calls. How calls are carried is not among them. */
const callsInput = z.object(Object.fromEntries(([
  "enabled", "service_location", "emergency_policy_confirmed", "timezone", "business_hours", "holidays", "recording_enabled", "transcription_enabled", "voicemail_transcription_enabled",
  "recording_policy_confirmed", "recording_retention_days", "disclosure", "require_disposition", "wrap_up_seconds", "max_concurrent_calls", "max_call_minutes", "daily_call_limit", "daily_spend_limit"
] as const).map((key) => [key, unwrap(voiceSettingsSchema.shape[key]).optional()]))).strict();
function unwrap(field: z.ZodTypeAny): z.ZodTypeAny { return field instanceof z.ZodDefault ? unwrap(field.removeDefault()) : field; }

let registered = false;
export function registerCommsSettingsPublication() {
  if (registered) return; registered = true;

  publish({
    id: "comms.settings.read", effect: "read", permission: PHONES, capability: "apps.comms",
    description: "Read Communications' settings: who is told about messages (inbox), calling (calls: office hours, recording, limits), website chat (chat), the call lists there are (lists) and the app's layout. Numbers, teams, personal phone preferences and automatic texts are the phone-settings data; retries and call results are work.configuration.read.",
    input: z.object({}).strict(), output: z.object({ inbox: anything, calls: anything, chat: anything, lists: z.array(anything), layout: anything }),
    execute: async (ctx) => {
      const [{ loadCommsSettings }, { voiceSettings }, { loadChatSettings }, { listCallLists }, { readAppGroups }] = await Promise.all([import("./settings.js"), import("./calls/settings.js"), import("../chat/service.js"), import("./call-lists.js"), import("../platform/app-groups.js")]);
      const [settings, voice, chat, lists, groups] = await Promise.all([loadCommsSettings(ctx.orgId, branch(ctx)), voiceSettings(ctx.orgId), loadChatSettings(ctx.orgId, branch(ctx)), listCallLists(ctx.orgId), readAppGroups(ctx.orgId)]);
      const to = settings.notifications, chosen = to.target_role_ids.length + to.target_user_ids.length > 0;
      return JSON.parse(JSON.stringify({
        inbox: { tell: to.enabled === false ? "no_one" : chosen ? "chosen" : "everyone", user_ids: to.target_user_ids, role_ids: to.target_role_ids, forward_new_email_to: settings.email_forwarding.enabled ? settings.email_forwarding.fallback_email : "" },
        calls: Object.fromEntries(Object.keys(callsInput.shape).map((key) => [key, (voice as Json)[key]])),
        chat, layout: object(groups.communications),
        lists: (lists.call_lists as Json[]).filter((list) => !text(list.owner_user_id)).map((list) => ({ key: list.key, title: list.title, status: list.status, icon: list.icon, user_ids: list.assigned_user_ids, role_ids: list.assigned_role_ids, waiting: Number(list.pending_count) || 0 }))
      }));
    }
  });

  publish({
    id: "comms.settings.inbox.save", permission: SETTINGS, capability: "apps.comms",
    description: "Change who is told when a customer writes (everyone, chosen people or roles, or no one) and where email from someone new is also sent. Only what is given changes.",
    input: inbox, output: z.object({ saved: z.literal(true) }),
    check: (input) => { if (!some(input)) throw badRequest("settings_empty", "Say what to change."); if (input.tell === "chosen" && !input.user_ids?.length && !input.role_ids?.length) throw badRequest("settings_people_required", "Say who is told."); },
    execute: async (ctx, input) => {
      const { loadCommsSettings, saveCommsSettings } = await import("./settings.js");
      const now = await loadCommsSettings(ctx.orgId, branch(ctx)), to = { ...now.notifications };
      if (input.user_ids) to.target_user_ids = input.user_ids;
      if (input.role_ids) to.target_role_ids = input.role_ids;
      if (input.tell) to.enabled = input.tell !== "no_one"; else if (input.user_ids?.length || input.role_ids?.length) to.enabled = true;
      if (input.tell === "everyone") { to.target_user_ids = []; to.target_role_ids = []; }
      const forward = input.forward_new_email_to;
      await saveCommsSettings(ctx.orgId, branch(ctx), { ...now, notifications: to, ...(forward === undefined ? {} : { email_forwarding: { ...now.email_forwarding, enabled: !!forward, fallback_email: forward || now.email_forwarding.fallback_email } }) });
      return { saved: true as const };
    }
  });

  publish({
    id: "comms.settings.calls.save", permission: PHONES, capability: "comms.voice",
    description: "Change calling for the company: office hours and closed days, recording and writing out calls or voicemail (needs recording_policy_confirmed, which only the person can confirm), the time between calls, and the daily limits. business_hours is the whole week: { day 0-6 from Sunday, open HH:MM, close HH:MM }. Turning calling on needs service_location, the address 911 is sent to. Only what is given changes.",
    input: callsInput, output: z.object({ saved: z.literal(true) }),
    check: (input) => { if (!some(input)) throw badRequest("settings_empty", "Say what to change."); },
    execute: async (ctx, input) => {
      const [{ storedVoiceSettings }, { configureVoice }] = await Promise.all([import("./calls/settings.js"), import("./calls/voice.js")]);
      await configureVoice(ctx, { ...await storedVoiceSettings(ctx.orgId), ...input });
      return { saved: true as const };
    }
  });

  publish({
    id: "comms.settings.chat.save", domain: "chat", permission: SETTINGS, capability: "apps.live_chat",
    description: "Change website chat: on or off, on the website and in the customer portal, its colors, title and corner, its first message, what it says when nobody is here, what it asks first, when the team answers and who is told. Use only words the person gave or approved for what customers read. Only what is given changes.",
    input: chatSettingsSchema, output: z.object({ saved: z.literal(true) }),
    check: (input) => { if (!some(input)) throw badRequest("settings_empty", "Say what to change."); },
    execute: async (ctx, input) => {
      const { loadChatSettings, saveChatSettings } = await import("../chat/service.js");
      await saveChatSettings(ctx.orgId, branch(ctx), onTop(await loadChatSettings(ctx.orgId, branch(ctx)), input), ctx);
      return { saved: true as const };
    }
  });

  publish({
    id: "comms.settings.list.save", permission: PHONES, capability: "apps.comms",
    description: "Add a shared call list or change one: its name, icon, who calls it (no one named means everyone) and whether it shows. Leave key out for a new list. This is the list itself; who is on it is comms.callList.add.",
    input: z.object({
      key: z.string().trim().min(1).max(120).optional(), title: z.string().trim().min(1).max(180).optional(), icon: z.string().trim().regex(/^fa-[a-z0-9-]{1,40}$/).optional(),
      user_ids: z.array(z.string().trim().min(1).max(180)).max(200).optional(), role_ids: z.array(z.string().trim().min(1).max(180)).max(50).optional(), shown: z.boolean().optional()
    }).strict(), output: z.object({ key: z.string(), title: z.string() }),
    check: (input) => { if (!input.key && !input.title) throw badRequest("list_title_required", "Give the list a name."); },
    execute: async (ctx, input, receiptId) => {
      const { ensureCallList, listCallLists } = await import("./call-lists.js");
      if (input.key && !((await listCallLists(ctx.orgId)).call_lists as Json[]).some((list) => list.key === input.key && !text(list.owner_user_id))) throw badRequest("list_missing", "There is no shared call list with that key. comms.settings.read names them.");
      const saved = object(await ensureCallList(ctx.orgId, {
        key: input.key || `list-${receiptId.replace(/[^a-zA-Z0-9]/g, "").slice(-12).toLowerCase()}`, ...(input.key ? {} : { kind: "general" }),
        ...(input.title ? { title: input.title } : {}), ...(input.icon ? { icon: input.icon } : {}), ...(input.user_ids ? { assigned_user_ids: input.user_ids } : {}), ...(input.role_ids ? { assigned_role_ids: input.role_ids } : {}),
        ...(input.shown === undefined ? {} : { status: input.shown ? "active" : "archived" }), actor_email: text(ctx.user?.email)
      }));
      return { key: text(saved.key), title: text(saved.title) };
    }
  });

  publish({
    id: "comms.settings.layout.save", permission: SETTINGS, capability: "apps.comms",
    description: "Change how Communications is laid out for everyone. members gives each part (inbox, lists, manager) a place: group is a tab in Communications, standalone a line of its own in the main menu, both or hidden; default is the tab it opens on.",
    input: z.object({ default: z.string().trim().max(80), members: z.record(z.string(), z.enum(["group", "standalone", "both", "hidden"])) }).strict(), output: z.object({ saved: z.literal(true) }),
    check: (input) => { const parsed = appGroupSchema.safeParse(input); if (!parsed.success) throw badRequest("layout_invalid", parsed.error.issues[0]?.message || "That layout is not valid."); },
    execute: async (ctx, input) => { await (await import("../platform/app-groups.js")).saveAppGroup(ctx.orgId, "communications", input); return { saved: true as const }; }
  });

  publish({
    id: "comms.settings.doNotText.add", permission: SETTINGS, capability: "comms.sms",
    description: "Put a phone number on the company's do not text list, when a customer asked not to be texted. Nothing is sent and texts waiting for it are dropped. They come off it by texting START, or when a person here confirms their permission in Communications; you cannot do that for them.",
    input: z.object({ phone_number: z.string().trim().min(7).max(40) }).strict(), output: z.object({ phone_number: z.string() }),
    execute: async (ctx, input, receiptId) => {
      const [{ normalizePhone }, { upsertSmsConsent }, { stopWaitingTexts }] = await Promise.all([import("./calls/settings.js"), import("../messaging/communications_storage.js"), import("../messaging/opt_out.js")]);
      const phone_number = normalizePhone(input.phone_number);
      if (!phone_number) throw badRequest("invalid_phone_number", "Give the whole phone number.");
      await upsertSmsConsent({ organization_id: ctx.orgId, phone_number, status: "opted_out", consent_id: receiptId, contact_id: "", source: "manual_admin", evidence: { purposes: ["customer_care"], disclosure_version: "staff-opt-out", recorded_by_user_id: ctx.userId } });
      await stopWaitingTexts(ctx.orgId, phone_number, "firstmate");
      return { phone_number };
    }
  });
}
