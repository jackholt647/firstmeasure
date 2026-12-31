import { closeRequestGlobalScope, runWithRequestGlobalScope } from "../platform/storage.js";
import { closeCompanyCacheScope, runWithCompanyCacheScope } from "../platform/company-cache.js";
import { installCommerceContext } from "../commerce/profile.js";
import { registerCollaborationApi } from "../collaboration/api.js";
import { registerWorkforceApi } from "../workforce/api.js";
import { registerPlatformBillingApi } from "../platform-billing/api.js";
import { installAiUsageContext } from "../ai-usage/context.js";
import { registerAiUsageApi } from "../ai-usage/api.js";
import { registerProductRequestApi, registerProductRequestStaffApi } from "../product-requests/api.js";
import { registerPublicationApi } from "../platform/publication/api.js";
import { registerDocumentModuleRoutes } from "../documents/modules/api.js";
import { registerWorkApi } from "../work/api.js";
import { registerWebsitesApi } from "../websites/api.js";
import { registerTrainingApi } from "../training/api.js";
import { registerStatsApi } from "../stats/api.js";
import { registerSignupSandboxApi } from "../signup-sandbox/api.js";
import { registerSignupJourneyApi } from "../signup-journey/api.js";
import { registerSignupSuiteApi } from "../signup-suite/api.js";
import { registerScopesApi } from "../scopes/api.js";
import { registerCrmAppApi } from "../crm/api.js";
import { registerGuidedExperiencesApi } from "../guided-experiences/api.js";
import { registerConfigLibraryApi } from "../config-library/api.js";
import { registerRoutingApi } from "../routing/api.js";
import { registerMediaSearchApi } from "../media-search/routes.js";
import { registerSlotsApi } from "../platform/slots/api.js";
import { registerListActionsApi } from "../platform/list-actions/api.js";
import { registerReadsApi } from "../platform/reads.js";
import { registerPublicLinksApi } from "../public-links/api.js";
import { registerFinancingApi } from "../financing/api.js";
import { registerPayrollApi } from "../payroll/api.js";
import { registerAssigneeTrackingPayrollRoutes, registerAssigneeTrackingPersonRoutes } from "../assignee-tracking/api.js";
import { registerMessagingApi } from "../messaging/api.js";
import { registerFinancialsApi } from "../financials/api.js";
import { registerFeedbackApi } from "../feedback/api.js";
import { registerEquipmentApi } from "../equipment/api.js";
import { registerDomainsApi } from "../domains/api.js";
import { registerDocumentsApi } from "../documents/api.js";
import { registerConnectionsApi } from "../connections/api.js";
import { registerCommsApi } from "../comms/api.js";
import { registerChatApi } from "../chat/api.js";
import { registerChannelsApi } from "../channels/api.js";
import { registerCallsApi } from "../calls/api.js";
import { registerAssistantApi } from "../assistant/api.js";
import { registerAppointmentsApi } from "../appointments/api.js";
import { registerAgentsApi } from "../agents/api.js";
import { registerAudioNotesApi } from "../audio-notes/api.js";
import { installFullHouseAccess } from '../firstmeasure/full_house.js';
import cors from "@fastify/cors";
import { installStaffTracking } from "../staff_tracking/api.js";
import multipart from "@fastify/multipart";
import type { FastifyReplyFromHooks } from "@fastify/reply-from";
import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { IncomingHttpHeaders } from "node:http";

import { registerCanvassingApi } from "../canvassing/api.js";
import { registerCommunicationsApi } from "../communications/api.js";
import { registerCodeReportsApi } from "../code-reports/api.js";
import { registerPlatformCallListApi } from "../comms/call-lists-api.js";
import { registerListsApi } from "../comms/lists-api.js";
import { registerCrmApi } from "../internal/crm/api.js";
import { referralServiceRoutes } from "../internal/crm/referrals_service.js";
import { registerFirstMeasureApi } from "../firstmeasure/api.js";
import { installPricingContext } from "../firstmeasure/pricing_config.js";
import { registerPricingAdmin } from "../firstmeasure/pricing_admin.js";
import { registerFirstMeasureRemoteApi } from "../firstmeasure-remote/api.js";
import { registerEmailApi } from "../email/api.js";
import { registerInternalApi } from "../internal/api.js";
import { registerFlagConsoleApi, registerFlagEnrollApi } from "../internal/flags-api.js";
import { installDiagnostics } from "../internal/diagnostics.js";
import { registerFormsApi } from "../forms/api.js";
import { registerFlowsApi } from "../flows/api.js";
import { registerEditModeApi } from "../edit-mode/api.js";
import { registerAutomationsApi } from "../automations/api.js";
import { registerAppStudioApi } from "../app-studio/api.js";
import { registerApiAccess } from "../api-access/api.js";
import { registerOAuthWellKnown } from "../api-access/oauth.js";
import { registerAppStudioApps } from "../app-studio/apps.js";
import { registerMaterialsApi } from "../materials/api.js";
import { registerPricebookSettingsApi } from "../pricebook/settings-api.js";
import { registerPaymentsApi } from "../payments/api.js";
import { registerPlatformApi } from "../platform/api.js";
import { registerMobileApi } from "../mobile/api.js";
import { registerProposalsApi } from "../proposals/api.js";
import { registerPublicFirstMeasureApi } from "../public-firstmeasure/api.js";
import { registerWeatherApi } from "../weather/api.js";
import { registerVisualRoutes } from "../visuals/api.js";
import { env } from "./config/env.js";
import { installRouteAccess } from "../platform/security/route-access.js";
import { corsDelegator, installBrowserProtections } from "../platform/security/browser.js";
import { setServiceApp } from "../platform/security/service.js";
import { installOfflineIdempotency } from "../platform/offline/idempotency.js";
import { registerOfflineApi } from "../platform/offline/api.js";
import "../platform/security/route-access-tables.js";
import { devConsoleRoutes } from "./routes/dev_console.js";
import { rootRoutes } from "./routes/root.js";
import { completionLogFields, installRequestContext } from "./request_context.js";
import { installBodyLimits } from "./body_limits.js";

export function legacyProxyReplyOptions(
  request: Pick<FastifyRequest, "body" | "headers" | "raw">,
  options: FastifyReplyFromHooks
): FastifyReplyFromHooks {
  const rawContentType = request.headers["content-type"];
  const contentType = String(Array.isArray(rawContentType) ? rawContentType[0] ?? "" : rawContentType ?? "")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType === "multipart/form-data") {
    // The multipart parser marks the request but leaves the raw stream unread.
    // reply-from only forwards a request body when Fastify's body is set.
    request.body = request.raw;
    return options;
  }
  if (contentType !== "application/x-www-form-urlencoded") return options;
  if (!request.body || typeof request.body !== "object" || Buffer.isBuffer(request.body)) return options;

  // The application-wide form parser has already converted the payload into an
  // object before @fastify/http-proxy sees it. Passing that object implicitly
  // makes reply-from treat it as raw form bytes and Buffer.byteLength throws.
  // Supplying it as an explicit body makes reply-from JSON-encode it and update
  // the upstream content type, which the compatibility API accepts.
  return { ...options, contentType: undefined, body: request.body };
}

/**
 * What a web node answers for `/v1/internal` and `/v1/communications` when the compatibility host does not
 * (docs/scaling/compatibility-host.md). The proxy's own answer was a 500 whose message was the socket error, private
 * address included ("connect ECONNREFUSED 10.x.x.x:80"). Only these routes fail: the rest of the node keeps serving,
 * and readiness never depended on that host (src/runtime_health.ts).
 */
export function legacyProxyUnavailable(error: { statusCode?: number; code?: string } | null | undefined) {
  // The host answered too slowly: the request may still have been carried out there, so callers must not assume it failed.
  // A connect timeout also carries 504, but nothing was sent: that is the host being unreachable.
  const timedOut = error?.statusCode === 504 && error?.code !== "UND_ERR_CONNECT_TIMEOUT";
  return {
    statusCode: timedOut ? 504 : 503,
    retryAfterSeconds: 15,
    body: timedOut
      ? { ok: false, success: false, error: "compatibility_service_timeout", message: "This part of FirstMate took too long to answer. Check whether the change was saved before trying again." }
      : { ok: false, success: false, error: "compatibility_service_unavailable", message: "This part of FirstMate is temporarily unavailable. Try again in a minute." }
  };
}

export function legacyProxyOnError(reply: FastifyReply, failure: { error: Error & { statusCode?: number; code?: string } }) {
  const answer = legacyProxyUnavailable(failure.error);
  reply.request.log.warn({ err: failure.error, upstream: "compatibility" }, "The compatibility host did not answer a proxied request.");
  void reply.code(answer.statusCode).header("retry-after", String(answer.retryAfterSeconds)).header("cache-control", "no-store").send(answer.body);
}

export async function buildApp() {
  const app = Fastify({
    // 16 MB unless a route says otherwise; upload routes keep 128 MB (src/body_limits.ts).
    bodyLimit: env.apiBodyLimitBytes,
    logger: {
      level: env.logLevel,
      // "request completed" carries the method, route pattern, organization and database checkouts (src/request_context.ts).
      serializers: { res: completionLogFields }
    }
  });
  // Before every other hook, so each request's database use and organization are counted from its first hook on.
  installRequestContext(app);
  installBodyLimits(app);
  // Each request reads an organization's global document once (platform/storage.ts runWithRequestGlobalScope).
  app.addHook("onRequest", (request, _reply, done) => runWithRequestGlobalScope(request, done));
  app.addHook("onResponse", (request, _reply, done) => { closeRequestGlobalScope(request); done(); });
  // Company data is reused across requests while its version holds (docs/architecture/company-cache.md).
  app.addHook("onRequest", (request, _reply, done) => runWithCompanyCacheScope(request, done));
  app.addHook("onResponse", (request, _reply, done) => { closeCompanyCacheScope(request); done(); });
  // First, so every covered route registered below is checked (docs/architecture/request-security.md).
  installRouteAccess(app);
  // Every request's AI provider calls are attributed to it (docs/architecture/ai-usage.md).
  installAiUsageContext(app);
  installBrowserProtections(app);
  setServiceApp(app);
  // After the route gate, before every plugin: a queued offline change that is sent twice runs once (docs/architecture/offline.md#server).
  installOfflineIdempotency(app);
  installFullHouseAccess(app);
  void app.register(registerPlatformBillingApi, { prefix: "/v1/platform-billing" });
  installDiagnostics(app);
  installPricingContext(app);
  installCommerceContext(app);
  installStaffTracking(app);
  void app.register(registerPricingAdmin, { prefix: "/v1/firstmeasure/admin/prices" });

  if (env.clusterNodeRole === "legacy" && env.legacyProxySecret) {
    app.addHook("onRequest", async (request, reply) => {
      if (request.url.startsWith("/v1/health/")) return;
      if (request.url.split("?", 1)[0] === "/v1/platform/auth/session") return;
      // This exact private endpoint verifies its own signed PHP receipt.
      if (request.url.split("?", 1)[0] === "/v1/private/staff-tracking") return;
      if (String(request.headers["x-firstmeasure-legacy-proxy"] ?? "") !== env.legacyProxySecret) {
        return reply.code(403).send({ ok: false, error: "legacy_proxy_required" });
      }
    });
  }

  void app.register(cors, {
    // Credentials only for our own origins (platform/security/browser.ts).
    delegator: corsDelegator,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Accept", "Authorization", "Idempotency-Key", "Cache-Control", "Pragma", "X-Requested-With", "X-Platform-CSRF", "X-CSRF-Token", "X-FirstMeasure-Debug"],
    exposedHeaders: ["X-FirstMeasure-Debug-Trace"]
  });

  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    } catch (error) {
      done(error as Error);
    }
  });

  if (!app.hasContentTypeParser("multipart/form-data")) {
    await app.register(multipart, {
      limits: {
        fileSize: 128 * 1024 * 1024,
        files: 8,
        fields: 64
      }
    });
  }

  try {
    const { default: compress } = await import("@fastify/compress");
    await app.register(compress, {
      global: true,
      encodings: ["br", "gzip", "deflate"],
      threshold: 1024
    });
  } catch (error) {
    app.log.warn({ err: error }, "Response compression is unavailable; continuing without it.");
  }

  void app.register(devConsoleRoutes);
  void app.register(rootRoutes);
  void app.register(registerCanvassingApi, { prefix: "/v1/canvassing" });
  void app.register(registerCodeReportsApi, { prefix: "/v1/code-reports" });
  void app.register(registerPlatformCallListApi, { prefix: "/v1/call-lists" });
  void app.register(registerListsApi, { prefix: "/v1/lists" });
  const proxyLegacyState = env.deploymentTopology === "cluster" && env.clusterNodeRole === "web" && Boolean(env.legacyServiceUrl);
  if (proxyLegacyState) {
    const { default: httpProxy } = await import("@fastify/http-proxy");
    const proxyOptions = (prefix: string) => ({
      upstream: env.legacyServiceUrl,
      prefix,
      rewritePrefix: prefix,
      http2: false as const,
      handler: (
        request: FastifyRequest,
        reply: FastifyReply,
        destination: string,
        options: FastifyReplyFromHooks
      ) => reply.from(destination, legacyProxyReplyOptions(request, options)),
      replyOptions: {
        onError: legacyProxyOnError,
        rewriteRequestHeaders: (_request: unknown, headers: IncomingHttpHeaders) => ({
          ...headers,
          "x-firstmeasure-legacy-proxy": env.legacyProxySecret
        })
      }
    });
    void app.register(httpProxy, proxyOptions("/v1/communications"));
    void app.register(httpProxy, proxyOptions("/v1/internal"));
  } else {
    // Not under /internal: that public proxy adds the service secret, so an RPC
    // placed there would let callers bypass platform authentication.
    if (env.clusterNodeRole === "legacy") {
      void app.register(referralServiceRoutes(env.legacyProxySecret), { prefix: "/v1/private/referrals" });
    }
    void app.register(registerCommunicationsApi, { prefix: "/v1/communications" });
    void app.register(registerCrmApi, { prefix: "/v1/internal/crm" });
    void app.register(registerAiUsageApi, { prefix: "/v1/internal/ai-usage" });
    void app.register(registerProductRequestStaffApi, { prefix: "/v1/internal/product-requests" });
    void app.register(registerFlagConsoleApi, { prefix: "/v1/internal/flags" });
    void app.register(registerFlagEnrollApi, { prefix: "/v1/internal/flags" });
    void app.register(registerInternalApi, { prefix: "/v1/internal" });
  }
  void app.register(registerEmailApi, { prefix: "/v1/email" });
  void app.register(registerFirstMeasureApi, { prefix: "/v1/firstmeasure" });
  void app.register(registerFirstMeasureRemoteApi, { prefix: "/v1/firstmeasure-remote" });
  void app.register(registerFormsApi, { prefix: "/v1/forms" });
  void app.register(registerFlowsApi, { prefix: "/v1/flows" });
  void app.register(registerEditModeApi, { prefix: "/v1/edit-mode" });
  // Every automation the organization has, in plain English (docs/architecture/automations-app.md).
  void app.register(registerAutomationsApi, { prefix: "/v1/automations" });
  // An organization's own apps (docs/architecture/app-studio.md): their published apps join App experience.
  registerAppStudioApps();
  void app.register(registerAppStudioApi, { prefix: "/v1/app-studio" });
  void app.register(registerApiAccess, { prefix: "/v1/api" });
  void app.register(registerOAuthWellKnown);
  void app.register(registerMaterialsApi, { prefix: "/v1/materials" });
  // The price book Settings page (docs/architecture/pricebook-settings.md).
  void app.register(registerPricebookSettingsApi, { prefix: "/v1/pricebook" });
  void app.register(registerPaymentsApi, { prefix: "/v1/payments" });
  void app.register(registerPlatformApi, { prefix: "/v1/platform" });
  void app.register(registerOfflineApi, { prefix: "/v1/platform/offline" });
  void app.register(registerMobileApi, { prefix: "/v1/mobile" });
  void app.register(registerProposalsApi, { prefix: "/v1/proposals" });
  void app.register(registerPublicFirstMeasureApi, { prefix: "/v1/public/firstmeasure" });
  void app.register(registerWeatherApi, { prefix: "/v1/weather" });


  // Platform APIs use the same host, auth context and runtime boundaries.
  void app.register((await import('../integrations/api.js')).registerIntegrationsApi, { prefix: '/v1/integrations' });
  void app.register(registerPublicationApi, { prefix: "/v1/publication" });
  void app.register(registerDocumentModuleRoutes, { prefix: "/v1/document-modules" });
  void app.register(registerVisualRoutes, { prefix: "/v1/visuals" });
  void app.register(registerPublicLinksApi);
  void app.register(registerFinancingApi, { prefix: "/v1/financing" });
  void app.register(registerAudioNotesApi, { prefix: "/v1/audio-notes" });
  void app.register(registerAgentsApi, { prefix: "/v1/agents" });
  void app.register(registerAppointmentsApi, { prefix: "/v1/appointments" });
  void app.register(registerAssistantApi, { prefix: "/v1/assistant" });
  void app.register(registerCallsApi, { prefix: "/v1/calls" });
  void app.register(registerChannelsApi, { prefix: "/v1/channels" });
  void app.register(registerChatApi, { prefix: "/v1/chat" });
  void app.register(registerCommsApi, { prefix: "/v1/comms" });
  void app.register(registerConnectionsApi, { prefix: "/v1/connections" });
  void app.register(registerCollaborationApi, { prefix: "/v1/collaboration" });
  void app.register(registerDocumentsApi, { prefix: "/v1/documents" });
  void app.register(registerDomainsApi, { prefix: "/v1/domains" });
  void app.register(registerEquipmentApi, { prefix: "/v1/equipment" });
  void app.register(registerFeedbackApi, { prefix: "/v1/feedback" });
  void app.register(registerProductRequestApi, { prefix: "/v1/product-requests" });
  void app.register(registerFinancialsApi, { prefix: "/v1/financials" });
  void app.register(registerMessagingApi, { prefix: "/v1/messaging" });
  void app.register(registerPayrollApi, { prefix: "/v1/payroll" });
  void app.register(registerAssigneeTrackingPayrollRoutes, { prefix: "/v1/payroll" });
  void app.register(registerAssigneeTrackingPersonRoutes, { prefix: "/v1/workforce" });
  void app.register(registerRoutingApi, { prefix: "/v1/platform" });
  void app.register(registerMediaSearchApi, { prefix: "/v1/platform" });
  void app.register(registerSlotsApi, { prefix: "/v1/platform" });
  void app.register(registerListActionsApi, { prefix: "/v1/platform" });
  void app.register(registerReadsApi, { prefix: "/v1/platform" });
  void app.register(registerScopesApi, { prefix: "/v1/scopes" });
  void app.register(registerCrmAppApi, { prefix: "/v1/crm" });
  void app.register(registerGuidedExperiencesApi, { prefix: "/v1/guided-experiences" });
  void app.register(registerConfigLibraryApi, { prefix: "/v1/config-library" });
  // Development: read defaults from the live config library store (docs/architecture/config-library.md).
  app.addHook("onReady", async () => {
    const library = await import("../config-library/library.js");
    await library.startLibrarySync().catch((error) => app.log.warn({ err: error }, "Config library sync did not start; serving the snapshot."));
    // Library saves check entries against the registries; load them now so the first save takes milliseconds too.
    if (library.libraryWritable()) setImmediate(() => { void import("../config-library/registries.js").then((module) => module.warmRegistryChecks()).catch(() => undefined); });
  });
  app.addHook("onClose", async () => { (await import("../config-library/library.js")).stopLibrarySync(); });
  void app.register(registerSignupSandboxApi, { prefix: "/v1/signup-sandbox" });
  void app.register(registerSignupJourneyApi, { prefix: "/v1/signup-journey" });
  void app.register(registerSignupSuiteApi, { prefix: "/v1/signup-suite" });
  void app.register(registerStatsApi, { prefix: "/v1/stats" });
  void app.register(registerTrainingApi, { prefix: "/v1/training" });
  void app.register(registerWebsitesApi, { prefix: "/v1/websites" });
  void app.register(registerWorkApi, { prefix: "/v1/work" });
  void app.register(registerWorkforceApi, { prefix: "/v1/workforce" });

  return app;
}
