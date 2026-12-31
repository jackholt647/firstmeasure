import { PlatformError } from "../platform/errors.js";
import type { Caller } from "./keys.js";
import { catalog, describeOperation, howTo, howTos, invoke, listData, readData, type Notices } from "./operations.js";

/**
 * The FirstMate API as an MCP server over Streamable HTTP (docs/architecture/api-access.md, "Transports"): JSON
 * responses only, no event stream, no sessions. One URL and a key work in Claude Code, Claude Desktop, Codex, Cursor,
 * Antigravity and any other MCP client. The tools are few and generic on purpose: the catalog changes every day, the
 * tools do not.
 */
export const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const MCP_INSTRUCTIONS = `You are connected to FirstMate, a platform that runs home-improvement and trades businesses (projects, contacts and leads, schedules, documents, materials, crews and assignees, payments, payroll and more), on behalf of one person in one organization. Everything you do is checked against that person's permissions as they are right now.

How to work:
1. firstmate_search finds published data and actions by plain words ("contacts", "schedule event", "invoice"). Each result says whether you can use it: available, read_only (this connection can only read), restricted (off for connected agents; FirstMate support can turn it on for the organization) or not_permitted (the person's role does not allow it). Tell the person plainly when something is not available, and why; never look for a way around it.
2. firstmate_describe gives an operation's exact schemas. Never guess ids, fields or inputs.
3. firstmate_read and firstmate_list read data; firstmate_invoke runs an action. Project data needs target { scope: "project", projectId }. Read current records before changing them.
4. Before a task that combines several steps (setting up something, a business process), check firstmate_how_to_search; read the matching how-to with firstmate_how_to_read and follow it.
5. Operations are versioned. Leave version out to get the newest stable version (or the newest, when none is stable). A result with "warnings" used a deprecated version: tell the person it stops working after its sunset date and what replaces it.
6. Changes are real and recorded in FirstMate's history as made by this connection. Do only what the person asked. Pass the same idempotency_key when you retry a change, so it is never done twice. If a result says the outcome is uncertain, do not repeat it: tell the person.`;

const string = { type: "string" };
const targetSchema = {
  type: "object", description: "Where the operation applies. Organization scope is the default; project data needs projectId.",
  properties: { scope: { type: "string", enum: ["organization", "project", "global"] }, projectId: string, branchId: string, id: string }, additionalProperties: false
};

export const MCP_TOOLS = [
  { name: "firstmate_search", readOnly: true, description: "Search FirstMate's published data and actions by plain words. Returns ids, short descriptions and whether this connection can use each. An empty query lists everything.",
    inputSchema: { type: "object", properties: { query: string, kind: { type: "string", enum: ["all", "data", "action"] }, available_only: { type: "boolean" } }, additionalProperties: false } },
  { name: "firstmate_describe", readOnly: true, description: "Get one data export's or action's exact schemas, version, lifecycle (beta, stable, deprecated), effect and availability. Call it before reading or running anything. Without a version you get the newest stable version, else the newest.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["data", "action"] }, id: string, version: string }, required: ["kind", "id"], additionalProperties: false } },
  { name: "firstmate_read", readOnly: true, description: "Read one published data export (id is provider.export). Returns a status (ready, missing, pending, denied or error), the value and where it came from.",
    inputSchema: { type: "object", properties: { id: string, version: string, target: targetSchema, args: { type: "object" } }, required: ["id"], additionalProperties: false } },
  { name: "firstmate_list", readOnly: true, description: "List a page of a listable data export (args filter it, as firstmate_describe shows). The result has items and, when there are more, nextCursor: pass it back as cursor for the next page. An empty items list means nothing matched.",
    inputSchema: { type: "object", properties: { id: string, version: string, target: targetSchema, args: { type: "object" }, limit: { type: "integer", minimum: 1, maximum: 200 }, cursor: string }, required: ["id"], additionalProperties: false } },
  { name: "firstmate_invoke", readOnly: false, description: "Run a published action with its declared input. Changes are real. Use the same idempotency_key to retry safely; an uncertain outcome is never repeated automatically.",
    inputSchema: { type: "object", properties: { action: string, version: string, target: targetSchema, input: { type: "object" }, idempotency_key: { type: "string", minLength: 1, maxLength: 200, description: "Generate a unique key for each new action. Reuse it only to retry that action." } }, required: ["action", "input", "idempotency_key"], additionalProperties: false } },
  { name: "firstmate_how_to_search", readOnly: true, description: "Search checked recipes for business tasks that combine several FirstMate capabilities. An empty query lists them all.",
    inputSchema: { type: "object", properties: { query: string }, additionalProperties: false } },
  { name: "firstmate_how_to_read", readOnly: true, description: "Read one how-to's ordered steps and the exact data and action ids each step uses. A step marked planned is not built: never attempt it.",
    inputSchema: { type: "object", properties: { id: string }, required: ["id"], additionalProperties: false } }
] as const;

type Args = Record<string, unknown>;

/**
 * A deprecated version still answers; the result then carries `warnings` (docs/architecture/api-access.md, "Versions
 * and deprecation") so the agent can tell its person to move to the replacement before the sunset.
 */
export async function callTool(caller: Caller, name: string, args: Args): Promise<unknown> {
  const notices: Notices = [];
  const result = await runTool(caller, name, args, notices);
  if (!notices.length || !result || typeof result !== "object" || Array.isArray(result)) return result;
  return { ...(result as Record<string, unknown>), warnings: notices };
}

async function runTool(caller: Caller, name: string, args: Args, notices: Notices): Promise<unknown> {
  switch (name) {
    case "firstmate_search": {
      const result = await catalog(caller, { query: String(args.query || ""), kind: (args.kind as "all" | "data" | "action") || "all", available_only: args.available_only === true, limit: 40 });
      return { matches: result.operations, total: result.total, more: result.more };
    }
    case "firstmate_describe": return describeOperation(caller, args.kind === "action" ? "action" : "data", String(args.id || ""), args.version ? String(args.version) : undefined, notices);
    case "firstmate_read": return readData(caller, args, notices);
    case "firstmate_list": return listData(caller, args, notices);
    case "firstmate_invoke": return invoke(caller, args, typeof args.idempotency_key === "string" ? args.idempotency_key : undefined, notices);
    case "firstmate_how_to_search": return howTos(caller.auth.orgId, String(args.query || ""));
    case "firstmate_how_to_read": return howTo(caller.auth.orgId, String(args.id || ""));
    default: throw new PlatformError("api_tool_unknown", 404, `There is no tool called ${name}.`);
  }
}

type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const reply = (id: JsonRpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const failure = (id: JsonRpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** A refusal is the model's to read and relay: its code and message, never a stack or internal detail. */
function errorText(error: unknown) {
  if (error instanceof PlatformError) return JSON.stringify({ error: error.code, message: error.message }, null, 1);
  return JSON.stringify({ error: "internal_error", message: "The tool failed unexpectedly." });
}

async function handle(message: JsonRpc, caller: Caller, log: (tool: string, ms: number, ok: boolean) => void) {
  if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") return failure(message?.id, -32600, "Invalid JSON-RPC request.");
  const isNotification = message.id === undefined || message.id === null;
  switch (message.method) {
    case "initialize": {
      const requested = String(message.params?.protocolVersion || "");
      return reply(message.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "firstmate", title: "FirstMate", version: "1" },
        instructions: MCP_INSTRUCTIONS
      });
    }
    case "ping": return reply(message.id, {});
    case "tools/list":
      return reply(message.id, { tools: MCP_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: tool.readOnly, ...(tool.readOnly ? {} : { destructiveHint: true, idempotentHint: false }) } })) });
    case "tools/call": {
      const name = String(message.params?.name || "");
      const args = (message.params?.arguments && typeof message.params.arguments === "object" ? message.params.arguments : {}) as Args;
      const started = Date.now();
      try {
        const result = await callTool(caller, name, args);
        log(name, Date.now() - started, true);
        return reply(message.id, { content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result, isError: false });
      } catch (error) {
        log(name, Date.now() - started, false);
        return reply(message.id, { content: [{ type: "text", text: errorText(error) }], isError: true });
      }
    }
    default:
      if (isNotification || message.method.startsWith("notifications/")) return null;
      return failure(message.id, -32601, `Method not found: ${message.method}`);
  }
}

/** One POST body (a message or a batch of up to 20); null means accepted with no body (notifications only). */
export async function handleMcp(body: unknown, caller: Caller, log: (tool: string, ms: number, ok: boolean) => void) {
  if (Array.isArray(body)) {
    const out = [];
    for (const message of body.slice(0, 20)) { const result = await handle(message as JsonRpc, caller, log); if (result) out.push(result); }
    return out.length ? out : null;
  }
  return handle(body as JsonRpc, caller, log);
}
