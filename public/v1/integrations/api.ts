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
import { registerProviderAppKeys } from "./provider-app-keys.js";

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
  // The provider apps' own keys, entered by a platform administrator and never read back (provider-app-keys.ts).
  await app.register(registerProviderAppKeys);
  const prefix = "/organizations/:orgId";
  await app.register(async (webhookApp) => {
    webhookApp.removeContentTypeParser("application/json");
    webhookApp.addContentTypeParser(
      "application/json",
      { parseAs: "string", bodyLimit: 1000000 },
      (_request, body, done) => done(null, body),
    );
    // Provider apps (provider-apps.ts): one webhook URL per app for every organization; the delivery names the account.
    // Meta checks the URL first with a GET that must echo its challenge (provider-apps.ts).
    webhookApp.get("/apps/:appId/webhook", async (r, reply) =>
      reply.type("text/plain").send(await (await import("./provider-apps.js")).verifyAppWebhookSubscription(String(object(r.params).appId), object(r.query))),
    );
    webhookApp.post("/apps/:appId/webhook", async (r) =>
      (await import("./provider-apps.js")).receiveAppWebhook(
        String(object(r.params).appId),
        String(r.body),
        r.headers,
      ),
    );
    // Google Ads lead forms (google-ads.ts): the URL names the connection, the key in the body proves the delivery.
    webhookApp.post("/google-ads/lead-forms/:hookId", async (r) =>
      (await import("./google-ads.js")).receiveLeadForm(
        String(object(r.params).hookId),
        String(r.body),
      ),
    );
    // Meta posts its deauthorize and data-deletion callbacks as a form with one signed field (provider-apps.ts).
    if (webhookApp.hasContentTypeParser("application/x-www-form-urlencoded")) webhookApp.removeContentTypeParser("application/x-www-form-urlencoded");
    webhookApp.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string", bodyLimit: 16384 },
      (_request, body, done) => done(null, body),
    );
    webhookApp.post("/apps/:appId/deauthorize", async (r) =>
      (await import("./provider-apps.js")).receiveAppDeauthorization(String(object(r.params).appId), String(r.body ?? ""), "deauthorize"),
    );
    webhookApp.post("/apps/:appId/data-deletion", async (r) =>
      (await import("./provider-apps.js")).receiveAppDeauthorization(String(object(r.params).appId), String(r.body ?? ""), "deletion"),
    );
    webhookApp.get("/apps/:appId/data-deletion/:code", async (r, reply) => {
      const status = await (await import("./provider-apps.js")).appDeletionStatus(String(object(r.params).appId), String(object(r.params).code));
      if (!status) return reply.code(404).type("text/plain").send("No deletion request has that confirmation code.");
      return reply.type("text/plain").send(`FirstMate deleted the sign-in and account data it held for this request on ${status.at.slice(0, 10)}.`);
    });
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
  // Google Ads (integrations/google-ads.ts): one connection per organization, for Local Services leads (Google sign-in
  // through the provider app `google-ads`, whose callback is the shared /apps/:appId/oauth/callback) and lead forms
  // (Google's webhook, received below without a session). Managing it needs company settings and lead import.
  const ads = () => import("./google-ads.js");
  const adsAuth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      permission: "manage_company_settings",
      capability: "platform.lead_import",
      csrf: request.method !== "GET",
    });
  app.get(`${prefix}/google-ads`, async (r) => (await ads()).googleAdsState(await adsAuth(r)));
  app.post(`${prefix}/google-ads`, async (r) => (await ads()).connectGoogleAds(await adsAuth(r), r.body));
  app.patch(`${prefix}/google-ads`, async (r) => ({ connection: await (await ads()).updateGoogleAds(await adsAuth(r), r.body) }));
  app.delete(`${prefix}/google-ads`, async (r) => (await ads()).disconnectGoogleAds(await adsAuth(r)));
  app.post(`${prefix}/google-ads/authorize`, async (r) => (await ads()).authorizeGoogleAds(await adsAuth(r)));
  app.post(`${prefix}/google-ads/accounts`, async (r) => ({ connection: await (await ads()).refreshAccounts(await adsAuth(r)) }));
  app.post(`${prefix}/google-ads/poll`, async (r) => (await ads()).pollNow(await adsAuth(r)));
  app.post(`${prefix}/google-ads/forms/key`, async (r) => ({ connection: await (await ads()).newFormKey(await adsAuth(r)) }));
  app.post(`${prefix}/google-ads/forms/sample`, async (r) => ({ connection: await (await ads()).sendSampleForm(await adsAuth(r)) }));
  // Calendar sync (integrations/calendar-sync.ts, docs/architecture/calendar-sync.md): Google Calendar, Outlook and
  // Apple Calendar, each under its own path and switch. Each person manages their own calendar, so no company
  // permission is needed: only the switch. Like the provider apps, an OAuth callback is one URL per service and its
  // state names the organization and the person. Apple signs in with an app-specific password instead (`/password`).
  const calendarServices = [
    { path: "google-calendar", capability: "platform.google_calendar", load: async () => (await import("./google-calendar.js")).GOOGLE },
    { path: "outlook-calendar", capability: "platform.outlook_calendar", load: async () => (await import("./outlook-calendar.js")).OUTLOOK },
    { path: "apple-calendar", capability: "platform.apple_calendar", load: async () => (await import("./apple-calendar.js")).APPLE },
  ];
  const calendarSync = () => import("./calendar-sync.js");
  for (const service of calendarServices) {
    const capability = service.capability;
    const auth = async (request: FastifyRequest) =>
      requirePlatformAuth(request, {
        orgId: String(object(request.params).orgId),
        capability,
        csrf: request.method !== "GET",
      });
    const at = `${prefix}/${service.path}`;
    app.get(at, async (r) => (await calendarSync()).calendarState(await service.load(), await auth(r)));
    app.post(at, async (r) => (await calendarSync()).connectCalendar(await service.load(), await auth(r), r.body));
    app.patch(at, async (r) => ({ account: await (await calendarSync()).updateCalendar(await service.load(), await auth(r), r.body) }));
    app.delete(at, async (r) => (await calendarSync()).disconnectCalendar(await service.load(), await auth(r)));
    app.post(`${at}/authorize`, async (r) => (await calendarSync()).beginAuthorization(await service.load(), await auth(r)));
    app.post(`${at}/password`, async (r) => (await calendarSync()).replacePassword(await service.load(), await auth(r), r.body));
    app.post(`${at}/sync`, async (r) => (await calendarSync()).syncNow(await service.load(), await auth(r), r.body));
    app.get(`${at}/sample/events`, async (r) => (await calendarSync()).listSampleEvents(await service.load(), await auth(r)));
    app.post(`${at}/sample/events`, async (r) => (await calendarSync()).saveSampleEvent(await service.load(), await auth(r), "", r.body));
    app.patch(`${at}/sample/events/:eventId`, async (r) => (await calendarSync()).saveSampleEvent(await service.load(), await auth(r), String(object(r.params).eventId), r.body));
    app.delete(`${at}/sample/events/:eventId`, async (r) => (await calendarSync()).deleteSampleEvent(await service.load(), await auth(r), String(object(r.params).eventId)));
    if (service.path === "apple-calendar") continue; // No OAuth.
    app.get(`/${service.path}/oauth/callback`, async (r, reply) => {
      const q = object(r.query), p = await service.load(), messageType = `fm-${service.path}`;
      const page = (title: string, message: string, ok: boolean) => reply.type("text/html").header("Cache-Control", "no-store").send(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:15px system-ui;margin:40px;color:#101828"><h1 style="font-size:20px">${title}</h1><p>${message}</p><script>try{window.opener&&window.opener.postMessage({type:${JSON.stringify(ok ? `${messageType}-connected` : `${messageType}-error`)}},location.origin)}catch(e){}${ok ? "setTimeout(function(){window.close()},1500)" : ""}</script></body>`);
      if (q.error) return page(`${p.brand} sign-in was cancelled`, "Nothing was connected. You can close this window and try again from Settings.", false);
      try {
        const m = await calendarSync(), state = String(q.state || "");
        const orgId = await m.authorizationOrganization(p, state);
        const a = await requirePlatformAuth(r, { orgId, capability });
        await m.completeAuthorization(p, a, state, String(q.code || ""));
        return page(`${p.name} connected`, `Your schedule will appear in ${p.brand} within a couple of minutes. You can close this window.`, true);
      } catch (error) {
        const message = error instanceof PlatformError ? error.message : "The connection could not be finished. Start again from Settings.";
        return page(`${p.name} was not connected`, message.replace(/[<>&"]/g, ""), false);
      }
    });
  }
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
  // Adds the item sales tax lines are recorded to, for a company without one.
  app.post(`${prefix}/quickbooks/tax-item`, async (r) => {
    const a = await qboAuth(r), m = await qbo();
    return { account: m.connection.publicAccount(await (await import("./quickbooks/setup.js")).createTaxItem(a.orgId, await m.connection.requireAccount(a.orgId))) };
  });
  app.get(`${prefix}/quickbooks/reference`, async (r) => {
    const a = await qboAuth(r), account = await (await qbo()).connection.requireAccount(a.orgId);
    return { reference: object(account.reference) };
  });
  app.post(`${prefix}/quickbooks/sync`, async (r) => ({ account: await (await qbo()).sync.syncNow(await qboAuth(r)) }));
  app.get(`${prefix}/quickbooks/records`, async (r) => (await import("./quickbooks/records.js")).queryRecords(await qboAuth(r), r.query));
  // The mark beside an invoice or payment in Money: for anyone who sees the money there, not only who manages QuickBooks.
  app.get(`${prefix}/quickbooks/marks`, async (r) => {
    const a = await requirePlatformAuth(r, { orgId: String(object(r.params).orgId), permission: "view_projects", capability: "platform.quickbooks" });
    return (await import("./quickbooks/records.js")).quickbooksMarks(a.orgId, r.query);
  });
  app.post(`${prefix}/quickbooks/records/:kind/:recordId/retry`, async (r) =>
    (await qbo()).sync.retryRecord(await qboAuth(r), String(object(r.params).kind), String(object(r.params).recordId)));
  // Customers on both sides: QuickBooks' and our contacts, matched by hand or from a suggestion.
  app.get(`${prefix}/quickbooks/customers`, async (r) => (await qbo()).matching.queryCustomers(await qboAuth(r), r.query));
  app.get(`${prefix}/quickbooks/customers/choices`, async (r) => (await qbo()).matching.matchChoices(await qboAuth(r), r.query));
  app.post(`${prefix}/quickbooks/customers/unmatch`, async (r) => (await qbo()).matching.removeMatch(await qboAuth(r), r.body));
  app.post(`${prefix}/quickbooks/customers/contacts`, async (r) => (await qbo()).matching.addContacts(await qboAuth(r), r.body));
  app.post(`${prefix}/quickbooks/customers/send`, async (r) => (await qbo()).matching.sendContacts(await qboAuth(r), r.body));
  app.post(`${prefix}/quickbooks/matches`, async (r) => (await qbo()).matching.confirmMatches(await qboAuth(r), r.body));
  // The sample company's books, so a development host can see what was sent.
  app.get(`${prefix}/quickbooks/sample/:entity`, async (r) => {
    const a = await qboAuth(r), m = await qbo(), account = await m.connection.requireAccount(a.orgId);
    if (account.mode !== "sample") throw badRequest("quickbooks_sample", "This organization is connected to a real QuickBooks company.");
    return { rows: await m.client.sampleRows(a.orgId, String(account.id), String(object(r.params).entity)) };
  });
  // Meta: Facebook Pages, their Instagram accounts and lead ads, and Threads (integrations/meta/,
  // docs/architecture/meta-connections.md). One of each per organization, posting for it.
  const meta = () => import("./meta/connection.js");
  const metaAuth = async (request: FastifyRequest) =>
    requirePlatformAuth(request, {
      orgId: String(object(request.params).orgId),
      permission: "manage_company_settings",
      capability: "crm.views",
      csrf: request.method !== "GET",
    });
  app.get(`${prefix}/meta`, async (r) => (await meta()).metaState(await metaAuth(r)));
  app.post(`${prefix}/meta`, async (r) => (await meta()).connectMeta(await metaAuth(r)));
  app.patch(`${prefix}/meta`, async (r) => ({ account: await (await meta()).updateMeta(await metaAuth(r), r.body) }));
  app.delete(`${prefix}/meta`, async (r) => (await meta()).disconnectMeta(await metaAuth(r)));
  app.post(`${prefix}/meta/authorize`, async (r) => (await meta()).authorizeMeta(await metaAuth(r)));
  app.post(`${prefix}/meta/threads`, async (r) => (await meta()).connectThreads(await metaAuth(r)));
  app.delete(`${prefix}/meta/threads`, async (r) => (await meta()).disconnectThreads(await metaAuth(r)));
  // A post's photo or video, for Meta's servers to fetch while posting it (meta/media-links.ts). No session: the
  // signed link is the proof, for one upload of one organization, for an hour.
  app.get(`/social-media/:orgId/:mediaId`, async (r, reply) => {
    const { orgId, mediaId } = object(r.params) as { orgId: string; mediaId: string };
    const q = object(r.query), links = await import("./meta/media-links.js");
    if (!links.socialMediaLinkValid(String(orgId), String(mediaId), q.exp, q.sig)) return reply.code(404).send({ error: "not_found" });
    const { readMediaFile } = await import("../platform/storage.js");
    const file = await readMediaFile(String(orgId), String(mediaId), "original").catch(() => null);
    const owner = object(file?.metadata?.owner);
    if (!file || owner.slot !== "social_post" || !links.SOCIAL_MEDIA_TYPES.has(file.contentType)) return reply.code(404).send({ error: "not_found" });
    return reply.type(file.contentType).header("Cache-Control", "private, max-age=600").header("Content-Length", String(file.bytes.length)).send(file.bytes);
  });
  const stop = startIntegrationScheduler();
  app.addHook("onClose", async () => stop());
};
