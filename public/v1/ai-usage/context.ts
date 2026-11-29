import { AsyncLocalStorage } from "node:async_hooks";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Who an AI provider call is for, carried with the work rather than passed through every caller
 * (docs/architecture/ai-usage.md). A request names its route and app here before its handler runs, and signing in
 * adds the organization and person. The agent runtime and features add what the call does (`purpose`). Work with
 * no request (a worker task, an in-process queue) names its organization with `withAiUsage`.
 */
export type AiUsageAttribution = {
  organization_id: string;
  user_id: string;
  /** The product area: from the route (`firstmeasure`, `platform/assistant`) or set by the caller. */
  app: string;
  /** What the call does: `agent:<agent id>`, `receipt_extraction`, `media_description`. */
  purpose: string;
  /** The request's route pattern (`POST /v1/platform/assistant/threads/:id/messages`), for drilling in. */
  route: string;
};

type Scope = { fields: Partial<AiUsageAttribution>; request?: boolean; parent?: Scope };
const scopes = new AsyncLocalStorage<Scope>();
const FIELDS = ["organization_id", "user_id", "app", "purpose", "route"] as const;

function clean(value: unknown) {
  return String(value ?? "").trim().slice(0, 200);
}

function fieldsOf(input: Partial<AiUsageAttribution>) {
  const fields: Partial<AiUsageAttribution> = {};
  for (const key of FIELDS) if (input[key] !== undefined) fields[key] = clean(input[key]);
  return fields;
}

/** Runs `run` with these attribution fields; inner fields win over outer ones. */
export function withAiUsage<T>(attribution: Partial<AiUsageAttribution>, run: () => T): T {
  return scopes.run({ fields: fieldsOf(attribution), parent: scopes.getStore() }, run);
}

/**
 * The attribution of a call made now. A scope that names an organization ends the person: someone signed in to one
 * organization is never charged with work another organization's scope does inside their request (a queue drained
 * there), unless that scope names them itself.
 */
export function currentAiUsage(explicit: Partial<AiUsageAttribution> = {}): AiUsageAttribution {
  const result: Partial<AiUsageAttribution> = {};
  let userOpen = true;
  const take = (fields: Partial<AiUsageAttribution>) => {
    for (const key of FIELDS) {
      if (result[key] !== undefined || fields[key] === undefined) continue;
      if (key === "user_id" && !userOpen) continue;
      result[key] = fields[key];
    }
    if (fields.organization_id !== undefined) userOpen = false;
  };
  take(fieldsOf(explicit));
  for (let scope = scopes.getStore(); scope; scope = scope.parent) take(scope.fields);
  return {
    organization_id: result.organization_id || "",
    user_id: result.user_id || "",
    app: result.app || "",
    purpose: result.purpose || "",
    route: result.route || ""
  };
}

/** Called once a request's session is known (platform/auth.ts): the request's organization and person. */
export function noteAiUsageActor(orgId: unknown, userId: unknown) {
  let scope = scopes.getStore();
  while (scope && !scope.request) scope = scope.parent;
  if (!scope || scope.fields.organization_id) return;
  scope.fields.organization_id = clean(orgId);
  scope.fields.user_id = clean(userId);
}

/** `/v1/firstmeasure/...` is `firstmeasure`; the shared prefixes keep their next segment (`platform/assistant`). */
export function appFromRoute(url: string) {
  const parts = String(url || "").split("?")[0]!.split("/").filter(Boolean);
  if (parts[0] === "v1") parts.shift();
  const first = (parts[0] || "").replace(/[^a-z0-9_-]/gi, "");
  if (!first) return "";
  const second = (parts[1] || "").replace(/[^a-z0-9_-]/gi, "");
  return ["platform", "internal", "public", "private"].includes(first) && second && !second.startsWith(":") ? `${first}/${second}` : first;
}

/**
 * Every request runs inside its own attribution scope. preValidation runs after the body is parsed, so the handler
 * and its later hooks continue in this scope (a parser's stream callbacks would lose one opened earlier).
 */
export function installAiUsageContext(app: FastifyInstance) {
  app.addHook("preValidation", (request: FastifyRequest, _reply, done) => {
    const url = request.routeOptions?.url || request.url.split("?")[0] || "";
    scopes.run({ request: true, fields: { route: clean(`${request.method} ${url}`), app: appFromRoute(url) } }, done);
  });
}
