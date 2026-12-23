/**
 * Production's Apple Maps key, shared with our development server, which has none of its own: the copy of production's data
 * leaves the key out on purpose (scripts/development_clone_sanitize.ts).
 *
 * No secret is exchanged or set anywhere. The asking server signs each request with a key pair derived from its own session
 * secret, and production answers only the public keys listed here. The answer is this one key, nothing else. The asking server
 * keeps it in memory, never in its database. See docs/architecture/request-security.md.
 */
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign, verify, type KeyObject } from "node:crypto";

import { env } from "../src/config/env.js";

/** Public keys (base64url) of the servers that may ask. A server shows its own at GET /v1/firstmeasure/apple-key/share-identity. */
export const APPLE_KEY_SHARE_PUBLIC_KEYS: readonly string[] = [];
export const APPLE_KEY_SHARE_ORIGIN = "https://app.1m8.ai";
const PATH = "/v1/firstmeasure/apple-key/share";
const MAX_AGE_MS = 60_000;
const KEEP_MS = 60 * 60_000;
const RETRY_MS = 5 * 60_000;

export type SharedAppleKey = { key: string; updated_at_utc: string | null; tile_version: number };

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** Only a real session secret will do: the public key is published, so a guessable secret could be worked out from it. */
export function appleKeyShareIdentity(secret = process.env.PLATFORM_SESSION_SECRET ?? ""): { privateKey: KeyObject; publicKey: string } | null {
  if (secret.trim().length < 32) return null;
  const seed = Buffer.from(hkdfSync("sha256", secret, "", "firstmeasure-apple-key-share-v1", 32));
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
  return { privateKey, publicKey: createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("base64url") };
}

const message = (host: string, sentAt: string) => Buffer.from(`apple-key-share\n${host.toLowerCase()}\n${sentAt}`);

export function signAppleKeyShare(identity: { privateKey: KeyObject; publicKey: string }, host: string, now = Date.now()) {
  const sentAt = String(now);
  return { "x-share-key": identity.publicKey, "x-share-time": sentAt, "x-share-signature": sign(null, message(host, sentAt), identity.privateKey).toString("base64url") };
}

/** True only for a listed server's own signature, made for this host within the last minute. */
export function mayReadAppleKeyShare(headers: Record<string, unknown>, host: string, allowed: readonly string[] = APPLE_KEY_SHARE_PUBLIC_KEYS, now = Date.now()) {
  const key = String(headers["x-share-key"] ?? ""), sentAt = String(headers["x-share-time"] ?? ""), signature = String(headers["x-share-signature"] ?? "");
  if (!allowed.includes(key) || !/^\d{13}$/.test(sentAt) || Math.abs(now - Number(sentAt)) > MAX_AGE_MS) return false;
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(key, "base64url")]), format: "der", type: "spki" });
    return verify(null, message(host, sentAt), publicKey, Buffer.from(signature, "base64url"));
  } catch { return false; }
}

let held: { value: SharedAppleKey | null; until: number } | null = null;
let asking: Promise<SharedAppleKey | null> | null = null;

/** Production's key, or null. Never throws, and asks at most once an hour (every 5 minutes while there is none). */
export async function sharedAppleKey(options: { identity?: ReturnType<typeof appleKeyShareIdentity>; allowed?: readonly string[]; fetch?: typeof fetch; now?: number } = {}): Promise<SharedAppleKey | null> {
  if (env.dataEnvironment === "production") return null;
  const now = options.now ?? Date.now();
  if (held && held.until > now) return held.value;
  const identity = options.identity === undefined ? appleKeyShareIdentity() : options.identity;
  if (!identity || !(options.allowed ?? APPLE_KEY_SHARE_PUBLIC_KEYS).includes(identity.publicKey)) return null; // a local stack never asks
  asking ??= ask(identity, options.fetch ?? fetch).then((value) => { held = { value, until: now + (value ? KEEP_MS : RETRY_MS) }; return value; }).finally(() => { asking = null; });
  return asking;
}

async function ask(identity: NonNullable<ReturnType<typeof appleKeyShareIdentity>>, request: typeof fetch): Promise<SharedAppleKey | null> {
  try {
    const response = await request(APPLE_KEY_SHARE_ORIGIN + PATH, { headers: { accept: "application/json", ...signAppleKeyShare(identity, new URL(APPLE_KEY_SHARE_ORIGIN).host) }, redirect: "error", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) { await response.body?.cancel(); console.warn("Apple key: production did not share one", response.status); return null; }
    const body = await response.json() as Partial<SharedAppleKey>, key = String(body.key ?? "").trim(), version = Number(body.tile_version);
    if (!/^[A-Za-z0-9\-._~%+=:/]{8,512}$/.test(key) || !Number.isInteger(version) || version <= 0) { console.warn("Apple key: production's answer was not a key"); return null; }
    return { key, updated_at_utc: body.updated_at_utc ? String(body.updated_at_utc) : null, tile_version: version };
  } catch (error) {
    console.warn("Apple key: production could not be asked", String((error as Error)?.message || error).slice(0, 200));
    return null;
  }
}

export const forgetSharedAppleKey = () => { held = null; };
/** For the log: which listed server asked, without the full key. */
export const shareKeyLabel = (key: unknown) => createHash("sha256").update(String(key ?? "")).digest("hex").slice(0, 8);
