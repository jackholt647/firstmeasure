// Custom connections (docs/architecture/external-connections.md, "Custom connections"): Settings › Connections › Custom
// is the agentic flow `connection_custom` (config library `flow_template/connection_custom`), about one connection and
// the person's own (subject `connection`, `<user id>.<key>`). The shared assistant builds the connection with the
// ordinary connection tools (assistant.ts); this file adds what the flow needs around them:
// - which connection a conversation builds: a new conversation's key (`new_...`) is linked to the connection its first
//   draft makes, both ways, so the connection opened again from the list goes on in the same conversation;
// - the widget `connection` (drawn by libraries/apps/settings/connections.js), shown and read again after every tool
//   that changes the connection, with the secure form for its credentials;
// - the last test of a read operation, kept as field names only;
// - the flow's per-turn context (the connection as it stands) and the opening for a connection that already exists.
import type { AgentRun } from "../agents/types.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { cleanText } from "../agents/util.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../flows/agentic.js";
import { read, save, now } from "./storage.js";
import type { Obj } from "./contracts.js";

export const CUSTOM_CONNECTION_FLOW_ID = "connection_custom";
export const CUSTOM_CONNECTION_WIDGET = "connection";
const LINK = "connection-build";
const TEST = "connection-test";
const KEY = /^[a-z0-9][a-z0-9_-]{0,100}$/i;

/** The conversation's key when the run is in a custom connection's conversation, else "". */
export function customBuildKey(run: AgentRun) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  if (!parsed || parsed.flowId !== CUSTOM_CONNECTION_FLOW_ID || !run.ctx) return "";
  const prefix = `${run.ctx.userId}.`;
  return parsed.record.startsWith(prefix) ? parsed.record.slice(prefix.length) : "";
}

/** The connection a conversation key builds for this person: the key itself when it names one, else the one its first draft made. */
export async function buildConnectionId(orgId: string, userId: string, key: string) {
  if (!KEY.test(key)) return "";
  if (await read(orgId, "connection", key)) return key;
  const link = await read(orgId, LINK, `${userId}:key:${key}`);
  return link && (await read(orgId, "connection", cleanText(link.connectionId))) ? cleanText(link.connectionId) : "";
}
/** The conversation key this person built a connection in (its id when it was opened from the list first). */
export async function buildKeyOf(orgId: string, userId: string, connectionId: string) {
  const link = await read(orgId, LINK, `${userId}:connection:${connectionId}`);
  return cleanText(link?.key) || connectionId;
}
async function link(orgId: string, userId: string, key: string, connectionId: string) {
  if (!key || key === connectionId) return;
  if (await read(orgId, LINK, `${userId}:key:${key}`)) return;
  await save(orgId, LINK, `${userId}:key:${key}`, { connectionId, at: now() });
  await save(orgId, LINK, `${userId}:connection:${connectionId}`, { key, at: now() });
}

/**
 * After a connection tool in a custom connection's conversation: the conversation's connection is this one (a first
 * draft links it), and the widget shows it, read again. `set` carries short values the widget acts on (`secure_form`:
 * the credential request to open in it).
 */
export async function showBuild(run: AgentRun, connectionId: string, set: Record<string, string> = {}) {
  const key = customBuildKey(run);
  if (!key || !connectionId) return;
  const current = await buildConnectionId(run.ctx!.orgId, run.ctx!.userId, key);
  if (current && current !== connectionId) return;
  if (!current) await link(run.ctx!.orgId, run.ctx!.userId, key, connectionId);
  pushWidgetRender(run, { widget: CUSTOM_CONNECTION_WIDGET, open: true, set: { connection_id: connectionId, ...set } });
}

/** What a sample looks like, never its values: a list's count and the fields of its first record. */
export function sampleShape(value: unknown): { kind: "list" | "record" | "value"; count?: number; fields: string[] } {
  const fields = (v: unknown) => v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v as Obj).slice(0, 16) : [];
  if (Array.isArray(value)) return { kind: "list", count: value.length, fields: fields(value[0]) };
  if (value && typeof value === "object") {
    const lists = Object.entries(value as Obj).filter(([, v]) => Array.isArray(v));
    if (lists.length === 1) { const [, list] = lists[0] as [string, unknown[]]; return { kind: "list", count: list.length, fields: fields(list[0]) }; }
    return { kind: "record", fields: fields(value) };
  }
  return { kind: "value", fields: [] };
}
/** Runs a read test (a preview) and keeps its outcome on the connection: the operation, when, and the sample's shape or the error. */
export async function recordedTest<T>(ctx: PlatformAuthContext, connectionId: string, operation: string, test: () => Promise<T>): Promise<T> {
  const base = { operation: operation.slice(0, 64), at: now(), by: ctx.userId };
  try {
    const sample = await test();
    const shape = sampleShape((sample as Obj)?.value ?? (sample as Obj)?.outputs?.value ?? sample);
    await save(ctx.orgId, TEST, connectionId, { ...base, ok: true, ...shape }).catch(() => null);
    return sample;
  } catch (error) {
    await save(ctx.orgId, TEST, connectionId, { ...base, ok: false, error: String((error as Error)?.message || error).slice(0, 300) }).catch(() => null);
    throw error;
  }
}
export const lastTest = (orgId: string, connectionId: string) => read(orgId, TEST, connectionId);

/** The connection as the flow's prompt describes it: what it reaches, how it signs in, what it does and feeds, its last test. */
async function describe(ctx: PlatformAuthContext, connectionId: string) {
  const { inspectConnection } = await import("./assistant.js");
  const { hasCredentials } = await import("./credentials.js");
  const found = await inspectConnection(ctx, connectionId).catch(() => null);
  if (!found) return `This conversation's connection ${connectionId} is not available to this person.`;
  const { connection: c, definition: d, automations } = found;
  const test = await lastTest(ctx.orgId, connectionId);
  const lines = [
    `This conversation builds the connection ${c.id} ("${c.name}"): pass connectionId "${c.id}" to every connections_* tool. Its revision is ${c.revision}.`,
    `- Reaches ${new URL(d.baseUrl).origin}; signs in with ${d.auth.kind === "none" ? "nothing" : d.auth.kind}${d.credentialFields.length ? ` (credentials ${await hasCredentials(ctx.orgId, c.id) ? "saved" : "NOT saved yet: open the secure form with connections_credentials"})` : ""}.`,
    `- Operations: ${d.operations.map((o) => `${o.id} (${o.effect})`).join(", ") || "none"}; switched on: ${c.enabled ? (c.enabledOperations || []).join(", ") || "none" : "nothing yet (draft)"}.`,
    d.resources.length ? `- Data it brings in: ${d.resources.map((r) => r.title).join(", ")}.` : "",
    d.leadImport ? `- Feeds new leads (${d.leadImport.mode}).` : "",
    d.webhook ? `- Receives webhooks at ${found.webhookUrl}.` : "",
    automations.length ? `- Automations using it: ${automations.map((a: Obj) => a.title).join(", ")}.` : "",
    test ? `- Last test: ${test.operation} ${test.ok ? `worked (${test.kind === "list" ? `${test.count} records` : "one record"}${test.fields?.length ? `, fields ${test.fields.join(", ")}` : ""})` : `failed: ${test.error}`}.` : "- Not tested yet: test a read operation with connections_preview once credentials are saved.",
  ];
  return lines.filter(Boolean).join("\n");
}

registerAgenticContext(CUSTOM_CONNECTION_FLOW_ID, async (ctx, about) => {
  const key = cleanText(about.connection_key);
  const connectionId = key ? await buildConnectionId(ctx.orgId, ctx.userId, key) : "";
  const where = connectionId ? await describe(ctx, connectionId)
    : "This conversation has no connection yet: the first connections_draft you save here becomes its connection (omit id to make it), and the workspace shows it on the right from then on.";
  return `${where}
The widget "connection" on the right shows this connection as it stands (what it reaches, how it signs in and whether the credentials are saved, its operations, its last test, what it feeds). It is read again after every connections_* tool you call, so never describe the widget; say what changed. connections_credentials opens the secure form in that widget, not in the chat.`;
});

/** Whether its credentials are saved; a store that cannot say counts as not saved. */
const saved = (orgId: string, connectionId: string) => import("./credentials.js").then((m) => m.hasCredentials(orgId, connectionId)).catch(() => false);
/** The line a conversation about a connection that exists opens with, first time or again. */
async function existingLine(ctx: PlatformAuthContext, key: string) {
  const connectionId = key ? await buildConnectionId(ctx.orgId, ctx.userId, key) : "";
  const c = connectionId ? await read(ctx.orgId, "connection", connectionId) : null;
  if (!c) return null;
  return {
    content: `This is your ${cleanText(c.name) || "custom"} connection. What do you want to do with it?`,
    suggested_replies: c.enabled ? ["Test it", "Bring in more data", "Change what it does"]
      : await saved(ctx.orgId, connectionId) ? ["Finish setting it up", "Test it", "Change what it does"] : ["Finish setting it up", "Enter the credentials"],
    composer_placeholder: "Say what to change or check",
    widgets: [CUSTOM_CONNECTION_WIDGET],
  };
}
const keyOfRecord = (ctx: PlatformAuthContext, record: string) => record.startsWith(`${ctx.userId}.`) ? record.slice(ctx.userId.length + 1) : "";
registerAgenticOpening(CUSTOM_CONNECTION_FLOW_ID, async (ctx, subject, lines) => {
  const line = await existingLine(ctx, cleanText(subject.connection_key));
  return line ? [line] : lines;
});
/*
 * Every reply about a connection carries its widget, so the platform would take each one for an open question and say it
 * again whenever the conversation is opened. Once the connection exists, opening it again greets it instead.
 */
registerAgenticDone(CUSTOM_CONNECTION_FLOW_ID, async (ctx, about) => !!(await buildConnectionId(ctx.orgId, ctx.userId, keyOfRecord(ctx, about.record))));
// Without widgets: a reopen line's widgets are drawn in the chat, and the opener already shows the connection on the right.
registerAgenticReopen(CUSTOM_CONNECTION_FLOW_ID, async (ctx, about) => {
  const line = await existingLine(ctx, keyOfRecord(ctx, about.record));
  return line && { ...line, widgets: [] };
});

