import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../../platform/auth.js";
import { userPublicationContext } from "../../platform/publication/context.js";
import * as presentations from "./presentation-service.js";
import * as editing from "./presentation-editing.js";
import * as library from "./presentation-library.js";
import { sendPresentationMedia } from "./presentation-media.js";
import { companyWidgetData } from "./slide-data.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { registerPresentationActivityRoutes } from "./presentation-activity-api.js";
import { presentationCompany } from "./presentation-picture.js";
import * as presenting from "./presentation-presenting.js";

const object = z.record(z.unknown());
const revision = z.number().int().positive();
const presentationName = z.string().trim().min(1).max(200);
const params = (request: FastifyRequest) => request.params as Record<string, string>;
const change = z.object({ input: z.string().min(1).max(80), value: z.unknown() }).strict();
/** One change at a time is the normal call; a short batch applies atomically. */
const changes = z.union([
  z.object({ expectedRevision: revision, input: z.string().min(1).max(80), value: z.unknown() }).strict().transform(body => ({ expectedRevision: body.expectedRevision, changes: [{ input: body.input, value: body.value }] })),
  z.object({ expectedRevision: revision, changes: z.array(change).min(1).max(20) }).strict()
]);
const recipient = z.object({ name: z.string().max(200).optional(), email: z.string().max(320).optional(), phone: z.string().max(40).optional(), signer_id: z.string().max(80).optional(), role: z.string().max(80).optional() }).strict();
/** Strokes on a slide, in the slide's own measure. The colors and numbers go into a picture, so they are only that. */
const measure = z.number().finite().min(-20000).max(20000);
const drawing = z.object({
  page_id: z.string().min(1).max(200), layout: z.enum(["slide", "column"]), width: z.number().finite().min(100).max(4000), height: z.number().finite().min(100).max(20000),
  strokes: z.array(z.object({ tool: z.enum(["pen", "marker"]), color: z.string().regex(/^#[0-9a-f]{6}$/i), width: z.number().finite().min(0.5).max(60), points: z.array(z.tuple([measure, measure])).min(1).max(4000) }).strict()).min(1).max(300)
}).strict().refine(value => value.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) <= 40000, "That is too much on one slide.");
const audit = (request: FastifyRequest) => ({ ip: request.ip, userAgent: String(request.headers["user-agent"] || "").slice(0, 400) });
const privateResponse = (reply: FastifyReply) => { void reply.header("Cache-Control", "no-store"); void reply.header("Referrer-Policy", "no-referrer"); };

/** Mounted by the document-module plugin, under /v1/document-modules. */
export function registerPresentationRoutes(app: FastifyInstance) {
  registerPresentationActivityRoutes(app);
  async function context(request: FastifyRequest) {
    const auth = await requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "view_projects", csrf: !["GET", "HEAD"].includes(request.method), capability: "platform.documents" });
    return userPublicationContext(auth, { executionKind: "module" });
  }
  /** Whoever may change presentations: the tab's New and menus, and the editor. */
  const editor = async (request: FastifyRequest) => await requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "manage_company_settings", csrf: request.method !== "GET", capability: "documents.templates_studio" });
  // Templates' Presentations tab (presentation-library.ts). `status=archived` lists the ones put away instead.
  app.get("/organizations/:orgId/presentation-modules", async request => {
    const query = z.object({ status: z.enum(["active", "archived"]).optional() }).parse(request.query);
    const auth = await requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "view_projects", csrf: false, capability: "platform.documents" });
    return { modules: await library.presentationCards(auth, { archived: query.status === "archived" }) };
  });
  // A whole definition, or a new one for the editor: from one of FirstMate's decks, else blank.
  app.post("/organizations/:orgId/presentation-modules", async (request, reply) => {
    const auth = await editor(request);
    const body = z.union([z.object({ moduleId: z.string().max(200).optional(), definition: object }).strict(), z.object({ deck_id: z.string().trim().min(1).max(200).optional(), name: presentationName.optional() }).strict()]).parse(request.body ?? {});
    return reply.code(201).send({ module: "definition" in body ? await presentations.publishPresentation(userPublicationContext(auth, { executionKind: "module" }), body.definition, body.moduleId) : await library.createOrganizationPresentation(auth, body) });
  });
  app.get("/organizations/:orgId/presentation-decks", async request => ({ decks: await library.presentationDecks(await editor(request)) }));
  app.patch("/organizations/:orgId/presentation-modules/:moduleId", async request => {
    const auth = await editor(request), id = params(request).moduleId!;
    const body = z.object({ name: presentationName.optional(), status: z.enum(["active", "archived"]).optional() }).strict().refine(value => value.name || value.status, "Give a name or a status.").parse(request.body);
    let module = body.name ? await library.renamePresentation(auth, id, body.name) : null;
    if (body.status) module = await library.archivePresentation(auth, id, body.status === "archived");
    return { module };
  });
  app.post("/organizations/:orgId/presentation-modules/:moduleId/duplicate", async (request, reply) => {
    const auth = await editor(request), body = z.object({ name: presentationName.optional() }).strict().parse(request.body ?? {});
    return reply.code(201).send({ module: await library.duplicatePresentation(auth, params(request).moduleId!, body) });
  });
  // The presentation editor (presentation-editing.ts): the draft it saves as you type, and publishing it.
  // `company`: what its slides are filled with while nobody's proposal is open.
  app.get("/organizations/:orgId/presentation-modules/:moduleId/editing", async request => {
    const auth = await editor(request);
    const [presentation, { org, customer, theme, theme_vars }] = await Promise.all([editing.requirePresentationEditing(auth, params(request).moduleId!), presentationCompany(auth.orgId, "interactive")]);
    return { presentation, company: { org, customer, theme, theme_vars } };
  });
  app.put("/organizations/:orgId/presentation-modules/:moduleId/draft", async request => {
    const body = z.object({ layout: object.optional(), name: presentationName.optional(), expected_revision: revision.optional() }).strict().parse(request.body);
    return { presentation: await editing.savePresentationDraft(await editor(request), params(request).moduleId!, body) };
  });
  app.delete("/organizations/:orgId/presentation-modules/:moduleId/draft", async request => ({ presentation: await editing.discardPresentationDraft(await editor(request), params(request).moduleId!) }));
  app.post("/organizations/:orgId/presentation-modules/:moduleId/publish", async request => {
    const body = z.object({ expected_revision: revision.optional() }).strict().parse(request.body || {});
    return { presentation: await editing.publishPresentationDraft(await editor(request), params(request).moduleId!, body) };
  });
  /** What the company has for a widget on a slide (its reviews, its jobs), as the editor shows it before there is a customer. */
  app.get("/organizations/:orgId/presentation-widgets/:widget", async request => {
    const auth = await requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "view_projects", allowScopedPermission: true, csrf: false, capability: DOCUMENT_CAPABILITIES.app });
    const query = z.object({ limit: z.coerce.number().min(1).max(30).optional(), radius_miles: z.coerce.number().min(.5).max(100).optional() }).parse(request.query);
    return { data: await companyWidgetData(auth.orgId, params(request).widget!, query) };
  });
  // A showroom screen: links that play a published presentation round and round (presentation-presenting.ts).
  app.get("/organizations/:orgId/presentation-modules/:moduleId/showroom", async request => ({ links: await presenting.listShowroomLinks(await editor(request), params(request).moduleId!) }));
  app.post("/organizations/:orgId/presentation-modules/:moduleId/showroom", async (request, reply) => {
    const auth = await editor(request), body = z.object({ idle_s: z.number().int().min(5).max(3600).optional(), slide_s: z.number().int().min(3).max(600).optional(), expires_at: z.string().datetime().optional() }).strict().parse(request.body ?? {});
    privateResponse(reply);
    return reply.code(201).send(await presenting.createShowroomLink(auth, params(request).moduleId!, body));
  });
  app.delete("/organizations/:orgId/presentation-modules/:moduleId/showroom", async request => presenting.revokeShowroomLinks(await editor(request), params(request).moduleId!));
  // The presentation filled in with the company alone: the editor's own Present, when it plays another one.
  app.get("/organizations/:orgId/presentation-modules/:moduleId/play", async request => {
    const auth = await requirePlatformAuth(request, { orgId: params(request).orgId!, permission: "view_projects", csrf: false, capability: "platform.documents" });
    return { presentation: await presenting.companyPresentation(auth.orgId, params(request).moduleId!) };
  });
  app.get("/organizations/:orgId/documents/:documentId/presentation", async request => presentations.documentPresentationOptions(await context(request), params(request).documentId!));
  app.get("/organizations/:orgId/presentations", async request => {
    const query = z.object({ projectId: z.string().min(1) }).parse(request.query);
    return { presentations: await presentations.listPresentations(await context(request), query.projectId) };
  });
  app.post("/organizations/:orgId/presentations", async (request, reply) => {
    const body = z.object({ documentId: z.string().optional(), projectId: z.string().optional(), source: z.object({ instanceId: z.string().min(1), exportName: z.string().min(1) }).strict().optional(), moduleId: z.string().optional(), version: z.string().optional(), inputs: object.optional() }).strict()
      .refine(value => !(value.documentId && value.source), "Give one source.").parse(request.body);
    return reply.code(201).send({ presentation: await presentations.createPresentation(await context(request), body) });
  });
  app.get("/organizations/:orgId/presentations/:presentationId", async request => ({ presentation: await presentations.readPresentation(await context(request), params(request).presentationId!) }));
  app.patch("/organizations/:orgId/presentations/:presentationId/inputs", async request => {
    const body = changes.parse(request.body);
    return { presentation: await presentations.changePresentation(await context(request), params(request).presentationId!, body) };
  });
  // Slides left out for this customer, by id.
  app.patch("/organizations/:orgId/presentations/:presentationId/slides", async request => {
    const body = z.object({ expectedRevision: revision.optional(), hidden: z.array(z.string().max(200)).max(400) }).strict().parse(request.body);
    return { presentation: await presentations.hidePresentationSlides(await context(request), params(request).presentationId!, body) };
  });
  app.post("/organizations/:orgId/presentations/:presentationId/drawings", async (request, reply) => reply.code(201).send(await presentations.savePresentationDrawing(await context(request), params(request).presentationId!, drawing.parse(request.body))));
  app.get("/organizations/:orgId/presentations/:presentationId/played/:moduleId", async request => ({ presentation: await presentations.presentationPlayedFrom(await context(request), params(request).presentationId!, params(request).moduleId!) }));
  app.post("/organizations/:orgId/presentations/:presentationId/evaluate", async request => {
    const body = z.object({ expectedRevision: revision, refresh: z.boolean().optional() }).strict().parse(request.body);
    return { presentation: await presentations.evaluatePresentation(await context(request), params(request).presentationId!, body) };
  });
  app.get("/organizations/:orgId/presentations/:presentationId/changes", async request => ({ changes: await presentations.presentationChanges(await context(request), params(request).presentationId!) }));
  app.post("/organizations/:orgId/presentations/:presentationId/contract", async request => {
    const body = z.object({ expectedRevision: revision, documentId: z.string().optional() }).strict().parse(request.body);
    return presentations.producePresentationContract(await context(request), params(request).presentationId!, body);
  });
  app.post("/organizations/:orgId/presentations/:presentationId/contract/send", async request => {
    const body = z.object({ expectedRevision: revision, documentId: z.string().optional(), recipients: z.array(recipient).max(50).optional(), consentContact: z.string().max(320).optional(), message: z.string().max(4000).optional(), includePdf: z.boolean().optional(), includePortal: z.boolean().optional(), sharePresentation: z.boolean().optional() }).strict().parse(request.body);
    return presentations.sendPresentationContract(await context(request), params(request).presentationId!, body);
  });
  app.post("/organizations/:orgId/presentations/:presentationId/shares", async (request, reply) => {
    const body = z.object({ expectedRevision: revision, access: z.enum(["view", "choose"]).optional(), recipients: z.array(recipient).max(10).optional(), expiresAt: z.string().datetime().optional(), slide: z.string().max(200).optional(), deliver: z.boolean().optional(), message: z.string().max(4000).optional(),
      contract: z.object({ mode: z.enum(["review", "direct"]).optional(), signer: z.literal("customer").optional(), consentContact: z.string().max(320).optional(), includePdf: z.boolean().optional() }).strict().optional() }).strict().parse(request.body);
    privateResponse(reply);
    return reply.code(201).send(await presentations.sharePresentation(await context(request), params(request).presentationId!, body));
  });
  app.delete("/organizations/:orgId/presentations/:presentationId/shares/:shareId", async request => ({ presentation: await presentations.revokePresentationShare(await context(request), params(request).presentationId!, params(request).shareId!) }));

  // Token-only routes: the link is the credential, checked on every call.
  app.get("/public/presentations/:token", async (request, reply) => { privateResponse(reply); return { presentation: await presentations.publicPresentation(params(request).token!) }; });
  app.get("/public/presentations/:token/media/:mediaId", async (request, reply) => { privateResponse(reply); return sendPresentationMedia(request, reply, params(request).token!, params(request).mediaId!); });
  app.get("/public/presentations/:token/played/:moduleId", async (request, reply) => { privateResponse(reply); return { presentation: await presentations.publicPresentationPlayed(params(request).token!, params(request).moduleId!) }; });
  app.patch("/public/presentations/:token/inputs", async (request, reply) => {
    const body = changes.parse(request.body);
    privateResponse(reply);
    return { presentation: await presentations.publicPresentationChange(params(request).token!, body, audit(request)) };
  });
  app.post("/public/presentations/:token/submit", async (request, reply) => {
    const body = z.object({ expectedRevision: revision }).strict().parse(request.body);
    privateResponse(reply);
    return presentations.publicPresentationSubmit(params(request).token!, body, audit(request));
  });
}
