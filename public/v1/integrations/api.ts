import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../platform/auth.js";
import { PlatformError, badRequest } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import {
  connection,
  definition,
  listConnections,
  saveConnection,
  activate,
  pause,
  execute,
  manage,
} from "./service.js";
import {
  credentialRequest,
  createCredentialRequest,
  submitCredentials,
} from "./credentials.js";
import {
  searchLibrary,
  savePlaybook,
  savePackage,
  installPackage,
} from "./library.js";
import {
  saveAutomation,
  syncResource,
  startIntegrationScheduler,
} from "./jobs.js";
import {
  ensureConnectionConversation,
  inspectConnection,
} from "./assistant.js";
import { beginOAuth, completeOAuth } from "./oauth.js";
import { object } from "./contracts.js";
import { save } from "./storage.js";
import { buildConnectionId, recordedTest } from "./custom-flow.js";

export const registerIntegrationsApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError)
      return reply.code(400).send({
        error: "integration_input",
        message: "Some connection settings are invalid.",
        issues: error.issues.map((i) => ({
          path: i.path,
          message: i.message,
        })),
      });
    if (error instanceof PlatformError)
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message });
    // No raw provider errors or request bodies in logs or responses.
    return reply.code(400).send({
      error: "integration_failed",
      message:
        "The connection operation failed. Check its configuration and run history.",
    });
  });
  const prefix = "/organizations/:orgId";
  await app.register(async (webhookApp) => {
    webhookApp.removeContentTypeParser("application/json");
    webhookApp.addContentTypeParser(
      "application/json",
      { parseAs: "string", bodyLimit: 1000000 },
      (_request, body, done) => done(null, body),
    );
    // Provider apps (provider-apps.ts): one webhook URL per app for every organization; the delivery names the account.
    webhookApp.post("/apps/:appId/webhook", async (r) =>
      (await import("./provider-apps.js")).receiveAppWebhook(
        String(object(r.params).appId),
        String(r.body),
        r.headers,
      ),
    );
    webhookApp.post("/webhooks/:orgId/:connectionId", async (r) =>
      (await import("./webhooks.js")).receiveWebhook(
        String(object(r.params).orgId),
        String(object(r.params).connectionId),
        String(r.body),
        r.headers,
      ),
    );
  });
  const auth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      permission: "manage_company_settings",
      capability: "platform.connections",
      csrf: request.method !== "GET",
    });
  const key = (r: FastifyRequest) => String(object(r.params).connectionId);
  app.get(`${prefix}/connections`, async (r) => ({
    connections: await listConnections(await auth(r)),
  }));
  app.post(`${prefix}/connections`, async (r) => ({
    connection: await saveConnection(await auth(r), object(r.body)),
  }));
  app.get(`${prefix}/connections/:connectionId`, async (r) =>
    inspectConnection(await auth(r), key(r)),
  );
  app.post(`${prefix}/connections/:connectionId/activate`, async (r) => {
    const b = z
      .object({
        expectedRevision: z.number().int(),
        operations: z.array(z.string()).max(60),
        grants: z.record(z.unknown()).default({}),
      })
      .parse(r.body);
    return {
      connection: await activate(
        await auth(r),
        key(r),
        b.expectedRevision,
        b.operations,
        b.grants,
      ),
    };
  });
  app.post(`${prefix}/connections/:connectionId/pause`, async (r) => ({
    connection: await pause(
      await auth(r),
      key(r),
      Number(object(r.body).expectedRevision),
      object(r.body).disconnect === true,
    ),
  }));
  app.post(`${prefix}/connections/:connectionId/preview`, async (r) => {
    const a = await auth(r),
      b = object(r.body);
    return {
      sample: await recordedTest(a, key(r), String(b.operation), () =>
        execute(a, key(r), String(b.operation), object(b.input), {
          preview: true,
        }),
      ),
    };
  });
  app.post(`${prefix}/connections/:connectionId/sync`, async (r) => ({
    result: await syncResource(
      await auth(r),
      key(r),
      String(object(r.body).resource),
    ),
  }));
  // A custom connection's conversation key (custom-flow.ts): the connection its first draft made, for this person.
  app.get(`${prefix}/custom-connections/:buildKey`, async (r) => {
    const a = await auth(r);
    return { connectionId: (await buildConnectionId(a.orgId, a.userId, String(object(r.params).buildKey))) || null };
  });
  app.post(`${prefix}/connections/:connectionId/conversation`, async (r) => ({
    thread: await ensureConnectionConversation(await auth(r), key(r)),
  }));
  app.post(`${prefix}/connections/:connectionId/credentials`, async (r) => {
    const a = await auth(r),
      c = await connection(a, key(r));
    return {
      request: await createCredentialRequest(
        a.orgId,
        a.userId,
        c.id,
        await definition(a.orgId, c, c.draftVersion),
      ),
    };
  });
  app.get(`${prefix}/credential-requests/:requestId`, async (r) => {
    const a = await auth(r),
      request = await credentialRequest(
        a.orgId,
        a.userId,
        String(object(r.params).requestId),
      ),
      c = await connection(a, request.connection),
      d = await definition(a.orgId, c, c.draftVersion);
    return {
      request: {
        id: request.id,
        connectionId: c.id,
        name: c.name,
        destination: new URL(d.baseUrl).origin,
        fields: d.credentialFields,
        expiresAt: request.expiresAt,
      },
    };
  });
  app.post(`${prefix}/credential-requests/:requestId`, async (r) => {
    const a = await auth(r),
      request = await credentialRequest(
        a.orgId,
        a.userId,
        String(object(r.params).requestId),
      ),
      c = await connection(a, request.connection),
      d = await definition(a.orgId, c, c.draftVersion);
    return submitCredentials(
      a.orgId,
      a.userId,
      request.id,
      d,
      object(object(r.body).values),
    );
  });
  app.get(`${prefix}/library`, async (r) => {
    const a = await auth(r);
    return {
      entries: await searchLibrary(a.orgId, String(object(r.query).q || "")),
    };
  });
  app.post(`${prefix}/library`, async (r) => ({
    entry: await savePlaybook(await auth(r), r.body),
  }));
  app.post(`${prefix}/packages`, async (r) => ({
    package: await savePackage(await auth(r), r.body),
  }));
  app.post(`${prefix}/packages/install`, async (r) => ({
    connection: await installPackage(
      await auth(r),
      String(object(r.body).reference),
    ),
  }));
  app.post(`${prefix}/automations`, async (r) => ({
    automation: await saveAutomation(await auth(r), r.body),
  }));
  app.post(`${prefix}/connections/:connectionId/oauth`, async (r) => {
    const a = await auth(r);
    const publicOrigin = String(
      process.env.CONNECTIONS_PUBLIC_ORIGIN || "",
    ).replace(/\/$/, "");
    if (!/^https:\/\//.test(publicOrigin))
      throw badRequest(
        "oauth_origin",
        "Configure CONNECTIONS_PUBLIC_ORIGIN with the public HTTPS portal origin.",
      );
    return beginOAuth(
      a,
      key(r),
      `${publicOrigin}/v1/integrations/organizations/${encodeURIComponent(a.orgId)}/oauth/callback`,
    );
  });
  app.get(`${prefix}/oauth/callback`, async (r, reply) => {
    const a = await auth(r);
    await completeOAuth(
      a,
      String(object(r.query).state || ""),
      String(object(r.query).code || ""),
    );
    return reply
      .type("text/html")
      .send(
        "<!doctype html><title>Connection authorized</title><p>Connection authorized. You can close this window and return to Connections.</p>",
      );
  });
  app.post(`${prefix}/connections/:connectionId/appearance`, async (r) => {
    const a = await auth(r);
    manage(a);
    const c = await connection(a, key(r)),
      b = object(r.body);
    let logo = c.logo || "";
    if (b.logo) {
      const match = String(b.logo).match(
        /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/,
      );
      if (!match || match[2]!.length > 1_400_000)
        throw badRequest(
          "connection_logo",
          "Upload a PNG, JPEG or WebP under 1 MB.",
        );
      const sharp = (await import("sharp")).default;
      logo = `data:image/png;base64,${(await sharp(Buffer.from(match[2]!, "base64"), { limitInputPixels: 16_000_000 }).resize(128, 128, { fit: "inside" }).png().toBuffer()).toString("base64")}`;
    }
    return {
      connection: await save(
        a.orgId,
        "connection",
        c.id,
        { ...c, name: String(b.name || c.name).slice(0, 120), logo },
        Number(b.expectedRevision),
      ),
    };
  });
  // Google Local Services Ads lead import (integrations/google-lsa.ts). Managing it needs company settings and
  // lead import; the OAuth callback is one URL for every organization, so its state names the organization and
  // the session must be that state's user.
  const lsa = () => import("./google-lsa.js");
  const lsaAuth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      permission: "manage_company_settings",
      capability: "platform.lead_import",
      csrf: request.method !== "GET",
    });
  const lsaKey = (r: FastifyRequest) => String(object(r.params).accountId);
  app.get(`${prefix}/google-lsa`, async (r) => {
    const a = await lsaAuth(r), m = await lsa(), config = await m.googleLsaConfig();
    return { configured: { oauth: config.oauthConfigured, developerToken: !!config.developerToken, apiVersion: config.apiVersion }, samplesAllowed: m.samplesAllowed(), accounts: await m.listAccounts(a) };
  });
  app.post(`${prefix}/google-lsa`, async (r) => (await lsa()).connectAccount(await lsaAuth(r), r.body));
  app.patch(`${prefix}/google-lsa/:accountId`, async (r) => ({ account: await (await lsa()).updateAccount(await lsaAuth(r), lsaKey(r), r.body) }));
  app.delete(`${prefix}/google-lsa/:accountId`, async (r) => (await lsa()).disconnectAccount(await lsaAuth(r), lsaKey(r)));
  app.post(`${prefix}/google-lsa/:accountId/authorize`, async (r) => (await lsa()).beginAuthorization(await lsaAuth(r), lsaKey(r)));
  app.post(`${prefix}/google-lsa/:accountId/poll`, async (r) => (await lsa()).pollNow(await lsaAuth(r), lsaKey(r)));
  app.get(`/google-lsa/oauth/callback`, async (r, reply) => {
    const q = object(r.query), page = (title: string, message: string, ok: boolean) => reply.type("text/html").header("Cache-Control", "no-store").send(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:15px system-ui;margin:40px;color:#101828"><h1 style="font-size:20px">${title}</h1><p>${message}</p><script>try{window.opener&&window.opener.postMessage({type:${JSON.stringify(ok ? "fm-google-lsa-connected" : "fm-google-lsa-error")}},location.origin)}catch(e){}${ok ? "setTimeout(function(){window.close()},1500)" : ""}</script></body>`);
    if (q.error) return page("Google sign-in was cancelled", "Nothing was connected. You can close this window and try again from Settings.", false);
    try {
      const m = await lsa(), state = String(q.state || "");
      const orgId = await m.authorizationOrganization(state);
      const a = await requirePlatformAuth(r, { orgId, permission: "manage_company_settings", capability: "platform.lead_import" });
      const account = await m.completeAuthorization(a, state, String(q.code || ""));
      return page("Google Local Services Ads connected", account.status === "choose_account" ? "Choose which Google Ads account to import leads from in Settings. You can close this window." : "Leads will start arriving within a few minutes. You can close this window.", true);
    } catch (error) {
      const message = error instanceof PlatformError ? error.message : "The connection could not be finished. Start again from Settings.";
      return page("Google Local Services Ads was not connected", message.replace(/[<>&"]/g, ""), false);
    }
  });
  // Google Calendar two-way sync (integrations/google-calendar.ts, docs/architecture/google-calendar-sync.md). Each
  // person manages their own calendar, so no company permission is needed: only the switch. Like Google LSA, the
  // OAuth callback is one URL and its state names the organization and the person.
  const gcal = () => import("./google-calendar.js");
  const gcalAuth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      capability: "platform.google_calendar",
      csrf: request.method !== "GET",
    });
  app.get(`${prefix}/google-calendar`, async (r) => (await gcal()).calendarState(await gcalAuth(r)));
  app.post(`${prefix}/google-calendar`, async (r) => (await gcal()).connectCalendar(await gcalAuth(r), r.body));
  app.patch(`${prefix}/google-calendar`, async (r) => ({ account: await (await gcal()).updateCalendar(await gcalAuth(r), r.body) }));
  app.delete(`${prefix}/google-calendar`, async (r) => (await gcal()).disconnectCalendar(await gcalAuth(r)));
  app.post(`${prefix}/google-calendar/authorize`, async (r) => (await gcal()).beginAuthorization(await gcalAuth(r)));
  app.post(`${prefix}/google-calendar/sync`, async (r) => (await gcal()).syncNow(await gcalAuth(r), r.body));
  app.get(`${prefix}/google-calendar/sample/events`, async (r) => (await gcal()).listSampleEvents(await gcalAuth(r)));
  app.post(`${prefix}/google-calendar/sample/events`, async (r) => (await gcal()).saveSampleEvent(await gcalAuth(r), "", r.body));
  app.patch(`${prefix}/google-calendar/sample/events/:eventId`, async (r) => (await gcal()).saveSampleEvent(await gcalAuth(r), String(object(r.params).eventId), r.body));
  app.delete(`${prefix}/google-calendar/sample/events/:eventId`, async (r) => (await gcal()).deleteSampleEvent(await gcalAuth(r), String(object(r.params).eventId)));
  app.get(`/google-calendar/oauth/callback`, async (r, reply) => {
    const q = object(r.query), page = (title: string, message: string, ok: boolean) => reply.type("text/html").header("Cache-Control", "no-store").send(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:15px system-ui;margin:40px;color:#101828"><h1 style="font-size:20px">${title}</h1><p>${message}</p><script>try{window.opener&&window.opener.postMessage({type:${JSON.stringify(ok ? "fm-google-calendar-connected" : "fm-google-calendar-error")}},location.origin)}catch(e){}${ok ? "setTimeout(function(){window.close()},1500)" : ""}</script></body>`);
    if (q.error) return page("Google sign-in was cancelled", "Nothing was connected. You can close this window and try again from Settings.", false);
    try {
      const m = await gcal(), state = String(q.state || "");
      const orgId = await m.authorizationOrganization(state);
      const a = await requirePlatformAuth(r, { orgId, capability: "platform.google_calendar" });
      await m.completeAuthorization(a, state, String(q.code || ""));
      return page("Google Calendar connected", "Your schedule will appear in Google Calendar within a couple of minutes. You can close this window.", true);
    } catch (error) {
      const message = error instanceof PlatformError ? error.message : "The connection could not be finished. Start again from Settings.";
      return page("Google Calendar was not connected", message.replace(/[<>&"]/g, ""), false);
    }
  });
  // Provider apps (provider-apps.ts, docs/architecture/provider-apps.md): one OAuth callback per app. Its state names the
  // organization, the person and the connection; the session must be that person, with what the connection's owner needs.
  app.get(`/apps/:appId/oauth/callback`, async (r, reply) => {
    const q = object(r.query), appId = String(object(r.params).appId || "");
    const pa = await import("./provider-apps.js");
    const name = (pa.PROVIDER_APPS[appId]?.name || "The account").replace(/[<>&"]/g, "");
    const page = (title: string, message: string, ok: boolean) => reply.type("text/html").header("Cache-Control", "no-store").send(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:15px system-ui;margin:40px;color:#101828"><h1 style="font-size:20px">${title}</h1><p>${message}</p><script>try{window.opener&&window.opener.postMessage({type:${JSON.stringify(ok ? `fm-app-${appId}-connected` : `fm-app-${appId}-error`)}},location.origin)}catch(e){}${ok ? "setTimeout(function(){window.close()},1500)" : ""}</script></body>`);
    // A person who said no cancelled; any other error is the provider refusing the app (a permission it has not been
    // granted yet, for instance), which the provider describes in its own words.
    if (q.error && /access_denied|cancel/i.test(String(q.error))) return page(`${name} sign-in was cancelled`, "Nothing was connected. You can close this window and try again from Settings.", false);
    if (q.error) return page(`${name} did not allow the sign-in`, `${String(q.error_description || q.error).slice(0, 200).replace(/[<>&"]/g, "")}. Nothing was connected.`, false);
    try {
      const state = String(q.state || "");
      const target = await pa.authorizationTarget(appId, state);
      const a = await requirePlatformAuth(r, { orgId: target.org, capability: target.capability, ...(target.permission ? { permission: target.permission } : {}) });
      await pa.completeAppAuthorization(a, appId, state, q);
      return page(`${name} connected`, "Finish setting it up in Settings. You can close this window.", true);
    } catch (error) {
      const message = error instanceof PlatformError ? error.message : "The connection could not be finished. Start again from Settings.";
      return page(`${name} was not connected`, message.replace(/[<>&"]/g, ""), false);
    }
  });
  // Google Business Profile and YouTube (google-social.ts, docs/architecture/social-posts.md): one account of each per
  // organization, signed in through the `google` provider app; they post for the organization from Social posts.
  const gs = () => import("./google-social.js");
  const gsAuth = async (request: FastifyRequest) => {
    const m = await gs();
    const auth = await requirePlatformAuth(request, { orgId: String(object(request.params).orgId), permission: m.PERMISSION, capability: m.CAPABILITY, csrf: request.method !== "GET" });
    return { auth, m, channel: m.channelOf(object(request.params).channel) };
  };
  app.get(`${prefix}/google-social/:channel`, async (r) => { const { auth, m, channel } = await gsAuth(r); return m.googleSocialState(auth, channel); });
  app.post(`${prefix}/google-social/:channel`, async (r) => { const { auth, m, channel } = await gsAuth(r); return m.connectGoogleSocial(auth, channel, r.body); });
  app.patch(`${prefix}/google-social/:channel`, async (r) => { const { auth, m, channel } = await gsAuth(r); return { account: await m.updateGoogleSocial(auth, channel, r.body) }; });
  app.delete(`${prefix}/google-social/:channel`, async (r) => { const { auth, m, channel } = await gsAuth(r); return m.disconnectGoogleSocial(auth, channel); });
  app.post(`${prefix}/google-social/:channel/authorize`, async (r) => { const { auth, m, channel } = await gsAuth(r); return m.authorizeGoogleSocial(auth, channel); });
  app.post(`${prefix}/google-social/:channel/choices`, async (r) => { const { auth, m, channel } = await gsAuth(r); return { account: await m.refreshChoices(auth, channel) }; });
  // Social accounts (integrations/social/, docs/architecture/social-posts.md): one account per network per organization,
  // signed in through FirstMate's provider app for that network; posts go to it through social/publishers.ts.
  const socialAuth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      permission: "manage_company_settings",
      capability: "platform.connections",
      csrf: request.method !== "GET",
    });
  const social = () => import("./social/accounts.js");
  const channel = (r: FastifyRequest) => String(object(r.params).channel || "");
  app.get(`${prefix}/social/:channel`, async (r) => (await social()).socialState(await socialAuth(r), channel(r)));
  app.post(`${prefix}/social/:channel`, async (r) => (await social()).connectSocial(await socialAuth(r), channel(r)));
  app.patch(`${prefix}/social/:channel`, async (r) => ({ account: await (await social()).chooseSocialAccount(await socialAuth(r), channel(r), r.body) }));
  app.delete(`${prefix}/social/:channel`, async (r) => (await social()).disconnectSocial(await socialAuth(r), channel(r)));
  // QuickBooks Online (integrations/quickbooks/, docs/architecture/quickbooks.md): one company per organization.
  const qbo = async () => ({
    connection: await import("./quickbooks/connection.js"),
    sync: await import("./quickbooks/sync.js"),
    matching: await import("./quickbooks/matching.js"),
    client: await import("./quickbooks/client.js"),
  });
  const qboAuth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      permission: "manage_company_settings",
      capability: "platform.quickbooks",
      csrf: request.method !== "GET",
    });
  app.get(`${prefix}/quickbooks`, async (r) => (await qbo()).connection.quickbooksState(await qboAuth(r)));
  app.post(`${prefix}/quickbooks`, async (r) => (await qbo()).connection.connectQuickBooks(await qboAuth(r), r.body));
  app.patch(`${prefix}/quickbooks`, async (r) => ({ account: await (await qbo()).connection.updateQuickBooks(await qboAuth(r), r.body) }));
  app.delete(`${prefix}/quickbooks`, async (r) => (await qbo()).connection.disconnectQuickBooks(await qboAuth(r), r.body));
  app.post(`${prefix}/quickbooks/authorize`, async (r) => (await qbo()).connection.authorizeQuickBooks(await qboAuth(r)));
  app.post(`${prefix}/quickbooks/reference`, async (r) => {
    const a = await qboAuth(r), m = await qbo();
    return { account: m.connection.publicAccount(await (await import("./quickbooks/setup.js")).refreshReference(a.orgId, await m.connection.requireAccount(a.orgId))) };
  });
  app.get(`${prefix}/quickbooks/reference`, async (r) => {
    const a = await qboAuth(r), account = await (await qbo()).connection.requireAccount(a.orgId);
    return { reference: object(account.reference) };
  });
  app.post(`${prefix}/quickbooks/sync`, async (r) => ({ account: await (await qbo()).sync.syncNow(await qboAuth(r)) }));
  app.get(`${prefix}/quickbooks/records`, async (r) => ({ records: await (await qbo()).sync.listRecords(await qboAuth(r), object(r.query)) }));
  app.post(`${prefix}/quickbooks/records/:kind/:recordId/retry`, async (r) =>
    (await qbo()).sync.retryRecord(await qboAuth(r), String(object(r.params).kind), String(object(r.params).recordId)));
  app.get(`${prefix}/quickbooks/matches`, async (r) => (await qbo()).matching.proposeMatches(await qboAuth(r)));
  app.post(`${prefix}/quickbooks/matches`, async (r) => (await qbo()).matching.confirmMatches(await qboAuth(r), r.body));
  // The sample company's books, so a development host can see what was sent.
  app.get(`${prefix}/quickbooks/sample/:entity`, async (r) => {
    const a = await qboAuth(r), m = await qbo(), account = await m.connection.requireAccount(a.orgId);
    if (account.mode !== "sample") throw badRequest("quickbooks_sample", "This organization is connected to a real QuickBooks company.");
    return { rows: await m.client.sampleRows(a.orgId, String(account.id), String(object(r.params).entity)) };
  });
  const stop = startIntegrationScheduler();
  app.addHook("onClose", async () => stop());
};
