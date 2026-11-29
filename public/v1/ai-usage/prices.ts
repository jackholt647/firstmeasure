import { libraryEntries } from "../config-library/library.js";
import { AI_MODEL_PRICE, type AiModelPrice } from "../config-library/kinds/ai_model_price.js";
import type { AiUsageRow } from "./ledger.js";

/**
 * Prices a ledger row with the config library's `ai_model_price` entries (docs/architecture/ai-usage.md). Prices are
 * data, read when a report is made; nothing here is a price.
 */
export type PricedModel = { id: string; price: AiModelPrice };

/** A model name matches an entry's name exactly or as a dated version of it (`gpt-4o-transcribe-2025-03-20`). */
function nameMatches(model: string, name: string) {
  if (model === name) return true;
  return model.startsWith(`${name}-`) && /^[0-9][0-9-]*$/.test(model.slice(name.length + 1));
}

export function priceTable(): PricedModel[] {
  return libraryEntries<AiModelPrice>(AI_MODEL_PRICE).map((entry) => ({ id: entry.id, price: entry.data }));
}

export function priceFor(table: PricedModel[], provider: string, model: string) {
  const name = String(model || "").toLowerCase();
  let best: { entry: PricedModel; length: number } | null = null;
  for (const entry of table) {
    if (entry.price.provider !== provider) continue;
    for (const candidate of entry.price.models) {
      const lower = candidate.toLowerCase();
      if (nameMatches(name, lower) && (!best || lower.length > best.length)) best = { entry, length: lower.length };
    }
  }
  return best?.entry ?? null;
}

type Counts = Pick<AiUsageRow, "input_tokens" | "cached_input_tokens" | "audio_input_tokens" | "image_input_tokens" | "output_tokens"
  | "audio_output_tokens" | "image_output_tokens" | "audio_seconds" | "units">;

/**
 * USD for one call's counts, or null when the call has billable counts its price does not cover. Summed counts of
 * many calls pass `longContext`: whether those calls were over the price's long-context threshold.
 */
export function costOf(price: AiModelPrice, row: Counts, longContext?: boolean): number | null {
  const isLong = longContext ?? (!!price.long_context && row.input_tokens > price.long_context.above_input_tokens);
  const long = isLong && price.long_context ? price.long_context.usd_per_million_tokens : null;
  const rates = long ? { ...price.usd_per_million_tokens, cached_input: undefined, ...long } : price.usd_per_million_tokens;
  const cached = Math.min(row.cached_input_tokens, row.input_tokens);
  const audioIn = row.audio_input_tokens, imageIn = row.image_input_tokens;
  const textIn = Math.max(0, row.input_tokens - cached - audioIn - imageIn);
  const audioOut = row.audio_output_tokens, imageOut = row.image_output_tokens;
  const textOut = Math.max(0, row.output_tokens - audioOut - imageOut);
  let usd = (textIn * rates.input
    + cached * (rates.cached_input ?? rates.input)
    + audioIn * (rates.audio_input ?? rates.input)
    + imageIn * (rates.image_input ?? rates.input)
    + textOut * rates.output
    + audioOut * (rates.audio_output ?? rates.output)
    + imageOut * (rates.image_output ?? rates.output)) / 1_000_000;
  // Transcription priced by the minute reports seconds and no tokens.
  if (row.audio_seconds > 0 && !row.input_tokens && !row.output_tokens) {
    if (price.usd_per_audio_minute === undefined) return null;
    usd += (row.audio_seconds / 60) * price.usd_per_audio_minute;
  }
  if (row.units > 0 && price.usd_per_unit !== undefined) usd += row.units * price.usd_per_unit;
  else if (row.units > 0 && !row.input_tokens && !row.output_tokens) return null;
  return usd;
}
