import type { FastifyInstance } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { recordPublicLinkAccess } from "../public-links/service.js";
import { PUBLIC_SHOPPING_PHOTO_MAX_BYTES, SHOPPING_LINK_KIND, addPublicShoppingListPhoto, checkPublicShoppingListItem, createShoppingList, previewPurchaseOrder, publicShoppingList, purchaseOrderWorkflow, readShoppingList, renderMaterialListPdf, renderShownMaterialListPdf, renderPurchaseOrderPdf, renderShoppingListPdf, renderWorkOrderPdf, savePurchaseOrder, sendSupplierOrderEmail, sendWorkOrderEmail, shareShoppingList } from "./ordering.js";
import { shoppingListAppHtml } from "./shopping-list-page.js";

function getParam(params: unknown, key: string) {
  const value = params && typeof params === "object" ? (params as Record<string, unknown>)[key] : "";
  return String(value ?? "").trim();
}

const SEND_PERMISSION = "send_comms|send_communications|manage_projects|manage_company_settings";
const safeName = (value: string) => value.replace(/[^A-Za-z0-9._-]+/g, "-") || "document.pdf";

/** The order window's purchase orders, supplier emails and shopping lists (materials/ordering.ts), under /v1/materials. */
export function registerMaterialOrderingApi(app: FastifyInstance) {
  const project = "/organizations/:orgId/projects/:projectId";

  // Shows it unsaved (GP-303); saving is its own request, made when the purchase order is used.
  app.post(`${project}/purchase-orders/preview`, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), csrf: true, permission: "manage_projects" });
    return { ok: true, ...await previewPurchaseOrder(ctx.orgId, getParam(request.params, "projectId"), request.body, ctx) };
  });

  app.post(`${project}/purchase-orders`, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), csrf: true, permission: "manage_projects" });
    return { ok: true, ...await savePurchaseOrder(ctx.orgId, getParam(request.params, "projectId"), request.body, ctx) };
  });

  app.get("/organizations/:orgId/purchase-orders/workflow", async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), permission: "manage_projects" });
    return { ok: true, workflow: await purchaseOrderWorkflow(ctx.orgId) };
  });

  app.post(`${project}/purchase-orders/pdf`, async (request, reply) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), csrf: true, permission: "manage_projects" });
    const file = await renderPurchaseOrderPdf(ctx.orgId, getParam(request.params, "projectId"), request.body, ctx);
    reply.type(file.contentType);
    reply.header("Content-Disposition", `attachment; filename="${safeName(file.fileName)}"`);
    reply.header("X-Purchase-Order-Number", file.poNumber);
    reply.header("X-Document-Id", file.documentId);
    return reply.send(file.bytes);
  });

  app.post(`${project}/supplier-emails`, async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.email" });
    return { ok: true, ...await sendSupplierOrderEmail(orgId, getParam(request.params, "projectId"), request.body, ctx) };
  });

  app.post(`${project}/shopping-lists`, async (request, reply) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), csrf: true, permission: "manage_projects" });
    const shoppingList = await createShoppingList(ctx.orgId, getParam(request.params, "projectId"), request.body, ctx);
    reply.code(201);
    return { ok: true, shopping_list: shoppingList };
  });

  app.get(`${project}/shopping-lists/:checklistId`, async (request) => {
    const orgId = getParam(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "view_projects|manage_projects" });
    return { ok: true, shopping_list: await readShoppingList(orgId, getParam(request.params, "projectId"), getParam(request.params, "checklistId")) };
  });

  app.post(`${project}/shopping-lists/:checklistId/share`, async (request) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), csrf: true, permission: "manage_projects" });
    return { ok: true, ...await shareShoppingList(ctx.orgId, getParam(request.params, "projectId"), getParam(request.params, "checklistId"), request.body, ctx) };
  });

  app.get(`${project}/shopping-lists/:checklistId/pdf`, async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "view_projects|manage_projects" });
    const file = await renderShoppingListPdf(orgId, getParam(request.params, "projectId"), getParam(request.params, "checklistId"), ctx);
    reply.type(file.contentType);
    reply.header("Content-Disposition", `attachment; filename="${safeName(file.fileName)}"`);
    return reply.send(file.bytes);
  });

  // GP-399: the chosen material lists (`list_ids=a,b`, else all of them) as a PDF, with nothing saved.
  app.get(`${project}/material-lists/pdf`, async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "view_projects|manage_projects" });
    const listIds = getParam(request.query, "list_ids").split(",").map((id) => id.trim()).filter(Boolean).slice(0, 50);
    const file = await renderMaterialListPdf(orgId, getParam(request.params, "projectId"), listIds, ctx);
    reply.type(file.contentType);
    reply.header("Content-Disposition", `attachment; filename="${safeName(file.fileName)}"`);
    return reply.send(file.bytes);
  });

  // GP-399: the lists as Ops shows them (a list built from the measurements is a ledger set the GET cannot read).
  app.post(`${project}/material-lists/pdf`, async (request, reply) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "view_projects|manage_projects" });
    const file = await renderShownMaterialListPdf(orgId, getParam(request.params, "projectId"), request.body, ctx);
    reply.type(file.contentType);
    reply.header("Content-Disposition", `attachment; filename="${safeName(file.fileName)}"`);
    return reply.send(file.bytes);
  });

  // GP-399: the project's work order document as a PDF, written first when missing or out of date (as Generate does).
  app.get(`${project}/work-order/pdf`, async (request, reply) => {
    const ctx = await requirePlatformAuth(request, { orgId: getParam(request.params, "orgId"), permission: "manage_projects" });
    const file = await renderWorkOrderPdf(ctx.orgId, getParam(request.params, "projectId"), ctx);
    reply.type(file.contentType);
    reply.header("Content-Disposition", `attachment; filename="${safeName(file.fileName)}"`);
    reply.header("X-Document-Id", file.documentId);
    return reply.send(file.bytes);
  });

  // GP-399: emails the work order to the people doing the job, sent like the supplier order.
  app.post(`${project}/work-order-emails`, async (request) => {
    const orgId = getParam(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: SEND_PERMISSION, capability: "comms.email" });
    return { ok: true, ...await sendWorkOrderEmail(orgId, getParam(request.params, "projectId"), request.body, ctx) };
  });

  // ── Public: the shopping list behind a link ────────────────────────────────
  app.get("/public/shopping-lists/:token/app", async (request, reply) => {
    reply.header("Content-Type", "text/html; charset=utf-8");
    reply.header("Cache-Control", "no-store");
    reply.header("Referrer-Policy", "no-referrer");
    const token = getParam(request.params, "token");
    // Opening the page is the link being used (what /l/ would record); a bad link still gets the page, which says so.
    await recordPublicLinkAccess(token, "view").then((resolved) => { if (String(resolved.data.kind) !== SHOPPING_LINK_KIND) throw new Error("kind"); }).catch(() => null);
    return reply.send(shoppingListAppHtml(token));
  });

  app.get("/public/shopping-lists/:token", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { ok: true, shopping_list: await publicShoppingList(getParam(request.params, "token")) };
  });

  app.post("/public/shopping-lists/:token/items/:itemId", async (request) => {
    return { ok: true, item: await checkPublicShoppingListItem(getParam(request.params, "token"), getParam(request.params, "itemId"), request.body ?? {}) };
  });

  // GP-578: an item that asks for a photo is ticked off by sending one (multipart, one image), with only the link.
  app.post("/public/shopping-lists/:token/items/:itemId/photo", async (request) => {
    const parts = (request as unknown as { parts?: (options?: unknown) => AsyncIterable<{ type: "file" | "field"; filename?: string; mimetype?: string; toBuffer?: () => Promise<Buffer> }> })
      .parts?.({ limits: { fileSize: PUBLIC_SHOPPING_PHOTO_MAX_BYTES + 1, files: 1, fields: 4 } });
    if (!parts) throw badRequest("multipart_required", "Send the photo as multipart/form-data.");
    let file: { bytes: Buffer; fileName: string; contentType: string } | null = null;
    for await (const part of parts) {
      if (part.type === "file" && !file) file = { bytes: await part.toBuffer?.() ?? Buffer.alloc(0), fileName: String(part.filename || ""), contentType: String(part.mimetype || "") };
    }
    if (!file) throw badRequest("shopping_list_photo_missing", "Take or choose a photo.");
    return { ok: true, item: await addPublicShoppingListPhoto(getParam(request.params, "token"), getParam(request.params, "itemId"), file) };
  });
}
