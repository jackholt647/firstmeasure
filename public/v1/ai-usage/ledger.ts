import { randomUUID } from "node:crypto";
import path from "node:path";
import { env } from "../src/config/env.js";
import { openSqlStore, outsideSqlTransactions, type SqlStore } from "../platform/sql_store.js";
import { currentAiUsage, type AiUsageAttribution } from "./context.js";

/**
 * The internal AI usage ledger (docs/architecture/ai-usage.md): one row per call to an AI provider, with what was
 * sent and returned in tokens, images, audio and files, and who it was for. Internal only: platform administrators
 * read it; it is never an organization's billing (platform-billing meters read agent_runs and chat_ai_usage_events).
 * Rows are append-only. Cost is not stored: it is computed when read from the price table (prices.ts), so a corrected
 * price corrects every report.
 */
export type AiUsageCall = {
  provider: "openai" | "gemini" | "anthropic";
  /** responses, chat_completions, realtime, transcription, live_session, generate_content, embeddings */
  endpoint: string;
  /** The model the provider reports, else the one requested. */
  model: string;
  ok: boolean;
  status?: number;
  duration_ms?: number;
  /** Every input token, cached and of every modality included. */
  input_tokens?: number;
  cached_input_tokens?: number;
  /** The parts of input_tokens that were audio or image (priced apart where the provider does). */
  audio_input_tokens?: number;
  image_input_tokens?: number;
  /** Every billed output token, reasoning included. */
  output_tokens?: number;
  reasoning_tokens?: number;
  audio_output_tokens?: number;
  image_output_tokens?: number;
  /** Counts in the request: pictures, files (PDFs), audio clips. */
  images?: number;
  files?: number;
  audio_clips?: number;
  audio_seconds?: number;
  /** Things priced per item (embedded inputs, voice sessions). */
  units?: number;
  /** Counts that are estimates (a provider that returns no usage). */
  estimated?: boolean;
  attribution?: Partial<AiUsageAttribution>;
};

export type AiUsageRow = AiUsageAttribution & {
  id: string; created_at: string; provider: string; endpoint: string; model: string; modality: string;
  ok: number; status: number; duration_ms: number;
  input_tokens: number; cached_input_tokens: number; audio_input_tokens: number; image_input_tokens: number;
  output_tokens: number; reasoning_tokens: number; audio_output_tokens: number; image_output_tokens: number;
  images: number; files: number; audio_clips: number; audio_seconds: number; units: number; estimated: number;
};

const COUNTS = ["input_tokens", "cached_input_tokens", "audio_input_tokens", "image_input_tokens", "output_tokens", "reasoning_tokens",
  "audio_output_tokens", "image_output_tokens", "images", "files", "audio_clips", "audio_seconds", "units"] as const;

let database: SqlStore | undefined;
export function aiUsageStore() {
  return database ??= openSqlStore({
    id: "platform-ai-usage",
    schemaVersion: 1,
    filename: path.resolve(env.platformStorageRoot, "ai_usage.sqlite"),
    initialize: async (db) => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS platform_ai_usage_events (
          id                  TEXT PRIMARY KEY,
          created_at          TEXT NOT NULL,
          organization_id     TEXT NOT NULL DEFAULT '',
          user_id             TEXT NOT NULL DEFAULT '',
          app                 TEXT NOT NULL DEFAULT '',
          purpose             TEXT NOT NULL DEFAULT '',
          route               TEXT NOT NULL DEFAULT '',
          provider            TEXT NOT NULL,
          endpoint            TEXT NOT NULL,
          model               TEXT NOT NULL,
          modality            TEXT NOT NULL,
          ok                  INTEGER NOT NULL,
          status              INTEGER NOT NULL DEFAULT 0,
          duration_ms         INTEGER NOT NULL DEFAULT 0,
          input_tokens        INTEGER NOT NULL DEFAULT 0,
          cached_input_tokens INTEGER NOT NULL DEFAULT 0,
          audio_input_tokens  INTEGER NOT NULL DEFAULT 0,
          image_input_tokens  INTEGER NOT NULL DEFAULT 0,
          output_tokens       INTEGER NOT NULL DEFAULT 0,
          reasoning_tokens    INTEGER NOT NULL DEFAULT 0,
          audio_output_tokens INTEGER NOT NULL DEFAULT 0,
          image_output_tokens INTEGER NOT NULL DEFAULT 0,
          images              INTEGER NOT NULL DEFAULT 0,
          files               INTEGER NOT NULL DEFAULT 0,
          audio_clips         INTEGER NOT NULL DEFAULT 0,
          audio_seconds       DOUBLE PRECISION NOT NULL DEFAULT 0,
          units               INTEGER NOT NULL DEFAULT 0,
          estimated           INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_ai_usage_time ON platform_ai_usage_events(created_at);
        CREATE INDEX IF NOT EXISTS idx_ai_usage_org_time ON platform_ai_usage_events(organization_id, created_at);
      `);
    }
  });
}

/** text, image, audio, file, or a combination in that order ("text+image"). */
export function modalityOf(call: Pick<AiUsageCall, "images" | "files" | "audio_clips" | "audio_seconds" | "audio_input_tokens" | "image_input_tokens" | "audio_output_tokens" | "image_output_tokens" | "input_tokens">) {
  const kinds: string[] = [];
  const audio = (call.audio_clips || 0) + (call.audio_seconds || 0) + (call.audio_input_tokens || 0) + (call.audio_output_tokens || 0) > 0;
  const image = (call.images || 0) + (call.image_input_tokens || 0) + (call.image_output_tokens || 0) > 0;
  const file = (call.files || 0) > 0;
  const textTokens = (call.input_tokens || 0) - (call.audio_input_tokens || 0) - (call.image_input_tokens || 0);
  if (textTokens > 0 || (!audio && !image && !file)) kinds.push("text");
  if (image) kinds.push("image");
  if (audio) kinds.push("audio");
  if (file) kinds.push("file");
  return kinds.join("+");
}

function count(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

let pending: AiUsageRow[] = [];
let flushing: Promise<void> | undefined;
let timer: NodeJS.Timeout | undefined;
const FLUSH_MS = 1000;
const MAX_PENDING = 5000;

/**
 * Records one provider call. Never throws and never delays the caller: rows are written in batches about a second
 * later, outside any transaction the caller is in (a rolled-back write still cost us the call).
 */
export function recordAiUsage(call: AiUsageCall) {
  try {
    const who = currentAiUsage(call.attribution);
    const row = {
      id: `aiu_${randomUUID().replace(/-/g, "")}`,
      created_at: new Date().toISOString(),
      ...who,
      provider: call.provider,
      endpoint: String(call.endpoint || "").slice(0, 60),
      model: String(call.model || "unknown").trim().slice(0, 120) || "unknown",
      modality: modalityOf(call),
      ok: call.ok ? 1 : 0,
      status: Math.round(count(call.status)),
      duration_ms: Math.round(count(call.duration_ms)),
      estimated: call.estimated ? 1 : 0
    } as AiUsageRow;
    for (const key of COUNTS) row[key] = key === "audio_seconds" ? count(call[key]) : Math.round(count(call[key]));
    if (pending.length >= MAX_PENDING) pending.shift();
    pending.push(row);
    if (!timer) outsideSqlTransactions(() => {
      timer = setTimeout(() => { timer = undefined; void flushAiUsage(); }, FLUSH_MS);
      timer.unref?.();
    });
  } catch (error) {
    console.warn("[ai-usage] could not record a call", error instanceof Error ? error.message : error);
  }
}

const COLUMNS = ["id", "created_at", "organization_id", "user_id", "app", "purpose", "route", "provider", "endpoint", "model", "modality",
  "ok", "status", "duration_ms", ...COUNTS, "estimated"] as const;

/** Writes every pending row (tests and shutdown call it; the timer does otherwise). */
export function flushAiUsage(): Promise<void> {
  if (flushing) return flushing.then(() => (pending.length ? flushAiUsage() : undefined));
  if (!pending.length) return Promise.resolve();
  const batch = pending;
  pending = [];
  flushing = outsideSqlTransactions(async () => {
    try {
      const db = aiUsageStore();
      for (let start = 0; start < batch.length; start += 100) {
        const rows = batch.slice(start, start + 100);
        const placeholders = rows.map(() => `(${COLUMNS.map(() => "?").join(",")})`).join(",");
        await db.prepare(`INSERT INTO platform_ai_usage_events (${COLUMNS.join(",")}) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING`)
          .run(...rows.flatMap((row) => COLUMNS.map((column) => row[column] as string | number)));
      }
    } catch (error) {
      // Keep the rows for the next flush rather than lose what the calls cost.
      pending = [...batch, ...pending].slice(-MAX_PENDING);
      console.warn("[ai-usage] could not write usage rows", error instanceof Error ? error.message : error);
    }
  }).finally(() => { flushing = undefined; });
  return flushing;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

/** Pictures, files and audio in an OpenAI request (Responses `input` or Chat Completions `messages`). */
export function openAIRequestMedia(payload: unknown) {
  const media = { images: 0, files: 0, audio_clips: 0 };
  const visit = (value: unknown, depth: number) => {
    if (depth > 6 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    const part = value as Json;
    const type = String(part.type || "");
    if (type === "input_image" || type === "image_url") media.images += 1;
    else if (type === "input_file" || type === "file") media.files += 1;
    else if (type === "input_audio") media.audio_clips += 1;
    if (Array.isArray(part.content)) visit(part.content, depth + 1);
  };
  const body = obj(payload);
  visit(body.input, 0);
  visit(body.messages, 0);
  return media;
}

/** Normalizes an OpenAI `usage` (Responses, Chat Completions, Realtime or transcription) into ledger counts. */
export function openAIUsageCounts(usageValue: unknown) {
  const usage = obj(usageValue);
  const inputDetails = obj(usage.input_tokens_details ?? usage.input_token_details ?? usage.prompt_tokens_details);
  const outputDetails = obj(usage.output_tokens_details ?? usage.output_token_details ?? usage.completion_tokens_details);
  return {
    input_tokens: count(usage.input_tokens ?? usage.prompt_tokens),
    cached_input_tokens: count(inputDetails.cached_tokens),
    audio_input_tokens: count(inputDetails.audio_tokens),
    image_input_tokens: count(inputDetails.image_tokens),
    output_tokens: count(usage.output_tokens ?? usage.completion_tokens),
    reasoning_tokens: count(outputDetails.reasoning_tokens),
    audio_output_tokens: count(outputDetails.audio_tokens),
    ...(usage.type === "duration" ? { audio_seconds: count(usage.seconds) } : {})
  };
}

/** Normalizes a Gemini `usageMetadata` into ledger counts (thinking is billed as output). */
export function geminiUsageCounts(metadataValue: unknown) {
  const metadata = obj(metadataValue);
  const byModality = (list: unknown, modality: string) => (Array.isArray(list) ? list : [])
    .filter((entry) => String(obj(entry).modality || "").toUpperCase() === modality)
    .reduce((sum, entry) => sum + count(obj(entry).tokenCount), 0);
  const thoughts = count(metadata.thoughtsTokenCount);
  return {
    input_tokens: count(metadata.promptTokenCount),
    cached_input_tokens: count(metadata.cachedContentTokenCount),
    audio_input_tokens: byModality(metadata.promptTokensDetails, "AUDIO"),
    image_input_tokens: byModality(metadata.promptTokensDetails, "IMAGE") + byModality(metadata.promptTokensDetails, "VIDEO"),
    output_tokens: count(metadata.candidatesTokenCount) + thoughts,
    reasoning_tokens: thoughts,
    audio_output_tokens: byModality(metadata.candidatesTokensDetails, "AUDIO"),
    image_output_tokens: byModality(metadata.candidatesTokensDetails, "IMAGE")
  };
}

/** Pictures and audio in a Gemini `contents` request. */
export function geminiRequestMedia(contents: unknown) {
  const media = { images: 0, files: 0, audio_clips: 0 };
  for (const content of Array.isArray(contents) ? contents : [contents]) {
    for (const part of Array.isArray(obj(content).parts) ? obj(content).parts as unknown[] : []) {
      const mime = String(obj(obj(part).inline_data ?? obj(part).inlineData).mime_type ?? obj(obj(part).inline_data ?? obj(part).inlineData).mimeType ?? "");
      if (mime.startsWith("image/")) media.images += 1;
      else if (mime.startsWith("audio/")) media.audio_clips += 1;
      else if (mime) media.files += 1;
    }
  }
  return media;
}
