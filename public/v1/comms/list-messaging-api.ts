// Routes for the messaging list actions (docs/architecture/list-actions.md, "Messaging actions"). Mounted under
// /v1/comms by comms/api.ts. Text itself uses the phone-marketing contracts; these are the audience resolver,
// the email run, marketing-email opt-outs and the coming-soon waitlists.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { requirePlatformAuth } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { readOrganization } from "../platform/storage.js";
import { isPlatformAdministrator } from "../payments/disputes.js";
import { listSenderIdentities } from "../messaging/communications_storage.js";
import { assertBroadcast } from "./phone/broadcast.js";
import { messagePolicy } from "./phone/messaging.js";
import { canUseLine } from "./phone/service.js";
import { blastRecipients, blastSetup } from "./blast.js";
import {
  addEmailAudience, assertListEmail, commandEmailRun, emailRunReport, listEmailRuns, previewEmailRun,
  readEmailOptOutLink, recordEmailMarketingOptOut, resolveListSubjects, saveEmailRun, waitlistEntries, waitlistStatus,
  emailMarketingOptOut
} from "./list-messaging.js";

const param = (request: FastifyRequest, name: string) => String((request.params as Record<string, unknown>)[name] ?? "").trim();
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function preferencesPage(reply: FastifyReply, title: string, body: string) {
  return reply.header("Cache-Control", "no-store").header("X-Robots-Tag", "noindex").type("text/html; charset=utf-8").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;color:#1f2933;background:#f5f7fa;margin:0;padding:24px}main{max-width:440px;margin:10vh auto;background:#fff;border-radius:12px;padding:28px;box-shadow:0 1px 3px rgba(0,0,0,.12)}h1{font-size:20px;margin:0 0 12px}button{font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#1f2933;color:#fff;cursor:pointer}</style></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`);
}

export function registerListMessagingApi(app: FastifyInstance) {
  const base = "/organizations/:orgId";
  const auth = (request: FastifyRequest, write = false) => requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: write });
  const emailAuth = async (request: FastifyRequest, write = false) => { const ctx = await requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: write, capability: "apps.comms" }); assertListEmail(ctx); return ctx; };

  // Reads only (POST for the body): which contact each subject reaches.
  app.post(`${base}/list-actions/audience`, async request => ({ ok: true, ...await resolveListSubjects(await auth(request, true), request.body) }));

  // What the text compose sheet needs: the lines this person may send from, each with the company's own sending
  // hours for that line, which the broadcast then keeps.
  app.get(`${base}/list-actions/text-setup`, async request => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request, "orgId"), capability: "apps.comms" });
    let allowed = true; try { assertBroadcast(ctx); } catch { allowed = false; }
    const senders: Array<Record<string, unknown>> = [];
    if (allowed) for (const row of await listSenderIdentities(ctx.orgId, "", "sms")) {
      const address = String(row.address ?? "");
      if (row.status === "active" && await canUseLine(ctx, address)) senders.push({ id: row.id, label: row.display_name || address, address, schedule: (await messagePolicy(ctx.orgId, address)).schedule });
    }
    return { ok: true, allowed, senders };
  });

  // Blasts (docs/architecture/blasts.md): who a selection reaches, one row per person with why anyone is left out, and
  // whether the channel is set up for this person. Reads only; sending is the broadcast and the email run below.
  app.post(`${base}/blast/recipients`, async request => ({ ok: true, ...await blastRecipients(await requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: true, capability: "apps.comms" }), request.body) }));
  app.get(`${base}/blast/setup`, async request => {
    const ctx = await requirePlatformAuth(request, { orgId: param(request, "orgId") });
    const channel = String((request.query as Record<string, unknown>).channel ?? "") === "email" ? "email" : "sms";
    return { ok: true, ...await blastSetup(ctx, channel) };
  });

  app.get(`${base}/list-email/runs`, async request => ({ ok: true, runs: await listEmailRuns(await emailAuth(request), Number((request.query as Record<string, unknown>).limit) || 20) }));
  app.put(`${base}/list-email/runs/:id`, async request => ({ ok: true, run: await saveEmailRun(await emailAuth(request, true), param(request, "id"), request.body) }));
  app.post(`${base}/list-email/runs/:id/audience`, async request => ({ ok: true, ...await addEmailAudience(await emailAuth(request, true), param(request, "id"), request.body) }));
  app.get(`${base}/list-email/runs/:id/preview`, async request => ({ ok: true, ...await previewEmailRun(await emailAuth(request), param(request, "id")) }));
  app.post(`${base}/list-email/runs/:id/control`, async request => { const run = await commandEmailRun(await emailAuth(request, true), param(request, "id"), request.body); return { ok: true, run: { id: run.id, revision: run.revision, status: run.status } }; });
  app.get(`${base}/list-email/runs/:id/report`, async request => ({ ok: true, ...await emailRunReport(await emailAuth(request), param(request, "id")) }));
  // Staff record that someone asked not to get marketing email. There is no route that takes an opt-out back.
  app.post(`${base}/list-email/opt-outs`, async request => {
    const ctx = await emailAuth(request, true), { address } = z.object({ address: z.string().trim().min(3).max(320) }).strict().parse(request.body);
    const saved = await recordEmailMarketingOptOut(ctx.orgId, address, { kind: "staff", user_id: ctx.userId });
    return { ok: true, address: saved.address, opted_out_at: saved.opted_out_at };
  });

  app.get(`${base}/list-waitlists/:waitlist`, async request => ({ ok: true, ...await waitlistStatus(await auth(request), param(request, "waitlist")) }));
  // Platform administrators read who is waiting, across organizations.
  app.get("/list-waitlists/:waitlist/entries", async request => {
    const ctx = await requirePlatformAuth(request);
    if (!await isPlatformAdministrator(ctx)) throw forbidden("platform_admin_required", "Only platform administrators can read a waitlist.");
    return { ok: true, waitlist: param(request, "waitlist"), entries: await waitlistEntries(param(request, "waitlist")) };
  });

  // The link under a marketing email. Public: the token is unguessable, made for one organization and one address,
  // and carries no address itself.
  // Opening it changes nothing (mail scanners follow links); the button posts.
  const organizationName = async (org: string) => String(((await readOrganization(org).catch(() => null)) as { name?: unknown } | null)?.name ?? "").trim() || "this company";
  app.get("/email-preferences/:org/:token", async (request, reply) => {
    const { org, address } = await readEmailOptOutLink(param(request, "org"), param(request, "token")), name = await organizationName(org);
    if (await emailMarketingOptOut(org, address)) return preferencesPage(reply, "You are unsubscribed", `<p>${escapeHtml(address)} no longer gets marketing email from ${escapeHtml(name)}.</p>`);
    return preferencesPage(reply, "Unsubscribe", `<p>Stop marketing email from ${escapeHtml(name)} to ${escapeHtml(address)}?</p><form method="post"><button type="submit">Unsubscribe</button></form>`);
  });
  app.post("/email-preferences/:org/:token", async (request, reply) => {
    const { org, address, run } = await readEmailOptOutLink(param(request, "org"), param(request, "token")), name = await organizationName(org);
    await recordEmailMarketingOptOut(org, address, { kind: "link", run_id: run });
    return preferencesPage(reply, "You are unsubscribed", `<p>${escapeHtml(address)} no longer gets marketing email from ${escapeHtml(name)}.</p>`);
  });
}
