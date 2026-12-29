// HTTP surface for Project Comms — the unified per-project communications
// hub. Mounted at /v1/comms.

import type { FastifyPluginAsync } from "fastify";
import { ZodError, z } from "zod";

import "./capabilities.js";
import "./instructions.js";
import "./definition.js";
import { registerCustomerCallsApi } from "./calls/api.js";
import { registerListMessagingApi } from "./list-messaging-api.js";
import { projectContext as customerCallProjectContext, manageCalls } from "./calls/service.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { assertCanReadConversation, assertCanReply, readableChannels } from "./channels.js";
import { readMediaFile } from "../platform/storage.js";
import { PlatformError, forbidden } from "../platform/errors.js";
import { validSmsImageToken, validateSmsImage } from "./sms-images.js";
import { emailImageUrl, readEmailImage } from "./email-images.js";
import {
  dispatchAutoReplyDraft,
  dismissAutoReplyDraft,
  orgCommsFeed,
  orgCommsInboxPage,
  orgConversationDetail,
  projectChatConversations,
  projectCommsFeed,
  projectCommsOverview,
  projectEmailThreadDetail,
  projectEmailThreads,
  projectSmsConversation,
  searchComms,
  sendDirectMessage,
  sendProjectEmail,
  sendProjectSms,
  simulateProjectInbound
} from "./service.js";
import {
  createCommsTemplate,
  deleteCommsTemplate,
  listAutoReplyRecords,
  listCommsAgentThreads,
  listCommsAgentMessages,
  listCommsTemplates,
  updateCommsTemplate
} from "./storage.js";
import { COMMS_AGENT_ID } from "./definition.js";
import {
  createThreadForAgent,
  listThreadsForAgent,
  readThreadForAgent,
  runAgentTurn
} from "../agents/runtime.js";
import { importLegacyThreads } from "../agents/storage.js";
import { loadCommsSettings, saveCommsSettings, loadProjectCommsOverrides, saveProjectCommsOverrides } from "./settings.js";
import { loadChatSettings, teamSendMessage } from "../chat/service.js";
import { ensureDefaultSenderIdentities, sendCommunication } from "../messaging/communications_service.js";
import { resources as voiceResources } from './calls/storage.js';
import { loadEmailAttachments, MAX_EMAIL_ATTACHMENTS } from "./email-attachments.js";

const objectSchema = z.object({}).passthrough();
const emailAddressListSchema = z.array(z.string().trim().min(1).max(500)).max(100);

const sendEmailSchema = z.object({
  to: z.union([z.string().trim().max(500), emailAddressListSchema]).optional(),
  cc: emailAddressListSchema.optional(),
  bcc: emailAddressListSchema.optional(),
  subject: z.string().trim().min(1).max(998),
  text: z.string().min(1).max(100_000),
  html: z.string().max(500_000).optional(),
  // Files the sender uploaded for this email (comms/email-attachments.ts); Markdown marks a body from the rich editor.
  attachments: z.array(z.object({ media_id: z.string().trim().min(1).max(180) })).max(MAX_EMAIL_ATTACHMENTS).optional(),
  format: z.enum(["text", "markdown"]).optional(),
  conversation_id: z.string().trim().max(180).optional(),
  idempotency_key: z.string().trim().max(500).optional()
});

const sendSmsSchema = z.object({
  to: z.union([z.string().trim().max(40), z.array(z.string().trim().min(1).max(40)).min(1).max(20)]).optional(),
  text: z.string().trim().max(1600),
  conversation_id: z.string().trim().max(180).optional(),
  business_number: z.string().trim().max(40).optional(),
  idempotency_key: z.string().trim().max(500).optional(),
  audio_note: objectSchema.optional(),
  image: z.object({ media_id: z.string().trim().min(1).max(180) }).optional()
}).refine(value => value.text || value.image || cleanText(asObject(value.audio_note).media_id), { message: "Enter a message or attach an image or audio note." });

const replyEmailSchema = sendEmailSchema.pick({ html: true, attachments: true, format: true });

const newMessageSchema = z.object({
  channel: z.enum(["email", "sms"]),
  project_id: z.string().trim().max(180).optional(),
  to: z.array(z.string().trim().min(1).max(500)).min(1).max(100),
  cc: emailAddressListSchema.optional(),
  bcc: emailAddressListSchema.optional(),
  // Who the addresses are, as the sender picked them: { "<address>": { name, contact_id } }.
  names: z.record(z.object({ name: z.string().max(300).optional(), contact_id: z.string().max(180).optional() })).optional(),
  subject: z.string().trim().max(998).optional(),
  text: z.string().max(100_000),
  html: z.string().max(500_000).optional(),
  format: z.enum(["text", "markdown"]).optional(),
  attachments: sendEmailSchema.shape.attachments,
  business_number: z.string().trim().max(40).optional(),
  audio_note: objectSchema.optional(),
  image: z.object({ media_id: z.string().trim().min(1).max(180) }).optional(),
  idempotency_key: z.string().trim().max(500).optional()
}).superRefine((value, check) => {
  const fail = (message: string, path: string) => check.addIssue({ code: "custom", message, path: [path] });
  if (value.channel === "email") { if (!value.subject) fail("Add a subject.", "subject"); if (!value.text.trim()) fail("Write a message.", "text"); }
  else { if (value.text.length > 1600) fail("Texts can be up to 1600 characters.", "text"); if (!value.text.trim() && !value.image && !cleanText(asObject(value.audio_note).media_id)) fail("Enter a message or attach an image or audio note.", "text"); }
});

const simulateSchema = z.object({
  channel: z.enum(["email", "sms"]),
  text: z.string().trim().min(1).max(10_000),
  subject: z.string().trim().max(998).optional()
});

const templateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  channel: z.enum(["sms", "email"]),
  category: z.string().trim().max(80).optional().default(""),
  subject: z.string().trim().max(998).optional().default(""),
  body: z.string().min(1).max(100_000),
  variables: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]*$/).max(80)).max(50).optional().default([]),
  active: z.boolean().optional().default(true)
});

const templatePatchSchema = templateSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  "Provide at least one template field to update."
);

const VIEW_PERMISSION = "view_comms|view_projects|manage_projects|manage_company_settings";
const SEND_PERMISSION = "send_comms|send_communications|manage_projects|manage_company_settings";
const SETTINGS_PERMISSION = "manage_company_settings";
const PROJECT_SETTINGS_PERMISSION = "manage_projects|manage_company_settings";

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function getParam(params: unknown, key: string) {
  const source = params && typeof params === "object" ? params as Record<string, unknown> : {};
  return cleanText(source[key]);
}

function getQuery(query: unknown, key: string) {
  const source = query && typeof query === "object" ? query as Record<string, unknown> : {};
  return cleanText(source[key]);
}

export const registerCommsApi: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler',async request=>{
    const projectId=getParam(request.params,'projectId');if(!projectId)return;
    const ctx=await requirePlatformAuth(request,{orgId:getParam(request.params,'orgId')});await customerCallProjectContext(ctx,projectId);
  });
  await app.register(registerCustomerCallsApi);
  // Create the FTS index + triggers at boot so every message written after
  // this point is indexed; pre-existing rows are backfilled once.
  const { getCommsDatabase } = await import("./storage.js");
  try { getCommsDatabase(); } catch (error) { app.log.error(error, "comms schema init failed"); }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.code(400);
      return reply.send({ ok: false, error: "validation_error", issues: error.issues });
    }
    if (error instanceof PlatformError) {
      reply.code(error.statusCode);
      return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null });
    }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected comms error occurred." });
  });

  registerListMessagingApi(app);

  app.get("/", async () => ({
    ok: true,
    api: "comms",
    endpoints: {
      overview: "/organizations/:orgId/projects/:projectId/overview",
      feed: "/organizations/:orgId/projects/:projectId/feed",
      search: "/organizations/:orgId/search",
      settings: "/organizations/:orgId/settings"
    }
  }));

  app.get("/public/sms-images/:orgId/:mediaId/:token", async (request, reply) => {
    const orgId = getParam(request.params, "orgId"), mediaId = getParam(request.params, "mediaId");
    if (!validSmsImageToken(orgId, mediaId, getParam(request.params, "token"))) throw forbidden("invalid_sms_image_link", "This image link is invalid.");
    const file = await readMediaFile(orgId, mediaId);
    if (!/^image\/(jpeg|png|gif)$/.test(file.contentType)) throw forbidden("invalid_sms_image", "This is not a text image.");
    reply.header("Content-Type", file.contentType);
    reply.header("Content-Length", String(file.bytes.length));
    reply.header("Cache-Control", "private, max-age=3600");
    return reply.send(file.bytes);
  });

  // A picture in an email the company writes (email-images.ts): its address for the writer, and the picture for the reader.
  app.post("/organizations/:orgId/email-images", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const auth = await requirePlatformAuth(request, { orgId, permission: SEND_PERMISSION });
    return { ok: true, url: await emailImageUrl(orgId, cleanText(asObject(request.body).media_id), auth.userId) };
  });
  app.get("/public/email-images/:orgId/:mediaId/:token", async (request, reply) => {
    const file = await readEmailImage(getParam(request.params, "orgId"), getParam(request.params, "mediaId"), getParam(request.params, "token"));
    reply.header("Content-Type", file.contentType);
    reply.header("Content-Length", String(file.bytes.length));
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    return reply.send(file.bytes);
  });

  // ── Overview + feed ──────────────────────────────────────────────────────

  app.get("/organizations/:orgId/projects/:projectId/overview", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    await customerCallProjectContext(ctx,getParam(request.params,"projectId"));
    return { ok: true, overview: await projectCommsOverview(orgId, ctx.branchId || "default", getParam(request.params, "projectId")) };
  });

  app.get("/organizations/:orgId/projects/:projectId/feed", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx=await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    await customerCallProjectContext(ctx,getParam(request.params,"projectId"));
    return {
      ok: true,
      messages: (await projectCommsFeed(orgId, getParam(request.params, "projectId"), {
        channel: getQuery(request.query, "channel") || undefined,
        limit: Number(getQuery(request.query, "limit")) || undefined
      }))
    };
  });

  // ── Email ────────────────────────────────────────────────────────────────

  app.get("/organizations/:orgId/projects/:projectId/email/threads", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.email" });
    return { ok: true, threads: (await projectEmailThreads(orgId, getParam(request.params, "projectId"), ctx.userId)) };
  });

  app.get("/organizations/:orgId/projects/:projectId/email/threads/:conversationId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.email" });
    return { ok: true, thread: (await projectEmailThreadDetail(orgId, getParam(request.params, "projectId"), getParam(request.params, "conversationId"))) };
  });

  app.post("/organizations/:orgId/projects/:projectId/email/send", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.email" });
    const { attachments: attached, format, ...body } = sendEmailSchema.parse(request.body ?? {});
    const files = attached?.length ? await loadEmailAttachments(orgId, attached.map((item) => item.media_id), ctx.userId) : null;
    const metadata = {
      ...(format === "markdown" ? { email_format: "markdown" } : {}),
      ...(files ? { email_attachments: files.summaries } : {})
    };
    const result = await sendProjectEmail(orgId, ctx.branchId || "default", getParam(request.params, "projectId"), {
      ...body,
      ...(files ? { attachments: files.files } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
      source: { type: "user", user_id: ctx.userId }
    }, ctx);
    return { ok: true, ...result };
  });

  // ── SMS ──────────────────────────────────────────────────────────────────

  app.get("/organizations/:orgId/projects/:projectId/sms", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.sms" });
    return {
      ok: true,
      ...(await projectSmsConversation(
        orgId,
        ctx.branchId || "default",
        getParam(request.params, "projectId"),
        getQuery(request.query, "conversation_id")
      ))
    };
  });

  app.post("/organizations/:orgId/projects/:projectId/sms/send", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.sms" });
    const body = sendSmsSchema.parse(request.body ?? {});
    if(body.business_number){
      const available=(await voiceResources(orgId,'number')).some(line=>line.phone_number===body.business_number&&line.status==='active'&&cleanText(line.branch_id||'default')===(ctx.branchId||'default')&&(!cleanText(line.assigned_user_id)||cleanText(line.assigned_user_id)===ctx.userId));
      if(!available)throw forbidden('business_line_unavailable','Choose a company line available to you.');
    }
    const result = await sendProjectSms(orgId, ctx.branchId || "default", getParam(request.params, "projectId"), {
      ...body,
      source: { type: "user", user_id: ctx.userId }
    }, ctx);
    return { ok: true, ...result };
  });

  // ── Portal chat ──────────────────────────────────────────────────────────

  app.get("/organizations/:orgId/projects/:projectId/chat", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.portal_chat" });
    const settings = await loadChatSettings(orgId, ctx.branchId || "default");
    return { ok: true, conversations: (await projectChatConversations(orgId, getParam(request.params, "projectId"))), voice: settings.voice };
  });

  app.post("/organizations/:orgId/projects/:projectId/chat/:conversationId/messages", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.portal_chat" });
    const body = objectSchema.parse(request.body ?? {});
    const settings = await loadChatSettings(orgId, ctx.branchId || "default");
    const result = await teamSendMessage(orgId, ctx, settings as never, getParam(request.params, "conversationId"), {
      message: String(body.message ?? body.text ?? ""),
      metadata: asObject(body.audio_note).media_id ? { audio_note: asObject(body.audio_note) } : undefined,
      idempotency_key: cleanText(body.idempotency_key) || undefined
    });
    return { ok: true, ...result };
  });

  // ── Search ───────────────────────────────────────────────────────────────

  app.get("/organizations/:orgId/search", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx=await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.search" });
    await customerCallProjectContext(ctx,getQuery(request.query,'project_id'));
    return {
      ok: true,
      results: (await searchComms(orgId, getQuery(request.query, "q"), {
        ...await readableChannels(ctx),
        branch_id:manageCalls(ctx)?undefined:ctx.branchId||'default',
        project_id: getQuery(request.query, "project_id") || undefined,
        channel: getQuery(request.query, "channel") || undefined,
        limit: Number(getQuery(request.query, "limit")) || undefined
      }))
    };
  });

  // ── Settings ─────────────────────────────────────────────────────────────

  app.get("/organizations/:orgId/settings", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    return { ok: true, settings: await loadCommsSettings(orgId, ctx.branchId || "default") };
  });

  app.put("/organizations/:orgId/settings", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SETTINGS_PERMISSION });
    const body = objectSchema.parse(request.body ?? {});
    const settings = await saveCommsSettings(orgId, ctx.branchId || "default", body.settings ?? body);
    return { ok: true, settings };
  });

  // Reusable SMS/email copy. Templates are branch-scoped so local teams can
  // tune wording without changing another branch's customer communication.
  app.get("/organizations/:orgId/templates", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION });
    const channel = getQuery(request.query, "channel").toLowerCase();
    if (channel && !["sms", "email"].includes(channel)) {
      throw new PlatformError("invalid_template_channel", 400, "Template channel must be SMS or email.");
    }
    const activeQuery = getQuery(request.query, "active").toLowerCase();
    const active = activeQuery === "true" ? true : activeQuery === "false" ? false : undefined;
    return {
      ok: true,
      templates: (await listCommsTemplates(orgId, ctx.branchId || "default", {
        ...(channel ? { channel } : {}),
        ...(typeof active === "boolean" ? { active } : {})
      }))
    };
  });

  app.post("/organizations/:orgId/templates", async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SETTINGS_PERMISSION });
    const input = templateSchema.parse(request.body ?? {});
    const template = (await createCommsTemplate(orgId, ctx.branchId || "default", input));
    reply.code(201);
    return { ok: true, template };
  });

  app.put("/organizations/:orgId/templates/:templateId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SETTINGS_PERMISSION });
    const input = templatePatchSchema.parse(request.body ?? {});
    const template = (await updateCommsTemplate(
      orgId,
      ctx.branchId || "default",
      getParam(request.params, "templateId"),
      input
    ));
    return { ok: true, template };
  });

  app.delete("/organizations/:orgId/templates/:templateId", async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SETTINGS_PERMISSION });
    (await deleteCommsTemplate(orgId, ctx.branchId || "default", getParam(request.params, "templateId")));
    reply.code(204);
    return reply.send();
  });

  app.get("/organizations/:orgId/projects/:projectId/settings", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    return { ok: true, overrides: await loadProjectCommsOverrides(orgId, getParam(request.params, "projectId")) };
  });

  app.put("/organizations/:orgId/projects/:projectId/settings", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, csrf: true, permission: PROJECT_SETTINGS_PERMISSION, capability: "apps.comms" });
    const body = objectSchema.parse(request.body ?? {});
    const overrides = await saveProjectCommsOverrides(orgId, getParam(request.params, "projectId"), body.overrides ?? body);
    return { ok: true, overrides };
  });

  // ── AI agent ─────────────────────────────────────────────────────────────

  // Interactive comms-agent threads run on the centralized agent framework;
  // the focus project rides the framework thread's subject_id. Pre-framework
  // threads are imported lazily (marker-guarded, per org/project/user).
  async function importLegacyCommsThreads(orgId: string, projectId: string, userId: string) {
    (await importLegacyThreads({
      agentId: COMMS_AGENT_ID,
      marker: `comms_legacy_import:${orgId}:${projectId}:${userId}`,
      listThreads: async () => (await listCommsAgentThreads(orgId, projectId, userId, 100)),
      listMessages: async (threadId) => (await listCommsAgentMessages(orgId, threadId, 500)),
      subjectField: "project_id"
    }));
  }

  app.get("/organizations/:orgId/projects/:projectId/agent/threads", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.agent" });
    const projectId = getParam(request.params, "projectId");
    (await importLegacyCommsThreads(orgId, projectId, ctx.userId));
    return { ok: true, threads: (await listThreadsForAgent(COMMS_AGENT_ID, orgId, { actorUserId: ctx.userId, subjectId: projectId })) };
  });

  app.post("/organizations/:orgId/projects/:projectId/agent/threads", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: VIEW_PERMISSION, capability: "comms.agent" });
    const thread = (await createThreadForAgent(COMMS_AGENT_ID, {
      orgId,
      branchId: ctx.branchId || "default",
      subjectId: getParam(request.params, "projectId"),
      actorUserId: ctx.userId
    }));
    return { ok: true, thread };
  });

  app.get("/organizations/:orgId/projects/:projectId/agent/threads/:threadId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.agent" });
    (await importLegacyCommsThreads(orgId, getParam(request.params, "projectId"), ctx.userId));
    return { ok: true, ...(await readThreadForAgent(COMMS_AGENT_ID, orgId, getParam(request.params, "threadId"), ctx.userId)) };
  });

  app.post("/organizations/:orgId/projects/:projectId/agent/threads/:threadId/messages", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: VIEW_PERMISSION, capability: "comms.agent" });
    const body = objectSchema.parse(request.body ?? {});
    const threadId = getParam(request.params, "threadId");
    (await readThreadForAgent(COMMS_AGENT_ID, orgId, threadId, ctx.userId));
    const result = await runAgentTurn(COMMS_AGENT_ID, {
      orgId,
      branchId: ctx.branchId || "default",
      threadId,
      message: String(body.message ?? body.text ?? ""),
      ctx,
      actorUserId: ctx.userId,
      subjectId: getParam(request.params, "projectId")
    });
    return { ok: true, ...result };
  });

  // ── Global communications center (org-wide inboxes) ─────────────────────

  app.get("/organizations/:orgId/inbox", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx=await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    const projectId=getQuery(request.query,"project_id"),owner=getQuery(request.query,"owner");
    if(projectId)await customerCallProjectContext(ctx,projectId);
    return {
      ok: true,
      ...await orgCommsInboxPage(orgId, {
        ...await readableChannels(ctx),
        // A view's filters (config library comms_view, GP-745): one project, whose they are, who had the last word.
        project_id:projectId||undefined,
        owner_user_id:owner==="me"?ctx.userId:owner==="none"?"none":undefined,
        needs_reply:getQuery(request.query,"needs_reply")==="true",
        missed:getQuery(request.query,"missed")==="true",
        before: getQuery(request.query, "before") || undefined,
        user_id:ctx.userId,
        snoozed:getQuery(request.query,'snoozed')==='true',
        branch_id:manageCalls(ctx)?undefined:ctx.branchId||"default",
        channel: getQuery(request.query, "channel") || undefined,
        status: getQuery(request.query, "status") || undefined,
        limit: Number(getQuery(request.query, "limit")) || undefined
      })
    };
  });

  // Messages waiting to go out: automation steps, planned sends and messages somebody timed.
  app.get("/organizations/:orgId/upcoming", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    const { upcomingMessages } = await import("./upcoming.js");
    return { ok: true, ...await upcomingMessages(ctx) };
  });

  app.get("/organizations/:orgId/feed", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx=await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    return {
      ok: true,
      messages: (await orgCommsFeed(orgId, {
        ...await readableChannels(ctx),
        branch_id:manageCalls(ctx)?undefined:ctx.branchId||"default",
        channel: getQuery(request.query, "channel") || undefined,
        limit: Number(getQuery(request.query, "limit")) || undefined
      }))
    };
  });

  app.get("/organizations/:orgId/conversations/:conversationId", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx=await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "apps.comms" });
    const conversation=(await orgConversationDetail(orgId,getParam(request.params,'conversationId')));
    if(!manageCalls(ctx)&&cleanText(asObject(conversation).branch_id||'default')!==(ctx.branchId||'default'))throw forbidden('conversation_branch_forbidden','This conversation belongs to another branch.');
    await customerCallProjectContext(ctx,cleanText(asObject(conversation).project_id));
    await assertCanReadConversation(ctx,asObject(conversation));
    return { ok: true, conversation };
  });

  // Channel-appropriate reply on any conversation: email threads through the
  // org inbox, SMS goes out the business number, webchat rides the live-chat
  // team-send path (presence, read state, and widget delivery included).
  app.post("/organizations/:orgId/conversations/:conversationId/reply", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "apps.comms" });
    const body = objectSchema.parse(request.body ?? {});
    const conversationId = getParam(request.params, "conversationId");
    const detail = (await orgConversationDetail(orgId, conversationId)) as Record<string, unknown>;
    const channel = cleanText(detail.channel);
    const projectId = cleanText(detail.project_id);
    const text = String(body.message ?? body.text ?? "");
    if(!manageCalls(ctx)&&cleanText(detail.branch_id||'default')!==(ctx.branchId||'default'))throw forbidden('conversation_branch_forbidden','This conversation belongs to another branch.');
    if(projectId)await customerCallProjectContext(ctx,projectId);
    await assertCanReply(ctx,detail);
    if (channel === "webchat") {
      const settings = await loadChatSettings(orgId, ctx.branchId || "default");
      const result = await teamSendMessage(orgId, ctx, settings as never, conversationId, {
        message: text,
        metadata: asObject(body.audio_note).media_id ? { audio_note: asObject(body.audio_note) } : undefined,
        idempotency_key: cleanText(body.idempotency_key) || undefined
      });
      return { ok: true, ...result };
    }
    if (channel === "sms") {
      const imageId=cleanText(asObject(body.image).media_id);
      if((!text.trim()&&!imageId)||text.length>1600)throw new PlatformError('invalid_text_message',400,'Enter a text message or attach an image.');
      const requested=cleanText(body.business_number),lines=(await voiceResources(orgId,'number')).filter(n=>n.status==='active'&&cleanText(n.branch_id||'default')===(ctx.branchId||'default')&&(!cleanText(n.assigned_user_id)||cleanText(n.assigned_user_id)===ctx.userId));
      if(requested&&!lines.some(line=>line.phone_number===requested))throw forbidden('business_line_unavailable','Choose a company line available to you.');
      const identities=(await ensureDefaultSenderIdentities(orgId,ctx.branchId||'default')).filter(n=>n.channel==='sms'&&n.status==='active');
      const sender=identities.find(n=>n.address===requested)||(!requested?identities.find(n=>n.is_default):null);
      if(!sender)throw new PlatformError('sms_sender_unavailable',400,'This line is not ready to send text messages.');
      const result = projectId?await sendProjectSms(orgId, ctx.branchId || "default", projectId, {
        text,conversation_id:conversationId,business_number:cleanText(sender.address),audio_note: asObject(body.audio_note),...(imageId?{image:{media_id:imageId}}:{}),idempotency_key: cleanText(body.idempotency_key) || undefined
      }, ctx):await sendCommunication(orgId,{
        branch_id:ctx.branchId||'default',conversation_id:conversationId,channel:'sms',purpose:'customer_care',sender:{identity_id:sender.id},
        recipients:(Array.isArray(detail.participants)?detail.participants:[]).map(asObject).filter(p=>cleanText(p.type)!=='internal'&&/^\+[1-9]\d{7,14}$/.test(cleanText(p.address))).map(p=>({address:cleanText(p.address)})),
        content:{text},context:{},metadata:imageId?{sms_image:await validateSmsImage(orgId,imageId,ctx.userId)}:{},idempotency_key:cleanText(body.idempotency_key)||undefined
      } as never,ctx);
      return { ok: true, ...result };
    }
    // GP-745: the reply box sends the same formatted email with files from both tabs, about a project or not.
    const email = replyEmailSchema.parse(body);
    const files = email.attachments?.length ? await loadEmailAttachments(orgId, email.attachments.map((item) => item.media_id), ctx.userId) : null;
    const metadata = { ...(email.format === "markdown" ? { email_format: "markdown" } : {}), ...(files ? { email_attachments: files.summaries } : {}) };
    const content = {
      subject: cleanText(body.subject) || `Re: ${cleanText(detail.subject) || "your message"}`.replace(/^Re: Re:/i, 'Re:'),
      text,
      html: email.html,
      conversation_id: conversationId,
      ...(files ? { attachments: files.files } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
      idempotency_key: cleanText(body.idempotency_key) || undefined
    };
    const result = projectId
      ? await sendProjectEmail(orgId, ctx.branchId || "default", projectId, content, ctx)
      : await sendDirectMessage(orgId, ctx.branchId || "default", { channel: "email", to: [], ...content }, ctx);
    return { ok: true, ...result };
  });

  // A new text or email, about a project or not (the Send menu of the Communications tab, GP-745).
  app.post("/organizations/:orgId/messages", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const body = newMessageSchema.parse(request.body ?? {});
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: body.channel === "email" ? "comms.email" : "comms.sms" });
    const branchId = ctx.branchId || "default";
    if (body.project_id) await customerCallProjectContext(ctx, body.project_id);
    if (body.channel === "email") {
      const files = body.attachments?.length ? await loadEmailAttachments(orgId, body.attachments.map((item) => item.media_id), ctx.userId) : null;
      const metadata = { ...(body.format === "markdown" ? { email_format: "markdown" } : {}), ...(files ? { email_attachments: files.summaries } : {}) };
      const content = { to: body.to, cc: body.cc, bcc: body.bcc, subject: cleanText(body.subject), text: body.text, html: body.html, ...(files ? { attachments: files.files } : {}),
        ...(Object.keys(metadata).length ? { metadata } : {}), idempotency_key: body.idempotency_key };
      return { ok: true, ...(body.project_id
        ? await sendProjectEmail(orgId, branchId, body.project_id, { ...content, source: { type: "user", user_id: ctx.userId } }, ctx)
        : await sendDirectMessage(orgId, branchId, { channel: "email", names: body.names, ...content }, ctx)) };
    }
    if (body.business_number && !(await voiceResources(orgId, "number")).some((line) => line.phone_number === body.business_number && line.status === "active"
      && cleanText(line.branch_id || "default") === branchId && (!cleanText(line.assigned_user_id) || cleanText(line.assigned_user_id) === ctx.userId))) throw forbidden("business_line_unavailable", "Choose a company line available to you.");
    const content = { to: body.to, text: body.text, business_number: body.business_number, audio_note: body.audio_note, image: body.image, idempotency_key: body.idempotency_key };
    return { ok: true, ...(body.project_id
      ? await sendProjectSms(orgId, branchId, body.project_id, { ...content, source: { type: "user", user_id: ctx.userId } }, ctx)
      : await sendDirectMessage(orgId, branchId, { channel: "sms", names: body.names, ...content }, ctx)) };
  });

  // ── AI auto-reply drafts ─────────────────────────────────────────────────

  app.get("/organizations/:orgId/projects/:projectId/auto-replies", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: VIEW_PERMISSION, capability: "comms.agent" });
    return {
      ok: true,
      auto_replies: (await listAutoReplyRecords(orgId, {
        project_id: getParam(request.params, "projectId"),
        status: getQuery(request.query, "status") || undefined
      }))
    };
  });

  app.post("/organizations/:orgId/projects/:projectId/auto-replies/:autoReplyId/send", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.agent" });
    const record = await dispatchAutoReplyDraft(orgId, ctx.branchId || "default", getParam(request.params, "projectId"), getParam(request.params, "autoReplyId"), ctx);
    return { ok: true, auto_reply: record };
  });

  app.post("/organizations/:orgId/projects/:projectId/auto-replies/:autoReplyId/dismiss", async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.agent" });
    const record = await dismissAutoReplyDraft(orgId, getParam(request.params, "projectId"), getParam(request.params, "autoReplyId"));
    return { ok: true, auto_reply: record };
  });

  // ── Test-mode inbound simulation ─────────────────────────────────────────

  app.post("/organizations/:orgId/projects/:projectId/simulate-inbound", async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: PROJECT_SETTINGS_PERMISSION, capability: "apps.comms" });
    const body = simulateSchema.parse(request.body ?? {});
    const result = await simulateProjectInbound(orgId, ctx.branchId || "default", getParam(request.params, "projectId"), body, ctx);
    return { ok: true, ...result };
  });
};
