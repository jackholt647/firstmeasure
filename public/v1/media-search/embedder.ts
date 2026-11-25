/**
 * Turns photos and search text into vectors in one shared space
 * (docs/architecture/media-search.md). A photo and the words that describe it
 * land near each other, so a search for "dumpster" finds a photo of one with no
 * tag or caption.
 *
 * Today's model is Google's Gemini Embedding 2 through the Gemini API: about
 * $0.00012 a photo and a millionth of a dollar a search. Photos and queries must
 * come from the same model, so every stored vector carries `model` and a new
 * model means indexing again (the indexer does it by itself).
 */
import { env } from "../src/config/env.js";

export const MEDIA_EMBEDDING_DIMENSIONS = 768;

export type EmbeddingImage = { bytes: Buffer; contentType: string };

export type MediaEmbedder = {
  /** Stored with every vector; a search only compares vectors of the same model. */
  model: string;
  /** False when there is nothing to call (no key): the indexer waits and search says so. */
  configured(): boolean;
  /** One vector per image, in order. A failed image is an Error in its place; a failed call throws. */
  embedImages(images: EmbeddingImage[]): Promise<Array<number[] | Error>>;
  embedText(text: string): Promise<number[]>;
};

/**
 * The provider failed as a whole (no key, refused key, quota, outage), not one
 * photo: indexing stops and tries again later without marking anything failed.
 */
export class EmbedderUnavailableError extends Error {
  constructor(message: string, readonly status = 0) { super(message); this.name = "EmbedderUnavailableError"; }
}

export function normalizeVector(values: number[]) {
  const length = Math.hypot(...values);
  return length > 0 ? values.map((value) => value / length) : values;
}

const GEMINI_MODEL = "gemini-embedding-2";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

function geminiEmbedder(): MediaEmbedder {
  const model = GEMINI_MODEL;
  const call = async (body: unknown, timeoutMs: number) => {
    const key = env.geminiApiKey;
    if (!key) throw new EmbedderUnavailableError("No Gemini API key is configured.");
    const response = await fetch(`${GEMINI_BASE}/models/${model}:batchEmbedContents`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    }).catch((error: unknown) => { throw new EmbedderUnavailableError(`Gemini embeddings unreachable: ${(error as Error)?.message || error}`); });
    const json = await response.json().catch(() => ({})) as { embeddings?: Array<{ values?: number[] }>; error?: { message?: string } };
    // 400 names one bad input; anything else (401/403 key, 429 quota, 5xx) is the provider.
    if (!response.ok && response.status !== 400) throw new EmbedderUnavailableError(`Gemini embeddings ${response.status}: ${json.error?.message || "request failed"}`, response.status);
    if (!response.ok) throw new Error(`Gemini embeddings 400: ${json.error?.message || "bad request"}`);
    return (json.embeddings || []).map((entry) => normalizeVector(entry.values || []));
  };
  const request = (parts: unknown[]) => ({ model: `models/${model}`, content: { parts }, output_dimensionality: MEDIA_EMBEDDING_DIMENSIONS });
  const embedOne = async (image: EmbeddingImage) => {
    try { return (await call({ requests: [request([{ inline_data: { mime_type: image.contentType, data: image.bytes.toString("base64") } }])] }, 60_000))[0] || new Error("No embedding returned."); }
    catch (error) { if (error instanceof EmbedderUnavailableError) throw error; return error as Error; }
  };
  return {
    model,
    configured: () => !!env.geminiApiKey,
    async embedImages(images) {
      if (!images.length) return [];
      const body = { requests: images.map((image) => request([{ inline_data: { mime_type: image.contentType, data: image.bytes.toString("base64") } }])) };
      try {
        const vectors = await call(body, 120_000);
        if (vectors.length === images.length) return vectors;
        throw new Error("Gemini returned a different number of embeddings.");
      } catch (error) {
        if (error instanceof EmbedderUnavailableError) throw error;
        // One bad photo fails the whole batch: embed them one at a time to find it.
        const results: Array<number[] | Error> = [];
        for (const image of images) results.push(await embedOne(image));
        return results;
      }
    },
    async embedText(text) {
      const [vector] = await call({ requests: [request([{ text }])] }, 15_000);
      if (!vector?.length) throw new EmbedderUnavailableError("Gemini returned no embedding for the search.");
      return vector;
    }
  };
}

let override: MediaEmbedder | null = null;
let gemini: MediaEmbedder | null = null;

export function mediaEmbedder(): MediaEmbedder {
  return override || (gemini ??= geminiEmbedder());
}

/** Tests replace the provider; `null` restores it. */
export function setMediaEmbedderForTests(embedder: MediaEmbedder | null) {
  override = embedder;
}
