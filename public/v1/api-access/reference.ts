import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listActions } from "../platform/publication/actions.js";
import { initializePublication } from "../platform/publication/bootstrap.js";
import { actionExposure, dataExposure } from "../platform/publication/exposure.js";
import { listDataProviders } from "../platform/publication/providers.js";
import { MCP_TOOLS } from "./mcp.js";

/**
 * The public operation reference (docs/architecture/api-access.md, "Documentation"): every operation a connection
 * can see, exactly as the catalog publishes it, with no organization in sight. The documentation site and
 * `llms.txt` render from this, so nothing about an operation is ever copied by hand.
 *
 * It never reads an organization, a person or a connection. Permission names are listed so a reader knows which
 * part of a role an operation needs; the rest of the access policy stays inside FirstMate. Organization-specific
 * operations (an organization's own outside connections, `external.*`) are not part of the public reference.
 */
export type ReferenceOperation = {
  kind: "data" | "action"; id: string; area: string; version: string; versions: string[]; effect: string; description: string;
  scopes: readonly string[]; permissions: readonly string[]; exposure: "open" | "restricted"; exposure_reason?: string;
  lifecycle?: unknown; listable?: boolean; idempotency?: string;
  schema?: unknown; args_schema?: unknown; units?: Record<string, string>; input_schema?: unknown; output_schema?: unknown;
};

type Built = { body: string; summaryBody: string; etag: string; summaryEtag: string; byKey: Map<string, ReferenceOperation> };
let built: Built | null = null;

const areaOf = (id: string) => id.split(".")[0] || id;
const versionSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
/** Lifecycle metadata, when the publication layer carries it (it is added per operation; absent means beta). */
const lifecycleOf = (...sources: unknown[]) => {
  for (const source of sources) {
    const value = source && typeof source === "object" ? (source as { lifecycle?: unknown }).lifecycle : undefined;
    if (value && typeof value === "object") return value;
  }
  return undefined;
};

export function referenceOperations(): ReferenceOperation[] {
  initializePublication();
  const out: ReferenceOperation[] = [];
  const providers = listDataProviders().filter((provider) => !provider.id.startsWith("external."));
  const providerVersions = new Map<string, string[]>();
  for (const provider of providers) providerVersions.set(provider.id, [...(providerVersions.get(provider.id) || []), provider.version].sort(versionSort));
  const latestProvider = new Map<string, (typeof providers)[number]>();
  for (const provider of providers) {
    const current = latestProvider.get(provider.id);
    if (!current || versionSort(provider.version, current.version) >= 0) latestProvider.set(provider.id, provider);
  }
  for (const provider of latestProvider.values()) {
    for (const [name, entry] of Object.entries(provider.exports)) {
      const id = `${provider.id}.${name}`;
      const exposure = dataExposure("client", id);
      if (exposure.level === "never") continue;
      out.push({
        kind: "data", id, area: areaOf(id), version: provider.version, versions: providerVersions.get(provider.id) || [provider.version], effect: "read",
        description: String(entry.description || ""), scopes: [...entry.access.scopes], permissions: [...entry.access.permissions],
        exposure: exposure.level, ...(exposure.reason ? { exposure_reason: exposure.reason } : {}),
        ...(lifecycleOf(entry, provider) ? { lifecycle: lifecycleOf(entry, provider) } : {}),
        listable: !!entry.listable, schema: entry.schema, args_schema: entry.argsSchema, ...(entry.units && Object.keys(entry.units).length ? { units: entry.units } : {})
      });
    }
  }
  const actions = listActions().filter((action) => !action.id.startsWith("external."));
  const actionVersions = new Map<string, string[]>();
  for (const action of actions) actionVersions.set(action.id, [...new Set([...(actionVersions.get(action.id) || []), action.version])].sort(versionSort));
  const latestAction = new Map<string, (typeof actions)[number]>();
  for (const action of actions) {
    const current = latestAction.get(action.id);
    if (!current || versionSort(action.version, current.version) >= 0) latestAction.set(action.id, action);
  }
  for (const action of latestAction.values()) {
    const exposure = actionExposure("client", action);
    if (exposure.level === "never") continue;
    out.push({
      kind: "action", id: action.id, area: areaOf(action.id), version: action.version, versions: actionVersions.get(action.id) || [action.version], effect: action.effect,
      description: String(action.description || ""), scopes: [...action.policy.scopes], permissions: [...action.policy.permissions],
      exposure: exposure.level, ...(exposure.reason ? { exposure_reason: exposure.reason } : {}),
      ...(lifecycleOf(action) ? { lifecycle: lifecycleOf(action) } : {}),
      idempotency: action.idempotency, input_schema: action.inputSchema, output_schema: action.outputSchema
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind));
}

const SCHEMA_FIELDS = ["schema", "args_schema", "units", "input_schema", "output_schema"] as const;

function build(): Built {
  const operations = referenceOperations();
  const summaries = operations.map((operation) => {
    const copy: Record<string, unknown> = { ...operation };
    for (const field of SCHEMA_FIELDS) delete copy[field];
    return copy;
  });
  const meta = {
    api: { version: "v1", base_path: "/v1/api", mcp_path: "/v1/api/mcp", reference_path: "/v1/api/reference", llms_path: "/v1/api/llms.txt" },
    tools: MCP_TOOLS.map((tool) => ({ name: tool.name, read_only: tool.readOnly, description: tool.description })),
    counts: { total: operations.length, data: operations.filter((entry) => entry.kind === "data").length, actions: operations.filter((entry) => entry.kind === "action").length,
      restricted: operations.filter((entry) => entry.exposure === "restricted").length }
  };
  const body = JSON.stringify({ ok: true, ...meta, operations });
  const summaryBody = JSON.stringify({ ok: true, ...meta, schemas_included: false, operations: summaries });
  const tag = (text: string) => `"${createHash("sha256").update(text).digest("base64url").slice(0, 27)}"`;
  return { body, summaryBody, etag: tag(body), summaryEtag: tag(summaryBody), byKey: new Map(operations.map((entry) => [`${entry.kind}:${entry.id}`, entry])) };
}

/**
 * The reference never changes while a process runs (operations register at startup), so it is built once. A
 * release changes it, and the ETag with it.
 */
export function reference(options: { summary?: boolean } = {}) {
  built ||= build();
  return options.summary ? { body: built.summaryBody, etag: built.summaryEtag } : { body: built.body, etag: built.etag };
}

/** One operation's public reference entry, with schemas, or null. */
export function referenceOperation(kind: string, id: string): ReferenceOperation | null {
  built ||= build();
  return built.byKey.get(`${kind}:${id}`) || null;
}

/**
 * The changelog the version tooling generates (`changelog.json` beside this file), or an empty list until there is
 * one. Read on each request: it is small and changes only with a release.
 */
export function changelog() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "changelog.json");
  if (!existsSync(file)) return { ok: true, available: false, entries: [] as unknown[] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
    return { ok: true, available: true, ...(Array.isArray(parsed) ? {} : parsed), entries };
  } catch { return { ok: true, available: false, entries: [] as unknown[] }; }
}

/** For tests: forget the built reference. */
export function resetReferenceForTests() { built = null; }
