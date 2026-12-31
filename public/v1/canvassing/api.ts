/**
 * Canvassing routes (docs/architecture/canvassing.md, "Routes"), mounted at `/v1/canvassing`.
 *
 * Every route needs a signed-in session of the organization in the path and the Canvassing app; writes need CSRF.
 * Who did something is the session's person, never a field of the body.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";

import { requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, PlatformError } from "../platform/errors.js";
import {
  CANVASSING_APP, archiveDoor, asObject, branchOf, canConfigureCanvassing, canManageCanvassing, cleanText, listDoors, listTerritories,
  canvassingSettings, parseBbox, patchDoor, promoteDoor, readCanvassingConfig, readDoor, ensureDoor, recordKnock, requireCanvassingAppFlag,
  saveCanvassingConfig, saveTerritory, type KnockInput
} from "./service.js";
import { teamToday } from "./team.js";
import { addToDoorList, createDoorList, doorListAssignees, listDoorLists, patchDoorList, readDoorList, removeDoorListEntry, setDoorListEntry } from "./lists.js";

const objectBodySchema = z.object({}).passthrough();

function params(request: FastifyRequest) {
  return asObject(request.params);
}

async function session(request: FastifyRequest, write = false, permission?: string): Promise<PlatformAuthContext> {
  return await requirePlatformAuth(request, { app: CANVASSING_APP, orgId: cleanText(params(request).orgId), ...(write ? { csrf: true } : {}), ...(permission ? { permission } : {}) });
}

/**
 * Door-knocking lists are made from the CRM and My Projects (the list action `door_knocking_list`) as well as worked
 * in Canvassing: any of the three apps opens these routes; who may do what is checked in canvassing/lists.ts.
 */
const DOOR_LIST_APPS = ["portal.canvassing", "portal.crm", "portal.viewer"];

async function listSession(request: FastifyRequest, write = false): Promise<PlatformAuthContext> {
  return await requirePlatformAuth(request, { app: DOOR_LIST_APPS, orgId: cleanText(params(request).orgId), ...(write ? { csrf: true } : {}) });
}

function branchFrom(request: FastifyRequest) {
  return branchOf(asObject(request.query).branch_id ?? asObject(request.body).branch_id);
}

function body(request: FastifyRequest) {
  return objectBodySchema.parse(request.body ?? {});
}

function list(value: unknown) {
  return cleanText(value).split(",").map(cleanText).filter(Boolean);
}

export const registerCanvassingApi: FastifyPluginAsync = async (app) => {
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
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected error occurred." });
  });

  app.get("/", async () => ({ ok: true, api: "canvassing", doc: "docs/architecture/canvassing.md" }));

  app.get("/organizations/:orgId/config", async (request) => {
    const ctx = await session(request);
    const branchId = branchFrom(request);
    await requireCanvassingAppFlag(ctx.orgId);
    const config = await readCanvassingConfig(ctx.orgId, branchId);
    return {
      ok: true, branch_id: branchId, outcomes: config.outcomes, own_outcomes: config.own_outcomes, settings: await canvassingSettings(ctx.orgId, branchId, config),
      you: { user_id: ctx.userId, can_manage: canManageCanvassing(ctx), can_configure: canConfigureCanvassing(ctx) }
    };
  });

  app.put("/organizations/:orgId/config", async (request) => {
    const ctx = await session(request, true, "manage_company_settings");
    await requireCanvassingAppFlag(ctx.orgId);
    const branchId = branchFrom(request);
    const input = body(request);
    const config = await saveCanvassingConfig(ctx.orgId, branchId, {
      ...(input.outcomes !== undefined ? { outcomes: input.outcomes } : {}),
      ...(input.appointment_type_ids !== undefined ? { appointment_type_ids: input.appointment_type_ids } : {})
    });
    return { ok: true, branch_id: branchId, outcomes: config.outcomes, own_outcomes: config.own_outcomes, settings: await canvassingSettings(ctx.orgId, branchId, config) };
  });

  app.get("/organizations/:orgId/doors", async (request) => {
    const ctx = await session(request);
    const query = asObject(request.query);
    const due = cleanText(query.due);
    const result = await listDoors(ctx, branchFrom(request), {
      ...(cleanText(query.bbox) ? { bbox: parseBbox(query.bbox) } : {}),
      ...(cleanText(query.territory_id) ? { territoryId: cleanText(query.territory_id) } : {}),
      ...(cleanText(query.ids) ? { ids: list(query.ids).slice(0, 500) } : {}),
      ...(cleanText(query.outcome) ? { outcomeIds: list(query.outcome) } : {}),
      ...(cleanText(query.user) ? { userId: cleanText(query.user) } : {}),
      ...(cleanText(query.since) ? { since: cleanText(query.since) } : {}),
      ...(due === "1" || due === "true" ? { dueBy: new Date().toISOString() } : {}),
      ...(cleanText(query.storm) ? { storm: cleanText(query.storm), minHailIn: Number(query.min_in) || 0 } : {}),
      includeArchived: cleanText(query.include_archived) === "1",
      departmentId: cleanText(query.department_id),
      ...(query.limit !== undefined ? { limit: Number(query.limit) } : {})
    });
    return { ok: true, ...result };
  });

  app.get("/organizations/:orgId/doors/:doorId", async (request) => {
    const ctx = await session(request);
    return { ok: true, ...(await readDoor(ctx, cleanText(params(request).doorId))) };
  });

  app.post("/organizations/:orgId/knocks", async (request, reply) => {
    const ctx = await session(request, true);
    const result = await recordKnock(ctx, branchFrom(request), body(request) as KnockInput);
    reply.code(result.duplicate ? 200 : 201);
    return { ok: true, ...result };
  });

  // A door tapped on the map, saved before an appointment is booked there (canvassing.md, "Appointments at the door").
  app.post("/organizations/:orgId/doors", async (request, reply) => {
    const ctx = await session(request, true);
    const result = await ensureDoor(ctx, branchFrom(request), body(request));
    reply.code(result.created ? 201 : 200);
    return { ok: true, ...result };
  });

  app.patch("/organizations/:orgId/doors/:doorId", async (request) => {
    const ctx = await session(request, true);
    const input = body(request);
    return { ok: true, ...(await patchDoor(ctx, cleanText(params(request).doorId), {
      address: input.address, notes: input.notes, do_not_knock: input.do_not_knock, revisit_after: input.revisit_after, contact: input.contact, expected_revision: input.expected_revision
    })) };
  });

  app.delete("/organizations/:orgId/doors/:doorId", async (request) => {
    const ctx = await session(request, true);
    return { ok: true, ...(await archiveDoor(ctx, cleanText(params(request).doorId))) };
  });

  app.post("/organizations/:orgId/doors/:doorId/promote", async (request) => {
    const ctx = await session(request, true);
    const input = body(request);
    return { ok: true, ...(await promoteDoor(ctx, cleanText(params(request).doorId), {
      contact: input.contact, summary: input.summary, title: input.title, force: input.force === true
    })) };
  });

  app.get("/organizations/:orgId/territories", async (request) => {
    const ctx = await session(request);
    return { ok: true, ...(await listTerritories(ctx, branchFrom(request), cleanText(asObject(request.query).status) === "all")) };
  });

  app.post("/organizations/:orgId/territories", async (request, reply) => {
    const ctx = await session(request, true);
    const result = await saveTerritory(ctx, branchFrom(request), "", body(request));
    reply.code(201);
    return { ok: true, ...result };
  });

  app.patch("/organizations/:orgId/territories/:territoryId", async (request) => {
    const ctx = await session(request, true);
    return { ok: true, ...(await saveTerritory(ctx, branchFrom(request), cleanText(params(request).territoryId), body(request))) };
  });

  app.delete("/organizations/:orgId/territories/:territoryId", async (request) => {
    const ctx = await session(request, true);
    return { ok: true, ...(await saveTerritory(ctx, branchFrom(request), cleanText(params(request).territoryId), { status: "archived" })) };
  });

  app.get("/organizations/:orgId/team", async (request) => {
    const ctx = await session(request);
    const since = cleanText(asObject(request.query).since);
    if (since && !Number.isFinite(Date.parse(since))) throw badRequest("invalid_since", "since must be a date and time.");
    const start = since ? new Date(Date.parse(since)).toISOString() : new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString();
    return { ok: true, ...(await teamToday(ctx, branchFrom(request), start)) };
  });

  // --- Door-knocking lists (canvassing/lists.ts) ---

  app.get("/organizations/:orgId/door-lists", async (request) => {
    const ctx = await listSession(request);
    const query = asObject(request.query);
    return { ok: true, ...(await listDoorLists(ctx, branchFrom(request), {
      mine: cleanText(query.mine) === "1", includeArchived: cleanText(query.status) === "all", ...(cleanText(query.ids) ? { ids: list(query.ids).slice(0, 200) } : {})
    })) };
  });

  app.get("/organizations/:orgId/door-lists/assignees", async (request) => {
    const ctx = await listSession(request);
    return { ok: true, ...(await doorListAssignees(ctx)) };
  });

  app.post("/organizations/:orgId/door-lists", async (request, reply) => {
    const ctx = await listSession(request, true);
    const result = await createDoorList(ctx, branchFrom(request), body(request));
    reply.code(result.duplicate ? 200 : 201);
    return { ok: true, ...result };
  });

  app.get("/organizations/:orgId/door-lists/:listId", async (request) => {
    const ctx = await listSession(request);
    return { ok: true, ...(await readDoorList(ctx, cleanText(params(request).listId))) };
  });

  app.patch("/organizations/:orgId/door-lists/:listId", async (request) => {
    const ctx = await listSession(request, true);
    return { ok: true, ...(await patchDoorList(ctx, cleanText(params(request).listId), body(request))) };
  });

  app.post("/organizations/:orgId/door-lists/:listId/entries", async (request) => {
    const ctx = await listSession(request, true);
    return { ok: true, ...(await addToDoorList(ctx, cleanText(params(request).listId), body(request).subjects)) };
  });

  app.patch("/organizations/:orgId/door-lists/:listId/entries/:doorId", async (request) => {
    const ctx = await listSession(request, true);
    return { ok: true, ...(await setDoorListEntry(ctx, cleanText(params(request).listId), cleanText(params(request).doorId), body(request))) };
  });

  app.delete("/organizations/:orgId/door-lists/:listId/entries/:doorId", async (request) => {
    const ctx = await listSession(request, true);
    return { ok: true, ...(await removeDoorListEntry(ctx, cleanText(params(request).listId), cleanText(params(request).doorId))) };
  });

  // Kept so an old page gets a clear answer: the browser geocodes with Google's own geocoder.
  app.get("/geocode/reverse", async (request, reply) => {
    await requirePlatformAuth(request, {});
    reply.code(410);
    return { ok: false, error: "geocode_retired", message: "Canvassing addresses come from the map's own geocoder." };
  });
};
