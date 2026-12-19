import type { JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { userPublicationContext } from "../../platform/publication/context.js";
import { readPublishedData } from "../../platform/publication/providers.js";
import type { WidgetSource } from "./definition.js";
import { isCustomWidget, widgetDefinition } from "./library.js";
import { placedView, runWidget } from "./run.js";

/**
 * Server halves of document widgets. A resolver turns document data (params,
 * project, payments, media...) into the frozen `data` payload the client
 * renderer consumes. Resolvers run at snapshot creation and on-demand render;
 * results are keyed by node id.
 *
 * Contract: resolvers that lack data return null. They must never throw — the
 * runner also guards so a failing resolver degrades to null data.
 */
export type DocumentWidgetServices = {
  pricebook: JsonObject;
  payments: {
    listProjectObligations: (orgId: string, projectId: string) => Promise<JsonObject[]>;
    listProjectPayments: (orgId: string, projectId: string) => Promise<JsonObject[]>;
  };
  media: {
    readMediaMetadata: (orgId: string, mediaId: string) => Promise<JsonObject>;
    fileUrl: (orgId: string, mediaId: string, variant?: string) => string;
    /** Raw file access — used by static/PDF renders to inline small images as data URIs. */
    readMediaFile: (orgId: string, mediaId: string, variant?: string) => Promise<{ contentType: string; bytes: Buffer }>;
  };
  platform: {
    readDocument: (orgId: string, collection: string, documentId: string) => Promise<JsonObject>;
    listDocuments: (orgId: string, collection: string) => Promise<JsonObject[]>;
  };
};

/**
 * Customer-portal hosting context. Present ONLY when the definition is being
 * resolved for a customer portal render — absent for documents, PDFs, and
 * public marketing sites.
 *
 * `portal.*` widget resolvers require it and MUST return null when it is
 * missing (per the "resolvers that lack data return null" rule above), so a
 * portal widget dropped onto a public page degrades to its placeholder instead
 * of erroring or leaking project data onto a public site.
 *
 * Contract: docs/customer-portal-v2-spec.md §4.2.
 */
export type WidgetPortalContext = {
  portal_uuid: string;
  project_id: string;
  contact_id: string;
  preview: boolean;
  /** Resolved PortalSettings (platform/portal_settings.ts). Read-only here. */
  settings: JsonObject;
};

export type WidgetResolveContext = {
  organizationId: string;
  document: JsonObject;
  params: JsonObject;
  project: JsonObject | null;
  snapshot?: JsonObject | null;
  /** "static" when resolving for print/PDF (inline data URIs), "interactive" for live portal renders. */
  target?: "static" | "interactive";
  /** Set only for customer-portal renders; see WidgetPortalContext. */
  portal?: WidgetPortalContext | null;
  services: DocumentWidgetServices;
  /** Everything the document's expressions see (params, computed, project...): what a library widget's inputs read. */
  scope?: JsonObject;
  /** Who is resolving the document: published data is read as this person, and not at all without one. */
  viewer?: PlatformAuthContext | null;
  /** For an editor of the document: text keeps where its value is stored (inputs.ts). Never on a customer's page or a PDF. */
  trace?: boolean;
  /** Why a widget shows nothing, for staff. Filled while resolving. */
  problems?: JsonObject;
};

export type DocumentWidgetResolver = (ctx: WidgetResolveContext, config: JsonObject) => Promise<unknown>;

type ResolverEntry = {
  id: string;
  resolver: DocumentWidgetResolver;
  metadata: JsonObject;
};

const registry = new Map<string, ResolverEntry>();

export function registerDocumentWidgetResolver(id: string, resolver: DocumentWidgetResolver, metadata: JsonObject = {}) {
  const cleaned = String(id || "").trim().toLowerCase();
  if (!cleaned) throw new Error("registerDocumentWidgetResolver requires a widget id.");
  registry.set(cleaned, { id: cleaned, resolver, metadata });
}

export function documentWidgetResolver(id: string): DocumentWidgetResolver | null {
  return registry.get(String(id || "").trim().toLowerCase())?.resolver || null;
}

export function listDocumentWidgetResolvers(): Array<{ id: string } & JsonObject> {
  return [...registry.values()].map((entry) => ({ id: entry.id, ...entry.metadata }));
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

/**
 * Resolve widget data for every widget node in an already binding-resolved
 * document. Unknown widget ids and resolver failures produce null entries so
 * the renderer can fall back to placeholders; nothing here ever throws.
 */
export async function resolveDocumentWidgetData(resolvedDefinition: JsonObject, ctx: WidgetResolveContext) {
  const data: Record<string, unknown> = {};
  const refs = FMDocModel.widgetRefs(resolvedDefinition);
  const custom = customWidgetRunner(resolvedDefinition, ctx);
  for (const ref of refs) {
    if (isCustomWidget(ref.id)) {
      const run = await custom(ref.node_id);
      data[ref.node_id] = run ? { view: placedView(ctx.trace ? run.view : untraced(run.view), ref.node_id), outputs: run.outputs } : null;
      continue;
    }
    const entry = registry.get(ref.id);
    if (!entry) {
      data[ref.node_id] = null;
      continue;
    }
    const found = findNode(resolvedDefinition, ref.node_id);
    const config = asObject(asObject(asObject(found).props).config);
    try {
      const resolved = await entry.resolver(ctx, config);
      data[ref.node_id] = resolved === undefined ? null : resolved;
    } catch {
      data[ref.node_id] = null;
    }
  }
  return data;
}

/** A view without what only an editor reads. */
function untraced(node: JsonObject): JsonObject {
  const props = asObject(node.props), blocks = props.blocks;
  return {
    ...node,
    ...(Array.isArray(blocks) ? { props: { ...props, blocks: blocks.map(asObject).map((block) => ({ ...block, runs: (Array.isArray(block.runs) ? block.runs : []).map(asObject).map(({ binding: _binding, ...run }) => run) })) } } : {}),
    ...(Array.isArray(node.children) ? { children: node.children.map((child) => untraced(asObject(child))) } : {})
  };
}

/**
 * Runs the library's and the organization's own widgets (docs/architecture/document-widgets.md), each once. An input
 * read from another widget runs that one first. One that cannot run shows nothing and says why in ctx.problems.
 */
function customWidgetRunner(definition: JsonObject, ctx: WidgetResolveContext) {
  const refs = new Map(FMDocModel.widgetRefs(definition).map((ref) => [ref.node_id, ref]));
  const runs = new Map<string, Promise<{ view: JsonObject; outputs: JsonObject } | null>>();
  const scope = FMDocModel.buildScope(ctx.scope || { params: ctx.params, project: ctx.project || {} });
  if (ctx.scope) scope.computed = asObject(ctx.scope.computed);
  const computed = asObject(scope.computed);
  const read = async (source: WidgetSource, waiting: string[]): Promise<unknown> => {
    if (source.kind === "document") return FMDocModel.evaluateSafe(source.path, scope, null);
    if (source.kind === "widget") return asObject((await run(source.node, waiting))?.outputs)[source.output] ?? null;
    if (!ctx.viewer) return null;
    const projectId = String(ctx.document.project_id || "");
    const result = await readPublishedData(userPublicationContext(ctx.viewer, projectId ? { projectId } : {}), {
      provider: source.provider, export: source.export, ...(source.version ? { version: source.version } : {}), ...(source.args ? { args: source.args } : {}), ...(source.path ? { path: source.path } : {}),
      target: projectId ? { scope: "project", organizationId: ctx.organizationId, projectId } : { scope: "organization", organizationId: ctx.organizationId }
    } as never);
    return result.status === "ready" ? result.value : null;
  };
  const run = (nodeId: string, waiting: string[] = []): Promise<{ view: JsonObject; outputs: JsonObject } | null> => {
    // Two widgets reading each other: the second read is empty.
    if (waiting.includes(nodeId)) return Promise.resolve(null);
    const known = runs.get(nodeId);
    if (known) return known;
    const started = (async () => {
      const ref = refs.get(nodeId);
      try {
        const widget = ref ? await widgetDefinition(ctx.organizationId, ref.id, ref.version) : null;
        if (!widget) throw new Error(`There is no widget ${ref ? `${ref.id}@${ref.version}` : nodeId}.`);
        const props = asObject(asObject(findNode(definition, nodeId)).props), mapped = asObject(props.inputs), inputs: JsonObject = {};
        for (const [name, input] of Object.entries(widget.inputs)) {
          const source = (mapped[name] || input.source) as WidgetSource | undefined;
          inputs[name] = source ? await read(source, [...waiting, nodeId]) : null;
        }
        return await runWidget(widget, { inputs, settings: asObject(props.config), totals: { subtotal_cents: computed.subtotal_cents, adjustments_cents: computed.adjustments_cents, tax_cents: computed.tax_cents, total_cents: computed.total_cents } as never });
      } catch (error) {
        if (ctx.problems) ctx.problems[nodeId] = error instanceof Error ? error.message : "It could not be drawn.";
        return null;
      }
    })();
    runs.set(nodeId, started);
    return started;
  };
  return run;
}

function findNode(doc: JsonObject, nodeId: string): JsonObject | null {
  let found: JsonObject | null = null;
  const visit = (node: unknown) => {
    if (found || !node || typeof node !== "object" || Array.isArray(node)) return;
    const item = node as JsonObject;
    if (String(item.id || "") === nodeId) {
      found = item;
      return;
    }
    if (Array.isArray(item.children)) item.children.forEach(visit);
  };
  if (doc.kind === "view") visit(doc.root);
  else for (const page of Array.isArray(doc.pages) ? doc.pages : []) {
    const children = asObject(page).children;
    if (Array.isArray(children)) children.forEach(visit);
  }
  return found;
}
