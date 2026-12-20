/** Marketing routes (docs/architecture/marketing-suite.md). Reading needs project access, making needs what Template Studio's folders need. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePlatformAuth } from "../../platform/auth.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { changePiece, checkPiece, createPiece, findJobs, findPeople, listDesigns, pieceDetail, PERMISSION_WORDS, photoFields, previewDesign, printPiece, readDesign } from "./pieces.js";
import { PRINT_FORMATS } from "./print.js";
import { sampleSubject } from "./public-data.js";
import { marketingData } from "./resolve.js";
import { marketingSuiteOn } from "./suite.js";

const id = z.string().trim().min(1).max(200), STUDIO = "documents.templates_studio";
const photo = z.object({ media_id: id.optional(), url: z.string().max(400).optional(), focal: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().optional() }).strict();
const asked = { project_id: z.string().trim().max(200).optional(), user_ids: z.array(id).max(60).optional(), photos: z.record(z.string().max(80), photo).optional(), variant: z.string().trim().max(80).optional(), values: z.record(z.string().max(80), z.string().max(400)).optional() };
/** Only ever `true`, from the person's own tick; the words kept are ours, never the caller's. */
const permission = z.object({ confirmed: z.literal(true) }).strict().optional();
const previewSchema = z.object({ template_id: id, tiles: z.boolean().optional(), version: z.number().int().positive().optional(), ...asked }).strict();
const createSchema = z.object({ template_id: id, name: z.string().trim().min(1).max(200).optional(), photo_permission: permission, ...asked }).strict();
const changeSchema = z.object({ name: z.string().trim().min(1).max(200).optional(), photo_permission: permission, expected_revision: z.number().int().positive().optional(), replace_edits: z.boolean().optional(), ...asked }).strict();

const param = (request: FastifyRequest, name: string) => String((request.params as JsonObject)[name] || "");
const reader = async (request: FastifyRequest) => await requirePlatformAuth(request, { orgId: param(request, "orgId"), permission: "view_projects", allowScopedPermission: true });
const maker = async (request: FastifyRequest) => await requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: true, permission: "manage_company_settings", capability: STUDIO });

export function registerMarketingRoutes(app: FastifyInstance, sendPdf: (reply: FastifyReply, file: { contentType: string; fileName: string; bytes: Buffer }) => unknown) {
  const at = "/organizations/:orgId/marketing";

  app.get(`${at}/designs`, async (request) => {
    const ctx = await reader(request);
    if (!await marketingSuiteOn(ctx.orgId)) return { ok: true, on: false, designs: [] };
    await (await import("../library-copies.js")).ensureDefaultDocumentAssets(ctx.orgId);
    const rows = await listDesigns(ctx.orgId), { withThumbnails } = await import("../thumbnails.js");
    const pictured = await withThumbnails(ctx.orgId, "template", rows.map((row) => row.template));
    const phone = !!(await (await import("./public-data.js")).publicCompany(ctx.orgId, "interactive")).org.phone;
    return { ok: true, on: true, phone, designs: rows.map((row, index) => ({ ...row.design, thumbnail: pictured[index]!.thumbnail })) };
  });

  /** What the template editor shows a design with: the company as it is, and somebody made up. */
  app.get(`${at}/designs/:templateId/data`, async (request) => {
    const ctx = await reader(request), { readDocumentTemplate } = await import("../storage.js");
    const definition = (await readDesign(ctx.orgId, param(request, "templateId")).catch(async () => { await readDocumentTemplate(ctx.orgId, param(request, "templateId")); return { definition: {} as JsonObject }; })).definition;
    const data = await marketingData(ctx.orgId, definition, sampleSubject(definition), "interactive");
    return { ok: true, org: data.org, params: data.params };
  });

  /** The company's phone number, added where it is missed: the same value Settings keeps, and nothing else of it. */
  app.post(`${at}/phone`, async (request) => {
    const ctx = await maker(request), { phone: typed } = z.object({ phone: z.string().trim().min(1).max(40) }).strict().parse(request.body ?? {});
    const phone = (await import("../../platform/identity_phone.js")).formatSignupPhone(typed);
    if (!phone) throw badRequest("invalid_phone_number", "Enter a full phone number, with the country code outside the US and Canada.");
    const held = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
    await (await import("../../platform/storage.js")).mutateGlobal(ctx.orgId, (current) => ({ data: { contact: { ...held(held(current.data).contact), phone } } }));
    return { ok: true, phone };
  });

  const searched = (request: FastifyRequest) => String((request.query as JsonObject).search || "").slice(0, 120);
  app.get(`${at}/jobs`, async (request) => ({ ok: true, jobs: await findJobs(await reader(request), searched(request)) }));
  app.get(`${at}/people`, async (request) => ({ ok: true, people: await findPeople(await reader(request), searched(request)) }));

  app.post(`${at}/preview`, async (request) => {
    const ctx = await maker(request), { template_id, tiles, version, ...input } = previewSchema.parse(request.body ?? {});
    const view = await previewDesign(ctx, template_id, input, { tiles, version }), { resolved } = view;
    return { ok: true, design: view.design, piece: view.piece, available: view.available, photos: photoFields(ctx.orgId, view.definition, view.subjects[0]!), confirm: PERMISSION_WORDS, ...(view.tiles ? { tiles: view.tiles } : {}),
      drawn: { document: resolved.resolved_definition, theme: resolved.theme, themeContext: { overrides: resolved.theme_vars }, widgetData: resolved.widget_data } };
  });

  app.post(`${at}/pieces`, async (request, reply) => {
    const ctx = await maker(request), { template_id, photo_permission, ...input } = createSchema.parse(request.body ?? {});
    const item = await createPiece(ctx, template_id, input, photo_permission);
    reply.code(201);
    return { ok: true, item };
  });
  app.get(`${at}/pieces/:itemId`, async (request) => ({ ok: true, ...await pieceDetail(await reader(request), param(request, "itemId")) }));
  app.patch(`${at}/pieces/:itemId`, async (request) => {
    const ctx = await maker(request), { photo_permission, ...change } = changeSchema.parse(request.body ?? {});
    await changePiece(ctx, param(request, "itemId"), change, photo_permission);
    return { ok: true, ...await pieceDetail(ctx, param(request, "itemId")) };
  });
  app.get(`${at}/pieces/:itemId/check`, async (request) => ({ ok: true, ...await checkPiece((await reader(request)).orgId, param(request, "itemId")) }));
  app.get(`${at}/pieces/:itemId/pdf`, async (request, reply) => {
    const ctx = await reader(request), format = PRINT_FORMATS.find((entry) => entry === String((request.query as JsonObject).format || "trim"));
    if (!format) throw forbidden("marketing_print_format", "Choose trim, bleed or marks.");
    const file = await printPiece(ctx.orgId, param(request, "itemId"), format);
    return sendPdf(reply, { contentType: "application/pdf", fileName: file.fileName, bytes: file.bytes });
  });
}
