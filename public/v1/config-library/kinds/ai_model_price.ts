import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * What an AI provider charges us for one model (docs/architecture/ai-usage.md). One entry per model, id
 * `<provider>:<model>` (`openai:gpt-5.6-luna`). The internal AI usage report prices its ledger rows with these when it
 * reads them, so a corrected price corrects every report. Internal: never served to pages.
 */
export const AI_MODEL_PRICE = "ai_model_price";

const usd = z.number().min(0).max(100_000);
const modelName = z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,119}$/i);

const schema = z.object({
  provider: z.enum(["openai", "gemini", "anthropic"]),
  /** Model names this price is for. A name also covers its dated versions (`gpt-4o-transcribe-2025-03-20`). */
  models: z.array(modelName).min(1).max(20),
  /** USD per million tokens. Cached, audio and image tokens fall back to `input`/`output` when not given. */
  usd_per_million_tokens: z.object({
    input: usd,
    cached_input: usd.optional(),
    output: usd,
    audio_input: usd.optional(),
    audio_output: usd.optional(),
    image_input: usd.optional(),
    image_output: usd.optional()
  }).strict(),
  /** Over this many input tokens in one call the `long_context` prices apply instead (Gemini Pro's 200k tier). */
  long_context: z.object({
    above_input_tokens: z.number().int().min(1),
    usd_per_million_tokens: z.object({ input: usd, cached_input: usd.optional(), output: usd }).strict()
  }).strict().optional(),
  usd_per_audio_minute: usd.optional(),
  /** Priced per item (an embedded picture, a voice session): the ledger's `units`. */
  usd_per_unit: usd.optional(),
  unit: z.string().trim().min(1).max(60).optional(),
  /** Where the price came from and when someone last checked it against the provider. */
  source: z.string().trim().min(1).max(500),
  checked_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().max(1000).optional()
}).strict();
export type AiModelPrice = z.infer<typeof schema>;

export const aiModelPriceKind: LibraryKind<AiModelPrice> = {
  kind: AI_MODEL_PRICE,
  title: "AI model prices",
  description: "What each AI provider model costs us, for the internal AI usage report. One entry per model.",
  idPattern: /^(openai|gemini|anthropic):[a-z0-9][a-z0-9._-]{0,119}$/,
  schema: schema as unknown as LibraryKind<AiModelPrice>["schema"],
  titleOf: (data, id) => `${data.models[0] || id} (${data.provider})`,
  validate(data, ctx) {
    const errors: string[] = [];
    if (!ctx.id.startsWith(`${data.provider}:`)) errors.push(`The id starts with the provider: ${data.provider}:<model>.`);
    if (!data.models.includes(ctx.id.slice(ctx.id.indexOf(":") + 1))) errors.push("models includes the model the id names.");
    if (data.usd_per_unit !== undefined && !data.unit) errors.push("A per-unit price says what the unit is (unit).");
    return errors;
  }
};
