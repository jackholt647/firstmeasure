import { createHash, createHmac } from "node:crypto";

/**
 * A presigned GET for one object in an S3-compatible bucket (Signature Version 4, query string).
 *
 * Signed here rather than with the SDK's presigner so the signing time is ours to choose: two calls with the same
 * `signedAt` return the same URL, which is what lets a browser keep the file it fetched (platform/media_direct.ts).
 * Nothing is sent anywhere; the URL carries the proof.
 */
export type PresignGetInput = {
  /** `https://nyc3.digitaloceanspaces.com` */
  endpoint: string;
  region: string;
  bucket: string;
  /** The object key, unencoded, without a leading slash. */
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `https://host/bucket/key` instead of `https://bucket.host/key`. */
  forcePathStyle?: boolean;
  signedAt: Date;
  /** How long after `signedAt` the URL works, in seconds (1 to 604800). */
  expiresSeconds: number;
  /** Response headers the URL fixes: `response-cache-control`, `response-content-type`, `response-content-disposition`. */
  response?: Record<string, string>;
};

const RESPONSE_PARAMETERS = new Set(["response-cache-control", "response-content-type", "response-content-disposition"]);

/** RFC 3986 encoding, as Signature Version 4 requires (encodeURIComponent leaves `!'()*`). */
function encode(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

const hmac = (key: Buffer | string, value: string) => createHmac("sha256", key).update(value, "utf8").digest();
const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

// The signing key depends only on the secret, the day, the region and the service; a list of photos signs thousands of URLs.
let lastSigningKey: { id: string; key: Buffer } | null = null;
function signingKey(secret: string, date: string, region: string) {
  const id = sha256Hex(`${secret}\n${date}\n${region}`);
  if (lastSigningKey?.id === id) return lastSigningKey.key;
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), "s3"), "aws4_request");
  lastSigningKey = { id, key };
  return key;
}

export function presignGetUrl(input: PresignGetInput) {
  const endpoint = new URL(input.endpoint);
  const key = String(input.key).replace(/^\/+/, "");
  if (!key || !input.bucket || !input.region || !input.accessKeyId || !input.secretAccessKey) throw new Error("presignGetUrl needs a bucket, a key, a region and credentials.");
  const expires = Math.floor(input.expiresSeconds);
  if (!(expires >= 1 && expires <= 604800)) throw new Error("presignGetUrl expiresSeconds must be between 1 and 604800.");
  const host = input.forcePathStyle ? endpoint.host : `${input.bucket}.${endpoint.host}`;
  const path = `${input.forcePathStyle ? `/${encode(input.bucket)}` : ""}/${key.split("/").map(encode).join("/")}`;
  const stamp = input.signedAt.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const date = stamp.slice(0, 8);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const parameters: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${input.accessKeyId}/${scope}`],
    ["X-Amz-Date", stamp],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"]
  ];
  for (const [name, value] of Object.entries(input.response ?? {})) {
    if (!RESPONSE_PARAMETERS.has(name)) throw new Error(`presignGetUrl cannot fix ${name}.`);
    if (value) parameters.push([name, value]);
  }
  const query = parameters.map(([name, value]) => [encode(name), encode(value)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`).join("&");
  const canonical = ["GET", path, query, `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(input.secretAccessKey, date, input.region)).update(toSign, "utf8").digest("hex");
  return `${endpoint.protocol}//${host}${path}?${query}&X-Amz-Signature=${signature}`;
}
