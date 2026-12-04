/**
 * What one API request cost and whose it was (scaling audit 2026-12-04, infrastructure finding 8 and request-path
 * finding 8). On December 4 one source took every database connection on dev and the cause had to be found by hand:
 * the completion log line had a status and a time but no route, no organization and no database numbers.
 *
 * Each request carries a small record: its organization (known once its session is read), how many pool checkouts it
 * made and how long it waited for them. The completion line logs it (`completionLogFields`), and an optional cap on
 * requests in flight per organization answers 429 with `Retry-After` beyond it (`ORG_INFLIGHT_LIMIT`, off by default).
 *
 * Nothing here reads the database, and nothing personal is logged: the route is the registered pattern
 * (`/v1/platform/organizations/:orgId/projects`), never the address that was asked for or its query string.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { env } from "./config/env.js";

export type RequestRecord = {
  organization_id: string;
  db_checkouts: number;
  db_wait_ms: number;
  /** A long-lived event stream: it is not a request in flight, so the organization cap leaves it alone. */
  stream: boolean;
  /** This request holds one of its organization's in-flight places until its response ends. */
  counted: boolean;
  /** The organization cap refused this request. */
  limited: boolean;
};

export class OrganizationBusyError extends Error {
  readonly code = "organization_busy";
  readonly statusCode = 429;
  readonly details = null;
  constructor() {
    super("Too many requests are in progress for this organization. Try again shortly.");
    this.name = "OrganizationBusyError";
  }
}

const current = new AsyncLocalStorage<RequestRecord>();
const records = new WeakMap<object, RequestRecord>();
const inFlight = new Map<string, number>();

function newRecord(stream = false): RequestRecord {
  return { organization_id: "", db_checkouts: 0, db_wait_ms: 0, stream, counted: false, limited: false };
}

/** The record of the request this code is running for, if any (a timer or a worker task has none). */
export function currentRequestRecord() {
  return current.getStore() ?? null;
}

export function requestRecord(request: FastifyRequest) {
  return records.get(request) ?? null;
}

/** Called by the pool for every checkout (src/database/postgres.ts). */
export function notePostgresCheckout(waitMs: number) {
  const record = current.getStore();
  if (!record) return;
  record.db_checkouts += 1;
  record.db_wait_ms += waitMs;
}

/** Requests in flight for an organization in this process (event streams are not counted). */
export function organizationRequestsInFlight(organizationId: string) {
  return inFlight.get(organizationId) ?? 0;
}

function release(record: RequestRecord) {
  if (!record.counted) return;
  record.counted = false;
  const left = (inFlight.get(record.organization_id) ?? 1) - 1;
  if (left > 0) inFlight.set(record.organization_id, left);
  else inFlight.delete(record.organization_id);
}

/**
 * Called once a request's session is read (platform/auth.ts): the request is this organization's from here on.
 * With `ORG_INFLIGHT_LIMIT` set, a request that would exceed the organization's requests in flight in this process is
 * refused here, before its handler does its work. The limit is per process: the real ceiling is the limit times the
 * number of API processes, until a shared counter exists.
 */
export function noteRequestOrganization(organizationId: unknown, limit = env.orgInflightLimit) {
  const record = current.getStore();
  const id = String(organizationId ?? "").trim().slice(0, 120);
  if (!record || !id || record.organization_id) return;
  record.organization_id = id;
  if (record.stream) return;
  const now = inFlight.get(id) ?? 0;
  if (limit > 0 && now >= limit) {
    record.limited = true;
    throw new OrganizationBusyError();
  }
  inFlight.set(id, now + 1);
  record.counted = true;
}

/** Runs `operation` as a request of its own (tests, and work that should be accounted like one). */
export function runWithRequestRecord<T>(operation: (record: RequestRecord) => T): T {
  const record = newRecord();
  return current.run(record, () => operation(record));
}

/**
 * The completion line's `res` object: the status Fastify already logged, plus the method, the route pattern, the
 * organization, and the request's database checkouts and total wait for a connection.
 */
export function completionLogFields(reply: { statusCode: number; request?: unknown }) {
  const fields: Record<string, unknown> = { statusCode: reply.statusCode };
  const request = reply.request as FastifyRequest | undefined;
  if (!request) return fields;
  fields.method = request.method;
  // An address that matched no route has no pattern; the raw address is never logged here.
  fields.route = request.routeOptions?.url || "unmatched";
  const record = records.get(request);
  if (record) {
    fields.org = record.organization_id || null;
    fields.db_checkouts = record.db_checkouts;
    fields.db_wait_ms = Math.round(record.db_wait_ms);
    if (record.limited) fields.limited = true;
  }
  return fields;
}

export function installRequestContext(app: FastifyInstance) {
  app.addHook("onRequest", (request, _reply, done) => {
    const record = newRecord(String(request.headers.accept ?? "").includes("text/event-stream"));
    records.set(request, record);
    current.run(record, done);
  });
  // A body parser's stream callbacks lose the scope opened in onRequest; open it again once the body is read
  // (the same reason ai-usage/context.ts opens its scope here).
  app.addHook("preValidation", (request, _reply, done) => {
    const record = records.get(request);
    if (record) current.run(record, done);
    else done();
  });
  app.addHook("onSend", (request, reply, payload, done) => {
    const record = records.get(request);
    if (record?.limited && reply.statusCode === 429 && !reply.hasHeader("Retry-After")) {
      reply.header("Retry-After", String(env.orgInflightRetryAfterSeconds));
    }
    done(null, payload);
  });
  // Runs when the response ends, including when the caller went away first.
  app.addHook("onResponse", (request, _reply, done) => {
    const record = records.get(request);
    if (record) release(record);
    done();
  });
}
