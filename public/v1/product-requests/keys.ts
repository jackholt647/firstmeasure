import { createHash, randomBytes, randomUUID } from "node:crypto";
import { agentMachines, verifySshSignature } from "../config-library/enroll.js";
import { badRequest, forbidden, unauthorized } from "../platform/errors.js";
import { productRequestStore } from "./storage.js";

/**
 * Access keys for an agent that reads and sorts requests for FirstMate staff (docs/architecture/product-requests.md,
 * "Staff keys"). A platform administrator creates one; a listed agent machine enrolls its own on development, as for
 * the config library and feature flags but in its own signing namespace, so no other enrollment can be replayed here.
 * A key opens the staff requests API and nothing else. Only its hash is stored; the key is returned once.
 */
export const REQUEST_KEY_PREFIX = "fmpr_";
export const REQUEST_ENROLL_NAMESPACE = "fm-product-requests";
export const requestEnrollMessage = (machine: string, timestamp: number, nonce: string) => `fm-product-requests-enroll\n${machine}\n${timestamp}\n${nonce}`;
const DAY_MS = 86_400_000;
const text = (value: unknown) => String(value ?? "").trim();
const num = (value: unknown) => Number(value ?? 0) || 0;
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

function fromRow(row: Record<string, unknown>) {
  return {
    id: text(row.id), name: text(row.name), prefix: text(row.prefix), scope: text(row.scope) === "write" ? "write" as const : "read" as const, created_by: text(row.created_by),
    created_at: num(row.created_at), expires_at: num(row.expires_at), last_used_at: num(row.last_used_at), revoked_at: num(row.revoked_at),
    active: !num(row.revoked_at) && num(row.expires_at) > Date.now()
  };
}

export async function createRequestKey(input: { name: string; scope: "read" | "write"; days?: number; createdBy: string; createdAt?: number }) {
  const key = REQUEST_KEY_PREFIX + randomBytes(32).toString("base64url");
  const row = {
    id: `prk_${randomUUID().replace(/-/g, "").slice(0, 16)}`, name: input.name.slice(0, 120), prefix: key.slice(0, REQUEST_KEY_PREFIX.length + 6), scope: input.scope, created_by: input.createdBy,
    created_at: input.createdAt ?? Date.now(), expires_at: Date.now() + Math.min(365, Math.max(1, Math.round(input.days ?? 90))) * DAY_MS
  };
  await productRequestStore().prepare("INSERT INTO product_request_keys (id, name, key_hash, prefix, scope, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(row.id, row.name, hash(key), row.prefix, row.scope, row.created_by, row.created_at, row.expires_at);
  return { key, ...fromRow(row) };
}

export async function listRequestKeys() {
  return (await productRequestStore().prepare("SELECT * FROM product_request_keys ORDER BY created_at DESC LIMIT 200").all()).map(fromRow);
}

export async function revokeRequestKey(id: string, by: string) {
  return (await productRequestStore().prepare("UPDATE product_request_keys SET revoked_at=?, revoked_by=? WHERE id=? AND revoked_at=0").run(Date.now(), by, id)).changes > 0;
}

/** The key in an Authorization header, or null when the header is not one of ours (then it is refused). */
export async function verifyRequestKey(header: unknown) {
  const key = /^Bearer\s+(\S+)\s*$/i.exec(text(header))?.[1] ?? "";
  if (!key.startsWith(REQUEST_KEY_PREFIX) || key.length > 200) return null;
  const db = productRequestStore();
  const row = await db.prepare("SELECT * FROM product_request_keys WHERE key_hash=?").get(hash(key));
  const found = row ? fromRow(row) : null;
  if (!found?.active) return null;
  if (Date.now() - found.last_used_at > 60_000) await db.prepare("UPDATE product_request_keys SET last_used_at=? WHERE id=?").run(Date.now(), found.id);
  return found;
}

/** Development only (the route checks): the machine's earlier key is revoked, and a signed enrollment works once. */
export async function enrollRequestKey(input: { machine: string; timestamp: number; nonce: string; signature: string }) {
  const machine = agentMachines().find((entry) => entry.name === input.machine);
  if (!machine) throw forbidden("enroll_machine_unknown", `${input.machine} is not a listed agent machine (config-library/agent-machines.json).`);
  if (!/^[a-f0-9]{16,64}$/.test(input.nonce)) throw badRequest("enroll_nonce_invalid", "The nonce is 16 to 64 hex digits.");
  if (Math.abs(Date.now() - input.timestamp) > 5 * 60 * 1000) throw unauthorized("enroll_stale", "The enrollment is older than five minutes, or this machine's clock is off.");
  let valid = false;
  try { valid = verifySshSignature(input.signature, requestEnrollMessage(machine.name, input.timestamp, input.nonce), machine.public_key, REQUEST_ENROLL_NAMESPACE); } catch { valid = false; }
  if (!valid) throw unauthorized("enroll_signature_invalid", "The signature does not match this machine's listed key.");
  const last = await productRequestStore().prepare("SELECT MAX(created_at) AS at FROM product_request_keys WHERE name=?").get(machine.name);
  if (input.timestamp <= num(last?.at)) throw unauthorized("enroll_replayed", "This enrollment was already used.");
  await productRequestStore().prepare("UPDATE product_request_keys SET revoked_at=?, revoked_by=? WHERE name=? AND revoked_at=0").run(Date.now(), `enroll:${machine.name}`, machine.name);
  return await createRequestKey({ name: machine.name, scope: "write", days: 365, createdBy: `enroll:${machine.name}`, createdAt: input.timestamp });
}
