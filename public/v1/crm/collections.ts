import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { nextTodos, stageTimes } from "./work-source.js";
import { appointmentRows, contactRows, crmSources, followUpRows, opportunityRows, projectRows, type CollectionResult, type CrmCollection, type CrmSources } from "./records.js";
import type { CrmReads } from "./views.js";
import { readSourceCatalog, withPaths } from "./sources.js";
import { readFunnel, projectMilestones, milestoneFields } from "./funnel.js";
import { lastResults } from "./results.js";
import { viewKind } from "./kinds/index.js";
import type { KindRange, KindScope } from "./kinds/contracts.js";

// The rows behind a view: each kind's own reader (crm/kinds), and the CRM's five, which share their reads.

/**
 * How long each read of a CRM request took, sent back as a `Server-Timing` header so the time can be told apart on
 * any host (browser devtools, or `performance.getEntriesByType("resource")[n].serverTiming`). Durations only.
 */
export class CrmTiming {
  private entries: Array<[string, number]> = [];
  private readonly started = performance.now();
  async time<T>(label: string, work: Promise<T> | (() => Promise<T>)): Promise<T> {
    const t0 = performance.now();
    try { return await (typeof work === "function" ? work() : work); }
    finally { this.entries.push([label, performance.now() - t0]); }
  }
  header() {
    const parts = this.entries.map(([label, ms]) => `${label.replace(/[^A-Za-z0-9_-]/g, "_")};dur=${ms.toFixed(1)}`);
    return [...parts, `total;dur=${(performance.now() - this.started).toFixed(1)}`].join(", ");
  }
}

/**
 * The rows of one collection, for one viewer. `reads` (views.ts readsFor) leaves out the reads behind fields nothing in
 * the request uses; such a field is then not to be trusted or sent. Without it every field is filled in. `src` is the
 * shared reads when the caller has them already (crm/insights.ts reads several collections at once).
 */
export async function coreRows(ctx: PlatformAuthContext | null, orgId: string, collection: CrmCollection, options: { withMilestones?: boolean; reads?: CrmReads; timing?: CrmTiming; src?: CrmSources } = {}) {
  const timing = options.timing || new CrmTiming();
  const rowsOf = ["opportunities", "projects"].includes(collection), leads = collection === "opportunities";
  const wants = (read: keyof CrmReads) => rowsOf && (!options.reads || options.reads[read]);
  const none = Promise.resolve(new Map<string, string>());
  const [src, catalog, touches, followUps, stageEntered, milestones] = await Promise.all([
    options.src || timing.time("sources", crmSources(orgId, timing)),
    leads ? timing.time("source_catalog", readSourceCatalog(orgId)) : null,
    wants("touches") ? timing.time("last_results", lastResults(orgId)) : none,
    wants("follow_ups") ? timing.time("open_nodes", nextTodos(orgId)) : none,
    wants("stage_times") ? timing.time("active_nodes", stageTimes(orgId)) : none,
    leads && options.withMilestones !== false ? timing.time("milestones", async () => {
      const funnel = await readFunnel(orgId);
      return { funnel, reached: wants("milestones") ? milestoneFields(await projectMilestones(orgId, funnel)) : undefined };
    }) : null
  ]);
  if (collection === "contacts") return timing.time("contact_rows", contactRows(src, ctx));
  if (collection === "follow_ups") return timing.time("follow_up_rows", followUpRows(src, ctx));
  if (collection === "appointments") return timing.time("appointment_rows", appointmentRows(src, ctx));
  if (!leads) return timing.time("project_rows", projectRows(src, ctx, { touches, followUps, stageEntered }));
  const result = await timing.time("opportunity_rows", opportunityRows(src, ctx, { sources: new Map(withPaths(catalog!.sources).map(s => [s.id, s])), touches, followUps, milestones: milestones?.reached, stageEntered }));
  if (milestones) for (const m of milestones.funnel.milestones) result.fields.push({ key: `milestone.${m.id}`, label: m.label, term: m.term || undefined, type: "date", group: "funnel", groupable: false });
  return result;
}

/**
 * The rows of one kind, for one viewer, in memory. A kind that pages by itself (`page`) has no such list: its views go
 * through the page, and what needs every row of a view (a scheduled action, statistics) says it cannot.
 */
export async function collectionFor(ctx: PlatformAuthContext | null, orgId: string, collection: CrmCollection, options: { withMilestones?: boolean; reads?: CrmReads; timing?: CrmTiming; range?: KindRange; scope?: KindScope } = {}): Promise<CollectionResult> {
  const kind = viewKind(collection);
  if (!kind) throw badRequest("crm_collection_unknown", "That kind of view does not exist.");
  if (kind.rows) return kind.rows({ ctx, orgId, range: options.range, scope: options.scope }, options);
  if (kind.page) throw badRequest("crm_collection_paged", `${kind.many.label} are read a page at a time.`);
  return { rows: [], fields: [], labels: {} };
}
