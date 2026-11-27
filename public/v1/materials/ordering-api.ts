import type { FastifyInstance } from "fastify";
import { requirePlatformAuth } from "../platform/auth.js";
import { recordPublicLinkAccess } from "../public-links/service.js";
import { SHOPPING_LINK_KIND, checkPublicShoppingListItem, createShoppingList, previewPurchaseOrder, publicShoppingList, purchaseOrderWorkflow, readShoppingList, renderPurchaseOrderPdf, renderShoppingListPdf, savePurchaseOrder, sendSupplierOrderEmail, shareShoppingList } from "./ordering.js";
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
}
