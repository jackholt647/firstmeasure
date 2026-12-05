import type { FastifyPluginAsync } from "fastify";
import { PlatformError } from "../platform/errors.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { addToList, archiveList, createList, LIST_READ_PERMISSION, myLists, nextEntry, readList, releaseList, removeFromList, setEntryState } from "./lists.js";

// Lists of any kind (docs/architecture/list-actions.md, "Lists"), for the list runner and the list actions. Every
// route is for a signed-in person who can see projects or contacts; which lists and which subjects is decided per
// list and per subject in lists.ts. The Calls tab keeps its own routes (call-lists-api.ts).

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const param = (value: unknown, key: string) => String(object(value)[key] || "");

export const registerListsApi: FastifyPluginAsync = async app => {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof PlatformError) return reply.code(error.statusCode).send({ ok: false, error: error.code, message: error.message });
    if ((error as { name?: string }).name === "ZodError") return reply.code(400).send({ ok: false, error: "invalid_request", message: "That request is not valid." });
    request.log.error(error);
    return reply.code(500).send({ ok: false, error: "internal_error" });
  });
  const auth = (request: Parameters<typeof requirePlatformAuth>[0]) =>
    requirePlatformAuth(request, { orgId: param(request.params, "orgId"), csrf: request.method !== "GET", permission: LIST_READ_PERMISSION });

  app.get("/organizations/:orgId/lists", async request => {
    const ctx = await auth(request), query = object(request.query);
    const kinds = String(query.kinds || "").split(",").map(kind => kind.trim()).filter(Boolean);
    return { ok: true, lists: await myLists(ctx, { kinds, mine: query.mine === "1" || query.mine === "true" }) };
  });
  app.post("/organizations/:orgId/lists", async (request, reply) => {
    const result = await createList(await auth(request), request.body);
    reply.code(201);
    return { ok: true, ...result };
  });
  app.get("/organizations/:orgId/lists/:listKey", async request => ({ ok: true, ...(await readList(await auth(request), param(request.params, "listKey"))) }));
  app.post("/organizations/:orgId/lists/:listKey/entries", async (request, reply) => {
    const result = await addToList(await auth(request), param(request.params, "listKey"), request.body);
    reply.code(201);
    return { ok: true, ...result };
  });
  app.delete("/organizations/:orgId/lists/:listKey/entries/:entryId", async request =>
    removeFromList(await auth(request), param(request.params, "listKey"), param(request.params, "entryId")));
  app.post("/organizations/:orgId/lists/:listKey/next", async request => ({ ok: true, ...(await nextEntry(await auth(request), param(request.params, "listKey"), request.body)) }));
  app.post("/organizations/:orgId/lists/:listKey/release", async request => ({ ok: true, ...(await releaseList(await auth(request), param(request.params, "listKey"))) }));
  app.post("/organizations/:orgId/lists/:listKey/archive", async request => archiveList(await auth(request), param(request.params, "listKey")));
  app.post("/organizations/:orgId/list-entries/:entryId/state", async request => ({ ok: true, ...(await setEntryState(await auth(request), param(request.params, "entryId"), request.body)) }));
};
