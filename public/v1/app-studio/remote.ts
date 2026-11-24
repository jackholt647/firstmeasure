import { createHash, randomBytes, randomUUID } from "node:crypto";
import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { forbidden, notFound, PlatformError, unauthorized } from "../platform/errors.js";
import { readApp, requireBuilder } from "./apps.js";
import { BUILD_PERMISSION, STUDIO_CAPABILITY } from "./permissions.js";
import { readPreview } from "./preview.js";
import { appStudioStore, num, recordAppEvent, text, type Row } from "./storage.js";
import { STUDIO_TOOLS, runStudioTool, studioTool } from "./tools.js";

/**
 * Outside coding agents (docs/architecture/app-studio.md, "Outside agents"). A person who builds apps can make an
 * access key for one app and give it to their own agent (Claude Code, Codex, anything that speaks MCP or HTTP). The
 * key lets that agent use the same tools as the assistant inside App Studio: read and change that app's files, check
 * that it builds, look things up, and run its development version on the server to see it.
 *
 * A key is that person, on that app, and nothing else: every call is checked against their permissions as they are
 * now, so taking away their access (or revoking the key) stops the agent at its next call. It cannot publish, change
 * who has the app, give permissions or reach another app. Only its hash is stored; the key is shown once.
 */
export const KEY_PREFIX = "fmak_";
const DAY_MS = 86_400_000;
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export type AccessKey = { id: string; app_id: string; name: string; prefix: string; created_by: string; created_at: number; expires_at: number; last_used_at: number; uses: number; revoked_at: number; active: boolean };
const keyOf = (row: Row): AccessKey => ({ id: text(row.id), app_id: text(row.app_id), name: text(row.name), prefix: text(row.prefix), created_by: text(row.created_by), created_at: num(row.created_at), expires_at: num(row.expires_at),
  last_used_at: num(row.last_used_at), uses: num(row.uses), revoked_at: num(row.revoked_at), active: !num(row.revoked_at) && num(row.expires_at) > Date.now() });

export async function createAccessKey(auth: PlatformAuthContext, appId: string, input: { name: string; days?: number }) {
  await requireBuilder(auth);
  await readApp(auth.orgId, appId);
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  const days = Math.min(90, Math.max(1, Math.round(input.days ?? 14)));
  const row = { id: "ak_" + randomUUID().replace(/-/g, "").slice(0, 16), organization_id: auth.orgId, app_id: appId, name: input.name.trim().slice(0, 80) || "Coding agent", prefix: key.slice(0, KEY_PREFIX.length + 6),
    created_by: auth.userId, created_at: Date.now(), expires_at: Date.now() + days * DAY_MS };
  const db = appStudioStore();
  await db.prepare("INSERT INTO app_studio_keys (id, organization_id, app_id, name, key_hash, prefix, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(row.id, row.organization_id, row.app_id, row.name, hash(key), row.prefix, row.created_by, row.created_at, row.expires_at);
  await recordAppEvent(db, { id: randomUUID(), organizationId: auth.orgId, appId, kind: "key.created", actorKind: "user", actorId: auth.userId, detail: { key_id: row.id, name: row.name, days } });
  return { key, ...keyOf({ ...row, last_used_at: 0, uses: 0, revoked_at: 0 }) };
}

export async function listAccessKeys(auth: PlatformAuthContext, appId: string) {
  await requireBuilder(auth);
  const rows = await appStudioStore().prepare("SELECT * FROM app_studio_keys WHERE organization_id=? AND app_id=? ORDER BY created_at DESC LIMIT 100").all(auth.orgId, appId);
  return rows.map(keyOf);
}

export async function revokeAccessKey(auth: PlatformAuthContext, appId: string, keyId: string) {
  await requireBuilder(auth);
  const db = appStudioStore();
  const result = await db.prepare("UPDATE app_studio_keys SET revoked_at=?, revoked_by=? WHERE id=? AND organization_id=? AND app_id=? AND revoked_at=0").run(Date.now(), auth.userId, keyId, auth.orgId, appId);
  if (!result.changes) throw notFound("app_key_not_found", "That key was not found or is already revoked.");
  await recordAppEvent(db, { id: randomUUID(), organizationId: auth.orgId, appId, kind: "key.revoked", actorKind: "user", actorId: auth.userId, detail: { key_id: keyId } });
}

export function bearerKey(header: unknown) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(text(header));
  return match && match[1]!.startsWith(KEY_PREFIX) ? match[1]! : "";
}

const windows = new Map<string, { start: number; count: number }>();
/** Who a key is right now: its creator as they are today, on its one app. Null for anything not live. */
export async function keyCaller(key: string): Promise<{ key: AccessKey; auth: PlatformAuthContext; organizationId: string } | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length < KEY_PREFIX.length + 40 || key.length > 200) return null;
  const db = appStudioStore();
  const row = await db.prepare("SELECT * FROM app_studio_keys WHERE key_hash=?").get(hash(key));
  if (!row) return null;
  const found = keyOf(row);
  if (!found.active) return null;
  const organizationId = text(row.organization_id);
  if (!(await isCapabilityEnabled(organizationId, STUDIO_CAPABILITY))) return null;
  let auth: PlatformAuthContext;
  try { auth = await backgroundAuthContext(organizationId, found.created_by); } catch { return null; }
  if (!hasPermission(auth, BUILD_PERMISSION)) return null;
  const now = Date.now();
  const window = windows.get(found.id);
  if (!window || now - window.start > 60_000) windows.set(found.id, { start: now, count: 1 });
  else if (++window.count > 180) throw new PlatformError("app_key_rate_limited", 429, "This key is making too many requests. Wait a minute.");
  if (now - found.last_used_at > 60_000) await db.prepare("UPDATE app_studio_keys SET last_used_at=?, uses=uses+1 WHERE id=?").run(now, found.id);
  return { key: found, auth, organizationId };
}

export async function requireKeyCaller(header: unknown) {
  const key = bearerKey(header);
  const caller = key ? await keyCaller(key) : null;
  if (!caller) throw unauthorized("invalid_app_key", "This App Studio access key is not valid, has expired, was revoked, or its owner can no longer build apps.");
  return caller;
}

export const REMOTE_GUIDE = `You are connected to one custom app in FirstMate's App Studio, on behalf of the person who gave you this key. You can read and change the app's files, check that it builds, look up what FirstMate publishes, and run the app on FirstMate's servers to see it.

How to work:
1. Call read_docs with topic "guide" first, then "sdk", "ui", "style" and "data" as you need them. They are the reference for this app kit; do not assume browser or Node APIs.
2. list_files and read_file before changing anything. Change files with edit_file or write_file. Every change is saved at once and anyone with the app's development version open sees it refresh.
3. For data or actions: find_operations, describe_operation, add the id to app.json, then try_data to see the real shape. Never guess ids or fields.
4. check_app after changes and fix every error. preview_app renders the app in a real browser and returns a screenshot, the words on screen, what it asked for and console errors; use its steps to click through and assert.
5. You cannot publish, change who has the app, or run real actions. The person does that in App Studio. Reads you make are real and run with that person's permissions; every action and stored value in a preview is a dry run.

The app runs in a sandbox with no network, no browser storage and no packages: only "firstmate" and the app's own files can be imported.`;

type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const reply = (id: JsonRpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const failure = (id: JsonRpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** One tool call for a key. A change is recorded as that key's, by name, so history shows which agent made it. */
export async function remoteToolCall(caller: { key: AccessKey; auth: PlatformAuthContext }, name: string, args: unknown) {
  if (!studioTool(name)) throw forbidden("app_tool_unknown", `There is no tool called ${name}.`);
  return runStudioTool({ auth: caller.auth, appId: caller.key.app_id, author: { kind: "remote_agent", id: caller.key.id, name: caller.key.name } }, name, (args && typeof args === "object" ? args : {}) as Record<string, unknown>);
}

async function handle(message: JsonRpc, caller: { key: AccessKey; auth: PlatformAuthContext }, log: (tool: string, ms: number, ok: boolean) => void) {
  if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") return failure(message?.id, -32600, "Invalid JSON-RPC request.");
  const isNotification = message.id === undefined || message.id === null;
  switch (message.method) {
    case "initialize": {
      const requested = String(message.params?.protocolVersion || "");
      return reply(message.id, { protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0], capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "firstmate-app-studio", title: "FirstMate App Studio", version: "1" }, instructions: REMOTE_GUIDE });
    }
    case "ping": return reply(message.id, {});
    case "tools/list": return reply(message.id, { tools: STUDIO_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters, annotations: { readOnlyHint: tool.readOnly } })) });
    case "tools/call": {
      const name = String(message.params?.name || "");
      const started = Date.now();
      try {
        const result = await remoteToolCall(caller, name, message.params?.arguments ?? {});
        const isError = typeof result.error === "string";
        const pictures = Array.isArray(result.model_images) ? result.model_images.filter((picture): picture is string => typeof picture === "string") : [];
        delete result.model_images;
        log(name, Date.now() - started, !isError);
        return reply(message.id, { content: [{ type: "text", text: JSON.stringify(result, null, 1) }, ...pictures.slice(0, 2).map((picture) => ({ type: "image", data: picture.replace(/^data:image\/[a-z]+;base64,/, ""), mimeType: /^data:(image\/[a-z]+);/.exec(picture)?.[1] || "image/jpeg" }))], isError });
      } catch (error) {
        log(name, Date.now() - started, false);
        return reply(message.id, { content: [{ type: "text", text: `The tool failed: ${error instanceof PlatformError ? error.message : "an unexpected error"}` }], isError: true });
      }
    }
    default:
      if (isNotification || message.method.startsWith("notifications/")) return null;
      return failure(message.id, -32601, `Method not found: ${message.method}`);
  }
}

/** One POST body (a message or a batch); null means accepted with no body. Tool calls in a batch run one after another: each may change the files the next reads. */
export async function handleRemoteMcp(body: unknown, caller: { key: AccessKey; auth: PlatformAuthContext }, log: (tool: string, ms: number, ok: boolean) => void) {
  if (Array.isArray(body)) {
    const out: unknown[] = [];
    for (const message of body.slice(0, 20)) { const answer = await handle(message as JsonRpc, caller, log); if (answer) out.push(answer); }
    return out.length ? out : null;
  }
  return handle(body as JsonRpc, caller, log);
}

/** What an agent sees first over plain HTTP: the app it is on, and the tools. */
export async function remoteOverview(caller: { key: AccessKey; auth: PlatformAuthContext; organizationId: string }) {
  const app = await readApp(caller.organizationId, caller.key.app_id);
  return { app: { id: app.id, title: app.title, description: app.description, published_version: app.published_version, head_commit_id: app.head_commit_id },
    key: { name: caller.key.name, expires_at: new Date(caller.key.expires_at).toISOString() }, guide: REMOTE_GUIDE,
    tools: STUDIO_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, read_only: tool.readOnly })) };
}

export async function remotePreviewImage(caller: { key: AccessKey; organizationId: string }, previewId: string) {
  const preview = await readPreview(caller.organizationId, caller.key.app_id, previewId);
  const match = /^data:(image\/[a-z]+);base64,(.*)$/.exec(preview.image);
  if (!match) throw notFound("preview_not_found", "That preview has no picture.");
  return { type: match[1]!, bytes: Buffer.from(match[2]!, "base64") };
}
