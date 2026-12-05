// Stored provider events: answer the provider first, process afterwards.
//
// A webhook route verifies the request, stores the event with storeWebhookInboxEvent and answers 2xx.
// The event is then processed from its stored row: claimed by one processor, retried with a backoff
// while it fails, and never applied twice by the inbox itself (the provider's effects must still
// tolerate a repeat, because a processor can stop after its effects and before the row is closed).
//
// Rows live in the provider-generic communication_webhook_events table (messaging/communications_storage.ts),
// keyed by (provider, event id). In a cluster the platform worker drains each provider
// (src/platform_worker.ts, tasks webhook-inbox-*); HTTP processes only store and answer. Outside a
// cluster the HTTP process starts the event itself once the handler has returned, and a timer retries.

import { randomUUID } from "node:crypto";

import {
  claimWebhookInboxEvent,
  createWebhookInboxEvent,
  listPendingWebhookInboxEvents,
  markWebhookInboxEventProcessed
} from "../messaging/communications_storage.js";
import { env } from "../src/config/env.js";
import { platformTimersRunOnWorker } from "./runtime.js";

export type WebhookInboxRow = {
  provider: string;
  event_id: string;
  event_type: string;
  provider_object_id: string;
  payload: unknown;
  occurred_at: string;
  attempts: number;
};

export type WebhookInboxConfig = {
  provider: string;
  /** Applies one stored event. A throw leaves the row pending for another attempt. */
  process: (row: WebhookInboxRow) => Promise<unknown>;
  /** How long one attempt may take before another processor may take the row over. Default 60 s. */
  leaseMs?: number;
  /** Failed attempts after which the row is left for a person (or the provider sending it again). Default 20. */
  maxAttempts?: number;
  /** Events of this provider processed at once by one drain. Default 1. */
  concurrency?: number;
  /** Empty the stored payload once the row is closed. */
  clearPayload?: boolean;
  /** True for a failure no retry can fix: the row is closed with the error kept. */
  terminal?: (error: unknown) => boolean;
};

export type WebhookInboxOutcome = "processed" | "failed" | "dropped";

const processorId = `webhook_inbox_${process.pid}_${randomUUID().slice(0, 8)}`;

let probe: ((row: WebhookInboxRow) => unknown) | null = null;
/** Tests: runs before a claimed event is processed; a throw counts as that attempt failing. */
export function setWebhookInboxProbeForTests(next: ((row: WebhookInboxRow) => unknown) | null) {
  probe = next;
}

let resultListener: ((row: WebhookInboxRow, result: unknown) => void) | null = null;
/** Tests: receives what a provider's `process` returned for each event that was processed. */
export function setWebhookInboxResultListenerForTests(next: ((row: WebhookInboxRow, result: unknown) => void) | null) {
  resultListener = next;
}

function inTests() {
  return env.isTest || process.env.NODE_ENV === "test";
}

function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000) || "Processing failed.";
}

function rowOf(value: Record<string, unknown>): WebhookInboxRow {
  return {
    provider: String(value.provider ?? ""),
    event_id: String(value.event_id ?? ""),
    event_type: String(value.event_type ?? ""),
    provider_object_id: String(value.provider_object_id ?? ""),
    payload: value.payload,
    occurred_at: String(value.occurred_at ?? ""),
    attempts: Number(value.attempts || 0)
  };
}

/** Store an event once per (provider, event id). `created` is false for a delivery already stored. */
export async function storeWebhookInboxEvent(input: {
  provider: string;
  event_id: string;
  event_type: string;
  provider_object_id?: string;
  payload: unknown;
  occurred_at?: string;
}) {
  return await createWebhookInboxEvent({
    provider: input.provider,
    event_id: input.event_id,
    event_type: input.event_type,
    provider_object_id: input.provider_object_id ?? "",
    payload: input.payload,
    occurred_at: input.occurred_at ?? ""
  });
}

async function processClaimed(config: WebhookInboxConfig, row: WebhookInboxRow): Promise<WebhookInboxOutcome> {
  try {
    if (probe) await probe(row);
    const result = await config.process(row);
    resultListener?.(row, result);
  } catch (error) {
    const terminal = Boolean(config.terminal?.(error));
    await markWebhookInboxEventProcessed(config.provider, row.event_id, errorText(error), { terminal, clearPayload: terminal && config.clearPayload });
    if (terminal) console.warn(`[webhook-inbox:${config.provider}] ${row.event_id} dropped: ${errorText(error)}`);
    return terminal ? "dropped" : "failed";
  }
  await markWebhookInboxEventProcessed(config.provider, row.event_id, "", { clearPayload: config.clearPayload });
  return "processed";
}

/** Claim and process one stored event now. Null when another processor has it, it is done, or it is not due. */
export async function processWebhookInboxEvent(config: WebhookInboxConfig, eventId: string): Promise<WebhookInboxOutcome | null> {
  const claimed = await claimWebhookInboxEvent(config.provider, eventId, processorId, config);
  if (!claimed) return null;
  return processClaimed(config, rowOf(claimed));
}

/**
 * Process the provider's waiting events: new ones, failed ones that are due again, and ones whose
 * processor stopped. Safe to run from several processes at once; each event goes to one of them.
 */
export async function drainWebhookInbox(config: WebhookInboxConfig, options: { limit?: number; maxMs?: number } = {}) {
  const limit = Math.max(1, options.limit ?? 200);
  const deadline = Date.now() + Math.max(1, options.maxMs ?? 20_000);
  const concurrency = Math.max(1, config.concurrency ?? 1);
  const result = { processed: 0, failed: 0, dropped: 0 };
  let taken = 0;
  while (taken < limit && Date.now() < deadline) {
    const rows = await listPendingWebhookInboxEvents(config.provider, Math.min(25, limit - taken), config);
    if (!rows.length) break;
    let claimedAny = false;
    for (let index = 0; index < rows.length && Date.now() < deadline; index += concurrency) {
      const outcomes = await Promise.all(rows.slice(index, index + concurrency)
        .map((row) => processWebhookInboxEvent(config, String((row as Record<string, unknown>).event_id ?? ""))));
      for (const outcome of outcomes) {
        if (!outcome) continue;
        claimedAny = true;
        taken += 1;
        result[outcome] += 1;
      }
    }
    // Everything listed belongs to other processors: leave it to them.
    if (!claimedAny) break;
  }
  return result;
}

const retryTimers = new Map<string, NodeJS.Timeout>();
const draining = new Set<string>();

function logFailure(provider: string, error: unknown) {
  console.error(`[webhook-inbox:${provider}]`, errorText(error));
}

/**
 * Outside a cluster, an HTTP process retries its own stored events. Does nothing in tests, in a
 * cluster's HTTP processes and in the platform worker (its webhook-inbox-* tasks do this).
 */
export function startWebhookInboxRetryTimer(config: WebhookInboxConfig, intervalMs = 5_000) {
  if (inTests() || platformTimersRunOnWorker() || process.env.PLATFORM_PROCESS_ROLE === "worker") return;
  if (retryTimers.has(config.provider)) return;
  const timer = setInterval(() => {
    if (draining.has(config.provider)) return;
    draining.add(config.provider);
    void drainWebhookInbox(config)
      .catch((error) => logFailure(config.provider, error))
      .finally(() => draining.delete(config.provider));
  }, intervalMs);
  timer.unref?.();
  retryTimers.set(config.provider, timer);
}

export function stopWebhookInboxRetryTimers() {
  for (const timer of retryTimers.values()) clearInterval(timer);
  retryTimers.clear();
}

/**
 * Call after storing an event, before the route returns. Outside a cluster the event is processed in
 * this process once the handler has returned; in a cluster the worker picks it up. Tests drain explicitly.
 */
export function kickWebhookInbox(config: WebhookInboxConfig, eventId: string) {
  if (inTests() || platformTimersRunOnWorker()) return;
  startWebhookInboxRetryTimer(config);
  setImmediate(() => {
    void processWebhookInboxEvent(config, eventId).catch((error) => logFailure(config.provider, error));
  });
}
