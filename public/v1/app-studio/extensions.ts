import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PlatformAuthContext } from "../platform/auth.js";

/** Helpers the main route file shares with the route groups added here. */
export type StudioRouteHelpers = {
  auth: (request: FastifyRequest) => Promise<PlatformAuthContext>;
  builder: (request: FastifyRequest) => Promise<PlatformAuthContext>;
  appId: (request: FastifyRequest) => string;
  param: (request: FastifyRequest, key: string) => string;
  query: (request: FastifyRequest, key: string) => string;
};

/** The assistant, outside agents and frame routes register here (each from its own module). */
export async function registerAppStudioExtensions(_app: FastifyInstance, _helpers: StudioRouteHelpers) {
  // Filled in by assistant.ts, remote.ts and frame.ts.
}
